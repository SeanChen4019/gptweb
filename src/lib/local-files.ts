import { unlink } from "fs/promises";

import { parseAttachments } from "@/lib/attachments";
import { removeLocalFilesFromRegistry } from "@/lib/file-registry";
import { prisma } from "@/lib/prisma";
import { resolvePublicUrlPath } from "@/lib/attachments";

const LOCAL_FILE_URL_RE = /\/(?:uploads|generated-images)\/[^\s)"'<]+/g;

type MessageWithFiles = {
  content: string;
  attachments?: string | null;
};

export function collectLocalFileUrls(messages: MessageWithFiles[]) {
  const urls = new Set<string>();

  for (const message of messages) {
    for (const attachment of parseAttachments(message.attachments)) {
      if (isManagedLocalUrl(attachment.url)) {
        urls.add(attachment.url);
      }
    }

    for (const match of message.content.matchAll(LOCAL_FILE_URL_RE)) {
      if (isManagedLocalUrl(match[0])) {
        urls.add(match[0]);
      }
    }
  }

  return [...urls];
}

export async function deleteUnreferencedLocalFiles({
  conversationId,
  urls,
}: {
  conversationId: string;
  urls: string[];
}) {
  const deleted: string[] = [];

  for (const url of urls) {
    const references = await prisma.message.count({
      where: {
        conversationId: { not: conversationId },
        OR: [{ content: { contains: url } }, { attachments: { contains: url } }],
      },
    });

    if (references > 0) {
      continue;
    }

    try {
      await unlink(resolvePublicUrlPath(url));
      deleted.push(url);
    } catch {
      // Missing files are already cleaned from the app's perspective.
    }
  }

  await removeLocalFilesFromRegistry(deleted);

  return deleted;
}

function isManagedLocalUrl(url: string) {
  return url.startsWith("/uploads/") || url.startsWith("/generated-images/");
}
