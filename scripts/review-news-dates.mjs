import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parse } from 'parse5';
import { publicAddress, sourceUrl } from './audit-source-links.mjs';

// Date.parse normalizes some impossible dates, such as February 30.
function publicationTime(value) {
  if (typeof value !== 'string') return NaN;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(value);
  if (!match) return NaN;
  const [, year, month, day, hour, minute, second] = match;
  const calendar = new Date(0);
  calendar.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  calendar.setUTCHours(0, 0, 0, 0);
  if (calendar.getUTCFullYear() !== Number(year) || calendar.getUTCMonth() !== Number(month) - 1 ||
      calendar.getUTCDate() !== Number(day) || Number(hour ?? 0) > 23 ||
      Number(minute ?? 0) > 59 || Number(second ?? 0) > 59) return NaN;
  return Date.parse(value);
}

// Only explicit publication metadata is evidence. Modified dates and arbitrary
// page timestamps can describe updates, comments, or unrelated stories.
export function publicationDates(html) {
  if (typeof html !== 'string' || html.length > 524288) return [];
  const found = new Set();
  const add = (value) => {
    const timestamp = publicationTime(value);
    if (Number.isFinite(timestamp)) found.add(new Date(timestamp).toISOString());
  };
  function json(value, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 8) return;
    if (Array.isArray(value)) { for (const item of value.slice(0, 100)) json(item, depth + 1); return; }
    const types = [value['@type']].flat();
    if (types.some((type) => ['Article', 'NewsArticle', 'ReportageNewsArticle', 'BlogPosting'].includes(type))) add(value.datePublished);
    if (value['@graph']) json(value['@graph'], depth + 1);
    if (value.mainEntity) json(value.mainEntity, depth + 1);
  }
  function walk(node) {
    const attrs = Object.fromEntries((node.attrs ?? []).map(({ name, value }) => [name.toLowerCase(), value]));
    if (node.tagName === 'meta' && ['article:published_time', 'datepublished'].includes((attrs.property || attrs.name || attrs.itemprop || '').toLowerCase())) add(attrs.content);
    if (node.tagName === 'script' && attrs.type?.toLowerCase() === 'application/ld+json') {
      try { json(JSON.parse((node.childNodes ?? []).map((child) => child.value ?? '').join(''))); } catch { /* Ignore malformed metadata. */ }
    }
    for (const child of node.childNodes ?? []) walk(child);
  }
  walk(parse(html));
  return [...found].sort();
}

export function compareSourceDates(articleDate, dates, thresholdDays = 30) {
  const articleTime = publicationTime(articleDate);
  if (!Number.isFinite(articleTime) || !Number.isFinite(thresholdDays) || thresholdDays < 1 ||
      !Array.isArray(dates) || dates.some((date) => !Number.isFinite(publicationTime(date)))) {
    return { state: 'unknown' };
  }
  if (!dates.length) return { state: 'unknown' };
  dates = [...new Set(dates)].sort((a, b) => publicationTime(a) - publicationTime(b));
  // Conflicting metadata may belong to a related article on the same page.
  if (dates.length > 1 && Date.parse(dates.at(-1)) - Date.parse(dates[0]) > 86400000) return { state: 'ambiguous', dates };
  const ageDays = Math.floor((articleTime - publicationTime(dates.at(-1))) / 86400000);
  return { state: ageDays > thresholdDays ? 'older-source-review' : ageDays < -1 ? 'later-source-review' : 'within-window', ageDays, dates };
}

export async function fetchSourceHtml(value, { resolveHost = lookup, send = request, maxRedirects = 0 } = {}) {
  if (!Number.isInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > 3) throw new Error('Invalid redirect limit.');
  const url = sourceUrl(value);
  if (!url) throw new Error('Blocked source URL.');
  let timer;
  let addresses;
  try {
    addresses = await Promise.race([
      resolveHost(url.hostname, { all: true, verbatim: true }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('DNS timeout')), 8000); }),
    ]);
  } finally { clearTimeout(timer); }
  if (!addresses.length || addresses.some(({ address, family }) => !publicAddress(address) || isIP(address) !== family)) {
    throw new Error('Blocked source address.');
  }
  const address = addresses[0];
  const result = await new Promise((resolve, reject) => {
    const req = send(url, { agent: false, signal: AbortSignal.timeout(10000), maxHeaderSize: 16384,
      headers: { Accept: 'text/html', 'User-Agent': 'OpenBlog-Editorial-Audit/1.0' },
      lookup(_host, options, callback) {
        if (options?.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      },
    }, (res) => {
      if (maxRedirects && [301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        const location = res.headers.location;
        res.destroy(); resolve({ location }); return;
      }
      if (res.statusCode !== 200 || !String(res.headers['content-type'] ?? '').toLowerCase().includes('text/html')) {
        res.destroy(); reject(new Error('Source unavailable or not HTML.')); return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 524288) { res.destroy(new Error('Source size limit exceeded.')); return; }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('error', reject);
    req.end();
  });
  if (typeof result === 'string') return result;
  let target;
  try { target = sourceUrl(new URL(result.location, url).href); } catch { /* Block invalid redirects. */ }
  const host = (name) => name.replace(/^www\./i, '').toLowerCase();
  if (!target || host(target.hostname) !== host(url.hostname)) throw new Error('Blocked source redirect.');
  // Resolve and validate the next destination independently before making a request.
  return fetchSourceHtml(target.href, { resolveHost, send, maxRedirects: maxRedirects - 1 });
}

export async function reviewNewsDates(article, { load = fetchSourceHtml } = {}) {
  if (article?.section !== 'news' || !Array.isArray(article.sources) || article.sources.length > 12) {
    throw new Error('Provide a news article with at most 12 sources.');
  }
  const results = [];
  // Sequential requests keep load low. Restricted and redirected pages need manual review.
  for (const source of article.sources) {
    const url = sourceUrl(source?.url);
    if (!url) { results.push({ state: 'blocked' }); continue; }
    try {
      const dates = publicationDates(await load(url.href));
      results.push({ source: url.origin + url.pathname, ...compareSourceDates(article.published_at, dates) });
    } catch { results.push({ source: url.origin + url.pathname, state: 'unavailable' }); }
  }
  return { slug: article.slug, note: 'Date differences are review signals; older background sources may be appropriate.', results };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv[2] !== '--input' || !process.argv[3] || process.argv.length !== 4) throw new Error('Use --input ARTICLE.json.');
    const input = await readFile(process.argv[3], 'utf8');
    if (input.length > 2000000) throw new Error('Input exceeds size limit.');
    console.log(JSON.stringify(await reviewNewsDates(JSON.parse(input)), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
