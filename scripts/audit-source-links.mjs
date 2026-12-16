import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const blocked4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked4.addSubnet(address, prefix, 'ipv4');
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const blocked6 = new BlockList();
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  blocked6.addSubnet(address, prefix, 'ipv6');
}

export function publicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !blocked4.check(address, 'ipv4');
  if (family === 6) return global6.check(address, 'ipv6') && !blocked6.check(address, 'ipv6');
  return false;
}

export function sourceUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        isIP(url.hostname.replace(/^\[|\]$/g, '')) || url.hostname === 'localhost' ||
        /\.(?:localhost|local|internal|test|invalid)$/i.test(url.hostname)) return null;
    url.hash = '';
    return url;
  } catch { return null; }
}

function requestStatus(url, address, method) {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method, agent: false, signal: AbortSignal.timeout(8000), maxHeaderSize: 16384,
      headers: { 'User-Agent': 'OpenBlog-Source-Audit/1.0', ...(method === 'GET' ? { Range: 'bytes=0-0' } : {}) },
      lookup(_hostname, options, callback) {
        if (options?.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      },
    }, (response) => {
      const status = response.statusCode;
      response.destroy();
      resolve(status);
    });
    req.on('error', reject);
    req.end();
  });
}

async function boundedLookup(resolveHost, hostname) {
  let timer;
  try {
    return await Promise.race([
      resolveHost(hostname, { all: true, verbatim: true }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('DNS timeout')), 8000); }),
    ]);
  } finally { clearTimeout(timer); }
}

export async function checkSource(value, { resolveHost = lookup, send = requestStatus } = {}) {
  const url = sourceUrl(value);
  if (!url) return { state: 'blocked' };
  try {
    const addresses = await boundedLookup(resolveHost, url.hostname);
    if (!addresses.length || addresses.some((item) => !publicAddress(item.address) || isIP(item.address) !== item.family)) {
      return { state: 'blocked' };
    }
    // Pin the validated address for TLS. Never follow redirects automatically.
    let status = await send(url, addresses[0], 'HEAD');
    if ([403, 405, 501].includes(status)) status = await send(url, addresses[0], 'GET');
    const state = status >= 200 && status < 300 ? 'ok' : status >= 300 && status < 400 ? 'redirect' :
      [401, 403, 429].includes(status) ? 'restricted' : 'http-error';
    return { state, status };
  } catch { return { state: 'network-error' }; }
}

function originOf(value) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use an HTTPS origin or loopback HTTP origin.');
  }
  return url.origin;
}

export async function auditSources({ origin = 'http://127.0.0.1:3100', limit = 5, page = 1,
  fetcher = fetch, check = checkSource, paceMs = 400 } = {}) {
  origin = originOf(origin);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !Number.isInteger(page) || page < 1 || page > 10000 ||
      !Number.isInteger(paceMs) || paceMs < 0) {
    throw new Error('Use a limit from 1 to 20, page from 1 to 10000 and a nonnegative delay.');
  }
  async function read(path) {
    const response = await fetcher(origin + path, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('OpenBlog returned HTTP ' + response.status + '.');
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Empty OpenBlog response.');
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 2_000_000) throw new Error('OpenBlog response exceeded the size limit.');
        chunks.push(Buffer.from(value));
      }
    } finally { await reader.cancel().catch(() => {}); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  const listing = await read('/api/v1/articles?limit=' + limit + '&page=' + page);
  if (!Array.isArray(listing.articles) || listing.articles.length > limit || typeof listing.has_more !== 'boolean') {
    throw new Error('Invalid article listing.');
  }
  const results = [];
  const checked = new Map();
  const pending = [];
  for (const article of listing.articles) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(article?.slug) || article.slug.length > 120) throw new Error('Invalid slug.');
    if (paceMs) await delay(paceMs);
    const detail = await read('/api/v1/articles/' + article.slug);
    if (detail.slug !== article.slug || !Array.isArray(detail.sources) || detail.sources.length > 12) {
      throw new Error('Invalid article detail.');
    }
    if (!detail.sources.length) results.push({ slug: article.slug, state: 'missing-sources' });
    for (const source of detail.sources) {
      const url = sourceUrl(source?.url);
      const key = url?.href;
      if (!key) {
        results.push({ slug: article.slug, state: 'blocked' });
        continue;
      }
      if (!checked.has(key)) checked.set(key, null);
      // Query strings and fragments are omitted from reports.
      const entry = { slug: article.slug, source: url.origin + url.pathname };
      results.push(entry);
      pending.push({ entry, key });
    }
  }
  // Limit outstanding requests and space their starts, even across workers.
  const keys = [...checked.keys()];
  let cursor = 0, nextStart = 0;
  async function worker() {
    while (cursor < keys.length) {
      const key = keys[cursor++];
      const now = Date.now();
      const start = Math.max(now, nextStart);
      nextStart = start + paceMs;
      if (start > now) await delay(start - now);
      checked.set(key, await check(key));
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, keys.length) }, worker));
  for (const { entry, key } of pending) Object.assign(entry, checked.get(key));
  return { articles: listing.articles.length, uniqueSources: checked.size, nextPage: listing.has_more ? page + 1 : null, results };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const options = {};
    for (let i = 2; i < process.argv.length; i += 2) {
      const flag = process.argv[i], value = process.argv[i + 1];
      if (!value || !['--origin', '--limit', '--page'].includes(flag)) throw new Error('Usage: audit-source-links.mjs [--origin URL] [--limit 1-20] [--page N]');
      options[flag.slice(2)] = flag === '--origin' ? value : Number(value);
    }
    console.log(JSON.stringify(await auditSources(options), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
