// src/chat/useAttachments.ts
import { isAxiosError } from "axios";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  deleteAttachment,
  getAttachmentLimits,
  uploadAttachment,
  type Attachment,
  type AttachmentLimits,
} from "../utils/api/attachments";
import { apiErrorMessage } from "../utils/apiError";
import { DEFAULT_LIMITS, checkBatch, countKinds, kindOf, type FileKind } from "./attachmentRules";

/** uploading → ready → sent (with a question, until its answer) or error (refused here or by the server) */
export type PendingStatus = "uploading" | "ready" | "sent" | "error";

/** A file chosen for the next question */
export interface PendingFile {
  key: string;
  name: string;
  kind: FileKind;
  status: PendingStatus;
  /** Once uploaded */
  attachment: Attachment | null;
  error: string | null;
}

interface State {
  seq: number;
  pending: PendingFile[];
  /** A failed removal (of a pending file or a conversation file) */
  removeError: string | null;
}

/** The file is gone on the server already (expired, or removed in another tab): as good as deleted */
const alreadyGone = (e: unknown) => isAxiosError(e) && e.response?.status === 404;

const fresh = (seq: number): State => ({ seq, pending: [], removeError: null });

/** The files chosen for the next question of conversation `seq` (a new seq starts empty, and the
 * previous one's unsent uploads are deleted on the server: they count toward the per-user limit). */
