/**
 * Lógica compartilhada entre testes Node e o front (public/index.html).
 * Mantém o mesmo regex de auto-detect e as mesmas opções do marked + DOMPurify.
 */

import { marked } from "marked";
import createDOMPurify from "dompurify";
import { JSDOM } from "jsdom";

const MD_MARKERS_RE =
  /```|~~~|(^|[^`])`[^`\n]+?`|\*\*[^*\n]+\*\*|__[^_\n]+__|(^|\n)\s{0,3}#{1,6}\s|(^|\n)\s{0,3}[-*+]\s|(^|\n)\s{0,3}\d+[.)]\s|(^|\n)\s{0,3}>\s|\[[^\]\n]+\]\([^)\n]+\)|\n[ \t]*\n/;

export function looksLikeMarkdown(s) {
  if (!s || typeof s !== "string") return false;
  if (s.indexOf("\n") !== -1) return true;
  return MD_MARKERS_RE.test(s);
}

export function escapeHtml(s) {
  if (s == null) return "";
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

let markedReady = false;
function configureMarkedOnce() {
  if (markedReady) return;
  marked.setOptions({
    gfm: true,
    breaks: true,
    headerIds: false,
    mangle: false,
  });
  markedReady = true;
}

const dom = new JSDOM("");
const DOMPurify = createDOMPurify(dom.window);

const PURIFY_OPTS = {
  USE_PROFILES: { html: true },
  ADD_ATTR: ["target", "rel"],
  FORBID_TAGS: ["style", "iframe", "form", "object", "embed", "meta"],
  FORBID_ATTR: ["style", "onerror", "onload", "onclick"],
};

/** Mesmo pipeline que renderRichText() no index.html */
export function renderRichText(input) {
  if (input == null) return "";
  const s = String(input);
  if (!s) return "";
  if (!looksLikeMarkdown(s)) return escapeHtml(s);
  configureMarkedOnce();
  const rawHtml = marked.parse(s);
  return DOMPurify.sanitize(rawHtml, PURIFY_OPTS);
}
