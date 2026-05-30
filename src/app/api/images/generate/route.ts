import { randomUUID } from "crypto";
import { mkdir, writeFile } from "fs/promises";
import path from "path";

import { NextRequest, NextResponse } from "next/server";

import { stringifyAttachments, type StoredAttachment } from "@/lib/attachments";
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
    if (!prompt) {
      return NextResponse.json({ error: "Missing prompt" }, { status: 400 });
    }

    const settings = await getSettings();
    const model = payload.model || settings.imageModel;
    const size = payload.size || settings.imageSize;
    const quality = payload.quality || settings.imageQuality;

    const conversation = payload.conversationId
      ? await prisma.conversation.findUnique({
          where: { id: payload.conversationId },
          include: { project: true },
        })
      : await prisma.conversation.create({
          data: {
            title: `图片：${buildConversationTitle(prompt)}`,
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
    const effectivePrompt = projectContext
      ? `${prompt}\n\nProject shared context:\n${projectContext}`
      : prompt;

    const userMessage = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        role: "user",
        content: `生成图片：${prompt}`,
        status: "completed",
      },
    });

    if (conversation.title === "新对话") {
      await prisma.conversation.update({
        where: { id: conversation.id },
        data: { title: `图片：${buildConversationTitle(prompt)}` },
      });
    }

    const config = await getApiConfig();
    const imageResponse = await fetch(`${config.baseURL}/images/generations`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        prompt: effectivePrompt,
        n: 1,
        size,
        quality,
        output_format: "png",
        response_format: "b64_json",
        background: "auto",
      }),
      signal: request.signal,
    });

    const result = await imageResponse.json();
    if (!imageResponse.ok) {
      throw new Error(result.error?.message || result.error || "Image generation failed.");
    }

    const image = result.data?.[0];
    if (!image) {
      throw new Error("Image API returned no image.");
    }

    const imageUrl = image.b64_json
      ? await saveImageFromBase64(image.b64_json, "png")
      : image.url
        ? await saveImageFromUrl(image.url)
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
        content: `已生成并保存到本地：${prompt}`,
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
    const message =
      error instanceof Error ? error.message : "Unknown image generation error.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