export const useAttachments = (token: string, seq: number, enabled: boolean) => {
  const [limits, setLimits] = useState<AttachmentLimits>(DEFAULT_LIMITS);
  const [state, setState] = useState<State>(() => fresh(seq));
  let current = state;
  if (state.seq !== seq) {
    current = fresh(seq);
    setState(current);
  }

  // Mirrors for callbacks and cleanups (never read during render)
  const latest = useRef(current);
  const tokenRef = useRef(token);
  useEffect(() => {
    latest.current = current;
    tokenRef.current = token;
  });
  const controllers = useRef(new Map<string, AbortController>());
  // Ready files whose DELETE is in flight: not removed twice, not sent
  const removing = useRef(new Set<string>());
  // key → id of every finished upload, for a cleanup whose mirror still shows it uploading
  const uploaded = useRef(new Map<string, string>());
  // Every id sent with a question in this conversation: the backend keeps them (even if the answer
  // failed), so they are the conversation's and must never be deleted when leaving
  const sentIds = useRef(new Set<string>());

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    getAttachmentLimits(token, controller.signal)
      .then(setLimits)
      .catch(() => {
        // DEFAULT_LIMITS stay; the server checks every upload anyway
      });
    return () => controller.abort();
  }, [token, enabled]);

  // Leaving conversation `seq` (or the chat): abort its uploads and delete what was never sent
  useEffect(() => {
    const uploads = controllers.current;
    const done = uploaded.current;
    const sent = sentIds.current;
    return () => {
      // Every upload still in flight was started in the conversation being left: aborting it also
      // makes its .then delete the file if the response is already in
      for (const controller of uploads.values()) controller.abort();
      for (const p of latest.current.pending) {
        if (p.status !== "ready" && p.status !== "uploading") continue;
        // An upload may have finished after the last render the mirror saw
        const id = p.attachment?.id ?? done.get(p.key);
        if (id && !sent.has(id)) void deleteAttachment(tokenRef.current, id).catch(() => {});
      }
      done.clear();
      sent.clear();
    };
  }, [seq]);

  const patch = useCallback((entrySeq: number, key: string, change: Partial<PendingFile>) => {
    setState((s) =>
      s.seq === entrySeq ? { ...s, pending: s.pending.map((p) => (p.key === key ? { ...p, ...change } : p)) } : s,
    );
  }, []);

  const upload = useCallback(
    (file: File, key: string, entrySeq: number) => {
      const controller = new AbortController();
      controllers.current.set(key, controller);
      uploadAttachment(tokenRef.current, file, controller.signal)
        .then(({ data }) => {
          // (the mirror may still hold a chip removed or a conversation left a moment ago; the abort
          // that came with it is the reliable signal)
          const kept =
            !controller.signal.aborted &&
            latest.current.seq === entrySeq &&
            latest.current.pending.some((p) => p.key === key);
          // Removed or left while uploading: it must not stay on the server
          if (!kept) void deleteAttachment(tokenRef.current, data.id).catch(() => {});
          else {
            uploaded.current.set(key, data.id);
            patch(entrySeq, key, { status: "ready", attachment: data });
          }
        })
        .catch((e) => {
          if (!controller.signal.aborted) patch(entrySeq, key, { status: "error", error: apiErrorMessage(e) });
        })
        .finally(() => controllers.current.delete(key));
    },
    [patch],
  );

  /** Checks the files against the limits (counting the conversation's own) and uploads the accepted ones */
  const add = useCallback(
    (files: File[], conversationFiles: Attachment[]) => {
      const entrySeq = latest.current.seq;
      const active = latest.current.pending.filter((p) => p.status !== "error");
      const counts = countKinds([...conversationFiles.map((a) => a.kind), ...active.map((p) => p.kind)]);
      const verdicts = checkBatch(files, limits, counts);
      const entries: PendingFile[] = files.map((file, i) => ({
        key: crypto.randomUUID(),
        name: file.name,
        kind: kindOf(file.name),
        status: verdicts[i] ? "error" : "uploading",
        attachment: null,
        error: verdicts[i],
      }));
      setState((s) => (s.seq === entrySeq ? { ...s, removeError: null, pending: [...s.pending, ...entries] } : s));
      entries.forEach((entry, i) => {
        if (entry.status === "uploading") upload(files[i], entry.key, entrySeq);
      });
    },
    [limits, upload],
  );

  /** ✕ on a pending chip: cancels the upload, deletes the uploaded file, or dismisses the error */
  const removePending = useCallback((key: string) => {
    const entrySeq = latest.current.seq;
    const entry = latest.current.pending.find((p) => p.key === key);
    if (!entry || entry.status === "sent" || removing.current.has(key)) return;
    const drop = () =>
      setState((s) => (s.seq === entrySeq ? { ...s, removeError: null, pending: s.pending.filter((p) => p.key !== key) } : s));
    if (entry.status === "uploading") {
      controllers.current.get(key)?.abort();
      // Finished after the last render: it is on the server already
      const id = uploaded.current.get(key);
      if (id) void deleteAttachment(tokenRef.current, id).catch(() => {});
      drop();
      return;
    }
    if (entry.status === "error" || !entry.attachment) {
      drop();
      return;
    }
    removing.current.add(key);
    deleteAttachment(tokenRef.current, entry.attachment.id)
      .then(drop)
      .catch((e) => {
        if (alreadyGone(e)) drop();
        else setState((s) => (s.seq === entrySeq ? { ...s, removeError: apiErrorMessage(e) } : s));
      })
      .finally(() => removing.current.delete(key));
  }, []);

  /** ✕ on a conversation file. Resolves true once the server deleted it. */
  const removeFile = useCallback(async (id: string) => {
    const entrySeq = latest.current.seq;
    try {
      await deleteAttachment(tokenRef.current, id);
      setState((s) => (s.seq === entrySeq ? { ...s, removeError: null } : s));
      return true;
    } catch (e) {
      if (alreadyGone(e)) {
        setState((s) => (s.seq === entrySeq ? { ...s, removeError: null } : s));
        return true;
      }
      setState((s) => (s.seq === entrySeq ? { ...s, removeError: apiErrorMessage(e) } : s));
      return false;
    }
  }, []);

  /** The ready files go with the question being sent: their ids */
  const markSent = useCallback(() => {
    const ids = latest.current.pending.flatMap((p) =>
      p.status === "ready" && p.attachment && !removing.current.has(p.key) ? [p.attachment.id] : [],
    );
    if (ids.length) {
      ids.forEach((id) => sentIds.current.add(id));
      // Only those: one that became ready after the last render did not go with this question
      const sent = (p: PendingFile) => p.status === "ready" && !!p.attachment && ids.includes(p.attachment.id);
      setState((s) => ({ ...s, pending: s.pending.map((p) => (sent(p) ? { ...p, status: "sent" } : p)) }));
    }
    return ids;
  }, []);

  /** The answer arrived: the sent files are the conversation's now */
  const settle = useCallback(() => {
    setState((s) => ({ ...s, pending: s.pending.filter((p) => p.status !== "sent") }));
  }, []);

  /** The question failed: the sent files can go with the next one */
  const restore = useCallback(() => {
    setState((s) => ({ ...s, pending: s.pending.map((p) => (p.status === "sent" ? { ...p, status: "ready" } : p)) }));
  }, []);

  return {
    limits,
    pending: current.pending,
    removeError: current.removeError,
    uploading: current.pending.some((p) => p.status === "uploading"),
    add,
    removePending,
    removeFile,
    markSent,
    settle,
    restore,
  };
};
