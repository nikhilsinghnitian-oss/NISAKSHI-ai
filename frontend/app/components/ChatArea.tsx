"use client";

import { useState, useRef, useEffect } from "react";
import type { DragEvent } from "react";
import type { DbMessage, DbConversation } from "../chat/page";
import MessageBubble from "./MessageBubble";
import ModelSelector from "./ModelSelector";

export type ChatMode = "general" | "study";

interface Props {
  conversation: DbConversation | null;
  messages: DbMessage[];
  loading: boolean;
  selectedModel: string | undefined;
  mode: ChatMode;
  onSendMessage: (message: string, files: File[], mode: ChatMode) => void;
  onUpdateMode: (mode: ChatMode) => void;
  onUpdateModel: (model: string | undefined) => void;
  onToggleSidebar: () => void;
  storageWarning: boolean;
}

const SUGGESTIONS = [
  { label: "Explain a concept", prompt: "Explain " },
  { label: "Find PYQs", prompt: "Find previous year questions for " },
  { label: "Solve a problem", prompt: "Solve step by step: " },
  { label: "Make revision notes", prompt: "Make concise revision notes for " },
];

const MODEL_BADGE: Record<string, { label: string; color: string }> = {
  image: { label: "NISAKSHI Image", color: "bg-purple-500/10 text-purple-300 border-purple-500/20" },
  chat: { label: "NISAKSHI Chat", color: "bg-blue-500/10 text-blue-300 border-blue-500/20" },
};

const MAX_FILES = 5;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const ACCEPTED_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const GENERAL_SUGGESTIONS = [
  { label: "Explore an idea", prompt: "Help me explore " },
  { label: "Understand technology", prompt: "Explain " },
  { label: "Plan a project", prompt: "Help me plan " },
  { label: "Write something", prompt: "Help me write " },
];

