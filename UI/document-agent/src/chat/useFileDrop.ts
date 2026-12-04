// src/chat/useFileDrop.ts
import { useRef, useState, type DragEvent } from "react";

const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

/** For an ancestor of the drop area: a file dropped anywhere else must not make the browser open it */
export const blockFileDrops = {
  onDragOver: (e: DragEvent) => {
    // Already handled by the drop area
    if (e.defaultPrevented || !carriesFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
  },
  onDrop: (e: DragEvent) => {
    if (e.defaultPrevented || !carriesFiles(e)) return;
    e.preventDefault();
  },
};

/** Files dropped on an element. Always stops the browser from opening a dropped file;
 * acts (and shows `dragging`) only while enabled. */
export const useFileDrop = (enabled: boolean, onFiles: (files: File[]) => void) => {
  const [dragging, setDragging] = useState(false);
  // dragenter/dragleave also fire for every child element crossed
  const depth = useRef(0);

  const bind = {
    onDragEnter: (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      if (!enabled) return;
      depth.current += 1;
      setDragging(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = enabled ? "copy" : "none";
    },
    onDragLeave: (e: DragEvent) => {
      // Also while disabled: a drag that entered while enabled must still be able to end
      if (!carriesFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      if (!enabled) return;
      const files = Array.from(e.dataTransfer.files);
      if (files.length) onFiles(files);
    },
  };

  return { dragging: enabled && dragging, bind };
};
