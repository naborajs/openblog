import { defaultTreeAdapter as tree, parseFragment, serialize } from 'parse5';
import { isSlug } from './content.mjs';

const namespace = 'http://www.w3.org/1999/xhtml';
const element = (tag, attrs = {}) => tree.createElement(tag, namespace,
  Object.entries(attrs).map(([name, value]) => ({ name, value })));
const append = (parent, child) => tree.appendChild(parent, child);
const children = (node) => node.childNodes ?? [];
const plain = (node) => node.nodeName === '#text' ? node.value : children(node).map(plain).join('');
const tagLevel = (node) => /^h[1-6]$/.test(node.tagName ?? '') ? Math.max(2, Number(node.tagName[1])) : 0;
const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ignoredTerms = new Set(['about', 'overview', 'summary', 'introduction', 'conclusion', 'news', 'update', 'guide', 'tutorial', 'article', 'everything']);

// A final period can end a sentence, while dots within identifiers remain significant.
const topicStart = '(?<![\\p{L}\\p{N}_+#.-])';
const topicEnd = '(?![\\p{L}\\p{N}_+#-]|\\.(?=[\\p{L}\\p{N}_+#-]))';

// JavaScript's Unicode case-insensitive matching also equates long s and
// final sigma with their common forms. Use the same keys when resolving links.
export const foldTopic = (value) => value.toLowerCase().replace(/\u017f/g, 's').replace(/\u03c2/g, '\u03c3');

export function topicMatches(text, term) {
  if (!term) return false;
  return new RegExp(topicStart + escapePattern(term) + topicEnd, 'iu').test(text);
}

export function definitionTopic(title) {
  let term = title.trim()
    .replace(/^what does\s+(?:an?\s+|the\s+)?(.+?)\s+(?:actually\s+)?do\??$/i, '$1')
    .split(/:|\s+[–—]\s+/, 1)[0]
    .replace(/^why\s+(?:people|users|developers|readers)\s+(?:choose|pick|prefer|avoid|use|trust)\s+/i, '')
    .replace(/^(?:what (?:is|are|does)|who is|understanding|introduction to|a guide to|guide to)\s+/i, '')
    .replace(/^(?:why|how|what|when|where|who)\s+(?:(?:i|we)\s+)?(?:(?:don't|do not|didn't|did not|never)\s+)?(?:(?:use|trust|choose|prefer|avoid|build|make|create|set up|install|work|happen)\s+)?/i, '')
    .replace(/^(?:the|an?|some)\s+/i, '')
    .replace(/\s+for\s+(?:everything|my\b|personal\b|a personal\b|beginners\b).*$/i, '')
    .replace(/\s+(?:explained simply|explained|guide|tutorial)$/i, '')
    .replace(/[?!.]+$/, '').trim();
  term = term.replace(/\s+/g, ' ');
  if (term.length < 3 || term.length > 48 || ignoredTerms.has(term.toLowerCase())) return '';
  if (!/^[\p{L}\p{N}][\p{L}\p{N}.+# -]*$/u.test(term) || term.split(/\s+/).length > 4) return '';
  if (term.length < 4 && term !== term.toUpperCase()) return '';
  return term;
}

function connectParagraphs(document, candidates, currentSlug) {
  const usedSlugs = new Set([currentSlug]);
  const connections = [];
  function collectLinks(node) {
    if (node.tagName === 'a') {
      const path = node.attrs.find(({ name }) => name === 'href')?.value;
      const slug = /^\/articles\/([^/#?]+)/.exec(path ?? '')?.[1];
      if (slug) usedSlugs.add(slug);
    }
    children(node).forEach(collectLinks);
  }
  collectLinks(document);
  const terms = new Map();
  for (const { slug, title } of candidates) {
    const term = foldTopic(definitionTopic(title));
    if (!term || !isSlug(slug)) continue;
    terms.set(term, terms.has(term) ? null : slug);
  }
  const alternatives = [...terms].filter(([, slug]) => slug && !usedSlugs.has(slug))
    .map(([term]) => term).sort((a, b) => b.length - a.length).map(escapePattern);
  if (!alternatives.length) return connections;
  const matching = new RegExp(topicStart + '(?:' + alternatives.join('|') + ')' + topicEnd, 'giu');
  let added = 0;
  function visit(node, inParagraph = false) {
    if (['a', 'code', 'pre', 'blockquote'].includes(node.tagName) || added >= 12) return;
    for (const child of [...children(node)]) {
      if (added >= 12) break;
      if (child.nodeName !== '#text' || !inParagraph) {
        visit(child, inParagraph || child.tagName === 'p');
        continue;
      }
      const text = child.value;
      let offset = 0;
      for (const match of text.matchAll(matching)) {
        const slug = terms.get(foldTopic(match[0]));
        if (!slug || usedSlugs.has(slug)) continue;
        tree.insertTextBefore(node, text.slice(offset, match.index), child);
        const link = element('a', { href: '/articles/' + slug, class: 'topic-link' });
        tree.insertText(link, match[0]);
        tree.insertBefore(node, link, child);
        usedSlugs.add(slug);
        connections.push({ slug, label: match[0] });
        offset = match.index + match[0].length;
        if (++added === 12) break;
      }
      if (offset) {
        tree.insertTextBefore(node, text.slice(offset), child);
        tree.detachNode(child);
      }
    }
  }
  visit(document);
  return connections;
}

export function structureArticle(html, candidates, currentSlug) {
  const document = parseFragment(html);
  const connections = connectParagraphs(document, candidates, currentSlug);
  const output = tree.createDocumentFragment();
  const outline = [];
  const ancestry = [];
  const ids = new Set();
  for (const node of [...children(document)]) {
    tree.detachNode(node);
    const level = tagLevel(node);
    if (!level) {
      const parent = ancestry.at(-1);
      append(parent?.section ?? output, node);
      const excerpt = plain(node).replace(/\s+/g, ' ').trim();
      if (parent && !parent.summary && node.tagName === 'p' && excerpt) {
        parent.summary = excerpt.length <= 220 ? excerpt : excerpt.slice(0, 217).trimEnd() + '…';
      }
      continue;
    }
    while (ancestry.at(-1)?.level >= level) ancestry.pop();
    const parent = ancestry.at(-1);
    const label = plain(node).trim() || 'Section';
    const base = 'heading-' + (label.normalize('NFKC').toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-').replace(/^-|-$/g, '') || 'section');
    let id = base;
    for (let index = 2; ids.has(id); index++) id = base + '-' + index;
    ids.add(id);
    const section = element('section', { class: 'reading-section' });
    const heading = element('h' + level, { id });
    for (const child of [...children(node)]) {
      tree.detachNode(child);
      append(heading, child);
    }
    append(section, heading);
    append(parent?.section ?? output, section);
    const entry = { id, label, level, summary: '', children: [], section };
    (parent?.children ?? outline).push(entry);
    ancestry.push(entry);
  }
  function clean(entries) {
    return entries.map(({ id, label, level, summary, children: nested }) => ({
      id, label, level, summary, children: clean(nested),
    }));
  }
  return { bodyHtml: serialize(output), headings: clean(outline), connections };
}
