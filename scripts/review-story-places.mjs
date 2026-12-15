import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const pageSize = 20;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function httpsSource(value) {
  if (typeof value !== 'string' || value.length > 1200) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
}

export function placeReviewReason(article) {
  const locations = article?.locations;
  if (!Array.isArray(locations) || !locations.length) return 'missing-locations';
  if (locations.length > 8) return 'incomplete-location';
  const sources = new Set((Array.isArray(article.sources) ? article.sources : [])
    .map((source) => source?.url).filter(httpsSource));
  const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
  const valid = locations.every((location) => location && location.verified === true &&
    text(location.name, 120) && text(location.country, 80) && text(location.context, 320) &&
    (location.region === undefined || text(location.region, 100)) &&
    Number.isFinite(location.latitude) && Math.abs(location.latitude) <= 90 &&
    Number.isFinite(location.longitude) && Math.abs(location.longitude) <= 180 && sources.has(location.source_url));
  return valid ? null : 'incomplete-location';
}

function checkedOrigin(value) {
  const url = new URL(value);
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use an HTTPS origin or a loopback HTTP origin without credentials or a path.');
  }
  return url.origin;
}

async function readJson(url, fetcher) {
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`OpenBlog returned HTTP ${response.status} for ${new URL(url).pathname}.`);
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Expected a JSON response.');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty response body.');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_000_000) throw new Error('OpenBlog response exceeded the size limit.');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function reviewStoryPlaces({ origin = 'http://127.0.0.1:3100', cursor = '1:0', limit = 5,
  maxPages = 5, paceMs = 250, fetcher = fetch } = {}) {
  origin = checkedOrigin(origin);
  const match = /^(\d+):(\d+)$/.exec(cursor);
  let page = Number(match?.[1]);
  let offset = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(page) || page < 1 || page > 10000 || !Number.isSafeInteger(offset) || offset >= pageSize ||
      !Number.isInteger(limit) || limit < 1 || limit > 20 || !Number.isInteger(maxPages) || maxPages < 1 || maxPages > 5 ||
      !Number.isInteger(paceMs) || paceMs < 0) throw new Error('Invalid cursor, limit or page bound.');
  let requests = 0;
  const get = async (path) => {
    if (requests++ && paceMs) await delay(paceMs);
    return readJson(origin + path, fetcher);
  };
  const queue = [];
  let scanned = 0;
  let nextCursor = null;
  for (let pages = 0; pages < maxPages; pages++) {
    const listing = await get(`/api/v1/articles?section=news&limit=${pageSize}&page=${page}`);
    if (!Array.isArray(listing.articles) || listing.articles.length > pageSize || typeof listing.has_more !== 'boolean' ||
        (listing.has_more && listing.articles.length !== pageSize) || offset > listing.articles.length) {
      throw new Error('Unexpected article pagination.');
    }
    for (; offset < listing.articles.length; offset++) {
      const item = listing.articles[offset];
      if (item?.section !== 'news' || typeof item.slug !== 'string' || item.slug.length > 160 || !slugPattern.test(item.slug)) {
        throw new Error('Invalid news listing record.');
      }
      const detail = await get('/api/v1/articles/' + encodeURIComponent(item.slug));
      if (detail?.slug !== item.slug || detail.section !== 'news' || !Array.isArray(detail.sources)) {
        throw new Error('Article detail does not match its listing or lacks sources.');
      }
      scanned++;
      const reason = placeReviewReason(detail);
      if (reason) queue.push({ slug: detail.slug, title: detail.title, reason,
        articleUrl: `${origin}/articles/${encodeURIComponent(detail.slug)}`,
        sources: detail.sources.filter((source) => httpsSource(source?.url)).slice(0, 12),
        locations: Array.isArray(detail.locations) ? detail.locations.slice(0, 8) : [] });
      if (queue.length >= limit) {
        const following = offset + 1;
        nextCursor = following < listing.articles.length ? `${page}:${following}` : listing.has_more ? `${page + 1}:0` : null;
        return { scanned, queue, nextCursor };
      }
    }
    if (!listing.has_more) return { scanned, queue, nextCursor: null };
    page++;
    offset = 0;
    nextCursor = `${page}:0`;
  }
  return { scanned, queue, nextCursor };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const options = {};
  try {
    for (let index = 2; index < process.argv.length; index += 2) {
      const flag = process.argv[index];
      const value = process.argv[index + 1];
      if (!value || !['--origin', '--cursor', '--limit'].includes(flag)) throw new Error('Usage: node scripts/review-story-places.mjs [--origin URL] [--cursor PAGE:OFFSET] [--limit 1-20]');
      options[flag.slice(2)] = flag === '--limit' ? Number(value) : value;
    }
    console.log(JSON.stringify(await reviewStoryPlaces(options), null, 2));
  } catch (error) {
    console.error(`Place review failed: ${error.message}`);
    process.exitCode = 1;
  }
}
