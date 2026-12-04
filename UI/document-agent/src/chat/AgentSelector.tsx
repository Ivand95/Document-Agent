// src/chat/AgentSelector.tsx
import Check from "@mui/icons-material/Check";
import KeyboardArrowDown from "@mui/icons-material/KeyboardArrowDown";
import { useEffect, useRef, useState } from "react";
import type { AgentDef, AgentId } from "./chatTypes";
import { WS_STATUS_LABELS, type WsStatus } from "./socketStatus";

export const AgentSelector = ({
  agents,
  currentAgentId,
  wsStatus,
  disabled = false,
  onSelect,
}: {
  agents: AgentDef[];
  currentAgentId: AgentId;
  wsStatus: WsStatus;
  /** While the agent answers: switching would drop the answer */
  disabled?: boolean;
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
        disabled={disabled}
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
