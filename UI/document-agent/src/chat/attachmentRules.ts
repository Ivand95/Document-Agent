// src/chat/attachmentRules.ts
import type { Attachment, AttachmentLimits } from "../utils/api/attachments";

const MB = 1024 * 1024;

/** The backend's values today (app/attachments): used until GET /chat/attachments answers, or if it fails */
export const DEFAULT_LIMITS: AttachmentLimits = {
  max_bytes: 10 * MB,
  max_image_bytes: 5 * MB,
  max_per_user: 10,
  max_per_conversation: 5,
  max_images_per_conversation: 3,
  extensions: [".csv", ".docx", ".jpeg", ".jpg", ".md", ".pdf", ".png", ".pptx", ".txt", ".xlsx"],
};

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg"];

export type FileKind = Attachment["kind"];

export interface FileCounts {
  files: number;
  images: number;
}

/** ".pdf" for "Informe.PDF"; "" without one (a leading dot is a name, not an extension) */
export const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
};

export const kindOf = (name: string): FileKind => (IMAGE_EXTENSIONS.includes(extensionOf(name)) ? "image" : "document");

export const countKinds = (kinds: FileKind[]): FileCounts => ({
  files: kinds.length,
  images: kinds.filter((k) => k === "image").length,
});

const megabytes = (bytes: number) => Math.round(bytes / MB);

/** Why the file can't be attached (type or size), or null */
export const checkFile = (file: { name: string; size: number }, limits: AttachmentLimits): string | null => {
  if (!limits.extensions.includes(extensionOf(file.name))) return "Tipo de archivo no admitido.";
  const max = kindOf(file.name) === "image" ? limits.max_image_bytes : limits.max_bytes;
  return file.size > max ? `Supera el máximo de ${megabytes(max)} MB.` : null;
};

/** Each file's verdict (null: accepted). The per-conversation limits count `current` plus the files
 * accepted before it in this batch. */
export const checkBatch = (
  files: { name: string; size: number }[],
  limits: AttachmentLimits,
  current: FileCounts,
): (string | null)[] => {
  let { files: count, images } = current;
  const tooMany = `La conversación ya tiene el máximo de archivos (${limits.max_per_conversation}, de ellos ${limits.max_images_per_conversation} imágenes).`;
  return files.map((file) => {
    const problem = checkFile(file, limits);
    if (problem) return problem;
    const image = kindOf(file.name) === "image";
    if (count + 1 > limits.max_per_conversation || (image && images + 1 > limits.max_images_per_conversation)) return tooMany;
    count += 1;
    if (image) images += 1;
    return null;
  });
};

/** "850 KB", "2,4 MB" */
export const formatBytes = (bytes: number): string =>
  bytes < MB ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / MB).toFixed(1).replace(".", ",")} MB`;

/** What the user should know about how the file is used */
export const fileWarnings = (attachment: Pick<Attachment, "truncated" | "removed_sections">): string[] => {
  const warnings: string[] = [];
  if (attachment.truncated) warnings.push("Es muy largo: solo se usa la primera parte.");
  const n = attachment.removed_sections;
  if (n === 1) warnings.push("Se quitó 1 fragmento con instrucciones dirigidas al modelo.");
  else if (n > 1) warnings.push(`Se quitaron ${n} fragmentos con instrucciones dirigidas al modelo.`);
  return warnings;
};

/** A pasted screenshot comes as "image.png" (or nameless): name it after the time so several can coexist.
 * index (1-based, 0: none): its place among several pasted at once; from the 2nd on it is suffixed. */
export const pastedName = (file: { name: string; type: string }, now: Date, index = 0): string => {
  if (file.name && file.name !== "image.png") return file.name;
  const time = now.toTimeString().slice(0, 8).replace(/:/g, "-");
  const suffix = index > 1 ? `-${index}` : "";
  return `imagen-${time}${suffix}.${file.type === "image/jpeg" ? "jpg" : "png"}`;
};

/** The file input's accept attribute */
export const acceptAttr = (limits: AttachmentLimits): string => limits.extensions.join(",");
