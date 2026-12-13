import { ReferencesInfo, SecretFinding, TaggedFile, UploadedFile } from "../../../api";

export interface DraftAttachment {
  /** Local key; the server id arrives once the upload finishes. */
  key: string;
  name: string;
  size: number;
  type: string;
  status: "uploading" | "ready" | "error";
  progress: number;
  id?: string;
  error?: string;
  /** What looks like a secret in the file, found when it was uploaded. */
  findings?: SecretFinding[];
  /** Object URL for an image thumbnail. */
  preview?: string;
  /** Where it came from, when it was not an upload: the application's library, or a link. */
  origin?: "library" | "link";
}

export interface ReferenceServices {
  list: (application: string) => Promise<ReferencesInfo>;
  attach: (application: string, name: string) => Promise<UploadedFile>;
  fetchLink: (url: string) => Promise<UploadedFile>;
  keep: (application: string, attachmentId: string, title: string) => Promise<unknown>;
}

export interface ContextServices {
  /** The application's reference library, links, and design system. Absent on an older server. */
  references?: ReferenceServices;
  search: (application: string, query: string, signal: AbortSignal) => Promise<{ files: TaggedFile[]; missing: string[] }>;
  upload: (file: File, onProgress: (fraction: number) => void) => { done: Promise<UploadedFile>; cancel: () => void };
  remove: (id: string) => Promise<unknown>;
  /** Checks typed text for secrets. Absent on an older server. */
  scan?: (text: string, application?: string) => Promise<{ mode: "confirm" | "block" | "mask" | "off"; findings: SecretFinding[] }>;
}

export interface ContextLimits {
  maxAttachmentBytes: number;
  maxAttachments: number;
  maxTaggedFiles: number;
  maxNotesLength: number;
}

export const defaultLimits: ContextLimits = { maxAttachmentBytes: 15 * 1024 * 1024, maxAttachments: 10, maxTaggedFiles: 40, maxNotesLength: 20_000 };

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Number((bytes / 1024 / 1024).toFixed(1))} MB`;
}
