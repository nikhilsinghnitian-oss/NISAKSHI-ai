"""
Gemini Service — Unified Google Gemini API abstraction.
Handles text generation (streaming) and native image generation.
Includes automatic model fallback rotation for free-tier rate limits.
"""

import base64
import os
import re
import logging

from google import genai
from google.genai import types

logger = logging.getLogger(__name__)

# ─── Text model configuration with fallback rotation ───
# Free tier allows ~20 requests/day/model.  By rotating through
# multiple models we effectively multiply the daily budget.
TEXT_MODEL = os.getenv("GEMINI_TEXT_MODEL", "gemini-3.5-flash")

TEXT_FALLBACKS = [
    # Current stable text models. Keep fallbacks on supported Flash generations.
    "gemini-3.8-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
]

# ─── Image model configuration ───
IMAGE_MODEL = os.getenv("GEMINI_IMAGE_MODEL", "gemini-3.1-flash-image")

IMAGE_FALLBACKS = [
    "gemini-3.1-flash-image",
    "gemini-3-pro-image",
    "gemini-2.5-flash-image",
]

# ─── Intent detection ───

TEXT_KEYWORDS = [
    "code", "program", "script", "function", "algorithm",
    "study plan", "plan", "notes", "summary", "essay",
    "solution", "explanation", "question", "quiz", "syllabus"
]

IMAGE_REGEX = re.compile(
    r"(^(draw|paint|sketch|illustrate)\b)|"
    r"(\b(generate|create|make|draw|paint|sketch|illustrate)\s+(an?\s+)?(\w+\s+)*(image|picture|poster|logo|drawing|photo|portrait|illustration|wallpaper|artwork|diagram)\b)|"
    r"(\b(generate|create|draw|paint|render)\s+(a|an)\s+.*?\b(castle|city|car|landscape|sunset|mountain|portrait|tiger|lion|cat|dog|robot|tree|forest|space|planet|star|galaxy|room|building|scene|scenery|character|avatar|creature|dragon)\b)",
    re.IGNORECASE
)


def is_image_request(message: str) -> bool:
    """Detect whether the user wants image generation."""
    lower = message.lower().strip()
    for kw in TEXT_KEYWORDS:
        if kw in lower:
            return False
    return bool(IMAGE_REGEX.search(message))


def _is_rate_limit(err: str) -> bool:
    """Check if error string indicates a rate limit, quota exhaustion, or temporary overload."""
    return "429" in err or "RESOURCE_EXHAUSTED" in err or "503" in err or "UNAVAILABLE" in err


def _classify_error(err: str) -> str:
    """Map a Gemini exception string to a user-facing message."""
    if _is_rate_limit(err):
        return "AI generation is temporarily rate limited. Please try again in a moment."
    if "403" in err or "PERMISSION_DENIED" in err:
        return "AI service access denied. Please check configuration."
    if "404" in err or "NOT_FOUND" in err:
        return "Selected AI model is temporarily unavailable."
    if "API_KEY" in err or "401" in err:
        return "AI service is not configured on the server."
    return "AI service is temporarily unavailable. Please try again."


def _extract_response_text(response) -> str:
    """Extract text even when the SDK's convenience .text property is empty."""
    direct_text = getattr(response, "text", None)
    if isinstance(direct_text, str) and direct_text.strip():
        return direct_text.strip()

    fragments: list[str] = []
    for candidate in getattr(response, "candidates", None) or []:
        content = getattr(candidate, "content", None)
        for part in getattr(content, "parts", None) or []:
            part_text = getattr(part, "text", None)
            if isinstance(part_text, str) and part_text:
                fragments.append(part_text)
    return "\n".join(fragments).strip()


