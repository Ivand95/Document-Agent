// src/chat/MessageBubble.tsx
import AutoAwesome from "@mui/icons-material/AutoAwesome";
import KeyboardArrowDown from "@mui/icons-material/KeyboardArrowDown";
import { useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type {
  AudioMessageContent,
  DocumentMessageContent,
  Message,
  ReportExtras,
  WebSource,
} from "./chatTypes";
import { ReportFileLink } from "./ReportFileLink";
import { unverifiedTitle } from "./reportRules";

const isDocumentContent = (
  c: Message["content"],
): c is DocumentMessageContent => "document_reference" in c;

const isAudioContent = (c: Message["content"]): c is AudioMessageContent =>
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

/** The files an answer used (documents agent); none for reopened history */
const usedFiles = (
  content: Message["content"],
): { id: string; filename: string }[] =>
  typeof content === "object" &&
  content !== null &&
  "attachments" in content &&
  Array.isArray(content.attachments)
    ? content.attachments
    : [];

/** The web pages an answer used (documents path with web search); none for reopened history */
const webSources = (content: Message["content"]): WebSource[] =>
  isDocumentContent(content) && Array.isArray(content.web_sources)
    ? content.web_sources
    : [];

const domainOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

const WebSources = ({ sources }: { sources: WebSource[] }) => (
  <div className="msg-web">
    <span className="msg-web-title">🌐 Fuentes web</span>
    <ul className="msg-web-list">
      {sources.map((source, i) => (
        <li key={`${i}:${source.url}`}>
          <a
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            className="msg-web-link"
          >
            {source.title}
          </a>{" "}
          <span className="msg-web-domain">{domainOf(source.url)}</span>
        </li>
      ))}
    </ul>
  </div>
);

const ReportDetails = ({ report }: { report: ReportExtras }) => (
  <div className="msg-report">
    {report.unverified.length > 0 && (
      <details className="msg-unverified">
        <summary>{unverifiedTitle(report.unverified.length)}</summary>
        <ul>
          {report.unverified.map((item, i) => (
            <li key={`${i}:${item}`}>{item}</li>
          ))}
        </ul>
      </details>
    )}
    {(report.skill || report.format) && (
      <div className="msg-report-tags">
        {report.skill && (
          <span className="msg-report-tag">Procedimiento: {report.skill}</span>
        )}
        {report.format && (
          <span className="msg-report-tag">
            Formato: {report.format.toUpperCase()}
          </span>
        )}
      </div>
    )}
    {report.file && <ReportFileLink file={report.file} />}
  </div>
);

// ---- MessageBubble ----

export const MessageBubble = ({ msg }: { msg: Message }) => {
  const sources = msg.role === "assistant" ? webSources(msg.content) : [];
  return (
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
        {msg.role === "assistant" && usedFiles(msg.content).length > 0 && (
          <p className="msg-used-files">
            📎 Usó:{" "}
            {usedFiles(msg.content)
              .map((f) => f.filename)
              .join(", ")}
          </p>
        )}
        {msg.role === "assistant" && msg.models && msg.models.length > 0 && (
          <p className="msg-models">
            {msg.models.length === 1 ? "Modelo" : "Modelos"}:{" "}
            {msg.models.join(", ")}
          </p>
        )}
        {msg.role === "assistant" && msg.report && (
          <ReportDetails report={msg.report} />
        )}
        {msg.role === "assistant" && (
          <MessageReferences content={msg.content} />
        )}
        {msg.role === "assistant" && sources.length > 0 && (
          <WebSources sources={sources} />
        )}
        {msg.timestamp && (
          <time
            className="chat-message-time"
            dateTime={msg.timestamp.toISOString()}
          >
            {msg.timestamp.toLocaleTimeString("es-ES", {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
        )}
      </div>
    </div>
  );
};
