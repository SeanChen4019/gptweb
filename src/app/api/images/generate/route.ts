import { randomUUID } from "crypto";
import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";

import { NextRequest, NextResponse } from "next/server";

import {
  resolvePublicUrlPath,
  stringifyAttachments,
  summarizeAttachments,
  type StoredAttachment,
} from "@/lib/attachments";
import { registerLocalFile } from "@/lib/file-registry";
import { prisma } from "@/lib/prisma";
import { buildProjectSystemContext } from "@/lib/project-cache";
import { getApiConfig, getSettings } from "@/lib/settings";
import { buildConversationTitle } from "@/lib/titles";

export const runtime = "nodejs";

type ImagePayload = {
  conversationId?: string | null;
  projectId?: string | null;
  prompt?: string;
  attachments?: StoredAttachment[];
  model?: string;
  size?: string;
  quality?: "low" | "medium" | "high" | "auto";
};

function extensionFromContentType(contentType: string) {
  if (contentType.includes("jpeg") || contentType.includes("jpg")) {
    return "jpg";
  }
  if (contentType.includes("webp")) {
    return "webp";
  }
  return "png";
}

type JsonObject = Record<string, unknown>;

const IMAGE_GENERATION_TIMEOUT_MS = 5 * 60 * 1000;
const IMAGE_EDIT_TIMEOUT_MS = 10 * 60 * 1000;

function parseJsonText(text: string): JsonObject | null {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as JsonObject) : null;
  } catch {
    return null;
  }
}

function getErrorMessage(result: JsonObject | null) {
  const error = result?.error;
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    return typeof message === "string" ? message : "";
  }
  return "";
}

function getArrayProperty(object: JsonObject, key: string) {
  const value = object[key];
  return Array.isArray(value) ? value : [];
}

function combineAbortSignals(signal: AbortSignal, timeoutMs: number) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return AbortSignal.any([signal, timeoutSignal]);
}

function normalizeImageError(error: unknown) {
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return "图片接口响应超时。参考图生成会调用图片编辑接口，通常比普通文生图更慢；如果多次出现，请换小一点的参考图，或确认当前中转 API 是否支持 /images/edits。";
  }

  if (error instanceof DOMException && error.name === "AbortError") {
    return "图片生成请求已被中止。";
  }

  if (error instanceof Error && /aborted due to timeout/i.test(error.message)) {
    return "图片接口响应超时。参考图生成可能仍在上游排队，建议换小图重试，或确认中转 API 是否支持图片编辑接口。";
  }

  return error instanceof Error ? error.message : "Unknown image generation error.";
}

function summarizeNonJsonResponse(text: string) {
  const stripped = text
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return (stripped || text).slice(0, 600);
}

async function saveImageFromUrl(url: string) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Image download failed: ${response.status}`);
  }

  const contentType = response.headers.get("content-type") || "image/png";
  const ext = extensionFromContentType(contentType);
  const bytes = Buffer.from(await response.arrayBuffer());
  const filename = `${randomUUID()}.${ext}`;
  const dir = path.join(process.cwd(), "public", "generated-images");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, filename), bytes);

  return `/generated-images/${filename}`;
}

function mimeTypeForImage(attachment: StoredAttachment) {
  if (attachment.mimeType?.startsWith("image/")) {
    return attachment.mimeType;
  }

  const ext = path.extname(attachment.name || attachment.url).toLowerCase();
  const mimeMap: Record<string, string> = {
    ".gif": "image/gif",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
  };
  return mimeMap[ext] || "image/png";
}

function decodeText(buffer: Buffer) {
  return new TextDecoder("utf-8", { fatal: false })
    .decode(buffer.subarray(0, 120000))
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

function extractedTextForAttachment(attachment: StoredAttachment, buffer: Buffer) {
  if (attachment.kind === "zip") {
    return listZipEntries(buffer);
  }
  if (attachment.kind === "text" || attachment.kind === "code") {
    return decodeText(buffer);
  }
  return "";
}

async function localImageToBlob(attachment: StoredAttachment) {
  try {
    const bytes = await readFile(resolvePublicUrlPath(attachment.url));
    return {
      blob: new Blob([bytes], { type: mimeTypeForImage(attachment) }),
      filename: attachment.name || path.basename(attachment.url),
    };
  } catch {
    return null;
  }
}

async function enrichAttachmentText(attachments: StoredAttachment[]) {
  const enriched = await Promise.all(
    attachments.map(async (attachment) => {
      if (
        attachment.extractedText ||
        attachment.linkOnly !== true ||
        attachment.kind === "image" ||
        attachment.kind === "file"
      ) {
        return attachment;
      }

      try {
        const bytes = await readFile(resolvePublicUrlPath(attachment.url));
        const text = extractedTextForAttachment(attachment, bytes);
        return text ? { ...attachment, extractedText: text } : attachment;
      } catch {
        return attachment;
      }
    }),
  );

  return enriched;
}

function buildEffectivePrompt({
  prompt,
  attachments,
  projectContext,
}: {
  prompt: string;
  attachments: StoredAttachment[];
  projectContext: string;
}) {
  const attachmentSummary = summarizeAttachments(
    attachments.filter((attachment) => attachment.kind !== "image"),
  );

  return [
    prompt || "根据上传的参考材料生成图片。",
    attachmentSummary
      ? `Reference files for the image request:\n${attachmentSummary}`
      : "",
    projectContext ? `Project shared context:\n${projectContext}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function callImageApi({
  baseURL,
  apiKey,
  model,
  prompt,
  size,
  quality,
  referenceImages,
  signal,
}: {
  baseURL: string;
  apiKey: string;
  model: string;
  prompt: string;
  size: string;
  quality: "low" | "medium" | "high" | "auto";
  referenceImages: StoredAttachment[];
  signal: AbortSignal;
}) {
  if (!referenceImages.length) {
    return fetch(`${baseURL}/images/generations`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        prompt,
        n: 1,
        size,
        quality,
        output_format: "png",
        response_format: "b64_json",
        background: "auto",
      }),
      signal: combineAbortSignals(signal, IMAGE_GENERATION_TIMEOUT_MS),
    });
  }

  const formData = new FormData();
  formData.set("model", model);
  formData.set("prompt", prompt);
  formData.set("n", "1");
  formData.set("size", size);
  formData.set("response_format", "b64_json");

  if (quality !== "auto") {
    formData.set("quality", quality);
  }

  let appendedImages = 0;
  for (const attachment of referenceImages) {
    const image = await localImageToBlob(attachment);
    if (!image) {
      continue;
    }
    formData.append("image", image.blob, image.filename);
    appendedImages += 1;
  }

  if (!appendedImages) {
    throw new Error("参考图片文件不存在或无法读取，请重新上传。");
  }

  return fetch(`${baseURL}/images/edits`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: formData,
    signal: combineAbortSignals(signal, IMAGE_EDIT_TIMEOUT_MS),
  });
}

