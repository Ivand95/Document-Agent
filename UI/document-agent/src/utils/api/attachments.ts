// src/utils/api/attachments.ts
import { bearer, http } from "../axios";

/** A file attached in the documents chat (app/attachments/store.py public): never its content */
export interface Attachment {
  id: string;
  filename: string;
  kind: "document" | "image";
  media_type: string;
  size_bytes: number;
  chars: number;
  /** Too long: only its first part is used */
  truncated: boolean;
  /** Pieces with instructions aimed at the model, removed at upload */
  removed_sections: number;
  expires_at: string;
}

/** app/api/attachments.py list_attachments */
export interface AttachmentLimits {
  max_bytes: number;
  max_image_bytes: number;
  max_per_user: number;
  max_per_conversation: number;
  max_images_per_conversation: number;
  /** ".pdf", ".png"… */
  extensions: string[];
}

/** The file itself is the body; the server reads its type from the name and the content.
 * No timeout: converting a PDF or Office file can take a couple of minutes. */
export const uploadAttachment = (token: string, file: File, signal?: AbortSignal) =>
  http.post<Attachment>("/chat/attachments", file, {
    headers: { ...bearer(token).headers, "Content-Type": "application/octet-stream" },
    params: { filename: file.name },
    signal,
  });

export const getAttachmentLimits = (token: string, signal?: AbortSignal) =>
  http
    .get<{ attachments: Attachment[]; limits: AttachmentLimits }>("/chat/attachments", { ...bearer(token), signal })
    .then(({ data }) => data.limits);

/** Also takes it out of the conversations that used it */
export const deleteAttachment = (token: string, id: string) =>
  http.delete(`/chat/attachments/${encodeURIComponent(id)}`, bearer(token));
