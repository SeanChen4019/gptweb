import OpenAI from "openai";

import { prisma } from "@/lib/prisma";

const MAX_CACHE_CHARS = 9000;
const MAX_TURN_CHARS = 4500;

export function compactMessageForPrompt(content: string) {
  return content
    .replace(/!\[[^\]]*]\([^)]+\)/g, "[generated image omitted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TURN_CHARS);
}

export function buildProjectSystemContext(project: {
  context?: string | null;
  contextCache?: string | null;
}) {
  const blocks = [
    project.context?.trim()
      ? `Project instructions:\n${project.context.trim()}`
      : "",
    project.contextCache?.trim()
      ? `Compressed project memory cache:\n${project.contextCache.trim()}`
      : "",
  ].filter(Boolean);

  return blocks.join("\n\n");
}

export async function updateProjectContextCache({
  openai,
  projectId,
  model,
  userContent,
  assistantContent,
}: {
  openai: OpenAI;
  projectId: string;
  model: string;
  userContent: string;
  assistantContent: string;
}) {
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) {
    return null;
  }

  const previousCache = project.contextCache || "";
  const newTurn = [
    `User: ${compactMessageForPrompt(userContent)}`,
    `Assistant: ${compactMessageForPrompt(assistantContent)}`,
  ].join("\n");

  const response = await openai.chat.completions.create({
    model,
    messages: [
      {
        role: "system",
        content:
          "Update a compact project memory cache. Preserve durable facts, decisions, user preferences, terminology, constraints, open tasks, and reusable context. Remove duplicates, transient chatter, and low-value details. Keep it concise and directly useful for future conversations. Do not include chain-of-thought.",
      },
      {
        role: "user",
        content: [
          "Existing cache:",
          previousCache || "(empty)",
          "",
          "New project turn:",
          newTurn,
          "",
          `Return the replacement cache in ${MAX_CACHE_CHARS} characters or less.`,
        ].join("\n"),
      },
    ],
    ...(model.toLowerCase().startsWith("gpt-5") ? { reasoning_effort: "none" as const } : {}),
    max_completion_tokens: 1200,
  });

  const nextCache =
    response.choices[0]?.message?.content?.trim().slice(0, MAX_CACHE_CHARS) ||
    previousCache;

  return prisma.project.update({
    where: { id: projectId },
    data: {
      contextCache: nextCache,
      contextCacheUpdatedAt: new Date(),
    },
  });
}
