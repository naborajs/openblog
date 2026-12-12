import { parse } from 'parse5';

const originInput = process.env.OPENBLOG_AUDIT_ORIGIN || process.env.PREVIEW_URL || 'http://127.0.0.1:3100';
const originUrl = new URL(originInput);
if (!['http:', 'https:'].includes(originUrl.protocol) || originUrl.username || originUrl.password ||
    originUrl.pathname !== '/' || originUrl.search || originUrl.hash) {
  throw new Error('OPENBLOG_AUDIT_ORIGIN must be an HTTP(S) origin without credentials, path, query, or fragment.');
}
const origin = originUrl.origin;
const concurrency = Math.min(6, Math.max(1, Number.parseInt(process.env.OPENBLOG_AUDIT_CONCURRENCY || '4', 10) || 4));
const timeoutMs = Math.min(30_000, Math.max(1_000, Number.parseInt(process.env.OPENBLOG_AUDIT_TIMEOUT_MS || '10000', 10) || 10_000));
const maxPages = Number.parseInt(process.env.OPENBLOG_AUDIT_MAX_PAGES || '0', 10) || 0;
const failures = [];

function xmlLocations(xml) {
  return [...xml.matchAll(/<loc>([\s\S]*?)<\/loc>/gi)].map((match) => match[1]
    .replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"').replaceAll('&apos;', "'"));
}

function linksAndIds(html, pageUrl) {
  const links = [];
  const ids = new Set();
  const visit = (node) => {
    if (node.attrs) {
      const id = node.attrs.find((attribute) => attribute.name === 'id')?.value;
      if (id) ids.add(id);
      if (node.tagName === 'a') {
        const href = node.attrs.find((attribute) => attribute.name === 'href')?.value;
        if (href) {
          try {
            const target = new URL(href, pageUrl);
            if (target.origin === origin) links.push({ from: pageUrl, target: target.href });
          } catch { /* Ignore malformed href values; the browser cannot navigate them either. */ }
        }
      }
    }
    for (const child of node.childNodes ?? []) visit(child);
    if (node.content) visit(node.content);
  };
  visit(parse(html));
  return { links, ids };
}

async function fetchText(url) {
  const response = await fetchSameOrigin(url);
  const body = await response.text();
  return { response, body };
}

async function fetchSameOrigin(input, init = {}) {
  let url = new URL(input, origin);
  if (url.origin !== origin) throw new Error('Audit refused a request outside the configured origin.');
  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await fetch(url, { ...init, redirect: 'manual', signal: init.signal ?? AbortSignal.timeout(timeoutMs) });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    if (!location) return response;
    await response.body?.cancel();
    const nextUrl = new URL(location, url);
    if (nextUrl.origin !== origin) throw new Error('Audit refused a redirect outside the configured origin.');
    if (redirects === 5) throw new Error('Audit stopped after five same-origin redirects.');
    url = nextUrl;
  }
}

