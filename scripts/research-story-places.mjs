import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { parse } from 'parse5';
import { fetchSourceHtml } from './review-news-dates.mjs';
import { sourceUrl } from './audit-source-links.mjs';
import { suggestStoryPlaces } from './suggest-story-places.mjs';

// Extract editorial text only. Pages without an article or main landmark need manual review.
export function editorialSourceText(html) {
  if (typeof html !== 'string' || html.length > 524288) return '';
  const root = parse(html);
  let article, main, visited = 0;
  const skip = new Set(['script', 'style', 'nav', 'aside', 'footer', 'header', 'form', 'template', 'noscript']);
  function find(node, depth = 0) {
    if (++visited > 30000 || depth > 100 || skip.has(node.tagName)) return;
    if (node.tagName === 'article' && !article) article = node;
    if (node.tagName === 'main' && !main) main = node;
    for (const child of node.childNodes ?? []) find(child, depth + 1);
  }
  find(root);
  const selected = article ?? main;
  if (!selected) return '';
  const parts = [];
  let length = 0;
  function collect(node, depth = 0) {
    if (depth > 100 || length >= 100000 || skip.has(node.tagName)) return;
    if (node.nodeName === '#text') {
      const text = String(node.value ?? '').slice(0, 100000 - length);
      parts.push(text); length += text.length;
    }
    for (const child of node.childNodes ?? []) collect(child, depth + 1);
  }
  collect(selected);
  return parts.join(' ').replace(/\s+/gu, ' ').trim();
}

export async function researchStoryPlaces(article, lines, {
  load = (url) => fetchSourceHtml(url, { maxRedirects: 3 }),
} = {}) {
  if (article?.section !== 'news' || !Array.isArray(article.sources) || article.sources.length > 12) {
    throw new Error('Provide a news article with at most 12 sources.');
  }
  const evidence = [], observations = [], seen = new Set();
  for (const source of article.sources) {
    const url = sourceUrl(source?.url);
    if (!url || seen.has(url.href)) { observations.push({ state: url ? 'duplicate' : 'blocked' }); continue; }
    seen.add(url.href);
    try {
      const text = editorialSourceText(await load(url.href));
      if (text) evidence.push({ url: source.url, text });
      observations.push({ source: url.origin + url.pathname, state: text ? 'read' : 'manual-review' });
    } catch { observations.push({ source: url.origin + url.pathname, state: 'unavailable' }); }
  }
  const result = await suggestStoryPlaces(article, evidence, lines);
  return { ...result, observations, note: 'Name matches are candidates only. Verify event location, coordinates and context before preparing a patch.' };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4 || args[0] !== '--article' || args[2] !== '--gazetteer') {
      throw new Error('Usage: node scripts/research-story-places.mjs --article ARTICLE.json --gazetteer allCountries.txt');
    }
    const info = await stat(args[1]);
    if (!info.isFile() || info.size > 2_000_000) throw new Error('Article must be a file under 2 MB.');
    const article = JSON.parse(await readFile(args[1], 'utf8'));
    const input = createReadStream(args[3], { encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    try { console.log(JSON.stringify(await researchStoryPlaces(article, lines), null, 2)); }
    finally { lines.close(); input.destroy(); }
  } catch (error) { console.error(`Place research failed: ${error.message}`); process.exitCode = 1; }
}
