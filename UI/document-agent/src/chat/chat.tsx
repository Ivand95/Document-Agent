import ArrowDownward from "@mui/icons-material/ArrowDownward";
import AutoAwesome from "@mui/icons-material/AutoAwesome";
import Check from "@mui/icons-material/Check";
import Description from "@mui/icons-material/Description";
import GraphicEq from "@mui/icons-material/GraphicEq";
import KeyboardArrowDown from "@mui/icons-material/KeyboardArrowDown";
import Logout from "@mui/icons-material/Logout";
import Settings from "@mui/icons-material/Settings";
import Send from "@mui/icons-material/Send";
import { Avatar, Button, CircularProgress, IconButton } from "@mui/material";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import { useNavigate } from "react-router";
import remarkGfm from "remark-gfm";
import { ThemeToggle } from "../components/ThemeToggle";
import { visibleAreas } from "../admin/areas";
import { useMyPermissions } from "../utils/permissions";
import {
  audioAgentWebSocket,
  documentAgentWebSocket,
  wsAuthFrame,
  logoutSession,
} from "../utils/axios";
import type { SavedConversation } from "../utils/api/conversations";
import { ConversationLimit } from "./ConversationLimit";
import { socketClosedNotice, WS_STATUS_LABELS, type WsStatus } from "./socketStatus";
import "./style.css";

type MessageRole = "user" | "assistant";

interface Message {
  id: string;
  role: MessageRole;
  content: audioMessageContent | documentMessageContent;
  timestamp: Date;
}

interface audioMessageContent {
  answer: string;
  conversation_date: string;
  employee_name: string;
  extension: string;
  summary: string;
  tags: string;
}

interface documentMessageContent {
  answer: string;
  department_reference: string;
  document_reference: string;
  section_reference: string;
  tags: string;
}

interface UserInfo {
  access_token: string;
  name: string;
  email: string;
  department: string;
}

type AgentId = "document" | "audio";

/** Agent ids as the API names them in /me/permissions */
const API_AGENT_IDS: Record<AgentId, string> = { document: "documents", audio: "audio" };

interface AgentDef {
  id: AgentId;
  name: string;
  title: string;
  subtitle: string;
  description: string;
  hint: string;
  suggestions: string[];
  icon: React.ReactNode;
  connect: () => WebSocket;
}

const AGENTS: AgentDef[] = [
  {
    id: "document",
    name: "Document Agent",
    title: "Document Agent",
    subtitle: "Asistente inteligente de documentación",
    description: "Consulta y analiza tus documentos",
    hint: "Document Agent puede cometer errores. Verifica la información importante.",
    suggestions: [
      "Plan estratégico de la cooperativa",
      "Funciones del equipo de trabajo",
      "Valores de la cooperativa",
    ],
    icon: <Description sx={{ fontSize: 14 }} />,
    connect: documentAgentWebSocket,
  },
  {
    id: "audio",
    name: "Llamadas",
    title: "Llamadas",
    subtitle: "Procesa y consulta transcripciones de audio",
    description: "Trabaja con grabaciones y transcripciones",
    hint: "Llamadas puede cometer errores. Verifica la información importante.",
    suggestions: [
      "Resumen de la última reunión",
      "¿Qué decisiones se tomaron?",
      "Temas pendientes de seguimiento",
    ],
    icon: <GraphicEq sx={{ fontSize: 14 }} />,
    connect: audioAgentWebSocket,
  },
];

// ---- UserMenu ----

