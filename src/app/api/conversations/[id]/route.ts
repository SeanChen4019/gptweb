import { NextRequest, NextResponse } from "next/server";

import {
  collectLocalFileUrls,
  deleteUnreferencedLocalFiles,
} from "@/lib/local-files";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

type Params = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: NextRequest, { params }: Params) {
  const { id } = await params;
  const conversation = await prisma.conversation.findUnique({
    where: { id },
    include: {
      messages: {
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!conversation) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  return NextResponse.json({ conversation });
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const body = (await request.json()) as {
    title?: string;
    pinned?: boolean;
    archived?: boolean;
  };

  const conversation = await prisma.conversation.update({
    where: { id },
    data: {
      ...(typeof body.title === "string" ? { title: body.title.trim() || "新对话" } : {}),
      ...(typeof body.pinned === "boolean" ? { pinned: body.pinned } : {}),
      ...(typeof body.archived === "boolean" ? { archived: body.archived } : {}),
    },
  });

  return NextResponse.json({ conversation });
}

export async function DELETE(_request: NextRequest, { params }: Params) {
  const { id } = await params;
  const conversation = await prisma.conversation.findUnique({
    where: { id },
    include: { messages: true },
  });

  if (!conversation) {
    return NextResponse.json({ ok: true, deletedFiles: [] });
  }

  const urls = collectLocalFileUrls(conversation.messages);
  await prisma.conversation.delete({ where: { id } });

  const deletedFiles = await deleteUnreferencedLocalFiles({
    conversationId: id,
    urls,
  });

  return NextResponse.json({ ok: true, deletedFiles });
}
