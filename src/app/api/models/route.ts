import OpenAI from "openai";
import { NextResponse } from "next/server";

import { getApiConfig } from "@/lib/settings";

export const runtime = "nodejs";

const FALLBACK_MODELS = [
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.1",
  "gpt-5",
  "claude-sonnet-4-5-20250929",
  "claude-haiku-4-5-20251001",
  "gemini-3-flash",
];

const FALLBACK_IMAGE_MODELS = ["gpt-image-2"];
const TEST_PROMPT = "请只回复 OK";

async function getOpenAIClient() {
  const config = await getApiConfig();
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
  });
}

export async function GET() {
  try {
    const { models, imageModels } = await listModels();
    return NextResponse.json({
      models,
      imageModels,
    });
  } catch {
    return NextResponse.json({
      models: FALLBACK_MODELS,
      imageModels: FALLBACK_IMAGE_MODELS,
    });
  }
}

export async function POST() {
  try {
    const { models, imageModels } = await listModels();
    const modelChecks = await testModels(models);
    const usableModels = modelChecks
      .filter((item) => item.ok)
      .map((item) => item.id);

    return NextResponse.json({
      models: usableModels.length ? usableModels : models,
      allModels: models,
      imageModels,
      modelChecks,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "模型检测失败";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

async function listModels() {
  const client = await getOpenAIClient();
  const response = await client.models.list();
  const allIds = response.data.map((model) => model.id);
  const imageModels = allIds
    .filter((id) => id.includes("image"))
    .sort((a, b) => a.localeCompare(b));
  const ids = allIds.filter((id) => !id.includes("image") && !id.includes("embedding"));

  const preferred = FALLBACK_MODELS.filter((id) => ids.includes(id));
  const rest = ids
    .filter((id) => !preferred.includes(id))
    .sort((a, b) => a.localeCompare(b));

  return {
    models: [...preferred, ...rest],
    imageModels: imageModels.length ? imageModels : FALLBACK_IMAGE_MODELS,
  };
}

async function testModels(models: string[]) {
  const results: Array<{
    id: string;
    ok: boolean;
    message: string;
    latencyMs: number;
  }> = [];

  for (const model of models) {
    results.push(await testModel(model));
  }

  return results;
}

async function testModel(model: string) {
  const start = Date.now();

  try {
    const config = await getApiConfig();
    const response = await fetch(`${config.baseURL}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: TEST_PROMPT }],
        stream: false,
      }),
    });

    const text = await response.text();
    if (!response.ok) {
      return {
        id: model,
        ok: false,
        message: extractErrorMessage(text) || `HTTP ${response.status}`,
        latencyMs: Date.now() - start,
      };
    }

    const parsed = JSON.parse(text) as {
      choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
    };
    const content = extractText(parsed.choices?.[0]?.message?.content || parsed.choices?.[0]?.text);

    return {
      id: model,
      ok: Boolean(content.trim()),
      message: content.trim() ? "OK" : "返回为空",
      latencyMs: Date.now() - start,
    };
  } catch (error) {
    return {
      id: model,
      ok: false,
      message: error instanceof Error ? error.message : "检测失败",
      latencyMs: Date.now() - start,
    };
  }
}

function extractErrorMessage(text: string) {
  try {
    const parsed = JSON.parse(text) as {
      error?: string | { message?: string; code?: string; type?: string };
    };
    if (typeof parsed.error === "string") {
      return parsed.error;
    }
    return parsed.error?.message || parsed.error?.code || parsed.error?.type || text;
  } catch {
    return text;
  }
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
