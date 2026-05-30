import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { NextRequest } from "next/server";

import {
  imageAttachmentToDataUrl,
  parseAttachments,
  stringifyAttachments,
  summarizeAttachments,
  type StoredAttachment,
} from "@/lib/attachments";
import {
  formatMessageForPrompt,
  prepareConversationContext,
} from "@/lib/conversation-cache";
import { prisma } from "@/lib/prisma";
import {
  buildProjectSystemContext,
  compactMessageForPrompt,
  updateProjectContextCache,
} from "@/lib/project-cache";
import { getApiConfig, getSettings } from "@/lib/settings";
import { buildConversationTitle } from "@/lib/titles";

export const runtime = "nodejs";

const encoder = new TextEncoder();

function sse(event: string, data: unknown) {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function getOpenAIClient() {
  const config = await getApiConfig();
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
  });
}

async function createChatCompletionStream({
  body,
  signal,
}: {
  body: Record<string, unknown>;
  signal: AbortSignal;
}) {
  const config = await getApiConfig();
  const response = await fetch(`${config.baseURL}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) {
    const errorText = await response.text();
    try {
      const parsed = JSON.parse(errorText) as { error?: { message?: string } | string };
      const message =
        typeof parsed.error === "string" ? parsed.error : parsed.error?.message;
      throw new Error(message || errorText || "Chat completion failed.");
    } catch {
      throw new Error(errorText || `Chat completion failed: ${response.status}`);
    }
  }

  if (!response.body) {
    throw new Error("Chat completion returned no response body.");
  }

  return response.body.getReader();
}

function parseStreamData(buffer: string) {
  const chunks = buffer.split("\n\n");
  const rest = chunks.pop() || "";
  const data: string[] = [];

  for (const chunk of chunks) {
    const lines = chunk
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("data:"));
    const payload = lines.map((line) => line.slice(5).trim()).join("\n");
    if (payload) {
      data.push(payload);
    }
  }

  return { data, rest };
}

function extractDeltaText(event: unknown) {
  const choice = (event as { choices?: Array<Record<string, unknown>> }).choices?.[0];
  if (!choice) {
    return "";
  }

  const delta = choice.delta as Record<string, unknown> | undefined;
  const candidates = [
    delta?.content,
    delta?.text,
    choice.text,
    (choice.message as Record<string, unknown> | undefined)?.content,
  ];

  for (const candidate of candidates) {
    const text = extractText(candidate);
    if (text) {
      return text;
    }
  }

  return "";
}

function extractText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }
        if (item && typeof item === "object") {
          const record = item as Record<string, unknown>;
          return extractText(record.text) || extractText(record.content);
        }
        return "";
      })
      .join("");
  }

  return "";
}

type ChatPayload = {
  conversationId?: string | null;
  projectId?: string | null;
  content?: string;
  attachments?: StoredAttachment[];
  model?: string;
  reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh";
  systemPrompt?: string;
};

function supportsReasoningEffort(model: string) {
  const normalized = model.toLowerCase();
  return (
    normalized.startsWith("gpt-5") ||
    normalized.startsWith("o1") ||
    normalized.startsWith("o3") ||
    normalized.startsWith("o4")
  );
}

function compactMessageWithAttachments(content: string, attachments: StoredAttachment[]) {
  const attachmentSummary = summarizeAttachments(attachments);
  return compactMessageForPrompt(
    [content, attachmentSummary ? `Attached files:\n${attachmentSummary}` : ""]
      .filter(Boolean)
      .join("\n\n"),
  );
}

async function buildCurrentUserContent(content: string, attachments: StoredAttachment[]) {
  const text = compactMessageWithAttachments(content, attachments);
  const imageParts = await Promise.all(
    attachments
      .filter((attachment) => attachment.kind === "image")
      .map((attachment) => imageAttachmentToDataUrl(attachment).catch(() => null)),
  );
  const images = imageParts.filter(Boolean) as string[];

  if (!images.length) {
    return text;
  }

  return [
    { type: "text" as const, text },
    ...images.map((url) => ({ type: "image_url" as const, image_url: { url } })),
  ];
}

export async function POST(request: NextRequest) {
  const payload = (await request.json()) as ChatPayload;
  const content = payload.content?.trim();
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];

  if (!content && attachments.length === 0) {
    return new Response("Missing content", { status: 400 });
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let assistantText = "";
      let conversationId = payload.conversationId || "";
      let responseId: string | undefined;
      let model = payload.model || "";

      try {
        const settings = await getSettings();
        model = model || settings.model;
        const reasoningEffort =
          payload.reasoningEffort || settings.reasoningEffort || "medium";
        const systemPrompt = payload.systemPrompt ?? settings.systemPrompt;

        const conversation = conversationId
          ? await prisma.conversation.findUnique({
              where: { id: conversationId },
              include: {
                project: true,
                messages: { orderBy: { createdAt: "asc" } },
              },
            })
          : await prisma.conversation.create({
              data: {
                title: buildConversationTitle(content || attachments[0]?.name || "文件上传"),
                projectId: payload.projectId || undefined,
              },
              include: {
                project: true,
                messages: true,
              },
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

        conversationId = conversation.id;
        controller.enqueue(
          sse("conversation", { conversation: { ...conversation, project } }),
        );

        const userMessage = await prisma.message.create({
          data: {
            conversationId,
            role: "user",
            content: content || "请查看我上传的文件。",
            attachments: stringifyAttachments(attachments),
            status: "completed",
          },
        });
        controller.enqueue(sse("user", { message: userMessage }));

        if (conversation.title === "新对话") {
          await prisma.conversation.update({
            where: { id: conversationId },
            data: { title: buildConversationTitle(content || attachments[0]?.name || "文件上传") },
          });
        }

        const openai = await getOpenAIClient();
        const conversationContext = await prepareConversationContext({
          openai,
          conversation,
          messages: [...conversation.messages, userMessage],
          model,
        });
        const effectiveSystemPrompt = [systemPrompt, projectContext, conversationContext.contextBlock]
          .filter(Boolean)
          .join("\n\n");

        const history: ChatCompletionMessageParam[] = [];
        for (const message of conversationContext.messages) {
          const messageAttachments = parseAttachments(message.attachments);
          if (message.role === "user") {
            history.push({
              role: "user",
              content:
                message.id === userMessage.id
                  ? await buildCurrentUserContent(message.content, messageAttachments)
                  : compactMessageWithAttachments(message.content, messageAttachments),
            });
          } else {
            history.push({
              role: "assistant",
              content: formatMessageForPrompt(message),
            });
          }
        }

        const chatBody = {
          model,
          messages: [
            ...(effectiveSystemPrompt
              ? [{ role: "system" as const, content: effectiveSystemPrompt }]
              : []),
            ...history,
          ],
          ...(supportsReasoningEffort(model)
            ? { reasoning_effort: reasoningEffort }
            : {}),
          stream: true,
        };
        let reader: ReadableStreamDefaultReader<Uint8Array>;
        try {
          reader = await createChatCompletionStream({
            body: chatBody,
            signal: request.signal,
          });
        } catch (error) {
          if (!("reasoning_effort" in chatBody)) {
            throw error;
          }

          const retryBody = { ...chatBody };
          delete retryBody.reasoning_effort;
          reader = await createChatCompletionStream({
            body: retryBody,
            signal: request.signal,
          });
        }
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          const parsed = parseStreamData(buffer);
          buffer = parsed.rest;

          for (const item of parsed.data) {
            if (item === "[DONE]") {
              continue;
            }

            const event = JSON.parse(item) as { id?: string };
            if (event.id && !responseId) {
              responseId = event.id;
              controller.enqueue(sse("response", { id: responseId }));
            }

            const delta = extractDeltaText(event);
            if (delta) {
              assistantText += delta;
              controller.enqueue(sse("delta", { delta }));
            }
          }
        }

        const assistantMessage = await prisma.message.create({
          data: {
            conversationId,
            role: "assistant",
            content: assistantText || "(empty)",
            status: "completed",
            model,
            responseId,
          },
        });

        await prisma.conversation.update({
          where: { id: conversationId },
          data: { updatedAt: new Date() },
        });

        if (project?.id && assistantText.trim()) {
          await updateProjectContextCache({
            openai,
            projectId: project.id,
            model,
            userContent: compactMessageWithAttachments(userMessage.content, attachments),
            assistantContent: assistantText,
          }).catch(() => null);
        }

        controller.enqueue(sse("done", { message: assistantMessage }));
        controller.close();
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Unknown chat error.";

        if (assistantText && conversationId) {
          await prisma.message.create({
            data: {
              conversationId,
              role: "assistant",
              content: assistantText,
              status: "interrupted",
              model,
              responseId,
            },
          });
        }

        controller.enqueue(sse("error", { message }));
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
    },
  });
}
