import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

type Params = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: NextRequest, { params }: Params) {
  const { id } = await params;
  const project = await prisma.project.findUnique({
    where: { id },
    include: {
      conversations: {
        orderBy: { updatedAt: "desc" },
      },
    },
  });

  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  return NextResponse.json({ project });
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const body = await request.json().catch(() => ({}));

  const project = await prisma.project.update({
    where: { id },
    data: {
      ...(typeof body.name === "string"
        ? { name: body.name.trim() || "新项目" }
        : {}),
      ...(typeof body.context === "string" ? { context: body.context } : {}),
      ...(typeof body.contextCache === "string"
        ? {
            contextCache: body.contextCache,
            contextCacheUpdatedAt: body.contextCache ? new Date() : null,
          }
        : {}),
    },
  });

  return NextResponse.json({ project });
}

export async function DELETE(_request: NextRequest, { params }: Params) {
  const { id } = await params;

  const project = await prisma.project.findUnique({ where: { id } });
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }

  // SQLite does not enforce foreign key constraints by default, so we must
  // manually unlink conversations and clear their context caches (which were
  // built with project context that is now stale).
  await prisma.conversation.updateMany({
    where: { projectId: id },
    data: {
      projectId: null,
      contextCache: "",
      contextCacheMessageId: null,
      contextCacheUpdatedAt: null,
    },
  });

  await prisma.project.delete({ where: { id } });

  return NextResponse.json({ ok: true });
}
