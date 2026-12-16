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
const jsonOnly = process.env.OPENBLOG_AUDIT_JSON_ONLY === '1';
const progress = (...args) => { if (!jsonOnly) console.log(...args); };
const failures = [];
const seoWarnings = [];

function xmlLocations(xml) {
  return [...xml.matchAll(/<loc>([\s\S]*?)<\/loc>/gi)].map((match) => match[1]
    .replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"').replaceAll('&apos;', "'"));
}

function decodeXmlText(value) {
  return value.replace(/&#(?:x([\da-f]+)|(\d+));/gi, (entity, hex, decimal) => {
    const point = Number.parseInt(hex || decimal, hex ? 16 : 10);
    return Number.isInteger(point) && point >= 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point) : entity;
  }).replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'").replaceAll('&amp;', '&').trim();
}

function xmlTagValues(xml, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...xml.matchAll(new RegExp(`<${escapedName}\\b[^>]*>([\\s\\S]*?)</${escapedName}>`, 'gi'))]
    .map((match) => decodeXmlText(match[1]));
}

function inspectNewsSitemap(url, xml) {
  const report = (issue, detail) => failures.push({ kind: 'news-sitemap-content', url, issue, detail });
  const root = /<urlset\b([^>]*)>/i.exec(xml);
  if (!root) {
    report('root', 'Expected a urlset document.');
    return 0;
  }
  if (!/\bxmlns=["']http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9["']/i.test(root[1])) {
    report('sitemap-namespace', 'The urlset is missing the standard sitemap namespace.');
  }
  const newsNamespace = /\bxmlns:([a-z_][\w.-]*)=["']http:\/\/www\.google\.com\/schemas\/sitemap-news\/0\.9["']/i.exec(root[1]);
  if (!newsNamespace) {
    report('news-namespace', 'The urlset is missing the Google News sitemap namespace.');
    return 0;
  }

  const prefix = newsNamespace[1];
  const entries = [...xml.matchAll(/<url\b[^>]*>([\s\S]*?)<\/url>/gi)];
  if (entries.length > 1000) report('entry-limit', `Found ${entries.length} URL entries; Google News sitemaps allow at most 1,000 news entries.`);
  const seenUrls = new Set();
  const now = Date.now();
  const twoDaysAgo = now - 48 * 60 * 60 * 1000;
  let validEntries = 0;

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index][1];
    const entryNumber = index + 1;
    const values = (name) => xmlTagValues(entry, name);
    const locs = values('loc');
    let validLocation = false;
    if (locs.length !== 1 || !locs[0]) {
      report('location', `Entry ${entryNumber} must contain exactly one non-empty loc.`);
    } else {
      try {
        const page = new URL(locs[0]);
        if (page.origin !== origin || page.search || page.hash) {
          report('location', `Entry ${entryNumber} must point to a same-origin canonical article URL.`);
        } else if (seenUrls.has(page.href)) {
          report('duplicate-location', `Entry ${entryNumber} duplicates ${page.href}.`);
        } else {
          seenUrls.add(page.href);
          validLocation = true;
        }
      } catch { report('location', `Entry ${entryNumber} has an invalid loc URL.`); }
    }

    const newsBlocks = [...entry.matchAll(new RegExp(`<${prefix}:news\\b[^>]*>([\\s\\S]*?)</${prefix}:news>`, 'gi'))];
    if (newsBlocks.length !== 1) {
      report('news-record', `Entry ${entryNumber} must contain exactly one news:news record.`);
      continue;
    }
    const news = newsBlocks[0][1];
    const publications = xmlTagValues(news, `${prefix}:publication`);
    const publicationBlocks = [...news.matchAll(new RegExp(`<${prefix}:publication\\b[^>]*>([\\s\\S]*?)</${prefix}:publication>`, 'gi'))];
    if (publications.length !== 1 || publicationBlocks.length !== 1) {
      report('publication', `Entry ${entryNumber} must contain exactly one news:publication.`);
      continue;
    }
    const names = xmlTagValues(publicationBlocks[0][1], `${prefix}:name`);
    const languages = xmlTagValues(publicationBlocks[0][1], `${prefix}:language`);
    if (names.length !== 1 || names[0] !== 'OpenBlog') report('publication-name', `Entry ${entryNumber} must name the publication OpenBlog.`);
    if (languages.length !== 1 || !/^(?:[a-z]{2,3}|zh-(?:cn|tw))$/i.test(languages[0])) {
      report('publication-language', `Entry ${entryNumber} must contain one ISO 639 language code.`);
    }

    const dates = xmlTagValues(news, `${prefix}:publication_date`);
    const datePattern = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
    const publishedAt = dates.length === 1 && datePattern.test(dates[0]) ? Date.parse(dates[0]) : Number.NaN;
    if (!Number.isFinite(publishedAt)) {
      report('publication-date', `Entry ${entryNumber} must contain one valid W3C publication date.`);
    } else if (publishedAt < twoDaysAgo || publishedAt > now) {
      report('publication-date-window', `Entry ${entryNumber} publication date must be within the past 48 hours.`);
    }
    const titles = xmlTagValues(news, `${prefix}:title`);
    if (titles.length !== 1 || !titles[0]) report('title', `Entry ${entryNumber} must contain one non-empty news title.`);
    if (validLocation && names.length === 1 && names[0] === 'OpenBlog' && languages.length === 1 &&
        /^(?:[a-z]{2,3}|zh-(?:cn|tw))$/i.test(languages[0]) && Number.isFinite(publishedAt) &&
        publishedAt >= twoDaysAgo && publishedAt <= now && titles.length === 1 && titles[0]) validEntries++;
  }
  return validEntries;
}

