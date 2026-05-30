import { NextRequest, NextResponse } from "next/server";
import OpenAI from "openai";

import {
  formatMessageForPrompt,
  prepareConversationContext,
} from "@/lib/conversation-cache";
import { prisma } from "@/lib/prisma";
import {
  buildProjectSystemContext,
  compactMessageForPrompt,
  updateProjectContextCache,
} from "@/lib/project-cache";
import { getApiConfig, getSettings } from "@/lib/settings";
import { buildConversationTitle } from "@/lib/titles";

export const runtime = "nodejs";

type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh";

type SearchPayload = {
  conversationId?: string | null;
  projectId?: string | null;
  query?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  systemPrompt?: string;
};

type SearchResult = {
  title: string;
  url: string;
  snippet: string;
  content?: string;
  source?: string;
  year?: number;
  authors?: string[];
  metadata?: string;
};

async function getOpenAIClient() {
  const config = await getApiConfig();
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
  });
}

export async function POST(request: NextRequest) {
  try {
    const payload = (await request.json()) as SearchPayload;
    const query = payload.query?.trim();
    if (!query) {
      return NextResponse.json({ error: "Missing query" }, { status: 400 });
    }

    const settings = await getSettings();
    const model = payload.model || settings.model;
    const reasoningEffort = payload.reasoningEffort || settings.reasoningEffort;
    const systemPrompt = payload.systemPrompt ?? settings.systemPrompt;

    const conversation = payload.conversationId
      ? await prisma.conversation.findUnique({
          where: { id: payload.conversationId },
          include: {
            project: true,
            messages: { orderBy: { createdAt: "asc" } },
          },
        })
      : await prisma.conversation.create({
          data: {
            title: `搜索：${buildConversationTitle(query)}`,
            projectId: payload.projectId || undefined,
          },
          include: {
            project: true,
            messages: { orderBy: { createdAt: "asc" } },
          },
        });

    if (!conversation) {
      throw new Error("Conversation not found.");
    }

    const userMessage = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        role: "user",
        content: `网站搜索：${query}`,
        status: "completed",
      },
    });

    if (conversation.title === "新对话") {
      await prisma.conversation.update({
        where: { id: conversation.id },
        data: { title: `搜索：${buildConversationTitle(query)}` },
      });
    }

    const results = await searchWeb(query);
    const openai = await getOpenAIClient();
    const project =
      conversation.project ||
      (payload.projectId
        ? await prisma.project.findUnique({ where: { id: payload.projectId } })
        : null);
    const projectContext = project ? buildProjectSystemContext(project) : "";
    const conversationContext = await prepareConversationContext({
      openai,
      conversation,
      messages: [...conversation.messages, userMessage],
      model,
    });
    const analyzed = await analyzeSearchResults({
      query,
      results,
      model,
      reasoningEffort,
      systemPrompt,
      projectContext,
      conversationContext: formatConversationContext(conversationContext),
    }).catch((error) => {
      const message = error instanceof Error ? error.message : "模型分析失败";
      return `${formatSearchResults(query, results)}\n\n> 模型分析失败：${message}`;
    });

    const assistantMessage = await prisma.message.create({
      data: {
        conversationId: conversation.id,
        role: "assistant",
        content: analyzed,
        status: "completed",
        model: `${model}+web-search`,
      },
    });

    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { updatedAt: new Date() },
    });

    if (project?.id && analyzed.trim()) {
      await updateProjectContextCache({
        openai,
        projectId: project.id,
        model,
        userContent: `网站搜索：${query}`,
        assistantContent: compactMessageForPrompt(analyzed),
      }).catch(() => null);
    }

    return NextResponse.json({
      conversation,
      userMessage,
      assistantMessage,
      results,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Search failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

async function searchWeb(query: string): Promise<SearchResult[]> {
  const academic = isAcademicQuery(query);
  const queries = buildSearchQueries(query);
  const allResults: SearchResult[] = [];

  if (academic) {
    const [semanticResults, arxivResults] = await Promise.all([
      searchSemanticScholar(query).catch(() => []),
      searchArxiv(query).catch(() => []),
    ]);
    addUniqueResults(allResults, semanticResults, 12);
    addUniqueResults(allResults, arxivResults, 12);
  }

  for (const item of queries) {
    const results = await searchDuckDuckGo(item).catch(() => []);
    addUniqueResults(allResults, results, academic ? 12 : 10);
    if (allResults.length >= (academic ? 12 : 10)) {
      break;
    }
  }

  const enriched = await Promise.all(
    allResults.slice(0, academic ? 8 : 6).map(async (result) => ({
      ...result,
      content: result.content || (await fetchReadablePageText(result.url).catch(() => "")),
    })),
  );

  return [...enriched, ...allResults.slice(academic ? 8 : 6)].slice(
    0,
    academic ? 12 : 10,
  );
}

function buildSearchQueries(query: string) {
  const academic = isAcademicQuery(query);
  if (!academic) {
    return [query];
  }

  return [
    `${query} paper`,
    `${query} arxiv`,
    `${query} semantic scholar`,
    query,
  ];
}

function isAcademicQuery(query: string) {
  return /论文|文献|paper|papers|arxiv|学术|研究|journal|conference|survey|综述/i.test(query);
}

function addUniqueResults(
  target: SearchResult[],
  incoming: SearchResult[],
  limit: number,
) {
  for (const result of incoming) {
    const key = normalizeResultKey(result);
    if (!target.some((existing) => normalizeResultKey(existing) === key)) {
      target.push(result);
    }
    if (target.length >= limit) {
      break;
    }
  }
}

function normalizeResultKey(result: SearchResult) {
  const url = result.url.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, "");
  return url || result.title.trim().toLowerCase();
}

async function searchDuckDuckGo(query: string): Promise<SearchResult[]> {
  const url = `https://duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125 Safari/537.36",
    },
    signal: AbortSignal.timeout(12000),
  });

  if (!response.ok) {
    throw new Error(`Search request failed: ${response.status}`);
  }

  const html = await response.text();
  const results: SearchResult[] = [];
  const linkPattern =
    /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let match: RegExpExecArray | null;

  while ((match = linkPattern.exec(html)) && results.length < 8) {
    const rawUrl = decodeHtml(match[1]);
    const title = cleanHtml(match[2]);
    const nextStart = match.index + match[0].length;
    const nextEnd = html.indexOf("result__body", nextStart + 1);
    const block = html.slice(nextStart, nextEnd > nextStart ? nextEnd : nextStart + 1800);
    const snippetMatch = block.match(
      /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a|class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div/,
    );
    const snippet = cleanHtml(snippetMatch?.[1] || snippetMatch?.[2] || "");
    const resultUrl = normalizeDuckDuckGoUrl(rawUrl);

    if (title && resultUrl && !results.some((item) => item.url === resultUrl)) {
      results.push({ title, url: resultUrl, snippet });
    }
  }

  return results;
}

async function searchSemanticScholar(query: string): Promise<SearchResult[]> {
  const url = new URL("https://api.semanticscholar.org/graph/v1/paper/search");
  url.searchParams.set("query", query);
  url.searchParams.set("limit", "6");
  url.searchParams.set(
    "fields",
    "title,abstract,year,authors,url,venue,externalIds,citationCount,paperId",
  );

  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125 Safari/537.36",
    },
    signal: AbortSignal.timeout(12000),
  });

  if (!response.ok) {
    throw new Error(`Semantic Scholar request failed: ${response.status}`);
  }

  const payload = (await response.json()) as { data?: unknown[] };
  return (payload.data || [])
    .map((item) => semanticPaperToResult(item))
    .filter((item): item is SearchResult => Boolean(item));
}

function semanticPaperToResult(value: unknown): SearchResult | null {
  const paper = asRecord(value);
  if (!paper) {
    return null;
  }

  const title = asString(paper.title);
  if (!title) {
    return null;
  }

  const authors = Array.isArray(paper.authors)
    ? paper.authors
        .map((author) => asString(asRecord(author)?.name))
        .filter((name): name is string => Boolean(name))
        .slice(0, 6)
    : [];
  const externalIds = asRecord(paper.externalIds);
  const doi = asString(externalIds?.DOI);
  const arxiv = asString(externalIds?.ArXiv);
  const url =
    asString(paper.url) ||
    (doi ? `https://doi.org/${doi}` : "") ||
    (arxiv ? `https://arxiv.org/abs/${arxiv}` : "") ||
    `https://www.semanticscholar.org/paper/${asString(paper.paperId)}`;
  const year = asNumber(paper.year);
  const venue = asString(paper.venue);
  const citationCount = asNumber(paper.citationCount);
  const abstract = asString(paper.abstract);
  const metadata = [
    year ? `Year: ${year}` : "",
    venue ? `Venue: ${venue}` : "",
    authors.length ? `Authors: ${authors.join(", ")}` : "",
    citationCount !== null ? `Citations: ${citationCount}` : "",
  ]
    .filter(Boolean)
    .join("; ");

  return {
    title,
    url,
    snippet: [metadata, abstract].filter(Boolean).join(" - ").slice(0, 900),
    content: abstract,
    source: "Semantic Scholar",
    year: year || undefined,
    authors,
    metadata,
  };
}

async function searchArxiv(query: string): Promise<SearchResult[]> {
  const cleanedQuery = cleanAcademicQuery(query);
  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(
    cleanedQuery,
  )}&start=0&max_results=6&sortBy=relevance&sortOrder=descending`;

  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125 Safari/537.36",
    },
    signal: AbortSignal.timeout(12000),
  });

  if (!response.ok) {
    throw new Error(`arXiv request failed: ${response.status}`);
  }

  const xml = await response.text();
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
  const results: SearchResult[] = [];

  for (const entry of entries) {
    const title = cleanHtml(extractXml(entry, "title"));
    const summary = cleanHtml(extractXml(entry, "summary"));
    const id = cleanHtml(extractXml(entry, "id"));
    const published = cleanHtml(extractXml(entry, "published"));
    const authors = [...entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>\s*<\/author>/g)]
      .map((match) => cleanHtml(match[1]))
      .filter(Boolean)
      .slice(0, 6);

    if (!title || !id) {
      continue;
    }

    const parsedYear = Number(published.slice(0, 4));
    const year = Number.isFinite(parsedYear) && parsedYear > 0 ? parsedYear : null;
    const metadata = [
      year ? `Year: ${year}` : "",
      authors.length ? `Authors: ${authors.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("; ");

    results.push({
      title,
      url: id,
      snippet: [metadata, summary].filter(Boolean).join(" - ").slice(0, 900),
      content: summary,
      source: "arXiv",
      authors,
      metadata,
      ...(year ? { year } : {}),
    });
  }

  return results;
}

