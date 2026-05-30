import { NextRequest, NextResponse } from "next/server";

import { getSettings, updateSettings } from "@/lib/settings";

export const runtime = "nodejs";

export async function GET() {
  const settings = await getSettings();
  return NextResponse.json({ settings });
}

export async function PATCH(request: NextRequest) {
  const body = await request.json();
  const settings = await updateSettings({
    model: typeof body.model === "string" ? body.model : undefined,
    reasoningEffort:
      typeof body.reasoningEffort === "string" ? body.reasoningEffort : undefined,
    imageModel: typeof body.imageModel === "string" ? body.imageModel : undefined,
    imageSize: typeof body.imageSize === "string" ? body.imageSize : undefined,
    imageQuality:
      typeof body.imageQuality === "string" ? body.imageQuality : undefined,
    systemPrompt:
      typeof body.systemPrompt === "string" ? body.systemPrompt : undefined,
    theme: body.theme === "light" || body.theme === "dark" ? body.theme : undefined,
    apiBaseUrl: typeof body.apiBaseUrl === "string" ? body.apiBaseUrl : undefined,
    apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
  });

  return NextResponse.json({ settings });
}
