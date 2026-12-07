import Check from "@mui/icons-material/Check";
import ChevronRight from "@mui/icons-material/ChevronRight";
import KeyboardArrowDown from "@mui/icons-material/KeyboardArrowDown";
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { ModelAgent, MyModelsView } from "../utils/api/myModels";
import { dataClassNote, defaultLine, sectionsFor, selectionSummary, selectorLabel } from "./modelChoice";

interface ModelSelectorProps {
  view: MyModelsView | null;
  error: boolean;
  saving: ModelAgent | null;
  saveError: { agent: ModelAgent; message: string } | null;
  /** While the agent answers */
  disabled: boolean;
  onChoose: (agent: ModelAgent, model: string) => void;
  onClear: (agent: ModelAgent) => void;
  onRetry: () => void;
}

export const ModelSelector = ({ view, error, saving, saveError, disabled, onChoose, onClear, onRetry }: ModelSelectorProps) => {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<ModelAgent | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setExpanded(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setExpanded(null);
      }
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const label = selectorLabel(view);
  const sections = sectionsFor(view);
  // The first view sums up each agent's model; «Más modelos» opens that agent's whole list
  const expandedSection = sections.find((s) => s.agent === expanded) ?? null;
  const toggle = () => {
    setOpen((v) => !v);
    setExpanded(null);
  };

  const keyActivate = (action: () => void) => (e: ReactKeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      action();
    }
  };

  return (
    <div className={`model-selector ${open ? "model-selector--open" : ""}`} ref={ref}>
      <button
        type="button"
        className="model-selector-trigger"
        disabled={disabled}
        onClick={toggle}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Elegir modelo (${label})`}
        title={label}
      >
        <span className="model-selector-name">{label}</span>
        <KeyboardArrowDown className={`agent-selector-chevron ${open ? "agent-selector-chevron--open" : ""}`} sx={{ fontSize: 20 }} />
      </button>
      {open && (
        <div className="model-selector-popover">
          <div className="model-selector-menu">
            {error && !view && (
              <div className="model-selector-error">
                <p>No se pudieron cargar los modelos.</p>
                <button type="button" className="model-selector-retry" onClick={onRetry}>
                  Reintentar
                </button>
              </div>
            )}
            {sections.map(({ agent, title, data }) => {
              const summary = selectionSummary(data);
              const isOpen = expanded === agent;
              return (
                <section key={agent} className="model-selector-section" aria-label={title}>
                  <h3>{title}</h3>
                  <div className="model-selector-option model-selector-option--selected model-selector-current">
                    <span className="model-selector-option-text">
                      <span className="model-selector-option-name">{summary.name}</span>
                      <span className="model-selector-option-desc">{summary.desc}</span>
                    </span>
                    <Check sx={{ fontSize: 18 }} />
                  </div>
                  <button
                    type="button"
                    className={`model-selector-option model-selector-more${isOpen ? " model-selector-more--open" : ""}`}
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? `${listId}-${agent}` : undefined}
                    onClick={() => setExpanded(isOpen ? null : agent)}
                  >
                    <span className="model-selector-option-text">
                      <span className="model-selector-option-name">Más modelos</span>
                      <span className="model-selector-option-desc">{data.models.length} disponibles</span>
                    </span>
                    <ChevronRight sx={{ fontSize: 18 }} />
                  </button>
                  {saveError?.agent === agent && (
                    <p className="model-selector-save-error" role="alert">
                      {saveError.message}
                    </p>
                  )}
                </section>
              );
            })}
            <p className="model-selector-foot">
              Se aplica desde la próxima respuesta. Si un modelo no puede leer los datos de la conversación, se usa el
              siguiente.
            </p>
          </div>
          {expandedSection &&
            [expandedSection].map(({ agent, title, data }) => {
              const busy = saving === agent;
              const clearAction = () => {
                if (!busy && data.chosen !== null) onClear(agent);
              };
              return (
                <div key={agent} className="model-selector-menu model-selector-flyout" id={`${listId}-${agent}`}>
                  <section className="model-selector-section" aria-label={title}>
                    <h3>{title}</h3>
                    <ul role="listbox" aria-label={title} className="model-selector-list">
                      <li
                        role="option"
                        aria-selected={data.chosen === null}
                        aria-disabled={busy}
                        tabIndex={busy ? -1 : 0}
                        className={`model-selector-option ${data.chosen === null ? "model-selector-option--selected" : ""}`}
                        onClick={clearAction}
                        onKeyDown={keyActivate(clearAction)}
                      >
                        <span className="model-selector-option-text">
                          <span className="model-selector-option-name">Predeterminado</span>
                          <span className="model-selector-option-desc">{defaultLine(data)}</span>
                        </span>
                        {data.chosen === null && <Check sx={{ fontSize: 18 }} />}
                      </li>
                      {data.models.map((m) => {
                        const selected = data.chosen === m.model;
                        const note = dataClassNote(m);
                        const chooseAction = () => {
                          if (!busy && !selected) onChoose(agent, m.model);
                        };
                        return (
                          <li
                            key={m.model}
                            role="option"
                            aria-selected={selected}
                            aria-disabled={busy}
                            tabIndex={busy ? -1 : 0}
                            className={`model-selector-option ${selected ? "model-selector-option--selected" : ""}`}
                            onClick={chooseAction}
                            onKeyDown={keyActivate(chooseAction)}
                          >
                            <span className="model-selector-option-text">
                              <span className="model-selector-option-name">{m.name}</span>
                              <span className="model-selector-option-desc">
                                {m.provider}
                                {note ? ` · ${note}` : ""}
                              </span>
                            </span>
                            {selected && <Check sx={{ fontSize: 18 }} />}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                </div>
              );
            })}
        </div>
      )}
    </div>
  );
};
