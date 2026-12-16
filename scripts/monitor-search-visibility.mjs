import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const DAY = 86_400_000;
const MAX_ROWS = 10_000;

export function sitePrefix(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/')) {
    throw new Error('Use an HTTPS URL-prefix property ending in /.');
  }
  return url.href;
}

function belongsToSite(value, site) {
  try {
    const url = new URL(value);
    const prefix = new URL(site);
    return url.origin === prefix.origin && !url.username && !url.password && !url.hash && url.pathname.startsWith(prefix.pathname);
  } catch { return false; }
}

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function periodEnding(end, days) {
  if (!validDate(end) || !Number.isInteger(days) || days < 1 || days > 90) throw new Error('Invalid date or day count.');
  const start = new Date(Date.parse(end) - (days - 1) * DAY).toISOString().slice(0, 10);
  return { start, end, days };
}

function validSurface(type, scope) {
  return ['web', 'discover', 'googleNews'].includes(type) && ['overall', 'generativeAi'].includes(scope) &&
    !(type === 'googleNews' && scope === 'generativeAi');
}

export function summarizeRows(rows, site, { scope = 'overall', type = 'web' } = {}) {
  site = sitePrefix(site);
  if (!Array.isArray(rows) || !validSurface(type, scope)) throw new Error('Search Console returned invalid rows or scope.');
  const pageOnly = scope === 'generativeAi' || type !== 'web';
  const grouped = new Map();
  for (const row of rows) {
    const keys = Array.isArray(row?.keys) ? row.keys : [];
    const [page, query = null] = keys;
    if (keys.length !== (pageOnly ? 1 : 2) || !belongsToSite(page, site) ||
        (!pageOnly && (typeof query !== 'string' || !query || query.length > 1000)) ||
        ![row.clicks, row.impressions, ...(pageOnly ? [] : [row.position])].every((n) => Number.isFinite(n) && n >= 0)) {
      throw new Error('Search Console returned an invalid analytics row.');
    }
    const key = JSON.stringify([page, query]);
    const entry = grouped.get(key) ?? { page, query, clicks: 0, impressions: 0, positionTotal: 0 };
    entry.clicks += row.clicks;
    entry.impressions += row.impressions;
    if (!pageOnly) entry.positionTotal += row.position * row.impressions;
    grouped.set(key, entry);
  }
  return [...grouped.values()].map(({ positionTotal, ...row }) => ({ ...row,
    ctr: row.impressions ? row.clicks / row.impressions : null,
    position: !pageOnly && row.impressions ? positionTotal / row.impressions : null,
  })).sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || a.page.localeCompare(b.page) || (a.query ?? '').localeCompare(b.query ?? ''));
}

export function compareSnapshots(current, previous) {
  if (!previous || previous.version !== 1 || current.site !== previous.site || current.scope !== previous.scope ||
      (current.type ?? 'web') !== (previous.type ?? 'web') ||
      current.period.days !== previous.period?.days || !Array.isArray(previous.rows)) {
    throw new Error('Baseline must have the same site, scope and period length.');
  }
  const key = ({ page, query }) => JSON.stringify([page, query]);
  const old = new Map(previous.rows.map((row) => [key(row), row]));
  const changes = current.rows.map((row) => {
    const prior = old.get(key(row));
    old.delete(key(row));
    return { page: row.page, query: row.query, status: prior ? 'observed-in-both' : 'newly-observed',
      clicksChange: prior ? row.clicks - prior.clicks : null,
      impressionsChange: prior ? row.impressions - prior.impressions : null,
      positionImprovement: prior?.position != null && row.position != null ? prior.position - row.position : null };
  });
  for (const row of old.values()) changes.push({ page: row.page, query: row.query, status: 'not-observed',
    clicksChange: null, impressionsChange: null, positionImprovement: null });
  return changes;
}

async function googleJson(url, token, body, fetcher) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await fetcher(url, { method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (response.ok) return response.json();
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      const retry = Number(response.headers.get('retry-after'));
      await delay(Math.min(30000, Math.max(500, Number.isFinite(retry) && retry > 0 ? retry * 1000 : 1000 * 2 ** attempt)) + Math.random() * 250);
      continue;
    }
    throw new Error(`Google Search Console returned HTTP ${response.status}.`);
  }
}