function textContent(node) {
  if (node.nodeName === '#text') return node.value ?? '';
  return [...(node.childNodes ?? []), ...(node.content ? [node.content] : [])].map(textContent).join('');
}

function structuredNodes(value, output = []) {
  if (Array.isArray(value)) {
    for (const item of value) structuredNodes(item, output);
  } else if (value && typeof value === 'object') {
    output.push(value);
    if (value['@graph']) structuredNodes(value['@graph'], output);
  }
  return output;
}

function linksAndIds(html, pageUrl) {
  const links = [];
  const ids = new Set();
  const seo = { titles: [], descriptions: [], canonicals: [], robots: [], ogTypes: [], structuredData: [], structuredDataErrors: [] };
  const attribute = (node, name) => node.attrs?.find((item) => item.name === name)?.value;
  const visit = (node) => {
    if (node.attrs) {
      const id = attribute(node, 'id');
      if (id) ids.add(id);
      if (node.tagName === 'a') {
        const href = attribute(node, 'href');
        if (href) {
          try {
            const target = new URL(href, pageUrl);
            if (target.origin === origin) links.push({ from: pageUrl, target: target.href });
          } catch { /* Ignore malformed href values; the browser cannot navigate them either. */ }
        }
      }
      if (node.tagName === 'title') seo.titles.push(textContent(node).trim());
      if (node.tagName === 'meta') {
        const name = (attribute(node, 'name') || '').toLowerCase();
        const property = (attribute(node, 'property') || '').toLowerCase();
        const content = (attribute(node, 'content') || '').trim();
        if (name === 'description') seo.descriptions.push(content);
        if (['robots', 'googlebot', 'bingbot'].includes(name)) seo.robots.push(content);
        if (property === 'og:type') seo.ogTypes.push(content.toLowerCase());
      }
      if (node.tagName === 'link' && (attribute(node, 'rel') || '').toLowerCase().split(/\s+/).includes('canonical')) {
        seo.canonicals.push(attribute(node, 'href') || '');
      }
      if (node.tagName === 'script' && (attribute(node, 'type') || '').toLowerCase() === 'application/ld+json') {
        try { seo.structuredData.push(JSON.parse(textContent(node))); }
        catch (error) { seo.structuredDataErrors.push(`${error.name}: ${error.message}`); }
      }
    }
    for (const child of node.childNodes ?? []) visit(child);
    if (node.content) visit(node.content);
  };
  visit(parse(html));
  return { links, ids, seo };
}