async function runBatch(items, workerCount, fn) {
  let cursor = 0;
  const output = [];
  await Promise.all(Array.from({ length: Math.min(workerCount, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      try { output[index] = await fn(items[index]); }
      catch (error) { output[index] = { input: items[index], error: `${error.name}: ${error.message}` }; }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }));
  return output;
}

const robotsUrl = new URL('/robots.txt', origin).href;
const rootSitemapUrl = new URL('/sitemap.xml', origin).href;
const newsSitemapUrl = new URL('/news-sitemap.xml', origin).href;
let robots = '';
try {
  const { response, body } = await fetchText(robotsUrl);
  if (!response.ok) failures.push({ kind: 'robots', url: robotsUrl, status: response.status });
  else robots = body;
} catch (error) { failures.push({ kind: 'robots', url: robotsUrl, error: `${error.name}: ${error.message}` }); }

const disallowsAll = /^\s*Disallow:\s*\/\s*$/im.test(robots);
const advertisedSitemaps = [...robots.matchAll(/^\s*Sitemap:\s*(\S+)/gim)].flatMap((match) => {
  try {
    const sitemapUrl = new URL(match[1], origin);
    return sitemapUrl.origin === origin ? [sitemapUrl.href] : [];
  } catch { return []; }
});
for (const sitemapUrl of [rootSitemapUrl, newsSitemapUrl]) {
  try {
    const { response, body } = await fetchText(sitemapUrl);
    if (!response.ok) failures.push({ kind: 'sitemap', url: sitemapUrl, status: response.status });
    else if (!/<(?:urlset|sitemapindex)\b/i.test(body)) failures.push({ kind: 'sitemap', url: sitemapUrl, error: 'Response is not a sitemap XML document.' });
    if (!disallowsAll && !advertisedSitemaps.some((value) => new URL(value, origin).href === sitemapUrl)) {
      failures.push({ kind: 'robots-sitemap-reference', url: sitemapUrl, error: 'Crawlable site does not advertise this sitemap in robots.txt.' });
    }
  } catch (error) { failures.push({ kind: 'sitemap', url: sitemapUrl, error: `${error.name}: ${error.message}` }); }
}

async function collectSitemapPages(sitemapUrl, visited = new Set(), depth = 0) {
  if (visited.has(sitemapUrl)) return [];
  if (depth > 4) {
    failures.push({ kind: 'sitemap-index', url: sitemapUrl, error: 'Sitemap index nesting exceeds four levels.' });
    return [];
  }
  visited.add(sitemapUrl);
  let response;
  let body;
  try { ({ response, body } = await fetchText(sitemapUrl)); }
  catch (error) {
    failures.push({ kind: 'sitemap-pages', url: sitemapUrl, error: `${error.name}: ${error.message}` });
    return [];
  }
  if (!response.ok) {
    failures.push({ kind: 'sitemap-pages', url: sitemapUrl, status: response.status });
    return [];
  }
  if (/<sitemapindex\b/i.test(body)) {
    const nested = [];
    for (const value of xmlLocations(body)) {
      try {
        const nestedUrl = new URL(value, origin);
        if (nestedUrl.origin !== origin) failures.push({ kind: 'external-sitemap-url', url: nestedUrl.href });
        else nested.push(...await collectSitemapPages(nestedUrl.href, visited, depth + 1));
      } catch { failures.push({ kind: 'invalid-sitemap-url', url: value }); }
    }
    return nested;
  }
  if (!/<urlset\b/i.test(body)) {
    failures.push({ kind: 'sitemap-pages', url: sitemapUrl, error: 'Response is not a sitemap XML document.' });
    return [];
  }
  const pages = [];
  for (const value of xmlLocations(body)) {
    try {
      const pageUrl = new URL(value, origin);
      if (pageUrl.origin !== origin) failures.push({ kind: 'external-sitemap-url', url: pageUrl.href });
      else pages.push(pageUrl.href);
    } catch { failures.push({ kind: 'invalid-sitemap-url', url: value }); }
  }
  return pages;
}

let pageUrls = [...new Set(await collectSitemapPages(rootSitemapUrl))];

const partial = maxPages > 0 && pageUrls.length > maxPages;
if (partial) pageUrls = pageUrls.slice(0, maxPages);
if (!pageUrls.length && !disallowsAll) failures.push({ kind: 'sitemap-pages', url: rootSitemapUrl, error: 'Crawlable site sitemap contains no page URLs.' });
console.log(`Audit origin ${origin}; sitemap pages ${pageUrls.length}${partial ? ' (partial limit)' : ''}.`);

const idsByPath = new Map();
const linkOccurrences = [];
const uniqueTargets = new Set();
for (let start = 0; start < pageUrls.length; start += 24) {
  const batch = pageUrls.slice(start, start + 24);
  const results = await runBatch(batch, concurrency, async (pageUrl) => {
    const { response, body } = await fetchText(pageUrl);
    if (!response.ok) return { url: pageUrl, status: response.status };
    if (!/(?:text\/html|application\/xhtml\+xml)/i.test(response.headers.get('content-type') || '')) {
      return { url: pageUrl, status: response.status, links: [], ids: new Set() };
    }
    const parsed = linksAndIds(body, pageUrl);
    return { url: pageUrl, status: response.status, ...parsed };
  });
  for (const result of results) {
    if (result.error || result.status !== 200) {
      failures.push({ kind: 'sitemap-page', url: result.url ?? result.input, status: result.status, error: result.error });
      continue;
    }
    const pageKey = new URL(result.url);
    pageKey.hash = '';
    idsByPath.set(pageKey.href, result.ids);
    for (const link of result.links) {
      linkOccurrences.push(link);
      const target = new URL(link.target);
      target.hash = '';
      uniqueTargets.add(target.href);
    }
  }
  console.log(`Pages ${Math.min(start + batch.length, pageUrls.length)}/${pageUrls.length}; internal targets ${uniqueTargets.size}; failures ${failures.length}.`);
}

let checkedFragments = 0;
for (const link of linkOccurrences) {
  const target = new URL(link.target);
  if (!target.hash) continue;
  const targetKey = new URL(target.href);
  targetKey.hash = '';
  const ids = idsByPath.get(targetKey.href);
  if (!ids) continue;
  checkedFragments++;
  let fragment = target.hash.slice(1);
  try { fragment = decodeURIComponent(fragment); } catch { /* Preserve invalid encoding for the missing-id report. */ }
  if (!ids.has(fragment)) failures.push({ kind: 'fragment', from: link.from, target: link.target });
}

const targets = [...uniqueTargets];
console.log(`Checking ${targets.length} unique same-origin targets using GET.`);
for (let start = 0; start < targets.length; start += 40) {
  const batch = targets.slice(start, start + 40);
  const results = await runBatch(batch, concurrency, async (target) => {
    const response = await fetchSameOrigin(target, { headers: { Range: 'bytes=0-0' } });
    const status = response.status;
    await response.body?.cancel();
    return { target, status };
  });
  for (const result of results) {
    if (result.error || result.status < 200 || result.status >= 400) {
      failures.push({ kind: 'internal-link', target: result.target ?? result.input, status: result.status, error: result.error });
    }
  }
  console.log(`Targets ${Math.min(start + batch.length, targets.length)}/${targets.length}; failures ${failures.length}.`);
}

const summary = {
  origin,
  sitemapPages: pageUrls.length,
  partial,
  htmlPages: idsByPath.size,
  linkOccurrences: linkOccurrences.length,
  uniqueTargets: targets.length,
  checkedFragments,
  failures,
};
console.log(`FINAL ${JSON.stringify(summary, null, 2)}`);
if (failures.length || partial) process.exitCode = 1;
