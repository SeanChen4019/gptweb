import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const projectId = request.nextUrl.searchParams.get("projectId");
  const conversations = await prisma.conversation.findMany({
    where: {
      archived: false,
      ...(projectId ? { projectId } : { projectId: null }),
    },
    orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
    include: {
      _count: {
        select: { messages: true },
      },
    },
  });

  return NextResponse.json({ conversations });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const projectId = typeof body.projectId === "string" ? body.projectId : undefined;
  const conversation = await prisma.conversation.create({
    data: { title: "新对话", projectId },
    include: { messages: true },
  });

  return NextResponse.json({ conversation });
}
