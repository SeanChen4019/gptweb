import OpenAI from "openai";

import { parseAttachments, summarizeAttachments } from "@/lib/attachments";
import { prisma } from "@/lib/prisma";
import { compactMessageForPrompt } from "@/lib/project-cache";

const RECENT_PROMPT_MESSAGES = 10;
const MAX_CACHE_CHARS = 10000;

type CacheableConversation = {
  id: string;
  contextCache?: string | null;
  contextCacheMessageId?: string | null;
};

type CacheableMessage = {
  id: string;
  role: string;
  content: string;
  attachments?: string | null;
  model?: string | null;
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

export function formatMessageForPrompt(message: CacheableMessage) {
  const attachments = parseAttachments(message.attachments);
  const attachmentSummary = summarizeAttachments(attachments);
  const modelTag =
    message.role === "assistant" && message.model ? `Assistant model: ${message.model}` : "";

  return compactMessageForPrompt(
    [modelTag, message.content, attachmentSummary ? `Attached files:\n${attachmentSummary}` : ""]
      .filter(Boolean)
      .join("\n\n"),
  );
}

export async function prepareConversationContext({
  openai,
  conversation,
  messages,
  model,
}: {
  openai: OpenAI;
  conversation: CacheableConversation;
  messages: CacheableMessage[];
  model: string;
}) {
  const promptMessages = messages.filter(
    (message) => message.role === "user" || message.role === "assistant",
  );

  if (promptMessages.length <= RECENT_PROMPT_MESSAGES) {
    return {
      contextBlock: buildConversationContextBlock(conversation.contextCache),
      messages: promptMessages,
    };
  }

  const targetTailStart = Math.max(0, promptMessages.length - RECENT_PROMPT_MESSAGES);
  const targetCutoffIndex = targetTailStart - 1;

  const cache = await refreshConversationContextCache({
    openai,
    conversation,
    messages: promptMessages,
    model,
    targetCutoffIndex,
  }).catch(() => ({
    contextCache: conversation.contextCache || "",
    contextCacheMessageId: conversation.contextCacheMessageId || null,
  }));

  const cachedIndex = cache.contextCacheMessageId
    ? promptMessages.findIndex((message) => message.id === cache.contextCacheMessageId)
    : -1;
  const startIndex = cachedIndex >= 0 ? cachedIndex + 1 : targetTailStart;

  return {
    contextBlock: buildConversationContextBlock(cache.contextCache),
    messages: promptMessages.slice(startIndex),
  };
}

function buildConversationContextBlock(contextCache?: string | null) {
  return contextCache?.trim()
    ? `Compressed current conversation memory:\n${contextCache.trim()}`
    : "";
}

async function refreshConversationContextCache({
  openai,
  conversation,
  messages,
  model,
  targetCutoffIndex,
}: {
  openai: OpenAI;
  conversation: CacheableConversation;
  messages: CacheableMessage[];
  model: string;
  targetCutoffIndex: number;
}) {
  if (targetCutoffIndex < 0) {
    return {
      contextCache: conversation.contextCache || "",
      contextCacheMessageId: conversation.contextCacheMessageId || null,
    };
  }

  const cachedIndex = conversation.contextCacheMessageId
    ? messages.findIndex((message) => message.id === conversation.contextCacheMessageId)
    : -1;

  if (conversation.contextCache && cachedIndex >= targetCutoffIndex) {
    return {
      contextCache: conversation.contextCache,
      contextCacheMessageId: conversation.contextCacheMessageId || null,
    };
  }

  const startIndex = conversation.contextCache && cachedIndex >= 0 ? cachedIndex + 1 : 0;
  const newMessages = messages.slice(startIndex, targetCutoffIndex + 1);
  if (!newMessages.length) {
    return {
      contextCache: conversation.contextCache || "",
      contextCacheMessageId: conversation.contextCacheMessageId || null,
    };
  }

  const transcript = newMessages
    .map((message) => {
      const role =
        message.role === "assistant" && message.model
          ? `Assistant (${message.model})`
          : message.role === "assistant"
            ? "Assistant"
            : "User";
      return `${role}: ${formatMessageForPrompt(message)}`;
    })
    .join("\n\n");

  const response = await openai.chat.completions.create({
    model,
    messages: [
      {
        role: "system",
        content:
          "Update a compact, model-neutral memory for one conversation. Preserve the user's goals, constraints, files, decisions, important facts, unresolved questions, and useful prior assistant answers. Keep model provenance when it matters, for example when the user asks one model to critique another model's answer. Remove repetition and transient wording. Do not include chain-of-thought.",
      },
      {
        role: "user",
        content: [
          "Existing conversation memory:",
          conversation.contextCache || "(empty)",
          "",
          "New transcript to merge:",
          transcript,
          "",
          `Return the replacement memory in ${MAX_CACHE_CHARS} characters or less.`,
        ].join("\n"),
      },
    ],
    ...(supportsReasoningEffort(model) ? { reasoning_effort: "none" as const } : {}),
    max_completion_tokens: 1400,
  });

  const nextCache =
    response.choices[0]?.message?.content?.trim().slice(0, MAX_CACHE_CHARS) ||
    conversation.contextCache ||
    "";
  const nextMessageId = messages[targetCutoffIndex]?.id || conversation.contextCacheMessageId;

  await prisma.conversation.update({
    where: { id: conversation.id },
    data: {
      contextCache: nextCache,
      contextCacheMessageId: nextMessageId,
      contextCacheUpdatedAt: new Date(),
    },
  });

  return {
    contextCache: nextCache,
    contextCacheMessageId: nextMessageId,
  };
}
