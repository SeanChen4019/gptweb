import { readFile } from "fs/promises";
import path from "path";

export type AttachmentKind = "image" | "text" | "code" | "zip" | "file";

export type StoredAttachment = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  kind: AttachmentKind;
  url: string;
  extractedText?: string;
  linkOnly?: boolean;
  createdAt: string;
};

const MAX_ATTACHMENT_PROMPT_CHARS = 12000;

export function parseAttachments(value: string | null | undefined): StoredAttachment[] {
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(isStoredAttachment) : [];
  } catch {
    return [];
  }
}

export function stringifyAttachments(attachments: StoredAttachment[]) {
  return JSON.stringify(attachments.map(normalizeAttachment));
}

export function summarizeAttachments(attachments: StoredAttachment[]) {
  if (!attachments.length) {
    return "";
  }

  return attachments
    .map((attachment, index) => {
      const lines = [
        `Attachment ${index + 1}: ${attachment.name}`,
        `Type: ${attachment.kind}${attachment.mimeType ? ` (${attachment.mimeType})` : ""}`,
        `Size: ${attachment.size} bytes`,
      ];

      if (attachment.linkOnly) {
        lines.push(`Local link: ${attachment.url}`);
      } else if (attachment.extractedText?.trim()) {
        lines.push(
          "Extracted content:",
          attachment.extractedText.trim().slice(0, MAX_ATTACHMENT_PROMPT_CHARS),
        );
      } else if (attachment.kind === "image") {
        lines.push("Image is attached for visual analysis when supported by the selected model.");
      } else {
        lines.push("File is saved locally; no text was extracted.");
      }

      return lines.join("\n");
    })
    .join("\n\n");
}

export async function imageAttachmentToDataUrl(attachment: StoredAttachment) {
  if (attachment.linkOnly || attachment.kind !== "image" || !attachment.url.startsWith("/uploads/")) {
    return null;
  }

  const filePath = resolvePublicUrlPath(attachment.url);
  const bytes = await readFile(filePath);
  const mimeType = attachment.mimeType || "image/png";
  return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

export function resolvePublicUrlPath(url: string) {
  const normalized = url.replaceAll("\\", "/");
  if (!normalized.startsWith("/uploads/") && !normalized.startsWith("/generated-images/")) {
    throw new Error("Unsupported local file URL.");
  }

  return path.join(process.cwd(), "public", ...normalized.split("/").filter(Boolean));
}

function normalizeAttachment(attachment: StoredAttachment): StoredAttachment {
  return {
    id: String(attachment.id),
    name: String(attachment.name),
    size: Number.isFinite(attachment.size) ? attachment.size : 0,
    mimeType: String(attachment.mimeType || ""),
    kind: attachment.kind || "file",
    url: String(attachment.url),
    extractedText:
      typeof attachment.extractedText === "string" ? attachment.extractedText : undefined,
    linkOnly: Boolean(attachment.linkOnly),
    createdAt: String(attachment.createdAt || new Date().toISOString()),
  };
}

function isStoredAttachment(value: unknown): value is StoredAttachment {
  if (!value || typeof value !== "object") {
    return false;
  }

  const item = value as Partial<StoredAttachment>;
  return (
    typeof item.id === "string" &&
    typeof item.name === "string" &&
    typeof item.url === "string" &&
    typeof item.kind === "string"
  );
}
