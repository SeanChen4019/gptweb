import { randomUUID } from "crypto";
import { mkdir, writeFile } from "fs/promises";
import path from "path";

import { NextRequest, NextResponse } from "next/server";

import type { AttachmentKind, StoredAttachment } from "@/lib/attachments";
import { registerLocalFile } from "@/lib/file-registry";

export const runtime = "nodejs";

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_EXTRACTED_CHARS = 120000;

const CODE_EXTENSIONS = new Set([
  ".bat",
  ".c",
  ".conf",
  ".cpp",
  ".cs",
  ".css",
  ".go",
  ".h",
  ".html",
  ".java",
  ".js",
  ".json",
  ".jsx",
  ".log",
  ".md",
  ".php",
  ".ps1",
  ".py",
  ".rb",
  ".rs",
  ".scss",
  ".sh",
  ".sql",
  ".ts",
  ".tsx",
  ".vue",
  ".xml",
  ".yaml",
  ".yml",
]);

function safeFilename(name: string) {
  const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim();
  return cleaned || "uploaded-file";
}

function extensionOf(name: string) {
  return path.extname(name).toLowerCase();
}

function detectKind(file: File): AttachmentKind {
  const ext = extensionOf(file.name);
  if (file.type.startsWith("image/")) {
    return "image";
  }
  if (ext === ".zip" || file.type.includes("zip")) {
    return "zip";
  }
  if (CODE_EXTENSIONS.has(ext)) {
    return "code";
  }
  if (file.type.startsWith("text/")) {
    return "text";
  }
  return "file";
}

function decodeText(buffer: Buffer) {
  return new TextDecoder("utf-8", { fatal: false })
    .decode(buffer.subarray(0, MAX_EXTRACTED_CHARS))
    .replace(/\u0000/g, "")
    .trim();
}

function listZipEntries(buffer: Buffer) {
  const eocdSignature = 0x06054b50;
  const centralSignature = 0x02014b50;
  const start = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;

  for (let offset = buffer.length - 22; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === eocdSignature) {
      eocdOffset = offset;
      break;
    }
  }

  if (eocdOffset < 0) {
    return "";
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  let offset = buffer.readUInt32LE(eocdOffset + 16);
  const names: string[] = [];

  for (let index = 0; index < totalEntries && index < 120; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== centralSignature) {
      break;
    }

    const filenameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const nameStart = offset + 46;
    const nameEnd = nameStart + filenameLength;
    names.push(buffer.subarray(nameStart, nameEnd).toString("utf8"));
    offset = nameEnd + extraLength + commentLength;
  }

  if (!names.length) {
    return "";
  }

  const suffix = totalEntries > names.length ? `\n...and ${totalEntries - names.length} more` : "";
  return `ZIP file list:\n${names.join("\n")}${suffix}`;
}

function extractedTextFor(kind: AttachmentKind, buffer: Buffer) {
  if (kind === "text" || kind === "code") {
    return decodeText(buffer);
  }
  if (kind === "zip") {
    return listZipEntries(buffer);
  }
  return "";
}

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const files = formData.getAll("files").filter((item): item is File => item instanceof File);

    if (!files.length) {
      return NextResponse.json({ error: "No files uploaded." }, { status: 400 });
    }

    const dir = path.join(process.cwd(), "public", "uploads");
    await mkdir(dir, { recursive: true });

    const attachments: StoredAttachment[] = [];

    for (const file of files) {
      if (file.size > MAX_FILE_BYTES) {
        return NextResponse.json(
          { error: `${file.name} is larger than 50MB.` },
          { status: 400 },
        );
      }

      const originalName = safeFilename(file.name);
      const ext = extensionOf(originalName);
      const storedName = `${randomUUID()}${ext || ".bin"}`;
      const bytes = Buffer.from(await file.arrayBuffer());
      const kind = detectKind(file);

      await writeFile(path.join(dir, storedName), bytes);

      const attachment: StoredAttachment = {
        id: randomUUID(),
        name: originalName,
        size: file.size,
        mimeType: file.type || "application/octet-stream",
        kind,
        url: `/uploads/${storedName}`,
        extractedText: extractedTextFor(kind, bytes) || undefined,
        createdAt: new Date().toISOString(),
      };

      attachments.push(attachment);
      await registerLocalFile({ attachment, source: "uploaded" });
    }

    return NextResponse.json({ attachments });
  } catch (error) {
    const message = error instanceof Error ? error.message : "File upload failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
