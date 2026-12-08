"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import Sidebar from "../components/Sidebar";
import ChatArea, { type ChatMode } from "../components/ChatArea";

export interface DbMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  type?: "text" | "image" | "video";
  model?: string | null;
  imageUrl?: string | null;
  videoUrl?: string | null;
  videoStatus?: string;
  attachments?: { name: string; type: string; size: number }[];
  createdAt: string;
}

export interface DbConversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages?: DbMessage[];
}

function genTitle(text: string): string {
  return text
    .trim()
    .split(/\s+/)
    .slice(0, 6)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

const TEXT_NEGATIVE_KEYWORDS = [
  "code", "program", "script", "function", "algorithm",
  "study plan", "plan", "notes", "summary", "essay",
  "solution", "explanation", "question", "quiz", "syllabus"
];

const IMAGE_INTENT_REGEX =
  /(^(draw|paint|sketch|illustrate)\b)|(\b(generate|create|make|draw|paint|sketch|illustrate)\s+(an?\s+)?(\w+\s+)*(image|picture|poster|logo|drawing|photo|portrait|illustration|wallpaper|artwork|diagram)\b)|(\b(generate|create|draw|paint|render)\s+(a|an)\s+.*?\b(castle|city|car|landscape|sunset|mountain|portrait|tiger|lion|cat|dog|robot|tree|forest|space|planet|star|galaxy|room|building|scene|scenery|character|avatar|creature|dragon)\b)/i;

function detectImageIntent(text: string): boolean {
  const lower = text.toLowerCase();
  for (const kw of TEXT_NEGATIVE_KEYWORDS) {
    if (lower.includes(kw)) return false;
  }
  return IMAGE_INTENT_REGEX.test(text.trim());
}

export default function ChatPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [conversations, setConversations] = useState<DbConversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeMessages, setActiveMessages] = useState<DbMessage[]>([]);
  const [selectedModel, setSelectedModel] = useState<string | undefined>(undefined);
  const [conversationModes, setConversationModes] = useState<Record<string, ChatMode>>({});
  const [modesReady, setModesReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [ready, setReady] = useState(false);
  const [storageUnavailable, setStorageUnavailable] = useState(false);

  // Prevent history-loading requests from overwriting messages in a live stream.
  const skipNextMessageLoadRef = useRef<string | null>(null);
  const messageLoadVersionRef = useRef(0);
  const sendInProgressRef = useRef(false);

  useEffect(() => {
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  }, []);

  // Mode is stored per conversation in this browser for the initial UI release.
  // The Prisma schema does not yet contain a mode column; cross-device sync is a later migration.
  useEffect(() => {
    if (status !== "authenticated" || !session?.user?.email) return;

    const storageKey = `nisakshi:conversation-modes:${session.user.email.toLowerCase()}`;
    try {
      const raw = window.localStorage.getItem(storageKey);
      const parsed = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const validModes = Object.fromEntries(
          Object.entries(parsed).filter(
            ([, value]) => value === "general" || value === "study"
          )
        ) as Record<string, ChatMode>;
        setConversationModes(validModes);
      }
    } catch (error) {
      console.warn("Could not restore conversation modes:", error);
    } finally {
      setModesReady(true);
    }
  }, [status, session?.user?.email]);

  useEffect(() => {
    if (!modesReady || status !== "authenticated" || !session?.user?.email) return;
    const storageKey = `nisakshi:conversation-modes:${session.user.email.toLowerCase()}`;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(conversationModes));
    } catch (error) {
      console.warn("Could not persist conversation modes:", error);
    }
  }, [conversationModes, modesReady, status, session?.user?.email]);

  const loadConversations = useCallback(async () => {
    try {
      const res = await fetch("/api/conversations");
      if (res.ok) {
        const data = await res.json();
        setConversations((current) => [
          ...(data.conversations || []),
          ...current.filter((conversation) => conversation.id.startsWith("local-")),
        ]);
        setStorageUnavailable((current) =>
          current || conversations.some((conversation) => conversation.id.startsWith("local-"))
        );
      } else {
        setStorageUnavailable(true);
      }
    } catch (err) {
      console.error("Failed to load conversations:", err);
      setStorageUnavailable(true);
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    if (status === "authenticated") {
      loadConversations();
    } else if (status === "unauthenticated") {
      setReady(true);
      router.push("/");
    }
  }, [status, loadConversations, router]);

  const loadMessages = useCallback(async (id: string) => {
    if (id.startsWith("local-")) return;
    const version = ++messageLoadVersionRef.current;
    const res = await fetch(`/api/conversations/${id}`);
    if (!res.ok) return;
    const data = await res.json();

    // A late history response must never replace optimistic/streaming messages.
    if (
      version !== messageLoadVersionRef.current ||
      sendInProgressRef.current
    ) {
      return;
    }
    setActiveMessages(data.conversation?.messages || []);
  }, []);

  useEffect(() => {
    if (activeId) {
      // A newly created conversation has no history to load yet. Fetching here
      // can race with the first reply and erase its streaming assistant bubble.
      if (skipNextMessageLoadRef.current === activeId) {
        skipNextMessageLoadRef.current = null;
        return;
      }
      void loadMessages(activeId);
    } else {
      setActiveMessages([]);
    }
  }, [activeId, loadMessages]);

  const createConversation = async (title: string = "New Chat"): Promise<DbConversation> => {
    try {
      const res = await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      if (res.ok) {
        const data = await res.json();
        setStorageUnavailable(false);
        return data.conversation as DbConversation;
      }
    } catch (error) {
      console.warn("Conversation storage is unavailable; starting a temporary chat.", error);
    }

    // Keep the chat and file-analysis flow usable in Preview without a database.
    // Temporary conversations exist only in this browser session and are not persisted.
    setStorageUnavailable(true);
    const now = new Date().toISOString();
    return {
      id: `local-${crypto.randomUUID()}`,
      title,
      createdAt: now,
      updatedAt: now,
    };
  };

  const handleNewChat = async (initialMode: ChatMode = "general") => {
    const conv = await createConversation("New Chat");
    setConversations((prev) => [conv, ...prev]);
    skipNextMessageLoadRef.current = conv.id;
    setActiveId(conv.id);
    setActiveMessages([]);
    setSelectedModel(undefined);
    setConversationModes((prev) => ({ ...prev, [conv.id]: initialMode }));
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  };

  const handleSelectChat = (id: string) => {
    setActiveId(id);
    setSelectedModel(undefined);
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  };

  const handleDeleteChat = async (id: string) => {
    if (!id.startsWith("local-")) {
      await fetch(`/api/conversations/${id}`, { method: "DELETE" });
    }
    setConversations((prev) => prev.filter((c) => c.id !== id));
    setConversationModes((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (id === activeId) {
      setActiveId(null);
      setActiveMessages([]);
    }
  };

  const handleUpdateMode = (mode: ChatMode) => {
    if (!activeId) {
      void handleNewChat(mode);
      return;
    }

    // A conversation keeps one mode. Switching modes with an existing thread
    // starts a clean conversation so General and Study answers are never mixed.
    if (activeMessages.length > 0 && conversationModes[activeId] !== mode) {
      void handleNewChat(mode);
      return;
    }

    setConversationModes((prev) => ({ ...prev, [activeId]: mode }));
    if (mode === "study") {
      // Study Mode is text/RAG-only; do not carry an image-generation choice into it.
      setSelectedModel("chat");
    } else {
      setSelectedModel(undefined);
    }
  };

  const handleUpdateModel = (model: string | undefined) => {
    if (activeMode === "study" && model === "image") return;
    setSelectedModel(model);
  };

  const handleRenameChat = async (id: string, newTitle: string) => {
    if (id.startsWith("local-")) {
      setConversations((prev) =>
        prev.map((conversation) =>
          conversation.id === id ? { ...conversation, title: newTitle } : conversation
        )
      );
      return;
    }
    const res = await fetch(`/api/conversations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: newTitle }),
    });
    if (!res.ok) return;
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, title: newTitle } : c))
    );
  };

  const saveMessage = async (
    conversationId: string,
    role: string,
    content: string,
    model?: string,
    extras?: { imageUrl?: string; type?: "text" | "image" }
  ) => {
    if (conversationId.startsWith("local-")) return;
    await fetch("/api/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversationId,
        role,
        content,
        model,
        imageUrl: extras?.imageUrl,
      }),
    });
  };

  const sendMessage = async (text: string, files: File[] = [], mode: ChatMode = "general") => {
    // A ref guard is synchronous, so rapid Enter/click events cannot start
    // duplicate requests before React has rendered the loading state.
    if (sendInProgressRef.current || loading) return;
    sendInProgressRef.current = true;
    messageLoadVersionRef.current += 1;

    let convId = activeId;
    if (!convId) {
      const title = genTitle(text);
      const conv = await createConversation(title);
      convId = conv.id;
      setConversations((prev) => [conv, ...prev]);
      skipNextMessageLoadRef.current = convId;
      setActiveId(convId);
      setConversationModes((prev) => ({ ...prev, [convId as string]: mode }));
    } else {
      const activeConv = conversations.find((c) => c.id === convId);
      if (activeConv && activeConv.title === "New Chat" && activeMessages.length === 0) {
        const title = genTitle(text);
        handleRenameChat(convId, title);
      }
    }

    const finalConvId = convId;
    const model = selectedModel;

    // Explicit intent routing per Section 9 & 15:
    // - If user selected "image": always image
    // - If user selected "chat": always text
    // - If Auto (undefined): detect image intent; default to text!
    // Attachments always use multimodal understanding, never the image-generation endpoint.
    const isImage =
      mode === "general" &&
      files.length === 0 &&
      (model === "image" || (!model && detectImageIntent(text)));

    const tempUserMsg: DbMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: text,
      type: "text",
      attachments: files.map((file) => ({
        name: file.name,
        type: file.type || (file.name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/*"),
        size: file.size,
      })),
      createdAt: new Date().toISOString(),
    };
    const tempAsstMsg: DbMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      content: "",
      type: isImage ? "image" : "text",
      createdAt: new Date().toISOString(),
    };
    const asstId = tempAsstMsg.id;

    setActiveMessages((prev) => [...prev, tempUserMsg, tempAsstMsg]);
    setLoading(true);

    // Save the user message in parallel with generation, rather than making the model wait on DB writes.
    const userSavePromise = saveMessage(finalConvId, "user", text, model, { type: "text" }).catch((err) => {
      console.error("Failed to save user message:", err);
    });

    // ── IMAGE GENERATION (POST /api/image) ──
    if (isImage) {
      try {
        const res = await fetch("/api/image", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: text, conversationId: finalConvId }),
        });
        const data = await res.json();

        if (data.success && data.image_url) {
          setActiveMessages((prev) =>
            prev.map((m) =>
              m.id === asstId ? { ...m, imageUrl: data.image_url, type: "image" } : m
            )
          );
          await userSavePromise;
          await saveMessage(finalConvId, "assistant", "", model, {
            imageUrl: data.image_url,
            type: "image",
          });
        } else {
          const errMsg = data.error || "AI image creation is temporarily unavailable. Please try again.";
          setActiveMessages((prev) =>
            prev.map((m) => (m.id === asstId ? { ...m, content: errMsg, type: "text" } : m))
          );
          await userSavePromise;
          await saveMessage(finalConvId, "assistant", errMsg, model, { type: "text" });
        }
      } catch {
        const errMsg = "AI service is temporarily unavailable. Please try again.";
        setActiveMessages((prev) =>
          prev.map((m) => (m.id === asstId ? { ...m, content: errMsg, type: "text" } : m))
        );
      } finally {
        await userSavePromise;
        sendInProgressRef.current = false;
        setLoading(false);
        loadConversations();
      }
      return;
    }

    // ── NORMAL TEXT CHAT (POST /api/chat) ──
    try {
      const formData = new FormData();
      formData.append("message", text);
      formData.append("conversationId", finalConvId);
      formData.append("mode", mode);
      files.forEach((file) => formData.append("files", file, file.name));

      const res = await fetch("/api/chat", {
        method: "POST",
        body: formData,
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || "AI service is temporarily unavailable.");
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error("No response stream");

      const decoder = new TextDecoder();
      let buffer = "";
      let fullContent = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() || "";

        for (const part of parts) {
          const trimmed = part.trim();
          if (!trimmed.startsWith("data: ")) continue;
          const payload = trimmed.slice(6);
          if (payload === "[DONE]") break;

          try {
            const data = JSON.parse(payload);
            const chunk = data.text || "";
            const errorChunk = data.error ? `\n${data.error}` : "";
            const addition = chunk || errorChunk;
            if (addition) {
              fullContent += addition;
              setActiveMessages((prev) =>
                prev.map((m) =>
                  m.id === asstId
                    ? { ...m, content: m.content + addition, type: "text" }
                    : m
                )
              );
            }
          } catch {
            continue;
          }
        }
      }

      // Never leave a blank assistant bubble if the provider ends a stream without text.
      await userSavePromise;
      if (!fullContent.trim()) {
        const emptyResponseMessage =
          "NISAKSHI did not receive a text response from the model. Please send your message again.";
        setActiveMessages((prev) =>
          prev.map((m) =>
            m.id === asstId
              ? { ...m, content: emptyResponseMessage, type: "text" }
              : m
          )
        );
        await saveMessage(finalConvId, "assistant", emptyResponseMessage, model, { type: "text" });
      } else {
        await saveMessage(finalConvId, "assistant", fullContent, model, { type: "text" });
      }
    } catch (err: any) {
      console.error(err);
      const errMsg = err.message || "AI service is temporarily unavailable. Please try again.";
      setActiveMessages((prev) =>
        prev.map((m) => (m.id === asstId ? { ...m, content: errMsg, type: "text" } : m))
      );
    } finally {
      sendInProgressRef.current = false;
      setLoading(false);
      loadConversations();
    }
  };

  if (status === "loading" || !ready) {
    return (
      <div className="flex h-screen items-center justify-center bg-slate-950">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />
          <p className="text-sm text-slate-400">Loading NISAKSHI AI...</p>
        </div>
      </div>
    );
  }

  const activeConversation = conversations.find((c) => c.id === activeId) || null;
  const activeMode: ChatMode = activeId ? conversationModes[activeId] ?? "general" : "general";

  return (
    <div className="ns-chat-shell flex h-screen overflow-hidden text-white">
      <Sidebar
        conversations={conversations}
        activeId={activeId}
        onNewChat={handleNewChat}
        onSelectChat={handleSelectChat}
        onDeleteChat={handleDeleteChat}
        onRenameChat={handleRenameChat}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />
      <ChatArea
        conversation={activeConversation}
        messages={activeMessages}
        loading={loading}
        selectedModel={selectedModel}
        mode={activeMode}
        onSendMessage={sendMessage}
        onUpdateMode={handleUpdateMode}
        onUpdateModel={handleUpdateModel}
        onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
        storageWarning={storageUnavailable}
      />
    </div>
  );
}