export default function ChatArea({
  conversation,
  messages,
  loading,
  selectedModel,
  mode,
  onSendMessage,
  onUpdateMode,
  onUpdateModel,
  onToggleSidebar,
  storageWarning,
}: Props) {
  const [input, setInput] = useState("");
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [attachmentError, setAttachmentError] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const previousConversationIdRef = useRef<string | null>(null);

  const lastMsg = messages[messages.length - 1];
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, lastMsg?.content]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [conversation?.id]);

  useEffect(() => {
    const currentId = conversation?.id ?? null;
    if (previousConversationIdRef.current && previousConversationIdRef.current !== currentId) {
      setSelectedFiles([]);
      setAttachmentError("");
    }
    previousConversationIdRef.current = currentId;
  }, [conversation?.id]);

  useEffect(() => {
    if (mode === "study" && selectedFiles.length > 0) {
      setSelectedFiles([]);
      setAttachmentError("PDF and image analysis is available in General Chat. Study Mode requires verified academic retrieval.");
    }
  }, [mode, selectedFiles.length]);

  const addFiles = (incoming: File[]) => {
    if (!incoming.length) return;
    const next = [...selectedFiles];
    let error = "";

    for (const file of incoming) {
      const extension = file.name.split(".").pop()?.toLowerCase() || "";
      const expectedType = ACCEPTED_TYPES[extension];
      if (!expectedType || (file.type && file.type !== expectedType && file.type !== "application/octet-stream")) {
        error = `${file.name}: only PDF, JPG, PNG and WEBP files are supported.`;
        continue;
      }
      if (next.some((item) => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified)) {
        continue;
      }
      if (next.length >= MAX_FILES) {
        error = `You can attach up to ${MAX_FILES} files at a time.`;
        break;
      }
      const totalBytes = next.reduce((total, item) => total + item.size, 0) + file.size;
      if (file.size === 0) {
        error = `${file.name} is empty.`;
        continue;
      }
      if (totalBytes > MAX_TOTAL_BYTES) {
        error = "The combined attachment size must be 4 MB or less.";
        break;
      }
      next.push(file);
    }

    setSelectedFiles(next);
    setAttachmentError(error);
  };

  const removeFile = (index: number) => {
    setSelectedFiles((current) => current.filter((_, i) => i !== index));
    setAttachmentError("");
  };

  const handleSend = () => {
    const text = input.trim();
    if ((!text && selectedFiles.length === 0) || loading) return;
    if (mode === "study" && selectedFiles.length > 0) {
      setAttachmentError("PDF and image analysis is available in General Chat. Study Mode requires verified academic retrieval.");
      return;
    }
    const fileNames = selectedFiles.map((file) => file.name).join(", ");
    const prompt = text || `Please analyze the attached file(s): ${fileNames}. Summarize the key points, explain important concepts, and help me ask questions about the documents.`;
    onSendMessage(prompt, selectedFiles, mode);
    setInput("");
    setSelectedFiles([]);
    if (inputRef.current) inputRef.current.style.height = "24px";
    setAttachmentError("");
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (!loading && mode === "general") addFiles(Array.from(event.dataTransfer.files));
  };

  const isImage = mode === "general" && selectedModel === "image";
  const badge = selectedModel ? MODEL_BADGE[selectedModel] : null;
  const placeholder =
    mode === "study"
      ? "Ask about your selected curriculum or verified academic material..."
      : isImage && selectedFiles.length === 0
        ? "Describe an image to create..."
        : "Ask anything, or attach a PDF/image...";

  return (
    <div
      className="ns-chat-main relative flex min-w-0 flex-1 flex-col"
      onDragOver={(event) => {
        event.preventDefault();
        if (!loading && mode === "general") setIsDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDragging(false);
      }}
      onDrop={handleDrop}
    >
      {isDragging && mode === "general" && (
        <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-blue-400 bg-slate-950/90 text-sm font-medium text-blue-200 backdrop-blur-sm">
          Drop PDFs or images to attach
        </div>
      )}

      <input
        ref={pdfInputRef}
        type="file"
        multiple
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={(event) => {
          addFiles(Array.from(event.target.files || []));
          event.target.value = "";
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        multiple
        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(event) => {
          addFiles(Array.from(event.target.files || []));
          event.target.value = "";
        }}
      />

      {/* Header */}
      <header className="ns-chat-header flex items-center gap-3 border-b border-slate-800/60 bg-slate-950 px-4 py-3">
        <button
          onClick={onToggleSidebar}
          aria-label="Toggle sidebar"
          className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-800 hover:text-white"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-2">
          <h2 className="truncate text-sm font-medium text-slate-200">
            {conversation?.title || "New Chat"}
          </h2>
          {mode === "study" ? (
            <span className="shrink-0 rounded-full border border-cyan-400/20 bg-cyan-400/10 px-2 py-0.5 text-[9px] font-semibold tracking-wide text-cyan-200">
              SOURCE-ONLY
            </span>
          ) : badge ? (
            <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge.color}`}>
              {badge.label}
            </span>
          ) : null}
        </div>

        <div className="ns-mode-switch" role="group" aria-label="Conversation mode">
          <button
            type="button"
            className="ns-mode-button"
            aria-pressed={mode === "general"}
            onClick={() => onUpdateMode("general")}
            title="Switching modes with an existing thread starts a new conversation"
            disabled={loading}
          >
            <span className="ns-mode-icon" aria-hidden="true">✦</span>
            General Chat
          </button>
          <button
            type="button"
            className="ns-mode-button study"
            aria-pressed={mode === "study"}
            onClick={() => onUpdateMode("study")}
            title="Switching modes with an existing thread starts a new conversation"
            disabled={loading}
          >
            <span className="ns-mode-icon" aria-hidden="true">⌂</span>
            Study Mode
          </button>
        </div>

        {mode === "general" ? (
          <ModelSelector selectedModel={selectedModel} onSelectModel={onUpdateModel} />
        ) : (
          <span className="hidden text-[9px] font-medium tracking-wide text-cyan-100/60 lg:inline">
            VERIFIED SOURCES ONLY
          </span>
        )}
      </header>

      {/* Messages */}
      <div className="ns-chat-messages flex-1 overflow-y-auto">
        {mode === "study" && messages.length > 0 && (
          <div className="ns-study-notice mx-auto mt-4 w-[calc(100%-2rem)] max-w-3xl" role="status">
            <strong>Study Mode · Source-only guard.</strong> Verified academic retrieval is not connected yet. New questions will not be sent to General Chat or answered from unverified academic knowledge.
          </div>
        )}
        {messages.length > 0 ? (
          <div className="mx-auto max-w-3xl px-4 py-6">
            {messages.map((msg, idx) => (
              <MessageBubble
                key={msg.id}
                message={msg}
                isStreaming={loading && idx === messages.length - 1 && msg.role === "assistant"}
              />
            ))}
            <div ref={messagesEndRef} />
          </div>
        ) : (
          <div className="ns-empty-state flex h-full flex-col items-center justify-center px-4 py-8 text-center">
            <div className="ns-empty-orb">
              <span aria-hidden="true">{mode === "study" ? "⌂" : "✦"}</span>
            </div>
            <h2 className="ns-empty-title">
              {mode === "study"
                ? "Learn from your academic sources."
                : isImage
                  ? "What would you like to create?"
                  : "What shall we explore today?"}
            </h2>
            <p className="ns-empty-subtitle">
              {mode === "study"
                ? "Ask about your selected curriculum, notes, assignments or previous-year questions. Answers must be supported by your approved academic material."
                : isImage
                  ? "Describe an image, or attach a file to ask questions about it."
                  : "Think freely, research an idea, write code, plan a project or ask NISAKSHI anything."}
            </p>
            {mode === "study" && (
              <div className="ns-study-notice" role="status">
                <strong>Academic source guard is active.</strong> Verified curriculum retrieval is not connected yet. Until approved documents and retrieval are configured, Study Mode will not send your question to General Chat or generate an unverified academic answer.
              </div>
            )}
            {!isImage && (
              <div className="flex flex-wrap justify-center gap-2">
                {(mode === "study" ? SUGGESTIONS : GENERAL_SUGGESTIONS).map((suggestion) => (
                  <button
                    key={suggestion.label}
                    onClick={() => setInput(suggestion.prompt)}
                    className="rounded-full border border-slate-800 bg-slate-900/60 px-4 py-2 text-xs text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-200"
                  >
                    {suggestion.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="ns-composer-dock border-t border-slate-800/60 bg-slate-950 px-4 py-4">
        <div className="mx-auto max-w-3xl">
          {storageWarning && (
            <div
              role="status"
              className="mb-3 rounded-xl border border-amber-400/20 bg-amber-400/5 px-3 py-2 text-[11px] leading-relaxed text-amber-100/80"
            >
              Temporary chat mode: PDF and image analysis can still run, but chat history is not being saved because the Preview database is not connected. Do not refresh this chat until you have finished.
            </div>
          )}
          {mode === "general" && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="mr-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Attach to message</span>
              <button
                type="button"
                onClick={() => pdfInputRef.current?.click()}
                disabled={loading || selectedFiles.length >= MAX_FILES}
                className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-blue-400/20 bg-blue-500/10 px-3 py-2 text-xs font-semibold text-blue-200 transition hover:border-blue-300/40 hover:bg-blue-500/15 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span aria-hidden="true">📄</span>
                Attach PDF
              </button>
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                disabled={loading || selectedFiles.length >= MAX_FILES}
                className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-violet-400/20 bg-violet-500/10 px-3 py-2 text-xs font-semibold text-violet-200 transition hover:border-violet-300/40 hover:bg-violet-500/15 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <span aria-hidden="true">🖼️</span>
                Attach image
              </button>
              <span className="text-[10px] text-slate-500">
                {selectedFiles.length > 0 ? `${selectedFiles.length}/${MAX_FILES} attached` : "PDF notes, scanned pages or photos"}
              </span>
            </div>
          )}
          {mode === "study" && (
            <p className="mb-3 text-[10px] text-cyan-200/70">
              Need to upload a file? Switch to General Chat to attach PDFs or images.
            </p>
          )}
          {selectedFiles.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-2">
              {selectedFiles.map((file, index) => (
                <div
                  key={`${file.name}-${file.lastModified}-${index}`}
                  className="flex max-w-full items-center gap-2 rounded-xl border border-slate-700/70 bg-slate-900 px-3 py-2"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-500/10 text-base">
                    {file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf") ? "📄" : "🖼️"}
                  </span>
                  <span className="min-w-0">
                    <span className="block max-w-[210px] truncate text-xs font-medium text-slate-200">{file.name}</span>
                    <span className="mt-0.5 flex items-center gap-2 text-[10px] text-slate-500">
                      <span>{file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf") ? "PDF DOCUMENT" : "IMAGE"}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(file.size)}</span>
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => removeFile(index)}
                    aria-label={`Remove ${file.name}`}
                    className="ml-1 rounded-md p-1 text-slate-500 hover:bg-slate-800 hover:text-white"
                  >
                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M6 6l12 12M18 6L6 18" />
                    </svg>
                  </button>
                </div>
              ))}
            </div>
          )}

          {attachmentError && (
            <p role="alert" className="mb-2 text-xs text-rose-400">{attachmentError}</p>
          )}

          <div className="ns-composer flex items-end gap-2 rounded-2xl border border-slate-700/60 bg-slate-900 px-3 py-3 transition-colors focus-within:border-blue-500/40">
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              onChange={(event) => {
                setInput(event.target.value);
                event.target.style.height = "auto";
                event.target.style.height = `${Math.min(event.target.scrollHeight, 160)}px`;
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  handleSend();
                }
              }}
              placeholder={placeholder}
              disabled={loading}
              className="min-h-6 max-h-40 flex-1 resize-none bg-transparent py-2 text-sm text-white outline-none placeholder:text-slate-600 disabled:opacity-40"
              style={{ minHeight: "24px", maxHeight: "160px" }}
            />
            <button
              onClick={handleSend}
              disabled={loading || (!input.trim() && selectedFiles.length === 0)}
              aria-label="Send message"
              className="ns-composer-send mb-0.5 flex shrink-0 items-center justify-center rounded-xl bg-blue-600 p-2.5 text-white transition-colors hover:bg-blue-500 disabled:opacity-40"
            >
              {loading ? (
                <svg className="h-4 w-4 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
              ) : (
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12h14M12 5l7 7-7 7" />
                </svg>
              )}
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p className="text-[10px] text-slate-500">
              {mode === "study"
                ? "PDF and image analysis is available in General Chat. Study Mode requires verified academic retrieval."
                : "PDF, JPG, PNG, WEBP · Up to 5 files · 4 MB total"}
            </p>
            <p className="text-[10px] text-slate-600">
              Files are analyzed with your message; reattach them after refreshing the chat.
            </p>
          </div>
          <p className="mt-1 text-center text-[10px] text-slate-700">
            NISAKSHI may make mistakes. Verify important information.
          </p>
        </div>
      </div>
    </div>
  );
}
