import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { marked } from 'marked';

const pageSize = 20;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// These phrases need supporting execution evidence from the author. Their
// presence alone does not establish that the claim is inaccurate.
const experiencePattern = /\b(?:tested|verified|built and tested|ran)\s+(?:on this host|on our host|on my host|here|in our environment|against (?:redis|ubuntu))\b|\bverbatim (?:output|results?)\b/gi;

// These signals prioritize editorial review. They do not establish factual accuracy.
export function articleQualitySignals(article) {
  const body = typeof article?.body === 'string' ? article.body : '';
  const tokens = marked.lexer(body);
  const experienceClaims = [];
  const prose = [article?.title, article?.summary,
    ...tokens.filter((token) => token.type === 'paragraph' || token.type === 'heading').map((token) => token.text)]
    .filter((value) => typeof value === 'string').join(' ');
  for (const match of prose.matchAll(experiencePattern)) {
    if (experienceClaims.length >= 5) break;
    experienceClaims.push(prose.slice(Math.max(0, match.index - 45), Math.min(prose.length, match.index + match[0].length + 45)));
  }
  // Review prose and headings separately from code, tables, lists and quotations.
  const blocks = tokens.filter((token) => token.type === 'paragraph').map((token) => token.text.trim());
  const seen = new Map();
  const repeated = [];
  let repeatedWords = 0;
  for (const block of blocks) {
    const normalized = block.toLowerCase().replace(/\s+/g, ' ').trim();
    if (normalized.length < 50 || /^#{1,6}\s/.test(normalized)) continue;
    const count = seen.get(normalized) ?? 0;
    seen.set(normalized, count + 1);
    if (count) {
      repeatedWords += normalized.split(' ').length;
      if (count === 1 && repeated.length < 5) repeated.push(block.slice(0, 120));
    }
  }
  const headings = new Map();
  for (const token of tokens.filter((item) => item.type === 'heading')) {
    const heading = token.text.trim().toLowerCase();
    headings.set(heading, (headings.get(heading) ?? 0) + 1);
  }
  const repeatedHeadings = [...headings].filter(([, count]) => count > 1)
    .slice(0, 10).map(([heading, count]) => ({ heading, count }));
  const sources = Array.isArray(article?.sources) ? article.sources : [];
  const validSourceIndexes = new Set();
  const sourceUrls = new Set();
  const invalidSources = [];
  let duplicateSources = 0;
  for (const [index, source] of sources.entries()) {
    let url;
    try {
      url = new URL(source?.url);
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Unsafe source URL');
    } catch {
      if (invalidSources.length < 12) invalidSources.push(index + 1);
      continue;
    }
    validSourceIndexes.add(index + 1);
    if (sourceUrls.has(url.href)) duplicateSources++;
    sourceUrls.add(url.href);
  }
  const unresolved = new Set();
  let hasInlineEvidence = false;
  // Markdown code blocks and inline code are tokenized separately from prose.
  marked.walkTokens(tokens, (token) => {
    if (token.type === 'link') {
      try {
        const url = new URL(token.href);
        if (sourceUrls.has(url.href)) hasInlineEvidence = true;
      } catch { /* Relative and invalid links do not cite an external source. */ }
    }
    if (token.type !== 'text' || token.tokens) return;
    for (const match of token.text.matchAll(/(?<![!\\])\[(\d{1,3})\](?!\()/g)) {
      const index = Number(match[1]);
      if (!validSourceIndexes.has(index)) unresolved.add(index);
      else hasInlineEvidence = true;
    }
  });
  // A single citation can hide long stretches of unsupported news prose.
  // These paragraphs are review candidates, not claims of factual error.
  let uncitedNewsParagraphs = 0;
  const uncitedNewsExcerpts = [];
  if (article?.section === 'news') {
    for (const paragraph of tokens.filter((token) => token.type === 'paragraph')) {
      if (paragraph.text.trim().length < 120) continue;
      let cited = false;
      marked.walkTokens([paragraph], (token) => {
        if (token.type === 'link') {
          try { if (sourceUrls.has(new URL(token.href).href)) cited = true; } catch { /* Ignore relative links. */ }
        }
        if (token.type !== 'text' || token.tokens) return;
        for (const match of token.text.matchAll(/(?<![!\\])\[(\d{1,3})\](?!\()/g)) {
          if (validSourceIndexes.has(Number(match[1]))) cited = true;
        }
      });
      if (!cited) {
        uncitedNewsParagraphs++;
        if (uncitedNewsExcerpts.length < 5) uncitedNewsExcerpts.push(paragraph.text.slice(0, 160));
      }
    }
  }
  const unresolvedCitations = [...unresolved].sort((a, b) => a - b).slice(0, 20);
  return { repeatedWords, repeated, repeatedHeadings, experienceClaims,
    uncitedNewsParagraphs, uncitedNewsExcerpts,
    missingSources: sources.length === 0, missingSummary: !String(article?.summary ?? '').trim(),
    missingInlineEvidence: article?.section === 'news' && validSourceIndexes.size > 0 && !hasInlineEvidence,
    invalidSources, duplicateSources, unresolvedCitations };
}

function checkedOrigin(value) {
  const url = new URL(value);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use an HTTPS origin or a loopback HTTP origin.');
  }
  return url.origin;
}

async function readJson(url, fetcher) {
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/json' } });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error(`Unexpected response from ${new URL(url).pathname} (HTTP ${response.status}).`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty response body.');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_000_000) throw new Error('Response exceeded size limit.');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function reviewArticleQuality({ origin = 'http://127.0.0.1:3100', cursor = '1:0',
  maxArticles = 20, fetcher = fetch, paceMs = 250 } = {}) {
  origin = checkedOrigin(origin);
  const match = /^(\d+):(\d+)$/.exec(cursor);
  let page = Number(match?.[1]);
  let offset = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(page) || page < 1 || page > 10000 ||
      !Number.isSafeInteger(offset) || offset >= pageSize || !Number.isInteger(maxArticles) ||
      maxArticles < 1 || maxArticles > 100 || !Number.isInteger(paceMs) || paceMs < 0) {
    throw new Error('Invalid cursor or review bounds.');
  }
  let requests = 0;
  const get = async (path) => {
    if (requests++ && paceMs) await delay(paceMs);
    return readJson(origin + path, fetcher);
  };
  const queue = [];
  let scanned = 0;
  while (scanned < maxArticles) {
    const listing = await get(`/api/v1/articles?limit=${pageSize}&page=${page}`);
    if (!Array.isArray(listing.articles) || listing.articles.length > pageSize ||
        typeof listing.has_more !== 'boolean' || (listing.has_more && listing.articles.length !== pageSize) ||
        offset > listing.articles.length) throw new Error('Unexpected article pagination.');
    for (; offset < listing.articles.length; offset++) {
      const item = listing.articles[offset];
      if (typeof item?.slug !== 'string' || item.slug.length > 120 || !slugPattern.test(item.slug)) {
        throw new Error('Invalid article slug.');
      }
      const detail = await get('/api/v1/articles/' + encodeURIComponent(item.slug));
      if (detail?.slug !== item.slug || typeof detail.body !== 'string') throw new Error('Invalid article detail.');
      scanned++;
      const signals = articleQualitySignals(detail);
      if (signals.repeatedWords || signals.repeatedHeadings.length || signals.experienceClaims.length || signals.missingSources || signals.missingSummary || signals.missingInlineEvidence || signals.uncitedNewsParagraphs ||
          signals.invalidSources.length || signals.duplicateSources || signals.unresolvedCitations.length) {
        queue.push({ slug: item.slug, title: detail.title, articleUrl: origin + '/articles/' + item.slug, ...signals });
      }
      if (scanned === maxArticles) {
        const following = offset + 1;
        const nextCursor = following < listing.articles.length ? `${page}:${following}` :
          listing.has_more ? `${page + 1}:0` : null;
        return { scanned, queue, nextCursor };
      }
    }
    if (!listing.has_more) return { scanned, queue, nextCursor: null };
    page++;
    offset = 0;
    if (page > 10000) throw new Error('Page bound exceeded.');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const options = {};
    for (let i = 2; i < process.argv.length; i += 2) {
      const flag = process.argv[i], value = process.argv[i + 1];
      if (!value || !['--origin', '--cursor', '--max-articles'].includes(flag)) {
        throw new Error('Usage: node scripts/review-article-quality.mjs [--origin URL] [--cursor PAGE:OFFSET] [--max-articles 1-100]');
      }
      if (flag === '--max-articles') options.maxArticles = Number(value);
      else options[flag.slice(2)] = value;
    }
    console.log(JSON.stringify(await reviewArticleQuality(options), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
