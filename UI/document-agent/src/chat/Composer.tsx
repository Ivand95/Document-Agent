// src/chat/Composer.tsx
import Send from "@mui/icons-material/Send";
import { CircularProgress } from "@mui/material";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { AgentSelector } from "./AgentSelector";
import { pastedName } from "./attachmentRules";
import type { AgentDef, AgentId } from "./chatTypes";
import type { WsStatus } from "./socketStatus";

interface ComposerProps {
  input: string;
  onInput: (text: string) => void;
  /** Sends the question; false when it couldn't be sent (the text stays) */
  onSend: (text: string) => boolean;
  thinking: boolean;
  status: WsStatus;
  /** A refusal panel is shown: nothing can be typed */
  locked: boolean;
  agents: AgentDef[];
  agentId: AgentId;
  onSelectAgent: (id: AgentId) => void;
  /** Attaching is allowed: pasting files (the ➕ menu has the file picker). Undefined: no pasting. */
  attach?: {
    /** false: the conversation has the maximum of files */
    canAdd: boolean;
    onFiles: (files: File[]) => void;
  };
  /** The ➕ options menu, left of the agent selector */
  options?: ReactNode;
  /** The model picker, left of the agent selector */
  modelSelector?: ReactNode;
  /** The pending-files line, above the text box */
  note?: ReactNode;
  /** A file is still uploading: sending waits for it */
  uploading?: boolean;
  /** Changes when the text box must take the focus with the cursor at the end (e.g. after picking a skill) */
  focusSignal?: number;
}

export const Composer = ({
  input,
  onInput,
  onSend,
  thinking,
  status,
  locked,
  agents,
  agentId,
  onSelectAgent,
  attach,
  options,
  modelSelector,
  note,
  uploading = false,
  focusSignal,
}: ComposerProps) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const online = status === "online";
  const canAttach = !!attach && attach.canAdd && !thinking && !locked && online;

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, 16)}px`;
  }, [input]);

  useEffect(() => {
    if (focusSignal === undefined) return;
    // Next frame: after the menus close and give the focus back to their button
    const frame = requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusSignal]);

  const submit = () => {
    const trimmed = input.trim();
    if (!trimmed || thinking || !online || uploading) return;
    if (onSend(trimmed)) {
      onInput("");
      textareaRef.current?.focus();
    }
  };

  return (
    <form
      className="chat-input-wrap"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {note}
      <div className="chat-input-inner">
        <textarea
          ref={textareaRef}
          className="chat-input"
          value={input}
          disabled={locked}
          onChange={(e) => onInput(e.target.value)}
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files);
            // Word/Excel copy text plus a bitmap of it: the text pastes as usual
            if (
              !attach ||
              !files.length ||
              Array.from(e.clipboardData.types).includes("text/plain")
            )
              return;
            e.preventDefault();
            if (!canAttach) return;
            const now = new Date();
            attach.onFiles(
              files.map((f, i) => {
                const name = pastedName(f, now, files.length > 1 ? i + 1 : 0);
                return name === f.name
                  ? f
                  : new File([f], name, { type: f.type });
              }),
            );
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="Escribe tu mensaje… (Enter para enviar, Shift+Enter para nueva línea)"
          aria-label="Mensaje"
          style={{ minHeight: "16px", resize: "none" }}
        />
        <button
          type="submit"
          className="chat-send"
          disabled={!input.trim() || thinking || !online || uploading}
          aria-label={
            uploading
              ? "Esperando a que terminen de subirse los archivos"
              : "Enviar mensaje"
          }
        >
          {thinking ? (
            <CircularProgress size={20} sx={{ color: "var(--chat-text)" }} />
          ) : (
            <Send sx={{ fontSize: 20 }} />
          )}
        </button>
      </div>
      <div className="options-container">
        {options}
        <div>
          {modelSelector}
          <AgentSelector
            agents={agents}
            currentAgentId={agentId}
            wsStatus={status}
            disabled={thinking}
            onSelect={onSelectAgent}
          />
        </div>
      </div>
    </form>
  );
};