async function saveImageFromBase64(b64: string, outputFormat = "png") {
  const filename = `${randomUUID()}.${outputFormat}`;
  const dir = path.join(process.cwd(), "public", "generated-images");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, filename), Buffer.from(b64, "base64"));

  return `/generated-images/${filename}`;
}

export async function POST(request: NextRequest) {
  try {
    const payload = (await request.json()) as ImagePayload;
    const prompt = payload.prompt?.trim();
    const attachments = await enrichAttachmentText(
      Array.isArray(payload.attachments) ? payload.attachments : [],
    );
    const referenceImages = attachments.filter((a) => a.kind === "image" && a.url);

    if (!prompt && attachments.length === 0) {
      return NextResponse.json({ error: "Missing prompt or attachment" }, { status: 400 });
    }

    const settings = await getSettings();
    const model = payload.model || settings.imageModel;
    const size = payload.size || settings.imageSize;
    const quality = payload.quality || settings.imageQuality;

    const conversationTitle = prompt
      ? `图片：${buildConversationTitle(prompt)}`
      : `图片：${buildConversationTitle(referenceImages[0]?.name || "参考图")}`;

    const conversation = payload.conversationId
      ? await prisma.conversation.findUnique({
          where: { id: payload.conversationId },
          include: { project: true },
        })
      : await prisma.conversation.create({
          data: {
            title: conversationTitle,
            projectId: payload.projectId || undefined,
          },
          include: { project: true },
        });

    if (!conversation) {
      throw new Error("Conversation not found.");
    }

    const project =
      conversation.project ||
      (payload.projectId
        ? await prisma.project.findUnique({ where: { id: payload.projectId } })
        : null);
    const projectContext = project ? buildProjectSystemContext(project) : "";
    const basePrompt = prompt || "根据上传的参考材料生成图片";
    const effectivePrompt = buildEffectivePrompt({
      prompt: basePrompt,
      attachments,
      projectContext,
    });

    const userMessage = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        role: "user",
        content: prompt ? `生成图片：${prompt}` : "参考图片生成",
        attachments: stringifyAttachments(attachments),
        status: "completed",
      },
    });

    if (conversation.title === "新对话") {
      await prisma.conversation.update({
        where: { id: conversation.id },
        data: { title: conversationTitle },
      });
    }

    const config = await getApiConfig();
    const imageResponse = await callImageApi({
      baseURL: config.baseURL,
      apiKey: config.apiKey,
      model,
      prompt: effectivePrompt,
      size,
      quality,
      referenceImages,
      signal: request.signal,
    });

    const responseText = await imageResponse.text();
    const result = parseJsonText(responseText);

    if (!imageResponse.ok) {
      throw new Error(
        getErrorMessage(result) ||
          `Image API returned ${imageResponse.status}: ${summarizeNonJsonResponse(responseText)}`,
      );
    }

    if (!result) {
      throw new Error(
        `Image API returned a non-JSON response: ${summarizeNonJsonResponse(responseText)}`,
      );
    }

    const image = getArrayProperty(result, "data")[0] as JsonObject | undefined;
    if (!image) {
      throw new Error("Image API returned no image.");
    }

    const b64Json = typeof image.b64_json === "string" ? image.b64_json : "";
    const remoteUrl = typeof image.url === "string" ? image.url : "";
    const imageUrl = b64Json
      ? await saveImageFromBase64(b64Json, "png")
      : remoteUrl
        ? await saveImageFromUrl(remoteUrl)
        : "";

    if (!imageUrl) {
      throw new Error("Unrecognized image API response.");
    }

    const imageAttachment: StoredAttachment = {
      id: randomUUID(),
      name: imageUrl.split("/").pop() || "generated-image.png",
      size: 0,
      mimeType: "image/png",
      kind: "image",
      url: imageUrl,
      createdAt: new Date().toISOString(),
    };
    await registerLocalFile({ attachment: imageAttachment, source: "generated" });

    const assistantMessage = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        role: "assistant",
        content: `已生成并保存到本地：${basePrompt}`,
        attachments: stringifyAttachments([imageAttachment]),
        status: "completed",
        model,
      },
    });

    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { updatedAt: new Date() },
    });

    return NextResponse.json({
      conversation: { ...conversation, project },
      imageUrl,
      userMessage,
      assistantMessage,
    });
  } catch (error) {
    const message = normalizeImageError(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
