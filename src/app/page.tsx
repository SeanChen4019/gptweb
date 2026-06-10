"use client";

import {
  Bot,
  Check,
  Copy,
  Download,
  FileText,
  Folder,
  ImageIcon,
  History,
  Menu,
  MessageSquare,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Pencil,
  Plus,
  RefreshCcw,
  Save,
  Search,
  Send,
  Settings,
  Square,
  Sun,
  Trash2,
  User,
  X,
} from "lucide-react";
import katex from "katex";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import remarkMath from "remark-math";
import remarkGfm from "remark-gfm";

type Message = {
  id: string;
  conversationId: string;
  role: "user" | "assistant" | string;
  content: string;
  attachments?: Attachment[] | string | null;
  status: string;
  model?: string | null;
  createdAt: string;
};

type Attachment = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  kind: "image" | "text" | "code" | "zip" | "file";
  url: string;
  extractedText?: string;
  linkOnly?: boolean;
  createdAt: string;
};

type RecentFile = Attachment & {
  source: "uploaded" | "generated" | "message";
};

type ModelCheck = {
  id: string;
  ok: boolean;
  message: string;
  latencyMs: number;
};

type Conversation = {
  id: string;
  projectId?: string | null;
  title: string;
  pinned: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  messages?: Message[];
  _count?: { messages: number };
};

type Project = {
  id: string;
  name: string;
  context: string;
  contextCache: string;
  contextCacheUpdatedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  _count?: { conversations: number };
};

type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh";
type ImageQuality = "low" | "medium" | "high" | "auto";
type ComposerMode = "chat" | "image" | "search";

type AppSettings = {
  model: string;
  reasoningEffort: ReasoningEffort;
  imageModel: string;
  imageSize: string;
  imageQuality: ImageQuality;
  systemPrompt: string;
  theme: "light" | "dark";
  apiBaseUrl: string;
  apiKeyConfigured: boolean;
};

type SaveFilePickerWindow = Window & {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{
      description: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
};

const FALLBACK_MODELS = [
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.1",
  "gpt-5",
  "claude-sonnet-4-5-20250929",
  "claude-haiku-4-5-20251001",
  "gemini-3-flash",
];

const REASONING_EFFORTS: Array<{ value: ReasoningEffort; label: string }> = [
  { value: "none", label: "关闭" },
  { value: "minimal", label: "极低" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "xhigh", label: "极高" },
];

const IMAGE_SIZES = ["1024x1024", "1536x1024", "1024x1536", "1536x864"];
const IMAGE_QUALITIES: Array<{ value: ImageQuality; label: string }> = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "auto", label: "自动" },
];

function supportsReasoningEffort(model: string) {
  const normalized = model.toLowerCase();
  return (
    normalized.startsWith("gpt-5") ||
    normalized.startsWith("o1") ||
    normalized.startsWith("o3") ||
    normalized.startsWith("o4")
  );
}

function uid(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function parseMessageAttachments(value: Message["attachments"]): Attachment[] {
  if (!value) {
    return [];
  }
  if (Array.isArray(value)) {
    return value;
  }
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function formatFileSize(size: number) {
  if (!size) {
    return "";
  }
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function parseSseChunk(buffer: string) {
  const events: Array<{ event: string; data: unknown }> = [];
  const parts = buffer.split("\n\n");
  const rest = parts.pop() || "";

  for (const part of parts) {
    let event = "message";
    const dataLines: string[] = [];

    for (const line of part.split("\n")) {
      if (line.startsWith("event:")) {
        event = line.slice(6).trim();
      }
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length) {
      try {
        events.push({ event, data: JSON.parse(dataLines.join("\n")) });
      } catch {
        events.push({ event, data: dataLines.join("\n") });
      }
    }
  }

  return { events, rest };
}

type JsonObject = Record<string, unknown>;

function parseJsonText(text: string): JsonObject | null {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as JsonObject) : null;
  } catch {
    return null;
  }
}

function getJsonString(object: JsonObject | null, key: string) {
  const value = object?.[key];
  return typeof value === "string" ? value : "";
}

function getJsonObject(object: JsonObject, key: string): JsonObject | null {
  const value = object[key];
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function summarizeNonJsonResponse(text: string) {
  const stripped = text
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return (stripped || text).slice(0, 500);
}

function normalizeMathDelimiters(content: string) {
  return content
    .replace(/\\\[/g, "$$")
    .replace(/\\\]/g, "$$")
    .replace(/\\\(/g, "$")
    .replace(/\\\)/g, "$");
}

function stripMathDelimiters(code: string) {
  const trimmed = code.trim();
  if (trimmed.startsWith("$$") && trimmed.endsWith("$$")) {
    return trimmed.slice(2, -2).trim();
  }
  if (trimmed.startsWith("\\[") && trimmed.endsWith("\\]")) {
    return trimmed.slice(2, -2).trim();
  }
  if (trimmed.startsWith("\\(") && trimmed.endsWith("\\)")) {
    return trimmed.slice(2, -2).trim();
  }
  return trimmed;
}

function CodeBlock({ className, children, ...props }: React.ComponentProps<"code">) {
  const [copied, setCopied] = useState(false);
  const code = String(children).replace(/\n$/, "");
  const language = /language-(\w+)/.exec(className || "")?.[1];

  if (language && ["latex", "math", "tex"].includes(language.toLowerCase())) {
    const html = katex.renderToString(stripMathDelimiters(code), {
      displayMode: true,
      throwOnError: false,
    });

    return (
      <div
        className="math-block"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  if (!className) {
    return <code {...props}>{children}</code>;
  }

  return (
    <div className="code-wrap">
      <div className="code-head">
        <span>{language || "code"}</span>
        <button
          className="icon-button small"
          onClick={async () => {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          }}
          title="复制代码"
          type="button"
        >
          {copied ? <Check size={15} /> : <Copy size={15} />}
        </button>
      </div>
      <code className={className} {...props}>
        {children}
      </code>
    </div>
  );
}

function MarkdownMessage({
  content,
  onImageClick,
}: {
  content: string;
  onImageClick: (image: { src: string; alt: string }) => void;
}) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex, rehypeHighlight]}
      components={{
        code: CodeBlock,
        img: ({ src, alt }) => {
          const imageSrc = typeof src === "string" ? src : "";
          const imageAlt = typeof alt === "string" ? alt : "生成图片";
          return (
            <button
              className="image-open"
              onClick={() => onImageClick({ src: imageSrc, alt: imageAlt })}
              title="打开图片"
              type="button"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img alt={imageAlt} src={imageSrc} />
            </button>
          );
        },
      }}
    >
      {normalizeMathDelimiters(content)}
    </ReactMarkdown>
  );
}