function inspectPageSeo(url, seo) {
  const fail = (issue, detail) => failures.push({ kind: 'page-seo', url, issue, detail });
  if (seo.titles.length !== 1 || !seo.titles[0]) fail('title', `Expected one non-empty title; found ${seo.titles.length}.`);
  if (seo.descriptions.length !== 1 || !seo.descriptions[0]) fail('description', `Expected one non-empty meta description; found ${seo.descriptions.length}.`);
  if (seo.canonicals.length !== 1 || !seo.canonicals[0]) {
    fail('canonical-count', `Expected one canonical link; found ${seo.canonicals.length}.`);
  } else {
    try {
      const canonical = new URL(seo.canonicals[0], url);
      const expected = new URL(url);
      canonical.hash = '';
      expected.hash = '';
      if (canonical.origin !== origin || canonical.href !== expected.href) {
        fail('canonical-target', `Canonical must be the same-origin sitemap URL (${expected.href}).`);
      }
    } catch { fail('canonical-url', 'Canonical href is not a valid URL.'); }
  }
  if (seo.robots.some((content) => /(?:^|[,\s])noindex(?:$|[,\s])/i.test(content))) {
    fail('indexability', 'A sitemap URL contains a robots noindex directive.');
  }
  for (const error of seo.structuredDataErrors) fail('json-ld', error);
  const schema = seo.structuredData.flatMap((value) => structuredNodes(value));
  if (seo.ogTypes.includes('article')) {
    const article = schema.find((node) => {
      const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
      return types.some((type) => ['Article', 'BlogPosting', 'NewsArticle'].includes(type));
    });
    if (!article) fail('article-schema', 'An article page has no Article, BlogPosting, or NewsArticle JSON-LD node.');
    else {
      for (const [property, label] of [['headline', 'headline'], ['datePublished', 'publication date'], ['author', 'author']]) {
        if (!article[property]) seoWarnings.push({ kind: 'article-schema-recommended', url, missing: label });
      }
      if (!article.image) seoWarnings.push({ kind: 'article-schema-recommended', url, missing: 'representative image' });
    }
  }
}

function hasCompletePhotoRights(article) {
  const credit = article.cover_credit;
  if (!credit || credit.provider !== 'Wikimedia Commons' || credit.media_type !== 'photograph' ||
      !['creator', 'license', 'source_url', 'license_url', 'visual_review', 'relevance'].every((key) =>
        typeof credit[key] === 'string' && credit[key].trim()) || !/^[a-f0-9]{64}$/i.test(credit.sha256 || '')) return false;
  try {
    const source = new URL(credit.source_url);
    const license = new URL(credit.license_url);
    const cover = new URL(article.cover_url, origin);
    const digest = /^\/media\/(?:covers\/commons-)?([a-f0-9]{64})-cover\.(?:jpe?g|png|webp)$/i.exec(cover.pathname)?.[1];
    const licenseName = credit.license.toLowerCase().replaceAll('-', ' ');
    const isBy = /^cc by (?:2\.0|2\.5|3\.0|4\.0)$/.test(licenseName);
    const isPublicDomain = /^(?:cc0(?: 1\.0)?|public domain)$/.test(licenseName);
    const licensePath = license.pathname.replace(/\/$/, '');
    const validLicensePath = isBy
      ? /^\/licenses\/by\/(?:2\.0|2\.5|3\.0|4\.0)$/.test(licensePath)
      : /^\/publicdomain\/(?:zero|mark)\/1\.0(?:\/deed\.[a-z]{2}(?:-[A-Z]{2})?)?$/.test(licensePath);
    return Boolean(digest && digest === credit.sha256.toLowerCase() && cover.origin === origin &&
      source.protocol === 'https:' && source.hostname === 'commons.wikimedia.org' && !source.username && !source.password &&
      !source.search && !source.hash && /^\/wiki\/File:[^/]+$/.test(source.pathname) &&
      license.protocol === 'https:' && license.hostname === 'creativecommons.org' && !license.username && !license.password &&
      !license.search && !license.hash && validLicensePath && (isBy || isPublicDomain));
  } catch { return false; }
}

function hasStructuredPlaceContext(article, sourceUrls) {
  if (!Array.isArray(article?.locations)) return false;
  return article.locations.some((location) => {
    if (!location || location.verified !== true ||
        !['name', 'country', 'context', 'source_url'].every((key) =>
          typeof location[key] === 'string' && location[key].trim()) ||
        typeof location.latitude !== 'number' || !Number.isFinite(location.latitude) ||
        location.latitude < -90 || location.latitude > 90 ||
        typeof location.longitude !== 'number' || !Number.isFinite(location.longitude) ||
        location.longitude < -180 || location.longitude > 180) return false;
    try {
      const source = new URL(location.source_url);
      return source.protocol === 'https:' && !source.username && !source.password && sourceUrls?.has(location.source_url);
    } catch { return false; }
  });
}

async function fetchText(url) {
  const response = await fetchSameOrigin(url);
  const body = await response.text();
  return { response, body };
}

