// src/admin/code-tools/CodeViewer.tsx
import { useEffect, useId, useRef } from "react";
import { fileLines, fileOrder, pickFile, warningsByFile } from "./codeReview";

interface CodeViewerProps {
  files: Record<string, string>;
  warnings: string[];
  /** From the URL (?file=): falls back to handler.py / the first file */
  file: string | null;
  /** From the URL (?line=): scrolled into view and outlined */
  line: number | null;
  /** Bumped on every warning click so the same line scrolls again */
  jump?: number;
  onOpen: (file: string, line: number | null) => void;
}

/** Spec §2 "Visor de archivos": only the open file is rendered */
export const CodeViewer = ({ files, warnings, file, line: requestedLine, jump = 0, onOpen }: CodeViewerProps) => {
  const selectId = useId();
  const order = fileOrder(files);
  const current = pickFile(order, file);
  const line = current === file ? requestedLine : null;
  const marks = warningsByFile(warnings);
  const target = useRef<HTMLDivElement>(null);
  const lines = current ? fileLines(files[current]) : [];
  const fileMarks = current ? (marks[current] ?? {}) : {};

  useEffect(() => {
    target.current?.scrollIntoView({ block: "center" });
  }, [current, line, jump]);

  if (!current) return <p className="admin-muted">El paquete no tiene archivos.</p>;

  return (
    <div className="admin-ct-viewer">
      <div className="admin-field admin-ct-file-select">
        <label htmlFor={selectId}>Archivo</label>
        <select id={selectId} className="admin-input" value={current} onChange={(e) => onOpen(e.target.value, null)}>
          {order.map((name) => (
            <option key={name} value={name}>
              {name}
              {marks[name] ? " ⚠" : ""}
            </option>
          ))}
        </select>
      </div>
      <div className="admin-ct-viewer-body">
        <ul className="admin-ct-files" aria-label="Archivos del paquete">
          {order.map((name) => (
            <li key={name}>
              <button type="button" aria-current={name === current} onClick={() => onOpen(name, null)}>
                <span>
                  {marks[name] ? "⚠ " : ""}
                  {name}
                </span>
                <span className="admin-muted admin-ct-count">{fileLines(files[name]).length}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="admin-ct-code" role="region" aria-label={`Contenido de ${current}`} tabIndex={0}>
          <div className="admin-ct-lines">
          {lines.map((text, index) => {
            const number = index + 1;
            const notes = fileMarks[number];
            const isTarget = number === line;
            const className = ["admin-ct-line", notes ? "admin-ct-line--warn" : "", isTarget ? "admin-ct-line--target" : ""]
              .filter(Boolean)
              .join(" ");
            return (
              <div key={number} className={className} ref={isTarget ? target : undefined} title={notes?.join(" · ")}>
                <span className="admin-ct-line-no" aria-hidden="true">
                  {number}
                </span>
                <span className="admin-ct-line-text">{text}</span>
              </div>
            );
          })}
          </div>
          {lines.length === 0 && <p className="admin-muted">(archivo vacío)</p>}
        </div>
      </div>
    </div>
  );
};
