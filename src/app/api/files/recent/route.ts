import { NextRequest, NextResponse } from "next/server";

import { listRecentFiles } from "@/lib/file-registry";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const limitParam = Number(request.nextUrl.searchParams.get("limit") || 40);
  const limit = Number.isFinite(limitParam) ? Math.min(80, Math.max(1, limitParam)) : 40;
  const files = await listRecentFiles(limit);

  return NextResponse.json({ files });
}
