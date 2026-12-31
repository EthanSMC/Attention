import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom/worker";

import type { ExtractionMethod } from "@attention/content-reader-contracts";
import { evidenceText, MAX_DOCUMENT_TEXT, type WindowObserver } from "./evidence-text.js";

const MAX_METADATA_TEXT = 4_096;
const MIN_SECTION_PROSE = 60;
const ARTICLE_TYPES = new Set([
  "Article", "NewsArticle", "BlogPosting", "TechArticle", "ScholarlyArticle",
  "Report", "SocialMediaPosting", "DiscussionForumPosting",
]);

export interface ExtractedDocument {
  author: string | null;
  description: string | null;
  publishedAt: Date | null;
  text: string | null;
  title: string | null;
}

export interface ExtractedDocumentDetails extends ExtractedDocument {
  extractionMethod: ExtractionMethod;
  hasArticleEvidence: boolean;
  structuredText: string | null;
  truncated: boolean;
  visibleText: string | null;
}

interface BoundedText {
  text: string | null;
  truncated: boolean;
  fullText?: string;
}

function cleanText(value: unknown, maxLength = MAX_METADATA_TEXT): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s+/gu, " ").trim();
  return normalized ? normalized.slice(0, maxLength) : null;
}

function boundedArticleText(value: unknown): BoundedText {
  if (typeof value !== "string") return { text: null, truncated: false };
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (!normalized || /^(?:loading(?:\s+(?:article|content|page))?|(?:正在)?加载(?:中)?)[\s.…。]*$/iu.test(normalized)) {
    return { text: null, truncated: false };
  }
  return {
    text: normalized.slice(0, MAX_DOCUMENT_TEXT),
    truncated: normalized.length > MAX_DOCUMENT_TEXT,
    ...(normalized.length > MAX_DOCUMENT_TEXT && { fullText: normalized }),
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function structuredArticle(document: Document): Record<string, unknown> | null {
  for (const script of document.querySelectorAll("script[type='application/ld+json']")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(script.textContent ?? "");
    } catch {
      continue;
    }
    const pending: unknown[] = [parsed];
    for (let index = 0; index < pending.length; index += 1) {
      const value = pending[index];
      if (Array.isArray(value)) {
        for (const child of value) pending.push(child);
        continue;
      }
      const node = record(value);
      if (!node) continue;
      const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
      if (types.some((type) => typeof type === "string" &&
        ARTICLE_TYPES.has(type.replace(/^https?:\/\/schema\.org\//u, "")))) {
        return node;
      }
      if (node["@graph"]) pending.push(node["@graph"]);
      if (node.mainEntity) pending.push(node.mainEntity);
    }
  }
  return null;
}

function structuredAuthor(value: unknown): string | null {
  const authors = Array.isArray(value) ? value : [value];
  return cleanText(authors.map((author) =>
    cleanText(typeof author === "string" ? author : record(author)?.name),
  ).filter(Boolean).join(", "));
}

export function metadataValue(document: Document, names: readonly string[]): string | null {
  const tags = document.querySelectorAll("meta");
  for (const name of names) {
    for (const tag of tags) {
      const key = (tag.getAttribute("property") ?? tag.getAttribute("name"))?.toLowerCase();
      const value = key === name ? cleanText(tag.getAttribute("content")) : null;
      if (value) return value;
    }
  }
  return null;
}

export function safeDate(value: unknown): Date | null {
  const text = cleanText(value);
  if (!text) return null;
  const parsed = new Date(text);
  const year = parsed.getUTCFullYear();
  return year >= 1970 && year <= 2200 ? parsed : null;
}

function removeNonContent(document: Document): void {
  for (const node of document.querySelectorAll([
    "script", "style", "noscript", "svg", "template", "title", "nav", "aside", "footer", "form",
    "[role='navigation']", "[role='banner']", "[hidden]", "[aria-hidden='true']",
    // Otherwise the editing controls can make a short heading look like a link list.
    ".mw-editsection",
  ].join(","))) node.remove();
  for (const node of document.querySelectorAll<HTMLElement>("[style]")) {
    if (node.style.display === "none" || node.style.visibility === "hidden") node.remove();
  }
}

function bodyText(element: HTMLElement | null): BoundedText {
  return boundedArticleText(element?.innerText);
}

export function parsedDocument(html: string): Document {
  let { document } = parseHTML(html);
  if (document.documentElement?.tagName !== "HTML") {
    document = parseHTML(`<html><head></head><body>${html}</body></html>`).document;
  }
  return document;
}

function hasRetainedSemanticEvidence(landmarks: HTMLElement[], selectedText: string | null): boolean {
  if (!selectedText) return false;
  return landmarks.some((element) => {
    const paragraphs = [...element.querySelectorAll<HTMLElement>("p")];
    const segments = paragraphs.length ? paragraphs : [element];
    return segments.some((segment) => {
      const text = bodyText(segment).text;
      return text !== null && selectedText.includes(text);
    });
  });
}

// Readability can drop every panel in a link-heavy overview but keep a "More"
// paragraph from the news rail. Only replace it when the main prose is wholly
// missing and we can recover multiple sections without flattening menus.
function recoverMainSections(main: HTMLElement, retained: string): BoundedText | null {
  if (main.querySelector("pre, table, blockquote")) return null;
  const blocks: string[] = [];
  let sectionCount = 0;
  let previous: Element | null = null;
  for (const p of main.querySelectorAll<HTMLElement>("p")) {
    if (p.closest("li, [role='complementary'], [role='menu']")) continue;
    const text = bodyText(p).text;
    if (!text) continue;
    const sibling = p.previousElementSibling;
    const continuation = previous !== null && sibling === previous;
    if (text.length >= MIN_SECTION_PROSE) {
      if (retained.includes(text.slice(0, MIN_SECTION_PROSE))) return null;
    } else if (!continuation) continue;
    if (linkedTextLength(p) >= text.length / 4) continue;

    if (!continuation) {
      // Other free-standing prose would be silently dropped.
      if (!sibling?.matches("h2, h3")) return null;
      const heading = cleanText(sibling.textContent);
      if (!heading) return null;
      blocks.push(heading);
      sectionCount++;
    }
    blocks.push(text);
    previous = p;
  }
  return sectionCount >= 2 ? boundedArticleText(blocks.join(" ")) : null;
}

function linkedTextLength(element: HTMLElement): number {
  return [...element.querySelectorAll<HTMLElement>("a")]
    .reduce((length, link) => length + (bodyText(link).text?.length ?? 0), 0);
}

// A reference chapter may lose an entire section when its explanations
// contain many links. Require two complete sibling sections as anchors and
// check that the surviving blocks reproduce the original selection in order.
function recoverArticleSections(article: HTMLElement, retained: string): BoundedText | null {
  if (article.querySelector("pre, table, [role='complementary'], [role='menu']")) return null;
  const original: string[] = [];
  const expanded: string[] = [];
  let anchors = 0;
  for (const child of article.querySelectorAll<HTMLElement>(":scope > *")) {
    const block = bodyText(child);
    if (block.truncated) return null;
    if (!block.text) continue;
    const present = retained.includes(block.text);
    if (!present && child.matches("header")) continue;
    const section = child.matches("section, div.section") && child.firstElementChild?.matches("h1, h2, h3");
    if (present) {
      original.push(block.text);
      if (section) anchors++;
    } else {
      if (!section) return null;
      // Judge the prose separately from accompanying reference lists.
      let prose = 0;
      let linked = 0;
      for (const p of child.querySelectorAll<HTMLElement>("p")) {
        prose += bodyText(p).text?.length ?? 0;
        linked += linkedTextLength(p);
      }
      if (prose < MIN_SECTION_PROSE || linked >= prose / 3 ||
          linkedTextLength(child) >= block.text.length / 2) return null;
    }
    expanded.push(block.text);
  }
  if (anchors < 2 || expanded.length === original.length) return null;
  const anchor = original.join(" ");
  if (anchor.length < retained.length * 0.75 || !retained.includes(anchor)) return null;
  const recovered = boundedArticleText(expanded.join(" "));
  return recovered.truncated ? null : recovered;
}

function recoverSections(landmarks: HTMLElement[], retained: string): BoundedText | null {
  const [first, nested] = landmarks;
  if (!first || landmarks.length > 2) return null;
  if (!nested && first.matches("article")) return recoverArticleSections(first, retained);
  if (!first.matches("main, [role='main']")) return null;
  if (!nested) return recoverMainSections(first, retained);
  return nested.matches("article") && first.contains(nested) ? recoverArticleSections(nested, retained) : null;
}

function hasSubstantiveReadabilityEvidence(article: HTMLElement | null, text: string | null): boolean {
  if (!article || !text || text.length < 200) return false;
  const sentenceEndings = text.match(/[.!?](?:\s|$)|[。！？]/gu) ?? [];
  return sentenceEndings.length >= 2 && linkedTextLength(article) < text.length / 4;
}

export function extractDocumentWithDetails(html: string, observe?: WindowObserver): ExtractedDocumentDetails {
  const document = parsedDocument(html);
  const structured = structuredArticle(document);
  const metadata = {
    author: structuredAuthor(structured?.author) ??
      metadataValue(document, ["author", "article:author", "og:article:author"]),
    description: cleanText(structured?.description) ??
      metadataValue(document, ["description", "og:description", "twitter:description"]),
    publishedAt: safeDate(structured?.datePublished) ?? safeDate(metadataValue(document, [
      "article:published_time", "date", "datepublished", "publishdate",
    ])),
    title: cleanText(structured?.headline) ?? cleanText(structured?.name) ??
      metadataValue(document, ["og:title", "twitter:title"]) ??
      cleanText(document.querySelector("title")?.textContent),
  };
  removeNonContent(document);

  let article: ReturnType<Readability<HTMLElement>["parse"]> = null;
  try {
    article = new Readability<HTMLElement>(document.cloneNode(true) as Document, {
      disableJSONLD: true,
      serializer: (node) => node as HTMLElement,
    }).parse();
  } catch {
    // Malformed pages can still supply bounded metadata and semantic HTML.
  }
  for (const node of document.querySelectorAll("head, title")) node.remove();
  const landmarks = [...document.querySelectorAll<HTMLElement>("article, [itemprop='articleBody'], main, [role='main']")];
  const semantic = landmarks[0] ?? null;
  const fallback = semantic ?? document.body;
  const readabilityText = bodyText(article?.content ?? null);
  const semanticText = bodyText(semantic);
  const fallbackText = bodyText(fallback);
  const initial = readabilityText.text ? readabilityText
    : semanticText.text ? semanticText
    : fallbackText;
  const structuredText = boundedArticleText(structured?.articleBody);
  const retainedSemantic = hasRetainedSemanticEvidence(landmarks, initial.text);
  const recovered = !structuredText.text &&
      readabilityText.text && !readabilityText.truncated && retainedSemantic
    ? recoverSections(landmarks, readabilityText.text)
    : null;
  const visible = recovered ?? initial;
  const useStructured = (structuredText.text?.length ?? 0) > (visible.text?.length ?? 0);
  const selected = useStructured ? structuredText : visible;
  const hasArticleEvidence = useStructured ? structuredText.text !== null
    : retainedSemantic ||
      hasSubstantiveReadabilityEvidence(article?.content ?? null, readabilityText.text);
  const extractionMethod: ExtractionMethod = useStructured
    ? "json_ld"
    : readabilityText.text && !recovered
      ? "readability"
      : semanticText.text
        ? "semantic_html"
        : fallbackText.text
          ? "body"
          : "none";
  return {
    author: metadata.author ?? cleanText(article?.byline),
    description: metadata.description,
    extractionMethod,
    hasArticleEvidence,
    publishedAt: metadata.publishedAt,
    structuredText: structuredText.text,
    text: selected.fullText ? evidenceText(selected.fullText, document.documentElement.getAttribute("lang") ?? "", observe) : selected.text,
    title: metadata.title ?? cleanText(article?.title),
    truncated: selected.truncated,
    visibleText: visible.text,
  };
}

export function extractDocument(html: string): ExtractedDocument {
  const result = extractDocumentWithDetails(html);
  return {
    author: result.author,
    description: result.description,
    publishedAt: result.publishedAt,
    text: result.text,
    title: result.title,
  };
}