// A transient page failure must not silently turn a partial inventory into a
// complete archive count. Retry only safe reads and keep the delay bounded.
async function fetchInventoryPage(url) {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await fetchText(url);
      if (attempt >= 2 || ![429, 502, 503, 504].includes(result.response.status)) return result;
      const retryAfter = Number(result.response.headers.get('retry-after'));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 3000) : 300 * 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, wait));
    } catch (error) {
      if (attempt >= 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt));
    }
  }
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
let newsSitemapEntries = 0;
for (const sitemapUrl of [rootSitemapUrl, newsSitemapUrl]) {
  try {
    const { response, body } = await fetchText(sitemapUrl);
    if (!response.ok) failures.push({ kind: 'sitemap', url: sitemapUrl, status: response.status });
    else if (!/<(?:urlset|sitemapindex)\b/i.test(body)) failures.push({ kind: 'sitemap', url: sitemapUrl, error: 'Response is not a sitemap XML document.' });
    if (response.ok && sitemapUrl === newsSitemapUrl) newsSitemapEntries = inspectNewsSitemap(sitemapUrl, body);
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
progress(`Audit origin ${origin}; sitemap pages ${pageUrls.length}${partial ? ' (partial limit)' : ''}.`);

const idsByPath = new Map();
const linkOccurrences = [];
const uniqueTargets = new Set();
const descriptionsByText = new Map();
let checkedSeoPages = 0;
for (let start = 0; start < pageUrls.length; start += 24) {
  const batch = pageUrls.slice(start, start + 24);
  const results = await runBatch(batch, concurrency, async (pageUrl) => {
    const { response, body } = await fetchText(pageUrl);
    if (!response.ok) return { url: pageUrl, status: response.status };
    if (!/(?:text\/html|application\/xhtml\+xml)/i.test(response.headers.get('content-type') || '')) {
      return { url: pageUrl, status: response.status, links: [], ids: new Set(), seo: null };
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
    if (result.seo) {
      checkedSeoPages++;
      inspectPageSeo(result.url, result.seo);
      const description = result.seo.descriptions[0]?.replace(/\s+/g, ' ').trim().toLowerCase();
      if (description) descriptionsByText.set(description, [...(descriptionsByText.get(description) ?? []), result.url]);
    }
    for (const link of result.links) {
      linkOccurrences.push(link);
      const target = new URL(link.target);
      target.hash = '';
      uniqueTargets.add(target.href);
    }
  }
  progress(`Pages ${Math.min(start + batch.length, pageUrls.length)}/${pageUrls.length}; internal targets ${uniqueTargets.size}; failures ${failures.length}.`);
}

for (const urls of descriptionsByText.values()) {
  if (urls.length > 1) seoWarnings.push({ kind: 'duplicate-meta-description', count: urls.length, urls: urls.slice(0, 5) });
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
progress(`Checking ${targets.length} unique same-origin targets using GET.`);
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
  progress(`Targets ${Math.min(start + batch.length, targets.length)}/${targets.length}; failures ${failures.length}.`);
}

async function auditArticleMedia() {
  const articles = [];
  let page = 1;
  let hasMore = true;
  while (hasMore && page <= 100) {
    const apiUrl = new URL('/api/v1/articles', origin);
    apiUrl.searchParams.set('limit', '100');
    apiUrl.searchParams.set('page', String(page));
    try {
      const { response, body } = await fetchInventoryPage(apiUrl.href);
      if (!response.ok) {
        failures.push({ kind: 'article-api', url: apiUrl.href, status: response.status });
        break;
      }
      const payload = JSON.parse(body);
      if (!Array.isArray(payload.articles) || typeof payload.has_more !== 'boolean') {
        failures.push({ kind: 'article-api', url: apiUrl.href, error: 'Response is missing article pagination fields.' });
        break;
      }
      articles.push(...payload.articles);
      hasMore = payload.has_more;
      page++;
      if (hasMore) await new Promise((resolve) => setTimeout(resolve, 100));
    } catch (error) {
      failures.push({ kind: 'article-api', url: apiUrl.href, error: `${error.name}: ${error.message}` });
      break;
    }
  }
  if (hasMore && page > 100) failures.push({ kind: 'article-api', error: 'Stopped after 100 pages; archive pagination may be stuck.' });

  const missingCover = [];
  const invalidAlt = [];
  const incompleteRights = [];
  const externalCovers = [];
  const coverGroups = new Map();
  const assetUrls = new Map();
  for (const article of articles) {
    if (typeof article.cover_url !== 'string' || !article.cover_url.trim()) missingCover.push(article.slug);
    else {
      try {
        const cover = new URL(article.cover_url, origin);
        if (cover.origin !== origin) externalCovers.push(article.slug);
        else {
          cover.hash = '';
          const key = cover.origin + cover.pathname;
          coverGroups.set(key, [...(coverGroups.get(key) ?? []), article.slug]);
          assetUrls.set(cover.href, cover.href);
        }
      } catch { failures.push({ kind: 'article-cover-url', slug: article.slug }); }
    }
    if (typeof article.cover_alt !== 'string' || !article.cover_alt.trim() || article.cover_alt.length > 180) {
      invalidAlt.push(article.slug);
    }
    if (article.cover_url && !hasCompletePhotoRights(article)) incompleteRights.push(article.slug);
  }
  const newsArticles = articles.filter((article) => article.section === 'news');
  const storiesWithPlaces = newsArticles.filter((article) => Array.isArray(article.locations) && article.locations.length);
  const sourceUrlsBySlug = new Map();
  const locationSourceChecks = await runBatch(storiesWithPlaces, concurrency, async (article) => {
    const detailUrl = new URL('/api/v1/articles/' + encodeURIComponent(article.slug), origin).href;
    const { response, body } = await fetchText(detailUrl);
    if (!response.ok) return { slug: article.slug, status: response.status };
    let detail;
    try { detail = JSON.parse(body); }
    catch (error) { return { slug: article.slug, error: `${error.name}: ${error.message}` }; }
    if (detail.slug !== article.slug || !Array.isArray(detail.sources)) {
      return { slug: article.slug, error: 'Article detail is missing its matching slug or source list.' };
    }
    const sourceUrls = new Set(detail.sources.filter((source) => {
      if (typeof source?.url !== 'string') return false;
      try {
        const url = new URL(source.url);
        return url.protocol === 'https:' && !url.username && !url.password;
      } catch { return false; }
    }).map((source) => source.url));
    const unmatchedPlaces = article.locations.filter((location) => !sourceUrls.has(location?.source_url))
      .map((location) => typeof location?.name === 'string' ? location.name : '(unnamed)');
    return { slug: article.slug, sourceUrls: [...sourceUrls], unmatchedPlaces };
  });
  const newsWithUnmatchedLocationSources = [];
  for (const result of locationSourceChecks) {
    if (result.error || result.status) {
      failures.push({ kind: 'story-location-sources', slug: result.slug ?? result.input?.slug,
        status: result.status, error: result.error || 'Could not verify location citations against the published article sources.' });
      newsWithUnmatchedLocationSources.push(result.slug ?? result.input?.slug);
    } else {
      sourceUrlsBySlug.set(result.slug, new Set(result.sourceUrls));
      if (result.unmatchedPlaces.length) {
        failures.push({ kind: 'story-location-source-mismatch', slug: result.slug, places: result.unmatchedPlaces });
        newsWithUnmatchedLocationSources.push(result.slug);
      }
    }
  }
  const newsWithPlaceContext = newsArticles.filter((article) =>
    hasStructuredPlaceContext(article, sourceUrlsBySlug.get(article.slug)));
  const newsWithoutPlaceContext = newsArticles.filter((article) =>
    !hasStructuredPlaceContext(article, sourceUrlsBySlug.get(article.slug)));
  for (const slug of missingCover) failures.push({ kind: 'article-cover-missing', slug });
  for (const slug of invalidAlt) failures.push({ kind: 'article-cover-alt', slug, error: 'Alt text is missing or exceeds 180 characters.' });

  const duplicateGroups = [...coverGroups.entries()].filter(([, slugs]) => slugs.length > 1)
    .sort((a, b) => b[1].length - a[1].length);
  const coverChecks = await runBatch([...assetUrls.keys()], concurrency, async (target) => {
    const response = await fetchSameOrigin(target, { headers: { Range: 'bytes=0-0' } });
    const status = response.status;
    const contentType = response.headers.get('content-type') || '';
    await response.body?.cancel();
    return { target, status, contentType };
  });
  for (const result of coverChecks) {
    if (result.error || ![200, 206].includes(result.status) || !/^image\//i.test(result.contentType || '')) {
      failures.push({ kind: 'cover-asset', target: result.target ?? result.input, status: result.status,
        contentType: result.contentType, error: result.error });
    }
  }
  const articlesUsingDuplicateCovers = duplicateGroups.reduce((total, [, slugs]) => total + slugs.length, 0);
  const warnings = [];
  if (incompleteRights.length) warnings.push({ kind: 'incomplete-photo-rights', count: incompleteRights.length, sampleSlugs: incompleteRights.slice(0, 8) });
  if (duplicateGroups.length) warnings.push({ kind: 'reused-cover-images', groups: duplicateGroups.length,
    articles: articlesUsingDuplicateCovers, samples: duplicateGroups.slice(0, 5).map(([path, slugs]) => ({ path, count: slugs.length, slugs: slugs.slice(0, 6) })) });
  if (externalCovers.length) warnings.push({ kind: 'external-cover-images', count: externalCovers.length, sampleSlugs: externalCovers.slice(0, 8) });
  const coverReasons = new Map();
  const markCover = (slugs, reason) => {
    for (const slug of slugs) coverReasons.set(slug, [...(coverReasons.get(slug) ?? []), reason]);
  };
  markCover(missingCover, 'missing-cover');
  markCover(invalidAlt, 'invalid-alt');
  markCover(incompleteRights, 'incomplete-rights');
  markCover(externalCovers, 'external-cover');
  for (const [, slugs] of duplicateGroups) markCover(slugs, 'reused-cover');
  const coverReviewQueue = articles.filter((article) => coverReasons.has(article.slug)).map((article) => ({
    slug: article.slug, title: article.title, reasons: coverReasons.get(article.slug),
    articleUrl: new URL('/articles/' + encodeURIComponent(article.slug), origin).href,
    detailUrl: new URL('/api/v1/articles/' + encodeURIComponent(article.slug), origin).href,
  }));
  return {
    publishedArticles: articles.length,
    inventoryComplete: !hasMore,
    storyGeography: {
      newsArticles: newsArticles.length,
      newsWithPlaceContext: newsWithPlaceContext.length,
      newsWithoutPlaceContext: newsWithoutPlaceContext.length,
      newsWithUnmatchedLocationSources: newsWithUnmatchedLocationSources.length,
      placeContextCoveragePercent: newsArticles.length ? Number((newsWithPlaceContext.length / newsArticles.length * 100).toFixed(1)) : 0,
      sampleSlugsWithoutPlaceContext: newsWithoutPlaceContext.slice(0, 8).map((article) => article.slug),
      researchQueue: newsWithoutPlaceContext.map((article) => ({
        slug: article.slug,
        title: article.title,
        reason: !Array.isArray(article.locations) || !article.locations.length
          ? 'missing-locations' : 'incomplete-context-or-evidence',
        articleUrl: new URL('/articles/' + encodeURIComponent(article.slug), origin).href,
        detailUrl: new URL('/api/v1/articles/' + encodeURIComponent(article.slug), origin).href,
      })),
    },
    articlesWithCovers: articles.length - missingCover.length,
    uniqueCoverAssets: assetUrls.size,
    checkedCoverAssets: coverChecks.length,
    missingCovers: missingCover.length,
    invalidAltText: invalidAlt.length,
    incompleteRightsRecords: incompleteRights.length,
    reusedCoverGroups: duplicateGroups.length,
    articlesUsingReusedCovers: articlesUsingDuplicateCovers,
    externalCovers: externalCovers.length,
    brokenCoverAssets: coverChecks.filter((result) => result.error || ![200, 206].includes(result.status) || !/^image\//i.test(result.contentType || '')).length,
    coverReviewQueue,
    warnings,
  };
}

const articleMedia = await auditArticleMedia();
progress(`Article media: ${articleMedia.publishedArticles} articles; ${articleMedia.uniqueCoverAssets} unique first-party cover assets checked.`);
progress(`Story places: ${articleMedia.storyGeography.newsWithPlaceContext}/${articleMedia.storyGeography.newsArticles} news articles have structured place context.`);

const summary = {
  origin,
  sitemapPages: pageUrls.length,
  partial: partial || !articleMedia.inventoryComplete,
  htmlPages: idsByPath.size,
  checkedSeoPages,
  linkOccurrences: linkOccurrences.length,
  uniqueTargets: targets.length,
  checkedFragments,
  newsSitemapEntries,
  failures,
  seoWarnings,
  articleMedia,
};
console.log(jsonOnly ? JSON.stringify(summary, null, 2) : `FINAL ${JSON.stringify(summary, null, 2)}`);
if (failures.length || summary.partial) process.exitCode = 1;