function AttachmentList({
  attachments,
  onImageClick,
  removable,
  onRemove,
}: {
  attachments: Attachment[];
  onImageClick: (image: { src: string; alt: string }) => void;
  removable?: boolean;
  onRemove?: (id: string) => void;
}) {
  if (!attachments.length) {
    return null;
  }

  return (
    <div className="attachment-list">
      {attachments.map((attachment) =>
        attachment.kind === "image" ? (
          <div className="attachment-image" key={attachment.id}>
            <button
              className="image-open"
              onClick={() => onImageClick({ src: attachment.url, alt: attachment.name })}
              title="打开图片"
              type="button"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img alt={attachment.name} src={attachment.url} />
            </button>
            <div className="attachment-name">
              <span>{attachment.name}</span>
              {removable ? (
                <button
                  className="icon-button small"
                  onClick={() => onRemove?.(attachment.id)}
                  title="移除附件"
                  type="button"
                >
                  <X size={14} />
                </button>
              ) : (
                <a className="icon-button small" download href={attachment.url} title="下载">
                  <Download size={14} />
                </a>
              )}
            </div>
          </div>
        ) : (
          <div className="attachment-file" key={attachment.id}>
            <FileText size={17} />
            <div>
              <a href={attachment.url} download={attachment.name}>
                {attachment.name}
              </a>
              <span>
                {attachment.kind}
                {formatFileSize(attachment.size) ? ` · ${formatFileSize(attachment.size)}` : ""}
              </span>
            </div>
            {removable && (
              <button
                className="icon-button small"
                onClick={() => onRemove?.(attachment.id)}
                title="移除附件"
                type="button"
              >
                <X size={14} />
              </button>
            )}
          </div>
        ),
      )}
    </div>
  );
}