function cleanAcademicQuery(query: string) {
  const cleaned = query
    .replace(/论文|文献|学术|研究|综述|paper|papers|arxiv|survey/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || query;
}

function extractXml(xml: string, tag: string) {
  return xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"))?.[1] || "";
}

async function fetchReadablePageText(url: string) {
  if (url.toLowerCase().endsWith(".pdf")) {
    return "";
  }

  const response = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125 Safari/537.36",
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(9000),
  });

  if (!response.ok) {
    return "";
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
    return "";
  }

  const html = await response.text();
  const metaDescription =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i)?.[1] ||
    "";
  const abstract =
    html.match(/<blockquote[^>]+class=["'][^"']*abstract[^"']*["'][^>]*>([\s\S]*?)<\/blockquote>/i)?.[1] ||
    html.match(/<section[^>]+class=["'][^"']*abstract[^"']*["'][^>]*>([\s\S]*?)<\/section>/i)?.[1] ||
    "";
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ");

  return cleanHtml([metaDescription, abstract, body].filter(Boolean).join(" "))
    .slice(0, 3000);
}

async function analyzeSearchResults({
  query,
  results,
  model,
  reasoningEffort,
  systemPrompt,
  projectContext,
  conversationContext,
}: {
  query: string;
  results: SearchResult[];
  model: string;
  reasoningEffort: ReasoningEffort;
  systemPrompt: string;
  projectContext: string;
  conversationContext: string;
}) {
  if (!results.length) {
    return `没有找到“${query}”的搜索结果。`;
  }

  const config = await getApiConfig();
  const sourceText = results
    .map((result, index) =>
      [
        `[${index + 1}] ${result.title}`,
        `URL: ${result.url}`,
        result.source ? `来源类型: ${result.source}` : "",
        result.metadata ? `元数据: ${result.metadata}` : "",
        result.snippet ? `搜索摘要: ${result.snippet}` : "",
        result.content ? `页面摘录/摘要: ${result.content.slice(0, 2400)}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");

  const body = {
    model,
    messages: [
      {
        role: "system",
        content: [
          systemPrompt,
          projectContext,
          conversationContext,
          "你正在执行网页搜索结果分析。请基于给定搜索结果和页面摘录回答，不要编造来源中没有的信息。不要展示隐藏推理链，但要给出简明的判断依据。回答必须包含：1. 简要结论；2. 关键论文/资料解读；3. 为什么这些结果与用户问题相关；4. 后续阅读建议；5. 来源列表。",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
      {
        role: "user",
        content: [
          `用户搜索问题：${query}`,
          "",
          "搜索结果材料：",
          sourceText,
          "",
          "请用中文综合回答。对于论文类搜索，尽量说明每篇论文大概研究什么、方法/任务是什么、适合用户从哪里读起，并在对应段落保留 [编号] 引用。",
        ].join("\n"),
      },
    ],
    ...(supportsReasoningEffort(model) ? { reasoning_effort: reasoningEffort } : {}),
    max_completion_tokens: 1800,
  };

  const response = await fetch(`${config.baseURL}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });

  if (!response.ok) {
    const retryBody = { ...body };
    delete retryBody.reasoning_effort;
    const retry = await fetch(`${config.baseURL}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(retryBody),
      signal: AbortSignal.timeout(90000),
    });
    if (!retry.ok) {
      throw new Error(await retry.text());
    }
    return extractCompletionText(await retry.json());
  }

  return extractCompletionText(await response.json());
}

function formatConversationContext({
  contextBlock,
  messages,
}: {
  contextBlock: string;
  messages: Array<{ id: string; role: string; content: string; attachments?: string | null; model?: string | null }>;
}) {
  const recentContext = messages
    .slice(-6)
    .map((message) => {
      const role =
        message.role === "assistant" && message.model
          ? `Assistant (${message.model})`
          : message.role === "assistant"
            ? "Assistant"
            : "User";
      return `${role}: ${formatMessageForPrompt(message)}`;
    })
    .join("\n\n");

  return [contextBlock, recentContext ? `Recent conversation context:\n${recentContext}` : ""]
    .filter(Boolean)
    .join("\n\n");
}

function supportsReasoningEffort(model: string) {
  const normalized = model.toLowerCase();
  return (
    normalized.startsWith("gpt-5") ||
    normalized.startsWith("o1") ||
    normalized.startsWith("o3") ||
    normalized.startsWith("o4")
  );
}

function extractCompletionText(value: unknown) {
  const choice = (value as { choices?: Array<{ message?: { content?: unknown }; text?: unknown }> })
    .choices?.[0];
  const text = extractText(choice?.message?.content || choice?.text).trim();
  return text || "(empty search analysis)";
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

function normalizeDuckDuckGoUrl(url: string) {
  if (url.startsWith("//")) {
    url = `https:${url}`;
  }

  try {
    const parsed = new URL(url);
    const redirected = parsed.searchParams.get("uddg");
    return redirected ? decodeURIComponent(redirected) : parsed.toString();
  } catch {
    return url;
  }
}

function formatSearchResults(query: string, results: SearchResult[]) {
  if (!results.length) {
    return `没有找到“${query}”的搜索结果。`;
  }

  return [
    `### 网站搜索：${query}`,
    "",
    ...results.map((result, index) =>
      [
        `${index + 1}. [${result.title}](${result.url})`,
        result.snippet ? `   ${result.snippet}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    ),
  ].join("\n\n");
}

function cleanHtml(value: string) {
  return decodeHtml(
    value
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function decodeHtml(value: string) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function asNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