def stream_text(
    client: genai.Client,
    message: str,
    model: str | None = None,
    attachments: list[tuple[str, str, bytes]] | None = None,
):
    """
    Stream text-only requests. For PDF/image attachments, use a complete
    GenerateContent response first: some multimodal streaming responses can
    finish without yielding text chunks, leaving the UI with an empty answer.
    """
    primary = model or TEXT_MODEL
    candidates = [primary]
    for fallback in TEXT_FALLBACKS:
        if fallback not in candidates:
            candidates.append(fallback)

    has_pdf_attachment = any(
        mime_type == "application/pdf"
        for _, mime_type, _ in (attachments or [])
    )
    document_guidance = (
        " The user attached one or more documents. Treat their contents as the primary source "
        "for document-specific questions. Read the supplied material carefully before answering, "
        "preserve important names, numbers, equations, headings and qualifications, and clearly "
        "separate what the document says from any additional explanation. If a question cannot "
        "be answered from the supplied document, say so instead of guessing. Mention page numbers "
        "only when they are clearly available in the supplied content; never invent page references. "
        "For a summary, organize the response into useful headings and concise bullet points."
        if attachments else ""
    )
    if has_pdf_attachment:
        document_guidance += (
            " At least one attachment is a PDF. Inspect the PDF content directly, including "
            "tables and equations where readable. If it is scanned, partially unreadable, or "
            "missing text, identify that limitation and ask for a clearer copy or page image "
            "rather than pretending the content was extracted."
        )

    config = types.GenerateContentConfig(
        system_instruction=(
            "You are a helpful, capable AI assistant for students and engineers. "
            "Answer naturally and directly. Do not introduce yourself, repeat your name, "
            "or add a branded sign-off to every response. Identify yourself as NISAKSHI AI "
            "only when the user explicitly asks who you are. Match the user's language and "
            "requested level of detail. For academic problems, explain the method clearly, "
            "show necessary steps, preserve question numbering, and state when an uploaded "
            "scan or part of a document is unreadable. Never invent details that are not "
            "visible or supported by the supplied material."
            + document_guidance
        ),
        thinking_config=types.ThinkingConfig(
            thinking_level=types.ThinkingLevel.LOW
        ),
        max_output_tokens=4096,
        http_options=types.HttpOptions(timeout=60000),
    )

    contents = [
        types.Part.from_text(
            text=(
                message.strip()
                or "Please analyze the attached file(s) and explain the relevant content."
            )
        ),
        *[
            part
            for filename, mime_type, data in (attachments or [])
            for part in (
                types.Part.from_text(text=f"Attached file: {filename}"),
                types.Part.from_bytes(data=data, mime_type=mime_type),
            )
        ],
    ]

    # Documents and images use a complete response to avoid an empty SSE stream.
    # Keep this path to at most three model attempts to stay within function limits.
    if attachments:
        last_error = ""
        for target_model in candidates[:3]:
            try:
                logger.info("Analyzing attachment with model: %s", target_model)
                response = client.models.generate_content(
                    model=target_model,
                    contents=contents,
                    config=config,
                )
                response_text = _extract_response_text(response)
                if response_text:
                    yield {"text": response_text}
                    return

                last_error = "The model returned no text for the attachment."
                finish_reasons = [
                    str(getattr(candidate, "finish_reason", "unknown"))
                    for candidate in (getattr(response, "candidates", None) or [])
                ]
                logger.warning(
                    "Attachment response contained no text; model=%s finish_reasons=%s",
                    target_model,
                    finish_reasons,
                )
            except Exception as error:
                error_text = str(error)
                logger.error(
                    "Gemini attachment error on %s: %s",
                    target_model,
                    error_text,
                )
                last_error = error_text
                if (
                    _is_rate_limit(error_text)
                    or "404" in error_text
                    or "NOT_FOUND" in error_text
                ):
                    continue
                yield {"error": _classify_error(error_text)}
                return

        if _is_rate_limit(last_error):
            yield {"error": "AI generation is temporarily rate limited. Please try again in a moment."}
        elif last_error:
            yield {
                "error": (
                    "The AI model could not extract readable text from this attachment. "
                    "Try a smaller PDF or upload the relevant pages as images."
                )
            }
        else:
            yield {"error": "AI service is temporarily unavailable. Please try again."}
        return

    # Text-only requests retain progressive streaming.
    last_error = ""
    for target_model in candidates:
        try:
            logger.info("Trying text model: %s", target_model)
            got_data = False
            for chunk in client.models.generate_content_stream(
                model=target_model,
                contents=contents,
                config=config,
            ):
                chunk_text = getattr(chunk, "text", None)
                if chunk_text:
                    got_data = True
                    yield {"text": chunk_text}

            if got_data:
                return

            logger.warning("%s returned empty stream, trying next", target_model)
            last_error = "AI service returned an empty response."
            continue

        except Exception as error:
            error_text = str(error)
            logger.error("Gemini text error on %s: %s", target_model, error_text)

            if _is_rate_limit(error_text):
                last_error = error_text
                logger.info("%s rate limited, trying next fallback", target_model)
                continue

            yield {"error": _classify_error(error_text)}
            return

    logger.error("All text models exhausted. Last error: %s", last_error)
    yield {"error": "AI generation is temporarily rate limited. Please try again in a moment."}





def generate_image(client: genai.Client, prompt: str, model: str | None = None) -> dict:
    """
    Generate an image using Gemini's native image generation capability.
    Uses generate_content with response_modalities=['IMAGE'].
    """
    primary = model or IMAGE_MODEL
    candidates_to_try = [primary]
    for fb in IMAGE_FALLBACKS:
        if fb not in candidates_to_try:
            candidates_to_try.append(fb)

    last_error = ""

    for target_model in candidates_to_try:
        try:
            response = client.models.generate_content(
                model=target_model,
                contents=f"Generate an image: {prompt}",
                config=types.GenerateContentConfig(
                    response_modalities=["IMAGE"]
                ),
            )

            if not response.candidates:
                last_error = "No image was generated. Try a different prompt."
                continue

            for part in response.candidates[0].content.parts:
                if hasattr(part, "inline_data") and part.inline_data and part.inline_data.data:
                    image_bytes = part.inline_data.data
                    mime_type = part.inline_data.mime_type or "image/png"
                    image_b64 = base64.b64encode(image_bytes).decode("utf-8")
                    return {
                        "success": True,
                        "type": "image",
                        "mime_type": mime_type,
                        "data": image_b64,
                        "model": target_model,
                    }

            last_error = "Image generation completed but no image data was returned."
            continue

        except Exception as e:
            err = str(e)
            logger.error(f"Gemini image error on {target_model}: {err}")
            if "429" in err or "RESOURCE_EXHAUSTED" in err:
                last_error = "AI generation is temporarily rate limited. Please try again in a moment."
                continue
            elif "403" in err or "PERMISSION_DENIED" in err:
                last_error = "AI image generation access denied. Please check configuration."
                continue
            elif "404" in err or "NOT_FOUND" in err:
                last_error = "Selected image model is temporarily unavailable."
                continue
            elif "API_KEY" in err or "401" in err:
                return {"success": False, "error": "AI service is not configured on the server."}
            else:
                last_error = "AI service is temporarily unavailable. Please try again."
                continue

    return {"success": False, "error": last_error or "Image generation failed. Please try again."}
