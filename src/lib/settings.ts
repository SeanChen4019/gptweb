import { prisma } from "@/lib/prisma";

export type AppSettings = {
  model: string;
  reasoningEffort: "none" | "minimal" | "low" | "medium" | "high" | "xhigh";
  imageModel: string;
  imageSize: string;
  imageQuality: "low" | "medium" | "high" | "auto";
  systemPrompt: string;
  theme: "light" | "dark";
  apiBaseUrl: string;
  apiKeyConfigured: boolean;
};

const DEFAULT_SETTINGS: AppSettings = {
  model: process.env.DEFAULT_MODEL || "gpt-5.5",
  reasoningEffort: "medium",
  imageModel: "gpt-image-2",
  imageSize: "1024x1024",
  imageQuality: "low",
  systemPrompt: "You are a helpful assistant. Answer clearly and practically.",
  theme: "dark",
  apiBaseUrl: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
  apiKeyConfigured: Boolean(process.env.OPENAI_API_KEY),
};

const REASONING_EFFORTS = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

const IMAGE_QUALITIES = new Set(["low", "medium", "high", "auto"]);

export async function getSettings(): Promise<AppSettings> {
  const rows = await prisma.setting.findMany();
  const map = new Map(rows.map((row) => [row.key, row.value]));

  return {
    model: map.get("model") || DEFAULT_SETTINGS.model,
    reasoningEffort: REASONING_EFFORTS.has(map.get("reasoningEffort") || "")
      ? (map.get("reasoningEffort") as AppSettings["reasoningEffort"])
      : DEFAULT_SETTINGS.reasoningEffort,
    imageModel: map.get("imageModel") || DEFAULT_SETTINGS.imageModel,
    imageSize: map.get("imageSize") || DEFAULT_SETTINGS.imageSize,
    imageQuality: IMAGE_QUALITIES.has(map.get("imageQuality") || "")
      ? (map.get("imageQuality") as AppSettings["imageQuality"])
      : DEFAULT_SETTINGS.imageQuality,
    systemPrompt: map.get("systemPrompt") || DEFAULT_SETTINGS.systemPrompt,
    theme: map.get("theme") === "light" ? "light" : DEFAULT_SETTINGS.theme,
    apiBaseUrl: map.get("apiBaseUrl") || DEFAULT_SETTINGS.apiBaseUrl,
    apiKeyConfigured: Boolean(map.get("apiKey") || process.env.OPENAI_API_KEY),
  };
}

export async function getApiConfig() {
  const rows = await prisma.setting.findMany({
    where: { key: { in: ["apiKey", "apiBaseUrl"] } },
  });
  const map = new Map(rows.map((row) => [row.key, row.value]));
  const apiKey = map.get("apiKey") || process.env.OPENAI_API_KEY;

  if (!apiKey) {
    throw new Error("缺少 API Key，请在设置里填写中转 API Key。");
  }

  return {
    apiKey,
    baseURL: map.get("apiBaseUrl") || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
  };
}

type SettingsUpdate = Partial<Omit<AppSettings, "apiKeyConfigured">> & {
  apiKey?: string;
};

export async function updateSettings(input: SettingsUpdate) {
  const entries = Object.entries(input).filter(
    ([key, value]) =>
      key !== "apiKeyConfigured" && typeof value === "string" && value.trim() !== "",
  );

  await prisma.$transaction(
    entries.map(([key, value]) =>
      prisma.setting.upsert({
        where: { key },
        create: { key, value: value.trim() },
        update: { value: value.trim() },
      }),
    ),
  );

  return getSettings();
}