const UserMenu = ({
  userInfo,
  onLogout,
  onOpenAdmin,
  showAdmin,
}: {
  userInfo: UserInfo;
  onLogout: () => void;
  onOpenAdmin: () => void;
  showAdmin: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node))
        setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  return (
    <div className="chat-header-user" ref={ref}>
      <IconButton
        size="small"
        aria-label="Abrir menú de usuario"
        onClick={() => setOpen((v) => !v)}
      >
        <Avatar sx={{ fontSize: 28, color: "var(--chat-text)" }} />
      </IconButton>
      {open && (
        <div className="chat-header-user-info">
          <div className="chat-header-user-info-header">
            <Avatar
              sx={{
                width: 40,
                height: 40,
                fontSize: "1rem",
                fontWeight: 600,
                bgcolor: "var(--chat-accent)",
                color: "var(--chat-text)",
              }}
            >
              {userInfo.name?.charAt(0).toUpperCase()}
            </Avatar>
            <div className="chat-header-user-info-content">
              <p className="chat-header-user-info-name">{userInfo.name}</p>
              <p className="chat-header-user-info-email">{userInfo.email}</p>
              <p className="chat-header-user-info-department">
                {userInfo.department}
              </p>
            </div>
          </div>
          <div className="chat-header-user-info-footer">
            {showAdmin && (
              <Button
                onClick={onOpenAdmin}
                size="small"
                aria-label="Abrir administración"
                variant="text"
                fullWidth
                sx={{
                  justifyContent: "flex-start",
                  gap: 1,
                  color: "var(--chat-text-muted)",
                  "&:hover": { bgcolor: "var(--chat-hover)", color: "var(--chat-text)" },
                }}
                startIcon={<Settings sx={{ fontSize: 18 }} />}
              >
                Administración
              </Button>
            )}
            <Button
              onClick={onLogout}
              size="small"
              aria-label="Cerrar sesión"
              variant="text"
              fullWidth
              sx={{
                justifyContent: "flex-start",
                gap: 1,
                color: "var(--chat-text-muted)",
                "&:hover": {
                  bgcolor: "var(--chat-hover)",
                  color: "var(--chat-text)",
                },
              }}
              startIcon={<Logout sx={{ fontSize: 18 }} />}
            >
              Cerrar sesión
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};

// ---- WelcomeScreen ----

const WelcomeScreen = ({
  agent,
  onSuggestion,
}: {
  agent: AgentDef;
  onSuggestion: (text: string) => void;
}) => (
  <div className="chat-welcome">
    <div className="chat-welcome-icon">
      <AutoAwesome sx={{ fontSize: 28 }} />
    </div>
    <h2>¿En qué puedo ayudarte?</h2>
    <p>{agent.description}</p>
    <div className="chat-welcome-suggestions">
      {agent.suggestions.map((s) => (
        <button
          key={s}
          type="button"
          className="suggestion-chip"
          onClick={() => onSuggestion(s)}
        >
          {s}
        </button>
      ))}
    </div>
  </div>
);

// ---- AgentSelector ----

const AgentSelector = ({
  agents,
  currentAgentId,
  wsStatus,
  onSelect,
}: {
  agents: AgentDef[];
  currentAgentId: AgentId;
  wsStatus: WsStatus;
  onSelect: (id: AgentId) => void;
}) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = agents.find((a) => a.id === currentAgentId) ?? agents[0];

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node))
        setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const handleSelect = (id: AgentId) => {
    setOpen(false);
    onSelect(id);
  };

  return (
    <div
      className={`agent-selector ${open ? "agent-selector--open" : ""}`}
      ref={ref}
    >
      <button
        type="button"
        className="agent-selector-trigger"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Seleccionar agente"
      >
        <span className="agent-selector-icon" aria-hidden>
          {current.icon}
        </span>
        <span className="agent-selector-text">
          <span className="agent-selector-name">{current.name}</span>
          <span
            className={`agent-selector-status ${
              wsStatus === "online"
                ? "agent-selector-status--online"
                : "agent-selector-status--offline"
            }`}
          >
            <span className="agent-selector-dot" aria-hidden />
            {WS_STATUS_LABELS[wsStatus]}
          </span>
        </span>
        <KeyboardArrowDown
          className={`agent-selector-chevron ${open ? "agent-selector-chevron--open" : ""}`}
          sx={{ fontSize: 20 }}
        />
      </button>

      {open && (
        <ul className="agent-selector-menu" role="listbox">
          {agents.map((a) => {
            const selected = a.id === currentAgentId;
            return (
              <li
                key={a.id}
                role="option"
                aria-selected={selected}
                className={`agent-selector-option ${selected ? "agent-selector-option--selected" : ""}`}
                onClick={() => handleSelect(a.id)}
              >
                <span className="agent-selector-option-icon" aria-hidden>
                  {a.icon}
                </span>
                <span className="agent-selector-option-text">
                  <span className="agent-selector-option-name">{a.name}</span>
                  <span className="agent-selector-option-desc">
                    {a.description}
                  </span>
                </span>
                {selected && (
                  <Check
                    className="agent-selector-option-check"
                    sx={{ fontSize: 18 }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

// ---- MessageReferences ----

const isDocumentContent = (
  c: Message["content"],
): c is documentMessageContent => "document_reference" in c;

const isAudioContent = (c: Message["content"]): c is audioMessageContent =>
  "employee_name" in c;

const RefRow = ({ label, value }: { label: string; value: string }) => (
  <div className="msg-refs-row">
    <span className="msg-refs-label">{label}</span>
    <span className="msg-refs-value">{value}</span>
  </div>
);

const MessageReferences = ({ content }: { content: Message["content"] }) => {
  const [open, setOpen] = useState(false);

  const hasRefs =
    content.tags ||
    (isDocumentContent(content)
      ? content.document_reference ||
        content.section_reference ||
        content.department_reference
      : content.employee_name || content.conversation_date || content.summary);

  if (!hasRefs) return null;
  console.log(content);
  const tags = (() => {
    if (!content.tags) return [];
    if (Array.isArray(content.tags)) {
      return content.tags
        .map((t) => (typeof t === "string" ? t.trim() : t))
        .filter(Boolean);
    }
    if (typeof content.tags === "string") {
      return content.tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
    }
    return [];
  })();

  return (
    <div className="msg-refs">
      <button
        type="button"
        className="msg-refs-toggle"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span>Referencias</span>
        <KeyboardArrowDown
          className={`msg-refs-chevron ${open ? "msg-refs-chevron--open" : ""}`}
          sx={{ fontSize: 14 }}
        />
      </button>

      {open && (
        <div className="msg-refs-body">
          {isDocumentContent(content) && (
            <>
              {content.document_reference && (
                <RefRow label="Documento" value={content.document_reference} />
              )}
              {content.section_reference && (
                <RefRow label="Sección" value={content.section_reference} />
              )}
              {content.department_reference && (
                <RefRow
                  label="Departamento"
                  value={content.department_reference}
                />
              )}
            </>
          )}

          {isAudioContent(content) && (
            <>
              {content.employee_name && (
                <RefRow label="Empleado" value={content.employee_name} />
              )}
              {content.conversation_date && (
                <RefRow label="Fecha" value={content.conversation_date} />
              )}
              {content.extension && (
                <RefRow label="Extensión" value={content.extension} />
              )}
              {content.summary && (
                <div className="msg-refs-summary">
                  <span className="msg-refs-label">Resumen</span>
                  <p className="msg-refs-summary-text">{content.summary}</p>
                </div>
              )}
            </>
          )}

          {tags.length > 0 && (
            <div className="msg-refs-tags">
              {tags.map((tag) => (
                <span key={tag} className="msg-ref-tag">
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ---- MessageBubble ----

const MessageBubble = ({ msg }: { msg: Message }) => (
  <div
    className={`chat-message chat-message--${msg.role}`}
    role="article"
    aria-label={msg.role === "user" ? "Tu mensaje" : "Respuesta del agente"}
  >
    {msg.role === "assistant" && (
      <div className="chat-message-avatar" aria-hidden>
        <AutoAwesome sx={{ fontSize: 28 }} />
      </div>
    )}
    <div className="chat-message-bubble">
      <div className="chat-message-content">
        <Markdown
          remarkPlugins={[remarkGfm]}
          // Model output is untrusted: an image loads (and can leak data) on its own, so none is rendered,
          // and links show only their text
          disallowedElements={["img"]}
          components={{ a: ({ children }) => <>{children}</> }}
        >
          {msg.content.answer}
        </Markdown>
      </div>
      {msg.role === "assistant" && <MessageReferences content={msg.content} />}
      <time
        className="chat-message-time"
        dateTime={msg.timestamp.toISOString()}
      >
        {msg.timestamp.toLocaleTimeString("es-ES", {
          hour: "2-digit",
          minute: "2-digit",
        })}
      </time>
    </div>
  </div>
);

// ---- Chat ----

export const Chat = (props: {
  userInfo: UserInfo;
  setUserInfo: (userInfo: UserInfo) => void;
}) => {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [showScrollDown, setShowScrollDown] = useState(false);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [thinking, setThinking] = useState(false);
  const navigate = useNavigate();
  const [wsStatus, setWsStatus] = useState<WsStatus>("connecting");
  const wsConnected = wsStatus === "online";
  const wsRef = useRef<WebSocket | null>(null);
  const tokenRef = useRef(props.userInfo.access_token);
  const [agentId, setAgentId] = useState<AgentId>("document");
  // The server refused a new conversation: the user's saved ones, to delete one (null: not refused)
  const [limit, setLimit] = useState<SavedConversation[] | null>(null);
  // Bumped to open a new connection (after deleting a conversation)
  const [connection, setConnection] = useState(0);
  const { permissions } = useMyPermissions(props.userInfo.access_token);
  // Only the agents RBAC allows (the documents agent until permissions load); the server checks again
  const agents = useMemo(
    () => AGENTS.filter((a) => a.id === "document" || permissions?.agents.includes(API_AGENT_IDS[a.id])),
    [permissions],
  );

  // An admin may revoke the agent in use: fall back to the documents agent instead of staying on it.
  // Adjusted during render (not in an effect) so the stale agent never renders or connects.
  if (!agents.some((a) => a.id === agentId)) {
    setMessages([]);
    setThinking(false);
    setWsStatus("connecting");
    setLimit(null);
    setAgentId("document");
  }

  const currentAgent = useMemo(
    () => AGENTS.find((a) => a.id === agentId) ?? AGENTS[0],
    [agentId],
  );

  useEffect(() => {
    const agent = AGENTS.find((a) => a.id === agentId) ?? AGENTS[0];
    const ws = agent.connect();
    wsRef.current = ws;

    // Errors arrive as plain text; show them like any other answer
    const errorContent = (text: string) =>
      ({
        answer: text,
        department_reference: "",
        document_reference: "",
        section_reference: "",
        tags: "",
      }) as documentMessageContent;
    const addAssistantMessage = (content: Message["content"]) =>
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "assistant", content, timestamp: new Date() },
      ]);

    // Whether the server answered "ready", and whether its last frame was an error (a refusal is
    // explained by an error frame right before the close)
    let ready = false;
    let explained = false;

    // Authenticate with the first frame (never in the URL); usable only once the server answers "ready"
    ws.onopen = () => ws.send(wsAuthFrame(tokenRef.current));
    ws.onclose = (event: CloseEvent) => {
      setWsStatus("closed");
      setThinking(false);
      const notice = socketClosedNotice({ ready, explained, code: event.code });
      if (notice) addAssistantMessage(errorContent(notice));
    };
    ws.onerror = (error: Event) => {
      console.error("WebSocket error", error);
    };
    ws.onmessage = (event: MessageEvent) => {
      const data = JSON.parse(event.data);
      explained = data.type === "error";
      if (data.type === "ready") {
        ready = true;
        setWsStatus("online");
        return;
      }
      if (data.type === "error" && data.code === "conversation_limit") {
        setLimit(Array.isArray(data.conversations) ? data.conversations : []);
        return;
      }
      if (data.type === "answer" || data.type === "error") {
        addAssistantMessage(data.type === "error" ? errorContent(String(data.content)) : data.content);
        setThinking(false);
      }
    };

    return () => {
      ws.onopen = null;
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close();
      }
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [agentId, connection]);

  // A renewed token reaches the open connection without reconnecting (that would reset the conversation)
  useEffect(() => {
    tokenRef.current = props.userInfo.access_token;
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(wsAuthFrame(props.userInfo.access_token));
    }
  }, [props.userInfo.access_token]);

  // The smooth scroll fires scroll events: handleMessagesScroll hides the button when it reaches the bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useLayoutEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.max(textareaRef.current.scrollHeight, 16)}px`;
    }
  }, [input]);

  const handleSelectAgent = (next: AgentId) => {
    if (next === agentId) return;
    setMessages([]);
    setThinking(false);
    setWsStatus("connecting");
    setShowScrollDown(false);
    setLimit(null);
    setAgentId(next);
  };

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    setShowScrollDown(false);
  };

  const handleMessagesScroll = () => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 8;
    setShowScrollDown(!atBottom);
  };

  const submitMessage = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    if (!wsConnected || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

    setMessages((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        role: "user",
        content: {
          answer: trimmed,
          department_reference: "",
          document_reference: "",
          section_reference: "",
          tags: "",
        },
        timestamp: new Date(),
      },
    ]);
    wsRef.current.send(trimmed);
    setInput("");
    textareaRef.current?.focus();
    setThinking(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !thinking) {
      e.preventDefault();
      submitMessage();
    }
  };

  const handleLogout = () => {
    // Revoke the token on the server; the local sign-out must not depend on it
    logoutSession(props.userInfo.access_token).catch(() => {});
    navigate("/", { replace: true });
    props.setUserInfo({
      access_token: "",
      name: "",
      email: "",
      department: "",
    });
  };

  return (
    <div className="chat-dashboard">
      <header className="chat-header">
        <div className="chat-header-inner">
          <div className="chat-header-icon">
            <AutoAwesome sx={{ fontSize: 28 }} />
          </div>
          <div>
            <h1 className="chat-title">{currentAgent.title}</h1>
            <p className="chat-subtitle">{currentAgent.subtitle}</p>
          </div>
        </div>
        <div className="chat-header-actions">
          <ThemeToggle />
          <UserMenu
            userInfo={props.userInfo}
            onLogout={handleLogout}
            onOpenAdmin={() => navigate("/admin")}
            showAdmin={!!permissions && visibleAreas(permissions.admin_areas).length > 0}
          />
        </div>
      </header>

      <main className="chat-main">
        <div
          ref={messagesContainerRef}
          className="chat-messages"
          onScroll={handleMessagesScroll}
        >
          {limit ? (
            <ConversationLimit
              token={props.userInfo.access_token}
              conversations={limit}
              onDeleted={() => {
                setLimit(null);
                setWsStatus("connecting");
                setConnection((n) => n + 1);
              }}
            />
          ) : messages.length === 0 ? (
            <WelcomeScreen agent={currentAgent} onSuggestion={setInput} />
          ) : (
            <>
              {messages.map((msg) => (
                <MessageBubble key={msg.id} msg={msg} />
              ))}

              {thinking && (
                <div
                  className="chat-message chat-message--assistant"
                  role="status"
                  aria-label="El agente está pensando"
                >
                  <div className="chat-message-avatar" aria-hidden>
                    <AutoAwesome sx={{ fontSize: 28 }} />
                  </div>
                  <div className="chat-message-bubble chat-message-bubble--thinking">
                    <CircularProgress
                      size={18}
                      sx={{ color: "var(--chat-text)" }}
                    />
                    <span className="chat-message-thinking-text">
                      Analizando…
                    </span>
                  </div>
                </div>
              )}

              <div
                ref={messagesEndRef}
                className="chat-messages-anchor"
                aria-hidden
              />
            </>
          )}
        </div>

        {showScrollDown && messages.length > 0 && (
          <IconButton
            className="chat-arrow-down"
            color="inherit"
            onClick={scrollToBottom}
            size="small"
          >
            <ArrowDownward fontSize="small" />
          </IconButton>
        )}

        <form
          className="chat-input-wrap"
          onSubmit={(e) => {
            e.preventDefault();
            submitMessage();
          }}
        >
          <div className="chat-input-inner">
            <textarea
              ref={textareaRef}
              className="chat-input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Escribe tu mensaje… (Enter para enviar, Shift+Enter para nueva línea)"
              aria-label="Mensaje"
              style={{ minHeight: "16px", resize: "none" }}
            />
            <div className="options-container">
              <AgentSelector
                agents={agents}
                currentAgentId={agentId}
                wsStatus={wsStatus}
                onSelect={handleSelectAgent}
              />
              <button
                type="submit"
                className="chat-send"
                disabled={!input.trim() || thinking || !wsConnected}
                aria-label="Enviar mensaje"
              >
                {thinking ? (
                  <CircularProgress
                    size={20}
                    sx={{ color: "var(--chat-text)" }}
                  />
                ) : (
                  <Send sx={{ fontSize: 20 }} />
                )}
              </button>
            </div>
          </div>
          <p className="chat-input-hint">{currentAgent.hint}</p>
        </form>
      </main>
    </div>
  );
};