export async function searchSnapshot({ site, period, scope = 'overall', type = 'web', token, inspect = 0, fetcher = fetch }) {
  site = sitePrefix(site);
  if (!token || !validSurface(type, scope) || !Number.isInteger(inspect) || inspect < 0 || inspect > 10 ||
      !period || JSON.stringify(periodEnding(period.end, period.days)) !== JSON.stringify(period)) {
    throw new Error('Invalid token, scope, inspection limit or period.');
  }
  const endpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`;
  const raw = [];
  let capped = false;
  for (let startRow = 0; startRow < MAX_ROWS; startRow += 5000) {
    const result = await googleJson(endpoint, token, { startDate: period.start, endDate: period.end,
      // Google does not provide query or position breakdowns for generative AI scope.
      dimensions: scope === 'generativeAi' || type !== 'web' ? ['page'] : ['page', 'query'], type, scope, dataState: 'final', rowLimit: 5000, startRow }, fetcher);
    const rows = result.rows ?? [];
    if (!Array.isArray(rows) || rows.length > 5000) throw new Error('Invalid Search Console page.');
    raw.push(...rows);
    if (rows.length < 5000) break;
    if (raw.length === MAX_ROWS) capped = true;
  }
  const rows = summarizeRows(raw, site, { scope, type });
  const pages = [...new Set(rows.map((row) => row.page))].slice(0, inspect);
  const inspections = [];
  for (const page of pages) {
    try {
      const result = await googleJson('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', token,
        { inspectionUrl: page, siteUrl: site, languageCode: 'en' }, fetcher);
      const status = result.inspectionResult?.indexStatusResult;
      inspections.push(status ? { page, verdict: status.verdict ?? null, coverageState: status.coverageState ?? null,
        indexingState: status.indexingState ?? null, googleCanonical: status.googleCanonical ?? null,
        userCanonical: status.userCanonical ?? null, lastCrawlTime: status.lastCrawlTime ?? null } : { page, error: 'Missing index status' });
    } catch (error) { inspections.push({ page, error: error.message }); }
  }
  let sitemaps;
  try {
    const result = await googleJson(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/sitemaps`, token, undefined, fetcher);
    if (result.sitemap !== undefined && !Array.isArray(result.sitemap)) throw new Error('Invalid sitemap response.');
    sitemaps = { status: 'observed', entries: (result.sitemap ?? []).map((item) => ({
      path: item.path, pending: Boolean(item.isPending), errors: item.errors ?? null, warnings: item.warnings ?? null,
      lastSubmitted: item.lastSubmitted ?? null, lastDownloaded: item.lastDownloaded ?? null,
    })) };
  } catch (error) { sitemaps = { status: 'unavailable', error: error.message }; }
  return { version: 1, site, scope, type, period, generatedAt: new Date().toISOString(), capped,
    note: 'Search Console returns top observed rows and may omit anonymized queries. Inspections describe Google’s indexed version.',
    rows, inspections, sitemaps };
}

async function accessToken() {
  const { GOOGLE_SEARCH_CONSOLE_ACCESS_TOKEN: token, GOOGLE_OAUTH_CLIENT_ID: clientId,
    GOOGLE_OAUTH_CLIENT_SECRET: clientSecret, GOOGLE_OAUTH_REFRESH_TOKEN: refreshToken } = process.env;
  if (token) return token;
  if (!clientId || !clientSecret || !refreshToken) throw new Error('Set a Search Console access token or OAuth refresh credentials in the environment.');
  const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }) });
  if (!response.ok) throw new Error(`Google OAuth refresh returned HTTP ${response.status}.`);
  const result = await response.json();
  if (!result.access_token) throw new Error('Google OAuth returned no access token.');
  return result.access_token;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const options = { site: 'https://blog.naborajs.me/', days: 7, inspect: 5, scope: 'overall', type: 'web' };
    const allowed = new Set(['site', 'days', 'end', 'inspect', 'scope', 'type', 'baseline']);
    for (let i = 2; i < process.argv.length; i += 2) {
      const key = process.argv[i]?.replace(/^--/, '');
      if (!allowed.has(key) || !process.argv[i + 1]) throw new Error('Use --site, --days, --end, --inspect, --scope, --type or --baseline with a value.');
      options[key] = ['days', 'inspect'].includes(key) ? Number(process.argv[i + 1]) : process.argv[i + 1];
    }
    const end = options.end || new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10);
    const period = periodEnding(end, options.days);
    let baseline;
    if (options.baseline) {
      const data = await readFile(options.baseline, 'utf8');
      if (data.length > 20_000_000) throw new Error('Baseline exceeds 20 MB.');
      baseline = JSON.parse(data);
    }
    const snapshot = await searchSnapshot({ ...options, period, token: await accessToken() });
    if (baseline) snapshot.changes = compareSnapshots(snapshot, baseline);
    console.log(JSON.stringify(snapshot, null, 2));
    if (snapshot.inspections.some((item) => item.error) || snapshot.sitemaps.status === 'unavailable') process.exitCode = 1;
  } catch (error) {
    console.error(`Visibility monitor failed: ${error.message}`);
    process.exitCode = 1;
  }
}
