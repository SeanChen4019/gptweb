import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET() {
  const projects = await prisma.project.findMany({
    orderBy: { updatedAt: "desc" },
    include: {
      _count: {
        select: { conversations: true },
      },
    },
  });

  return NextResponse.json({ projects });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const name =
    typeof body.name === "string" && body.name.trim()
      ? body.name.trim()
      : "新项目";

  const project = await prisma.project.create({
    data: {
      name,
      context: typeof body.context === "string" ? body.context : "",
      contextCache:
        typeof body.contextCache === "string" ? body.contextCache : "",
    },
  });

  return NextResponse.json({ project });
}
