import type { AttachmentKind, StoredAttachment } from "@/lib/attachments";
import { parseAttachments } from "@/lib/attachments";
import { prisma } from "@/lib/prisma";
import { resolvePublicUrlPath } from "@/lib/attachments";
import { access } from "fs/promises";

export type RecentFile = StoredAttachment & {
  source: "uploaded" | "generated" | "message";
};

export async function registerLocalFile({
  attachment,
  source,
}: {
  attachment: StoredAttachment;
  source: "uploaded" | "generated";
}) {
  await prisma.localFile.upsert({
    where: { url: attachment.url },
    create: {
      name: attachment.name,
      size: Math.min(Math.max(Math.trunc(attachment.size || 0), 0), 2147483647),
      mimeType: attachment.mimeType || "",
      kind: attachment.kind,
      source,
      url: attachment.url,
    },
    update: {
      name: attachment.name,
      size: Math.min(Math.max(Math.trunc(attachment.size || 0), 0), 2147483647),
      mimeType: attachment.mimeType || "",
      kind: attachment.kind,
      source,
    },
  });
}

export async function listRecentFiles(limit = 40): Promise<RecentFile[]> {
  const files = await prisma.localFile.findMany({
    orderBy: { updatedAt: "desc" },
    take: limit,
  });

  const recent = new Map<string, RecentFile>();
  for (const file of files) {
    if (!(await fileExists(file.url))) {
      await prisma.localFile.delete({ where: { url: file.url } }).catch(() => null);
      continue;
    }

    recent.set(file.url, {
      id: file.id,
      name: file.name,
      size: file.size,
      mimeType: file.mimeType,
      kind: file.kind as AttachmentKind,
      source: file.source === "generated" ? "generated" : "uploaded",
      url: file.url,
      linkOnly: true,
      createdAt: file.createdAt.toISOString(),
    });
  }

  if (recent.size < limit) {
    const messages = await prisma.message.findMany({
      where: {
        attachments: {
          contains: "/",
        },
      },
      orderBy: { updatedAt: "desc" },
      take: 160,
      select: { attachments: true, updatedAt: true },
    });

    for (const message of messages) {
      for (const attachment of parseAttachments(message.attachments)) {
        if (recent.size >= limit) {
          break;
        }
        if (!isManagedLocalUrl(attachment.url) || recent.has(attachment.url)) {
          continue;
        }
        if (!(await fileExists(attachment.url))) {
          continue;
        }

        recent.set(attachment.url, {
          ...attachment,
          id: attachment.id || attachment.url,
          source: attachment.url.startsWith("/generated-images/") ? "generated" : "message",
          linkOnly: true,
          extractedText: undefined,
          createdAt: attachment.createdAt || message.updatedAt.toISOString(),
        });
      }
    }
  }

  return [...recent.values()].slice(0, limit);
}

export async function removeLocalFilesFromRegistry(urls: string[]) {
  if (!urls.length) {
    return;
  }

  await prisma.localFile.deleteMany({
    where: { url: { in: urls } },
  });
}

function isManagedLocalUrl(url: string) {
  return url.startsWith("/uploads/") || url.startsWith("/generated-images/");
}

async function fileExists(url: string) {
  try {
    await access(resolvePublicUrlPath(url));
    return true;
  } catch {
    return false;
  }
}