function RecentFilesPanel({
  files,
  loading,
  onPick,
  onImageClick,
}: {
  files: RecentFile[];
  loading: boolean;
  onPick: (file: RecentFile) => void;
  onImageClick: (image: { src: string; alt: string }) => void;
}) {
  return (
    <div className="recent-files-panel">
      <div className="recent-files-head">
        <strong>近期文件</strong>
        <span>选择后只引用本地链接</span>
      </div>
      {loading ? (
        <div className="recent-files-empty">正在加载...</div>
      ) : files.length === 0 ? (
        <div className="recent-files-empty">暂无近期文件</div>
      ) : (
        <div className="recent-files-grid">
          {files.map((file) => (
            <button
              className="recent-file-item"
              key={file.url}
              onClick={() => onPick(file)}
              type="button"
            >
              {file.kind === "image" ? (
                <span
                  className="recent-file-thumb"
                  onClick={(event) => {
                    event.stopPropagation();
                    onImageClick({ src: file.url, alt: file.name });
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img alt={file.name} src={file.url} />
                </span>
              ) : (
                <span className="recent-file-icon">
                  <FileText size={17} />
                </span>
              )}
              <span className="recent-file-info">
                <span>{file.name}</span>
                <small>
                  {file.source === "generated" ? "生成图片" : "上传文件"}
                  {formatFileSize(file.size) ? ` · ${formatFileSize(file.size)}` : ""}
                </small>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ThinkingText() {
  return (
    <span className="thinking-text" aria-label="正在思考">
      <span>正</span>
      <span>在</span>
      <span>思</span>
      <span>考</span>
      <span className="thinking-dot">.</span>
      <span className="thinking-dot">.</span>
      <span className="thinking-dot">.</span>
    </span>
  );
}

export default function Home() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    if (typeof window === "undefined") {
      return 292;
    }
    const saved = window.localStorage.getItem("local-gpt-sidebar-width");
    const width = saved ? Number(saved) : 292;
    return Number.isFinite(width) ? Math.min(420, Math.max(220, width)) : 292;
  });
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [models, setModels] = useState(FALLBACK_MODELS);
  const [imageModels, setImageModels] = useState(["gpt-image-2"]);
  const [checkingModels, setCheckingModels] = useState(false);
  const [modelChecks, setModelChecks] = useState<ModelCheck[]>([]);
  const [modelCheckStatus, setModelCheckStatus] = useState("");
  const [composerMode, setComposerMode] = useState<ComposerMode>("chat");
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([]);
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>([]);
  const [recentFilesOpen, setRecentFilesOpen] = useState(false);
  const [loadingRecentFiles, setLoadingRecentFiles] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [apiConfigStatus, setApiConfigStatus] = useState("");
  const [previewImage, setPreviewImage] = useState<{
    src: string;
    alt: string;
  } | null>(null);
  const [settings, setSettings] = useState<AppSettings>({
    model: "gpt-5.5",
    reasoningEffort: "medium",
    imageModel: "gpt-image-2",
    imageSize: "1024x1024",
    imageQuality: "low",
    systemPrompt: "You are a helpful assistant. Answer clearly and practically.",
    theme: "dark",
    apiBaseUrl: "https://api.openai.com/v1",
    apiKeyConfigured: false,
  });
  const [error, setError] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const shouldStickToBottomRef = useRef(true);
  const sidebarResizeStartRef = useRef({ width: 292, x: 0 });

  const activeConversation = useMemo(
    () => conversations.find((item) => item.id === activeId),
    [activeId, conversations],
  );

  const activeProject = useMemo(
    () => projects.find((project) => project.id === activeProjectId) || null,
    [activeProjectId, projects],
  );

  const filteredConversations = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) {
      return conversations;
    }
    return conversations.filter((item) => item.title.toLowerCase().includes(term));
  }, [conversations, search]);

  const refreshConversations = useCallback(async (projectId = activeProjectId) => {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    const response = await fetch(`/api/conversations${query}`);
    const data = await response.json();
    setConversations(data.conversations || []);
  }, [activeProjectId]);

  const refreshProjects = useCallback(async () => {
    const response = await fetch("/api/projects");
    const data = await response.json();
    setProjects(data.projects || []);
  }, []);

  const loadConversation = useCallback(async (id: string) => {
    setActiveId(id);
    shouldStickToBottomRef.current = true;
    const response = await fetch(`/api/conversations/${id}`);
    const data = await response.json();
    setMessages(data.conversation?.messages || []);
  }, []);

  useEffect(() => {
    async function boot() {
      setLoading(true);
      const [conversationResponse, settingsResponse, projectsResponse] = await Promise.all([
        fetch("/api/conversations"),
        fetch("/api/settings"),
        fetch("/api/projects"),
      ]);
      fetch("/api/models")
        .then((response) => response.json())
        .then((data) => {
          if (Array.isArray(data.models) && data.models.length > 0) {
            setModels(data.models);
          }
          if (Array.isArray(data.imageModels) && data.imageModels.length > 0) {
            setImageModels(data.imageModels);
          }
        })
        .catch(() => undefined);

      const conversationData = await conversationResponse.json();
      const settingsData = await settingsResponse.json();
      const projectsData = await projectsResponse.json();
      const list = conversationData.conversations || [];
      setConversations(list);
      setProjects(projectsData.projects || []);
      setSettings(settingsData.settings);
      document.documentElement.dataset.theme = settingsData.settings.theme;

      if (list[0]) {
        await loadConversation(list[0].id);
      }
      setLoading(false);
    }

    boot().catch((err) => {
      setError(err instanceof Error ? err.message : "初始化失败");
      setLoading(false);
    });
  }, [loadConversation]);

  useEffect(() => {
    if (!resizingSidebar) {
      return;
    }

    function handleMove(event: MouseEvent) {
      const nextWidth =
        sidebarResizeStartRef.current.width + event.clientX - sidebarResizeStartRef.current.x;
      const clamped = Math.min(420, Math.max(220, nextWidth));
      setSidebarWidth(clamped);
      window.localStorage.setItem("local-gpt-sidebar-width", String(Math.round(clamped)));
    }

    function handleUp() {
      setResizingSidebar(false);
    }

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    return () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
    };
  }, [resizingSidebar]);

  useEffect(() => {
    if (shouldStickToBottomRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages, sending]);

  function handleMessagesScroll() {
    const element = messagesRef.current;
    if (!element) {
      return;
    }

    const distanceToBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    shouldStickToBottomRef.current = distanceToBottom < 80;
  }

  function startSidebarResize(event: React.MouseEvent<HTMLDivElement>) {
    event.preventDefault();
    sidebarResizeStartRef.current = { width: sidebarWidth, x: event.clientX };
    setResizingSidebar(true);
  }

  async function selectProject(projectId: string | null) {
    setActiveProjectId(projectId);
    setActiveId(null);
    setMessages([]);
    shouldStickToBottomRef.current = true;
    setPendingAttachments([]);
    await refreshConversations(projectId);
  }

  async function createConversation() {
    const response = await fetch("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: activeProjectId }),
    });
    const data = await response.json();
    const conversation = data.conversation as Conversation;
    setConversations((current) => [conversation, ...current]);
    setActiveId(conversation.id);
    setMessages([]);
    shouldStickToBottomRef.current = true;
    setInput("");
    setPendingAttachments([]);
    setError("");
  }

  async function deleteConversation(id: string) {
    await fetch(`/api/conversations/${id}`, { method: "DELETE" });
    setConversations((current) => current.filter((item) => item.id !== id));
    if (id === activeId) {
      setActiveId(null);
      setMessages([]);
      shouldStickToBottomRef.current = true;
    }
  }

  async function renameConversation(id: string) {
    const current = conversations.find((item) => item.id === id);
    const title = window.prompt("重命名对话", current?.title || "新对话");
    if (!title) {
      return;
    }

    const response = await fetch(`/api/conversations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    const data = await response.json();
    setConversations((items) =>
      items.map((item) => (item.id === id ? data.conversation : item)),
    );
  }

  async function createProject() {
    const name = window.prompt("项目名称", "新项目");
    if (!name) {
      return;
    }

    const response = await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const data = await response.json();
    const project = data.project as Project;
    setProjects((current) => [project, ...current]);
    setActiveProjectId(project.id);
    setActiveId(null);
    setMessages([]);
    shouldStickToBottomRef.current = true;
  }

  async function renameProject() {
    if (!activeProject) {
      return;
    }
    const name = window.prompt("项目名称", activeProject.name);
    if (!name) {
      return;
    }

    const response = await fetch(`/api/projects/${activeProject.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const data = await response.json();
    setProjects((current) =>
      current.map((project) =>
        project.id === activeProject.id ? data.project : project,
      ),
    );
  }

  async function deleteProject() {
    if (!activeProject) {
      return;
    }
    if (!window.confirm(`确定要删除项目「${activeProject.name}」吗？\n\n项目内的对话不会被删除，但会解除关联。`)) {
      return;
    }

    const response = await fetch(`/api/projects/${activeProject.id}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      setError((data as { error?: string }).error || "删除项目失败，请重试。");
      return;
    }

    setProjects((current) =>
      current.filter((project) => project.id !== activeProject.id),
    );
    setActiveProjectId(null);
    setActiveId(null);
    setMessages([]);
    setPendingAttachments([]);
    shouldStickToBottomRef.current = true;
    await refreshConversations(null);
  }

  async function saveProjectContext(context: string) {
    if (!activeProjectId) {
      return;
    }
    const response = await fetch(`/api/projects/${activeProjectId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context }),
    });
    const data = await response.json();
    setProjects((current) =>
      current.map((project) =>
        project.id === activeProjectId ? data.project : project,
      ),
    );
  }

  async function clearProjectCache() {
    if (!activeProjectId) {
      return;
    }
    const response = await fetch(`/api/projects/${activeProjectId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contextCache: "" }),
    });
    const data = await response.json();
    setProjects((current) =>
      current.map((project) =>
        project.id === activeProjectId ? data.project : project,
      ),
    );
  }

  async function loadModels() {
    const response = await fetch("/api/models");
    const data = await response.json();
    if (Array.isArray(data.models) && data.models.length > 0) {
      setModels(data.models);
    }
    if (Array.isArray(data.imageModels) && data.imageModels.length > 0) {
      setImageModels(data.imageModels);
    }
  }

  async function refreshAndTestModels() {
    if (checkingModels) {
      return;
    }

    setCheckingModels(true);
    setModelCheckStatus("正在检测模型...");
    setError("");

    try {
      const response = await fetch("/api/models", { method: "POST" });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "模型检测失败");
      }

      const nextModels = Array.isArray(data.models) && data.models.length > 0
        ? data.models
        : FALLBACK_MODELS;
      const checks = Array.isArray(data.modelChecks)
        ? (data.modelChecks as ModelCheck[])
        : [];
      setModels(nextModels);
      setModelChecks(checks);
      if (Array.isArray(data.imageModels) && data.imageModels.length > 0) {
        setImageModels(data.imageModels);
      }

      if (!nextModels.includes(settings.model) && nextModels[0]) {
        await saveSettings({ ...settings, model: nextModels[0] });
      }

      const failed = checks.filter((item) => !item.ok);
      setModelCheckStatus(
        failed.length
          ? `可用 ${nextModels.length} 个，失败 ${failed.length} 个`
          : `全部 ${nextModels.length} 个模型可用`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "模型检测失败";
      setError(message);
      setModelCheckStatus(message);
    } finally {
      setCheckingModels(false);
    }
  }

  async function saveSettings(next: AppSettings, extra?: { apiKey?: string }) {
    setSettings(next);
    document.documentElement.dataset.theme = next.theme;
    const response = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...next, ...extra }),
    });
    const data = await response.json();
    setSettings(data.settings);
    return data.settings as AppSettings;
  }

  async function saveApiConfig() {
    setApiConfigStatus("正在保存...");
    try {
      await saveSettings(
        settings,
        apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : undefined,
      );
      setApiKeyDraft("");
      await loadModels().catch(() => undefined);
      setApiConfigStatus("已保存");
      window.setTimeout(() => setApiConfigStatus(""), 1800);
    } catch (err) {
      setApiConfigStatus(err instanceof Error ? err.message : "保存失败");
    }
  }

  function stopGeneration() {
    abortRef.current?.abort();
    abortRef.current = null;
    setSending(false);
  }

  async function savePreviewImage() {
    if (!previewImage) {
      return;
    }

    const response = await fetch(previewImage.src);
    const blob = await response.blob();
    const filename =
      previewImage.src.split("/").pop() || `${previewImage.alt || "image"}.png`;
    const picker = (window as SaveFilePickerWindow).showSaveFilePicker;

    if (picker) {
      const handle = await picker({
        suggestedName: filename,
        types: [
          {
            description: "Image",
            accept: { [blob.type || "image/png"]: [".png", ".jpg", ".jpeg", ".webp"] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return;
    }

    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function submitComposer() {
    if (composerMode === "image") {
      await generateImage();
      return;
    }
    if (composerMode === "search") {
      await searchWebFromComposer();
      return;
    }

    await sendMessage();
  }

  async function uploadFiles(files: FileList | null) {
    if (!files?.length || uploadingFiles) {
      return;
    }

    setUploadingFiles(true);
    setError("");
    const formData = new FormData();
    Array.from(files).forEach((file) => formData.append("files", file));

    try {
      const response = await fetch("/api/files/upload", {
        method: "POST",
        body: formData,
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "文件上传失败");
      }
      setPendingAttachments((current) => [...current, ...(data.attachments as Attachment[])]);
      if (recentFilesOpen) {
        loadRecentFiles().catch(() => undefined);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "文件上传失败");
    } finally {
      setUploadingFiles(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function loadRecentFiles() {
    setLoadingRecentFiles(true);
    try {
      const response = await fetch("/api/files/recent");
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "近期文件加载失败");
      }
      setRecentFiles(data.files || []);
    } finally {
      setLoadingRecentFiles(false);
    }
  }

  async function toggleRecentFiles() {
    const nextOpen = !recentFilesOpen;
    setRecentFilesOpen(nextOpen);
    if (nextOpen && recentFiles.length === 0) {
      await loadRecentFiles().catch((err) =>
        setError(err instanceof Error ? err.message : "近期文件加载失败"),
      );
    }
  }

  function attachRecentFile(file: RecentFile) {
    const attachment: Attachment = {
      id: `recent-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      name: file.name,
      size: file.size,
      mimeType: file.mimeType,
      kind: file.kind,
      url: file.url,
      linkOnly: true,
      createdAt: new Date().toISOString(),
    };

    setPendingAttachments((current) => {
      if (current.some((item) => item.url === attachment.url)) {
        return current;
      }
      return [...current, attachment];
    });
    setRecentFilesOpen(false);
  }

  async function sendMessage(contentOverride?: string, attachmentOverride?: Attachment[]) {
    const text = (contentOverride || input).trim();
    const attachmentsForSend = attachmentOverride ?? pendingAttachments;
    if ((!text && attachmentsForSend.length === 0) || sending) {
      return;
    }

    setInput("");
    setPendingAttachments([]);
    setError("");
    setSending(true);
    shouldStickToBottomRef.current = true;

    const userTempId = uid("user");
    const assistantTempId = uid("assistant");
    const conversationIdAtSend = activeId;
    setMessages((current) => [
      ...current,
      {
        id: userTempId,
        conversationId: conversationIdAtSend || "pending",
        role: "user",
        content: text || "请查看我上传的文件。",
        attachments: attachmentsForSend,
        status: "completed",
        createdAt: new Date().toISOString(),
      },
      {
        id: assistantTempId,
        conversationId: conversationIdAtSend || "pending",
        role: "assistant",
        content: "",
        status: "streaming",
        model: settings.model,
        createdAt: new Date().toISOString(),
      },
    ]);

    const abortController = new AbortController();
    abortRef.current = abortController;

    try {
      const response = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: conversationIdAtSend,
          projectId: activeProjectId,
          content: text,
          attachments: attachmentsForSend,
          model: settings.model,
          reasoningEffort: settings.reasoningEffort,
          systemPrompt: settings.systemPrompt,
        }),
        signal: abortController.signal,
      });

      if (!response.ok || !response.body) {
        throw new Error(await response.text());
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const parsed = parseSseChunk(buffer);
        buffer = parsed.rest;

        for (const item of parsed.events) {
          const data = item.data as Record<string, unknown>;

          if (item.event === "conversation") {
            const conversation = data.conversation as Conversation;
            setActiveId(conversation.id);
            setConversations((current) => {
              const exists = current.some((entry) => entry.id === conversation.id);
              return exists
                ? current.map((entry) =>
                    entry.id === conversation.id ? { ...entry, ...conversation } : entry,
                  )
                : [conversation, ...current];
            });
          }

          if (item.event === "user") {
            setMessages((current) =>
              current.map((message) =>
                message.id === userTempId ? (data.message as Message) : message,
              ),
            );
          }

          if (item.event === "delta") {
            const delta = typeof data.delta === "string" ? data.delta : "";
            setMessages((current) =>
              current.map((message) =>
                message.id === assistantTempId
                  ? { ...message, content: message.content + delta }
                  : message,
              ),
            );
          }

          if (item.event === "done") {
            setMessages((current) =>
              current.map((message) =>
                message.id === assistantTempId ? (data.message as Message) : message,
              ),
            );
            await refreshConversations();
            await refreshProjects();
          }

          if (item.event === "error") {
            throw new Error(
              typeof data.message === "string" ? data.message : "生成失败",
            );
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        const message = err instanceof Error ? err.message : "生成失败";
        setError(message);
        setMessages((current) =>
          current.map((item) =>
            item.id === assistantTempId
              ? { ...item, content: `错误：${message}`, status: "failed" }
              : item,
          ),
        );
      }
    } finally {
      abortRef.current = null;
      setSending(false);
      refreshConversations().catch(() => undefined);
    }
  }

  async function generateImage(attachmentOverride?: Attachment[]) {
    const prompt = input.trim();
    const attachmentsForSend = attachmentOverride ?? pendingAttachments;
    if ((!prompt && attachmentsForSend.length === 0) || sending) {
      return;
    }

    setInput("");
    setPendingAttachments([]);
    setError("");
    setSending(true);
    shouldStickToBottomRef.current = true;

    const userTempId = uid("image-user");
    const assistantTempId = uid("image-assistant");
    setMessages((current) => [
      ...current,
      {
        id: userTempId,
        conversationId: activeId || "pending",
        role: "user",
        content: prompt || "根据上传的参考材料生成图片",
        attachments: attachmentsForSend,
        status: "completed",
        createdAt: new Date().toISOString(),
      },
      {
        id: assistantTempId,
        conversationId: activeId || "pending",
        role: "assistant",
        content: "",
        status: "streaming",
        model: settings.imageModel,
        createdAt: new Date().toISOString(),
      },
    ]);

    const abortController = new AbortController();
    abortRef.current = abortController;

    try {
      const response = await fetch("/api/images/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: activeId,
          projectId: activeProjectId,
          prompt,
          attachments: attachmentsForSend,
          model: settings.imageModel,
          size: settings.imageSize,
          quality: settings.imageQuality,
        }),
        signal: abortController.signal,
      });
      const responseText = await response.text();
      const data = parseJsonText(responseText);

      if (!response.ok) {
        throw new Error(
          getJsonString(data, "error") ||
            `图片生成接口返回异常：${summarizeNonJsonResponse(responseText)}`,
        );
      }

      if (!data) {
        throw new Error(
          `图片生成接口返回了非 JSON 内容：${summarizeNonJsonResponse(responseText)}`,
        );
      }

      const conversation = getJsonObject(data, "conversation") as Conversation | null;
      const userMessage = getJsonObject(data, "userMessage") as Message | null;
      const assistantMessage = getJsonObject(data, "assistantMessage") as Message | null;

      if (conversation?.id) {
        setActiveId(conversation.id);
      }

      setMessages((current) =>
        current.map((message) => {
          if (message.id === userTempId) {
            return userMessage || message;
          }
          if (message.id === assistantTempId) {
            return assistantMessage || message;
          }
          return message;
        }),
      );
      await refreshConversations();
      await refreshProjects();
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        return;
      }
      const message = err instanceof Error ? err.message : "图片生成失败";
      setError(message);
      setMessages((current) =>
        current.map((item) =>
          item.id === assistantTempId
            ? { ...item, content: `错误：${message}`, status: "failed" }
            : item,
        ),
      );
    } finally {
      abortRef.current = null;
      setSending(false);
    }
  }

  async function searchWebFromComposer() {
    const query = input.trim();
    if (!query || sending) {
      return;
    }

    setInput("");
    setError("");
    setSending(true);
    shouldStickToBottomRef.current = true;

    const userTempId = uid("search-user");
    const assistantTempId = uid("search-assistant");
    setMessages((current) => [
      ...current,
      {
        id: userTempId,
        conversationId: activeId || "pending",
        role: "user",
        content: `网站搜索：${query}`,
        status: "completed",
        createdAt: new Date().toISOString(),
      },
      {
        id: assistantTempId,
        conversationId: activeId || "pending",
        role: "assistant",
        content: "",
        status: "streaming",
        model: "web-search",
        createdAt: new Date().toISOString(),
      },
    ]);

    try {
      const response = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: activeId,
          projectId: activeProjectId,
          query,
          model: settings.model,
          reasoningEffort: settings.reasoningEffort,
          systemPrompt: settings.systemPrompt,
        }),
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "搜索失败");
      }

      if (data.conversation?.id) {
        setActiveId(data.conversation.id);
      }

      setMessages((current) =>
        current.map((message) => {
          if (message.id === userTempId) {
            return data.userMessage as Message;
          }
          if (message.id === assistantTempId) {
            return data.assistantMessage as Message;
          }
          return message;
        }),
      );
      await refreshConversations();
    } catch (err) {
      const message = err instanceof Error ? err.message : "搜索失败";
      setError(message);
      setMessages((current) =>
        current.map((item) =>
          item.id === assistantTempId
            ? { ...item, content: `错误：${message}`, status: "failed" }
            : item,
        ),
      );
    } finally {
      setSending(false);
    }
  }

  const lastUserMessage = [...messages].reverse().find((message) => message.role === "user");

  return (
    <main className="shell">
      <aside
        className={`sidebar ${sidebarOpen ? "open" : "closed"} ${resizingSidebar ? "resizing" : ""}`}
        style={sidebarOpen ? { width: sidebarWidth } : undefined}
      >
        <div className="sidebar-top">
          <button className="new-chat" onClick={createConversation} type="button">
            <Plus size={18} />
            <span>新对话</span>
          </button>
          <button
            className="icon-button"
            onClick={() => setSidebarOpen(false)}
            title="收起侧边栏"
            type="button"
          >
            <PanelLeftClose size={18} />
          </button>
        </div>

        <div className="project-box">
          <div className="project-box-title">
            <span>
              <Folder size={16} />
              项目
            </span>
            <button
              className="icon-button small"
              onClick={createProject}
              title="新建项目"
              type="button"
            >
              <Plus size={15} />
            </button>
          </div>
          <select
            aria-label="选择项目"
            onChange={(event) => selectProject(event.target.value || null)}
            value={activeProjectId || ""}
          >
            <option value="">全部对话</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          {activeProject && (
            <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
              <button className="project-edit" onClick={renameProject} type="button" style={{ flex: 1 }}>
                <Pencil size={14} />
                {activeProject.name}
              </button>
              <button
                className="icon-button small"
                onClick={deleteProject}
                title="删除项目"
                type="button"
                style={{ color: "var(--danger)" }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          )}
        </div>

        <label className="search-box">
          <Search size={17} />
          <input
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索对话"
            value={search}
          />
        </label>

        <div className="conversation-list">
          {filteredConversations.map((conversation) => (
            <button
              className={`conversation-item ${conversation.id === activeId ? "active" : ""}`}
              key={conversation.id}
              onClick={() => loadConversation(conversation.id)}
              type="button"
            >
              <MessageSquare size={17} />
              <span>{conversation.title}</span>
              <span className="item-actions">
                <Pencil
                  onClick={(event) => {
                    event.stopPropagation();
                    renameConversation(conversation.id);
                  }}
                  size={15}
                />
                <Trash2
                  onClick={(event) => {
                    event.stopPropagation();
                    deleteConversation(conversation.id);
                  }}
                  size={15}
                />
              </span>
            </button>
          ))}
        </div>

        <div className="sidebar-bottom">
          <button className="ghost-button" onClick={() => setSettingsOpen(true)} type="button">
            <Settings size={17} />
            设置
          </button>
        </div>
        <div
          aria-hidden="true"
          className="sidebar-resizer"
          onMouseDown={startSidebarResize}
        />
      </aside>

      <section className="chat">
        <header className="topbar">
          <div className="topbar-left">
            {!sidebarOpen && (
              <button
                className="icon-button"
                onClick={() => setSidebarOpen(true)}
                title="展开侧边栏"
                type="button"
              >
                <PanelLeftOpen size={18} />
              </button>
            )}
            <button
              className="icon-button mobile-only"
              onClick={() => setSidebarOpen((value) => !value)}
              title="菜单"
              type="button"
            >
              <Menu size={18} />
            </button>
            <div>
              <h1>{activeConversation?.title || "新对话"}</h1>
              <p>
                {settings.model}
                {activeProject ? ` · ${activeProject.name}` : ""}
              </p>
            </div>
          </div>

          <div className="topbar-actions">
            <select
              onChange={(event) => saveSettings({ ...settings, model: event.target.value })}
              value={settings.model}
            >
              {models.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
            {supportsReasoningEffort(settings.model) && (
              <select
                aria-label="思考等级"
                onChange={(event) =>
                  saveSettings({
                    ...settings,
                    reasoningEffort: event.target.value as ReasoningEffort,
                  })
                }
                value={settings.reasoningEffort}
              >
                {REASONING_EFFORTS.map((effort) => (
                  <option key={effort.value} value={effort.value}>
                    思考：{effort.label}
                  </option>
                ))}
              </select>
            )}
            <button
              className="icon-button"
              onClick={() =>
                saveSettings({
                  ...settings,
                  theme: settings.theme === "dark" ? "light" : "dark",
                })
              }
              title="切换主题"
              type="button"
            >
              {settings.theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <button
              className="mode-chip"
              disabled={checkingModels}
              onClick={refreshAndTestModels}
              title={
                modelCheckStatus ||
                (modelChecks.length
                  ? `已检测 ${modelChecks.length} 个模型`
                  : "更新并检测当前 API 下的可用模型")
              }
              type="button"
            >
              <RefreshCcw size={17} />
              {checkingModels ? "检测中" : "更新模型"}
            </button>
            {modelCheckStatus && (
              <span className="model-check-status">{modelCheckStatus}</span>
            )}
            <button
              className="icon-button"
              onClick={() => setSettingsOpen(true)}
              title="设置"
              type="button"
            >
              <MoreHorizontal size={18} />
            </button>
          </div>
        </header>

        <div className="messages" onScroll={handleMessagesScroll} ref={messagesRef}>
          {loading ? (
            <div className="empty-state">正在加载本地会话...</div>
          ) : messages.length === 0 ? (
            <div className="empty-state">
              <Bot size={38} />
              <h2>{activeProject ? `${activeProject.name} 中的新对话` : "今天想聊什么？"}</h2>
            </div>
          ) : (
            messages.map((message) => (
              <article className={`message ${message.role}`} key={message.id}>
                <div className="avatar">
                  {message.role === "user" ? <User size={18} /> : <Bot size={18} />}
                </div>
                <div className="message-body">
                  {message.content ? (
                    <MarkdownMessage content={message.content} onImageClick={setPreviewImage} />
                  ) : (
                    <ThinkingText />
                  )}
                  <AttachmentList
                    attachments={parseMessageAttachments(message.attachments)}
                    onImageClick={setPreviewImage}
                  />
                  {message.model && <div className="message-meta">{message.model}</div>}
                </div>
              </article>
            ))
          )}
          <div ref={bottomRef} />
        </div>

        {error && <div className="error-line">{error}</div>}

        <div className="composer-wrap">
          <div className="composer">
            <div className="composer-mode">
              <button
                className={composerMode === "chat" ? "active" : ""}
                onClick={() => setComposerMode("chat")}
                type="button"
              >
                <MessageSquare size={16} />
                聊天
              </button>
              <button
                className={composerMode === "image" ? "active" : ""}
                onClick={() => setComposerMode("image")}
                type="button"
              >
                <ImageIcon size={16} />
                图片
              </button>
              <button
                className={composerMode === "search" ? "active" : ""}
                onClick={() => setComposerMode("search")}
                type="button"
              >
                <Search size={16} />
                搜索
              </button>
              <input
                accept="image/*,.txt,.md,.json,.js,.jsx,.ts,.tsx,.py,.java,.go,.rs,.c,.cpp,.h,.cs,.css,.html,.xml,.yaml,.yml,.sql,.sh,.ps1,.bat,.log,.zip"
                className="hidden-file-input"
                multiple
                onChange={(event) => uploadFiles(event.target.files)}
                ref={fileInputRef}
                type="file"
              />
              <button
                disabled={uploadingFiles || sending || composerMode === "search"}
                onClick={() => fileInputRef.current?.click()}
                type="button"
              >
                <Paperclip size={16} />
                {uploadingFiles ? "上传中" : "上传文件"}
              </button>
              <button
                className={recentFilesOpen ? "active" : ""}
                disabled={sending || composerMode === "search"}
                onClick={toggleRecentFiles}
                type="button"
              >
                <History size={16} />
                近期文件
              </button>
            </div>
            {composerMode === "image" && (
              <div className="image-options">
                <select
                  aria-label="图片模型"
                  onChange={(event) =>
                    saveSettings({ ...settings, imageModel: event.target.value })
                  }
                  value={settings.imageModel}
                >
                  {imageModels.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="图片尺寸"
                  onChange={(event) =>
                    saveSettings({ ...settings, imageSize: event.target.value })
                  }
                  value={settings.imageSize}
                >
                  {IMAGE_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="图片质量"
                  onChange={(event) =>
                    saveSettings({
                      ...settings,
                      imageQuality: event.target.value as ImageQuality,
                    })
                  }
                  value={settings.imageQuality}
                >
                  {IMAGE_QUALITIES.map((quality) => (
                    <option key={quality.value} value={quality.value}>
                      质量：{quality.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {composerMode !== "search" && (
              <div className="composer-attachments">
                <AttachmentList
                  attachments={pendingAttachments}
                  onImageClick={setPreviewImage}
                  onRemove={(id) =>
                    setPendingAttachments((current) =>
                      current.filter((attachment) => attachment.id !== id),
                    )
                  }
                  removable
                />
                {recentFilesOpen && (
                  <RecentFilesPanel
                    files={recentFiles}
                    loading={loadingRecentFiles}
                    onImageClick={setPreviewImage}
                    onPick={attachRecentFile}
                  />
                )}
              </div>
            )}
            <textarea
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  submitComposer();
                }
              }}
              placeholder={
                composerMode === "image"
                  ? "描述你想生成的图片"
                  : composerMode === "search"
                    ? "输入要搜索的内容"
                    : "给 GPT 发送消息"
              }
              rows={1}
              value={input}
            />
            <div className="composer-actions">
              <div className="composer-actions-left">
                {pendingAttachments.length > 0 && composerMode !== "search" && (
                  <span className="attachment-count">
                    已选择 {pendingAttachments.length} 个文件
                  </span>
                )}
              </div>
              <div className="composer-actions-right">
                {lastUserMessage && !sending && composerMode === "chat" && (
                  <button
                    className="ghost-button compact"
                    onClick={() =>
                      sendMessage(
                        lastUserMessage.content,
                        parseMessageAttachments(lastUserMessage.attachments),
                      )
                    }
                    type="button"
                  >
                    <RefreshCcw size={16} />
                    重新生成
                  </button>
                )}
                {sending ? (
                  <button className="send-button" onClick={stopGeneration} type="button">
                    <Square size={17} />
                  </button>
                ) : (
                  <button className="send-button" onClick={submitComposer} type="button">
                  {composerMode === "image" ? (
                    <ImageIcon size={17} />
                  ) : composerMode === "search" ? (
                    <Search size={17} />
                  ) : (
                    <Send size={17} />
                  )}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {settingsOpen && (
        <div className="modal-backdrop" onMouseDown={() => setSettingsOpen(false)}>
          <div className="settings-modal" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <h2>设置</h2>
              <button
                className="icon-button"
                onClick={() => setSettingsOpen(false)}
                type="button"
              >
                <Square size={15} />
              </button>
            </div>

            <section className="settings-section">
              <div className="settings-section-title">
                <strong>系统配置</strong>
                {apiConfigStatus && <span>{apiConfigStatus}</span>}
              </div>
              <label>
                <span>请求地址</span>
                <input
                  onChange={(event) =>
                    setSettings({ ...settings, apiBaseUrl: event.target.value })
                  }
                  placeholder="https://api.openai.com/v1"
                  value={settings.apiBaseUrl}
                />
              </label>
              <label>
                <span>API Key</span>
                <input
                  autoComplete="off"
                  onChange={(event) => setApiKeyDraft(event.target.value)}
                  placeholder={
                    settings.apiKeyConfigured ? "已保存，留空则不修改" : "填写中转 API Key"
                  }
                  type="password"
                  value={apiKeyDraft}
                />
              </label>
              <button className="ghost-button settings-save" onClick={saveApiConfig} type="button">
                保存系统配置
              </button>
            </section>

            {activeProject && (
              <>
                <label>
                  <span>项目固定说明</span>
                  <textarea
                    onBlur={(event) => saveProjectContext(event.target.value)}
                    onChange={(event) =>
                      setProjects((current) =>
                        current.map((project) =>
                          project.id === activeProject.id
                            ? { ...project, context: event.target.value }
                            : project,
                        ),
                      )
                    }
                    placeholder="长期不变的项目规则、目标、偏好。不要粘贴大量历史对话。"
                    rows={4}
                    value={activeProject.context}
                  />
                </label>
                <div className="cache-status">
                  <div>
                    <strong>项目压缩缓存</strong>
                    <span>
                      {activeProject.contextCache?.length || 0} 字符
                      {activeProject.contextCacheUpdatedAt
                        ? ` · ${new Date(activeProject.contextCacheUpdatedAt).toLocaleString()}`
                        : ""}
                    </span>
                  </div>
                  <button className="ghost-button" onClick={clearProjectCache} type="button">
                    清空缓存
                  </button>
                </div>
              </>
            )}

            <label>
              <span>默认模型</span>
              <select
                onChange={(event) => saveSettings({ ...settings, model: event.target.value })}
                value={settings.model}
              >
                {models.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            </label>

            <label>
              <span>思考等级</span>
              <select
                disabled={!supportsReasoningEffort(settings.model)}
                onChange={(event) =>
                  saveSettings({
                    ...settings,
                    reasoningEffort: event.target.value as ReasoningEffort,
                  })
                }
                value={settings.reasoningEffort}
              >
                {REASONING_EFFORTS.map((effort) => (
                  <option key={effort.value} value={effort.value}>
                    {effort.label} ({effort.value})
                  </option>
                ))}
              </select>
            </label>

            <label>
              <span>图片模型</span>
              <select
                onChange={(event) =>
                  saveSettings({ ...settings, imageModel: event.target.value })
                }
                value={settings.imageModel}
              >
                {imageModels.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            </label>

            <label>
              <span>图片尺寸</span>
              <select
                onChange={(event) =>
                  saveSettings({ ...settings, imageSize: event.target.value })
                }
                value={settings.imageSize}
              >
                {IMAGE_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </label>

            <label>
              <span>图片质量</span>
              <select
                onChange={(event) =>
                  saveSettings({
                    ...settings,
                    imageQuality: event.target.value as ImageQuality,
                  })
                }
                value={settings.imageQuality}
              >
                {IMAGE_QUALITIES.map((quality) => (
                  <option key={quality.value} value={quality.value}>
                    {quality.label} ({quality.value})
                  </option>
                ))}
              </select>
            </label>

            <label>
              <span>系统提示词</span>
              <textarea
                onBlur={(event) =>
                  saveSettings({ ...settings, systemPrompt: event.target.value })
                }
                onChange={(event) =>
                  setSettings({ ...settings, systemPrompt: event.target.value })
                }
                rows={5}
                value={settings.systemPrompt}
              />
            </label>

            <label className="toggle-line">
              <span>主题</span>
              <button
                className="ghost-button"
                onClick={() =>
                  saveSettings({
                    ...settings,
                    theme: settings.theme === "dark" ? "light" : "dark",
                  })
                }
                type="button"
              >
                {settings.theme === "dark" ? <Moon size={16} /> : <Sun size={16} />}
                {settings.theme === "dark" ? "深色" : "浅色"}
              </button>
            </label>
          </div>
        </div>
      )}

      {previewImage && (
        <div className="image-preview-backdrop" onMouseDown={() => setPreviewImage(null)}>
          <div className="image-preview" onMouseDown={(event) => event.stopPropagation()}>
            <div className="image-preview-head">
              <span>{previewImage.alt}</span>
              <div>
                <button className="ghost-button" onClick={savePreviewImage} type="button">
                  <Save size={16} />
                  保存到电脑
                </button>
                <a
                  className="ghost-button"
                  href={previewImage.src}
                  rel="noreferrer"
                  target="_blank"
                >
                  新窗口打开
                </a>
                <button
                  className="icon-button"
                  onClick={() => setPreviewImage(null)}
                  title="关闭"
                  type="button"
                >
                  <Square size={15} />
                </button>
              </div>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt={previewImage.alt} src={previewImage.src} />
          </div>
        </div>
      )}
    </main>
  );
}
