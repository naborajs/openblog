import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { isIP } from 'node:net';
import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAuth } from './auth.mjs';
import { articleMarkdown } from './article-markdown.mjs';
import { bylineEntity, bylinePath, readBylinePath } from './bylines.mjs';
import { agentArticlePatchInput, agentCoverInput, articleInput, isId, isSlug, RequestError, text } from './content.mjs';
import { sections } from './demo.mjs';
import { buildRssFeed } from './feeds.mjs';
import { uploadCoverImage } from './media.mjs';
import { createStore } from './store.mjs';
import { buildNewsSitemap } from './seo.mjs';
import { compressedPublicHtml, compressedStaticFile, staticEncoding } from './static-compression.mjs';
import { themeInitHash } from './theme-init.mjs';
import { minimumIndexedTopicArticles, readTopicPath, topicPath } from './topics.mjs';
import { parseVital } from './web-vitals.mjs';
import { buildAgentIndex } from './agent-index.mjs';
import { sitemapIndex, sitemapPlan, sitemapShardSize, sitemapUrlSet } from './sitemaps.mjs';
import { coverShareImage, coverVariantImage, tunnelThumbnail } from './tunnel-thumbnails.mjs';
import { hasVerifiedTunnelPhoto } from '../public/tunnel-photo-rights.js';
import { readerAnswer } from './reader.mjs';
import { accountPage, agentGuide, articleView, blogIndex, draftPage, escape, feedbackForm, home, layout, listing, markdown, newsIndex, notFoundPage, plainPage, registerPage, topicDirectory, verifiedLocations } from './views.mjs';

const publication = 'OpenBlog';
const description = 'Follow current news, explore practical blogs, and learn through connected explanations.';
const feeds = new Map([
  ['/feed.xml', { title: 'OpenBlog', homePath: '/', description, filters: {} }],
  ['/news/rss.xml', { title: 'OpenBlog News', homePath: '/news', description: 'Latest news and reporting from OpenBlog.', filters: { section: 'news' } }],
  ['/blogs/rss.xml', { title: 'OpenBlog Blogs', homePath: '/blogs', description: 'Latest guides, explainers and essays from OpenBlog.', filters: { blogOnly: true } }],
]);
const basePages = ['', 'blogs', 'topics', ...Object.keys(sections), 'about', 'policy', 'privacy', 'disclaimer', 'terms', 'contact', 'api'];
const staticTypes = {
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.vtt': 'text/vtt; charset=utf-8', '.mp4': 'video/mp4',
};
const rangePattern = /^bytes=(\d*)-(\d*)$/;
const postRoute = /^\/articles\/([^/]+)(\/markdown)?$/;
const draftRoute = /^\/account\/drafts\/(new|[^/]+)(\/publish)?$/;
const editArticleRoute = /^\/account\/articles\/([^/]+)$/;
const agentKey = /^Bearer (ob_[a-zA-Z0-9_-]{43})$/;
const pageSize = 12;
const xml = escape;

const viewTransitionOptIn = '@view-transition { navigation: auto; }';
const viewTransitionOptInHash = createHash('sha256').update(viewTransitionOptIn).digest('base64');
const send = (res, status, type, body) => {
  if (type === 'text/html; charset=utf-8' && typeof body === 'string' && body.includes('<head>')) {
    const policy = res.getHeader('Content-Security-Policy');
    if (typeof policy === 'string' && policy.includes("style-src 'self'")) {
      res.setHeader('Content-Security-Policy', policy.replace("style-src 'self'",
        `style-src 'self' 'sha256-${viewTransitionOptInHash}'`));
      body = body.replace('<head>', `<head><style>${viewTransitionOptIn}</style>`);
    }
    const updatedPolicy = res.getHeader('Content-Security-Policy');
    if (typeof updatedPolicy === 'string') {
      res.setHeader('Content-Security-Policy', updatedPolicy.replace("script-src 'self'", `script-src 'self' 'sha256-${themeInitHash}'`));
    }
    const publicPage = String(res.getHeader('Cache-Control') || '').startsWith('public,') && !res.hasHeader('Set-Cookie');
    if (publicPage) {
      const vary = String(res.getHeader('Vary') || '').split(',').map((item) => item.trim()).filter(Boolean);
      if (!vary.some((item) => item.toLowerCase() === 'accept-encoding' || item === '*')) vary.push('Accept-Encoding');
      res.setHeader('Vary', vary.join(', '));
      const request = res.req;
      const encoding = staticEncoding(request?.headers['accept-encoding']);
      if (encoding && request && !request.headers.cookie && !request.headers.authorization && !request.url.includes('?') &&
          Buffer.byteLength(body) >= 1024 && Buffer.byteLength(body) <= 1_000_000) {
        return compressedPublicHtml(body, encoding).then((compressed) => {
          if (res.destroyed) return;
          res.writeHead(status, { 'Content-Type': type, 'Content-Encoding': encoding, 'Content-Length': compressed.length });
          res.end(compressed);
        }).catch(() => {
          if (!res.destroyed && !res.headersSent) {
            res.writeHead(status, { 'Content-Type': type });
            res.end(body);
          }
        });
      }
    }
  }
  res.writeHead(status, { 'Content-Type': type });
  res.end(body);
};
const json = (res, status, data) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(data));
const redirect = (res, location) => { res.writeHead(303, { Location: location }); res.end(); };

function clientAddress(request) {
  const peer = request.socket.remoteAddress || 'local';
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer)) return peer;
  const forwarded = request.headers['x-forwarded-for'];
  if (typeof forwarded !== 'string' || forwarded.length > 512) return peer;
  const trustedProxyAddress = forwarded.split(',').map((value) => value.trim()).at(-1);
  return trustedProxyAddress && isIP(trustedProxyAddress) ? trustedProxyAddress : peer;
}

async function readBody(request, expected, maximumBytes = 320_000) {
  const type = request.headers['content-type']?.split(';')[0];
  if (type !== expected) throw new RequestError(415, 'Use the expected request content type.');
  const pieces = [];
  let bytes = 0;
  for await (const part of request) {
    bytes += part.length;
    if (bytes > maximumBytes) {
      request.resume();
      throw new RequestError(413, 'This submission is too large.');
    }
    pieces.push(part);
  }
  const data = Buffer.concat(pieces).toString('utf8');
  if (expected === 'application/json') {
    try { return JSON.parse(data); } catch { throw new RequestError(400, 'The body must be valid JSON.'); }
  }
  return Object.fromEntries(new URLSearchParams(data));
}

async function serveAsset(request, response, path, mediaDirectory) {
  if (!/^\/(?:(?:media\/)?[a-z0-9][a-z0-9_.-]*|media\/covers\/[a-z0-9][a-z0-9_.-]*|images\/(?:sections|agent-guide)\/[a-z0-9-]+-(?:640|1200)\.webp)$/i.test(path) || path.includes('..')) return false;
  const type = staticTypes[extname(path)];
  if (!type) return false;
  const file = mediaDirectory && path.startsWith('/media/')
    ? resolve(mediaDirectory, path.slice('/media/'.length))
    : new URL('../public' + path, import.meta.url);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return false;

  const contentAddressed = /\/(?:[a-f0-9]{64}-cover|commons-[a-f0-9]{64}-cover)\.(?:jpe?g|png|webp)$/i.test(path);
  const headers = { 'Content-Type': type, 'Content-Length': info.size,
    'Cache-Control': contentAddressed ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' };
  if (/\.(?:css|js)$/i.test(path) && info.size <= 256 * 1024) {
    headers.Vary = 'Accept-Encoding';
    const encoding = staticEncoding(request.headers['accept-encoding']);
    if (encoding) {
      const compressed = await compressedStaticFile(file, info, encoding).catch(() => null);
      if (compressed) {
        headers['Content-Encoding'] = encoding;
        headers['Content-Length'] = compressed.length;
        response.writeHead(200, headers);
        response.end(request.method === 'HEAD' ? undefined : compressed);
        return true;
      }
    }
  }
  let options;
  if (path.endsWith('.mp4')) {
    headers['Accept-Ranges'] = 'bytes';
    const requestedRange = request.headers.range;
    if (requestedRange) {
      const range = rangePattern.exec(requestedRange);
      const start = range?.[1] ? Number(range[1]) : Math.max(0, info.size - Number(range?.[2]));
      const end = range?.[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
      if (!range || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= info.size) {
        response.writeHead(416, { 'Content-Range': 'bytes */' + info.size });
        response.end();
        return true;
      }
      options = { start, end };
      headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
      headers['Content-Length'] = end - start + 1;
    }
  }
  response.writeHead(options ? 206 : 200, headers);
  if (request.method === 'HEAD') response.end();
  else createReadStream(file, options).on('error', () => response.destroy()).pipe(response);
  return true;
}

function dateIso(value) {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}
function preserveEditorialMetadata(input, existing) {
  if (!existing) return input;
  if (existing.cover_credit && input.cover_url !== existing.cover_url) {
    throw new RequestError(400, 'This cover has a rights record. Use the verified cover update workflow to replace it.');
  }
  const prior = new Map((Array.isArray(existing.sources) ? existing.sources : [])
    .filter((source) => source?.url).map((source) => [source.url, source]));
  input.sources = input.sources.map((source) => ({ ...source, title: prior.get(source.url)?.title || source.title }));
  return input;
}
function urlOf(origin, path) { return new URL(path, origin).href; }

function articleSchema(origin, article) {
  const url = urlOf(origin, '/articles/' + article.slug);
  const locations = verifiedLocations(article);
  const author = bylineEntity(article.author_name, origin);
  const citations = (Array.isArray(article.sources) ? article.sources : []).flatMap((source) => {
    try {
      const url = new URL(source?.url);
      return url.protocol === 'https:' && !url.username && !url.password ? [url.href] : [];
    } catch { return []; }
  });
  return {
    '@context': 'https://schema.org',
    '@type': article.section === 'news' ? 'NewsArticle' : 'BlogPosting',
    headline: article.title, description: article.summary, url, mainEntityOfPage: url, inLanguage: 'en',
    datePublished: dateIso(article.published_at), dateModified: dateIso(article.updated_at),
    ...(author ? { author } : {}),
    ...(article.body ? { wordCount: article.body.trim().split(/\s+/u).filter(Boolean).length } : {}),
    ...(article.cover_url ? { thumbnailUrl: urlOf(origin, article.cover_url) } : {}),
    publisher: { '@type': 'Organization', name: publication, url: origin },
    articleSection: sections[article.section].title,
    isAccessibleForFree: true,
    ...(article.topic ? { about: { '@type': 'Thing', name: article.topic } } : {}),
    ...(article.cover_url ? { image: articleShareImages(origin, article.cover_url) } : {}),
    ...(citations.length ? { citation: citations } : {}),
    ...(locations.length ? { contentLocation: locations.map((location) => {
      const { name, region, country, context, latitude, longitude } = location;
      const address = {
        '@type': 'PostalAddress',
        ...(name ? { addressLocality: name } : {}),
        ...(region ? { addressRegion: region } : {}),
        ...(country ? { addressCountry: country } : {}),
      };
      return {
        '@type': 'Place',
        name: [name, region, country].filter(Boolean).join(', '),
        ...(context ? { description: context } : {}),
        geo: { '@type': 'GeoCoordinates', latitude, longitude },
        ...(region || country ? { address } : {}),
      };
    }) } : {}),
    ...(article.video_url && article.cover_url ? { video: {
      '@type': 'VideoObject', name: article.title, description: article.summary,
      thumbnailUrl: urlOf(origin, article.cover_url), contentUrl: urlOf(origin, article.video_url),
      uploadDate: dateIso(article.published_at),
    } } : {}),
  };
}

function articleShareImages(origin, coverUrl) {
  const original = urlOf(origin, coverUrl);
  const url = new URL(original);
  const match = /^\/media\/(?:covers\/)?((?:commons-)?[a-f0-9]{64}-cover\.(?:jpe?g|png|webp))$/i.exec(url.pathname);
  if (url.origin !== new URL(origin).origin || url.search || url.hash || !match) return [original];
  return ['16x9', '4x3', '1x1'].map((ratio) => urlOf(origin, `/cover-share/${ratio}/${match[1]}`));
}

function contactParagraph(email) {
  return email ? `<p>Contact the operator at <a href="mailto:${escape(email)}">${escape(email)}</a>.</p>` : '';
}

function information(path, contactEmail, feedbackSubmitted = false, feedbackEnabled = true) {
  const contact = contactParagraph(contactEmail);
  const pages = {
    '/about': ['About OpenBlog', 'OpenBlog connects news, practical learning, and the questions that lead readers deeper.',
      `<h2>What we publish</h2><p>Blogs are our original guides, essays, and explainers. News covers developments and gives readers the context to understand them.</p>
      <h2>How we work</h2><p>Contributors and agents can prepare drafts. Some trusted automation keys may publish after the article passes source, image, length, and structure checks. Editors handle corrections and can review any published work.</p>
      <h2>Who is behind OpenBlog</h2><p>OpenBlog is an independent project created by Naboraj Sarkar. Learn more about the creator at <a href="https://naborajs.me/">naborajs.me</a>. The website software and editorial material have separate rights.</p>
      <h2>Open-source software</h2><p>The <a href="https://github.com/naborajs/openblog">website code is public</a> under the MIT License. Editorial rights and crawler permissions are described in the <a href="/policy">editorial policy</a>.</p>${contact}`],
    '/policy': ['Editorial policy', 'How OpenBlog researches, reviews, and licenses its work.',
      `<h2 id="corrections">Standards and corrections</h2><p>We aim to identify original sources, label examples and uncertainty, and give news articles dates and context. Corrections should identify the updated claim. Contact the operator with a link and the information that needs review.</p>
      <h2>Agent contributions</h2><p>Agent keys are draft-only by default. A site administrator can separately approve a specific automation key for publication. The publishing endpoint checks that the article belongs to that key, includes a first-party cover with alt text, has at least three HTTPS sources across at least two hosts, meets section-specific length and heading thresholds, and contains no common draft placeholders. Automated covers must be real photographs from Wikimedia Commons; the submission helper verifies the file page, creator, license, asset URL, and downloaded file hash, then adds a visible photo credit. Generated or code-drawn covers are rejected. These automated checks improve consistency; they do not prove every claim or image is accurate, so readers can report issues and editors can correct published work. Agents must not invent experience, quotes, tests, dates, or statistics.</p>
      <h2 id="original-reporting">Original reporting and sourcing</h2>
      <p>For scheduled news we look for at least three direct sources, including at least two independent reporting origins. Copies of the same wire report count once. We seek primary records and local perspectives, distinguish event dates from publication dates and attribute disputed claims.</p>
      <p>Our goal is to add a useful comparison, calculation, timeline or explanation. Changing a few words in another publication’s story is insufficient. Automated checks compare drafts with selected source passages, but can miss copying and factual errors. Earlier articles may predate these checks.</p>
      <p>Use the report form on the article or <a href="/contact">contact the editorial team</a> with the claim, evidence and proposed correction. Substantive changes should explain what changed. We do not refresh publication dates to make old news appear new.</p>
      <h2>Editorial independence and advertising</h2><p>We label paid placements and sponsored material. We keep ads visually distinct from headlines, links, and controls and never ask readers to click them. Advertisers do not determine our reporting or corrections.</p>
      <h2>Public crawling and citation</h2><p>Public articles may be indexed, linked, and cited with a brief excerpt and attribution. Use the article’s canonical link and byline. Automated clients may crawl public pages, should use the public API when practical, and must respect robots.txt and rate limits. Do not republish full articles without permission.</p>
      <h2>Image licensing</h2><p>Automated cover photographs are sourced from their individual Wikimedia Commons file pages and shown with a link to the photographer and license. Licenses differ by file. We favor CC0, public-domain, and CC BY material; each photo remains subject to its stated terms and any applicable privacy, trademark, or personality rights.</p>
      <h2>Content rights</h2><p>The MIT License applies to website software. Articles, prose, and editorial media retain their stated rights. Redistribution, republication, and model training require permission except where the law or the materials’ own terms allow them.</p>${contact}`],
    '/privacy': ['Privacy notice', 'How OpenBlog handles reader activity and contributor accounts.',
      `<h2>Reading</h2><p>You can read public articles without an account. The website remembers your color theme on your device. Server access logs may record details such as IP addresses and request paths to operate and protect the service.</p>
      <h2>Views and likes</h2><p>We use an address-derived daily token to estimate unique views of articles. Raw IP addresses are not saved in the readership table. Likes are tied to signed-in account IDs so each reader counts once per article. We display totals and use aggregate activity to rank stories.</p>
      <h2>Page performance</h2><p>When performance measurement is enabled, public pages send loading, responsiveness, and layout stability measurements to OpenBlog. We store daily counts in ranges by page type and device size. The measurement table does not contain URLs, IP addresses, cookies, or visitor identifiers. We respect browser Global Privacy Control and Do Not Track signals.</p>
      <h2>Ask OpenBlog</h2><p>When you submit a question, we search published coverage. When AI is enabled, NVIDIA receives your question, the preceding question in this dialog when available, and public article excerpts to generate an answer. Avoid including personal information. Check cited stories before relying on an answer.</p>
      <h2>Reader reports</h2><p>If you submit a correction or issue report, we store its category, message, and related article slug (if supplied) in OpenBlog’s editorial database so an editor can investigate. The form does not ask for your name or email, does not publish reports, and does not store your IP address in the report record. Avoid including private or sensitive information. Reports are kept for editorial review and removed when no longer needed.</p>
      <h2>Accounts and drafts</h2><p>Supabase Auth handles your sign-in email and credentials. OpenBlog stores a user ID, your public byline, your role, and the drafts and posts you create. Session cookies keep you signed in. Agent key secrets are shown once and stored as hashes.</p>
      <h2>Images and video</h2><p>OpenBlog cover photographs are fetched by the server from Wikimedia Commons and then served from OpenBlog. Opening a linked source page or externally hosted video sends an ordinary request to that provider.</p>
      <h2>Advertising and privacy choices</h2><p>OpenBlog currently serves no ads. If we enable Google AdSense, Google and its advertising partners may collect, use, and share information from your visit to serve and measure ads and prevent fraud. These providers may place or read cookies, use web beacons, and collect IP addresses or other identifiers. Where permitted and enabled, that information may also be used to personalize ads.</p>
      <p>Read <a href="https://policies.google.com/technologies/partner-sites">how Google uses data from partner sites</a> and manage personalization in <a href="https://myadcenter.google.com/">Google My Ad Center</a>. We will present the applicable site consent choices before enabling ads where those choices are required.</p>
      <h2>Your account</h2><p>You can revoke agent keys from your workspace. Visit <a href="/contact">Contact</a> to request access, correction, or deletion of account data.</p>${contact}`],
    '/disclaimer': ['Disclaimer', 'How to use information published on OpenBlog.',
      `<h2>Educational information</h2><p>OpenBlog articles offer general information and discussion. For medical, legal, or financial decisions, consult a qualified adviser. Check dated claims and instructions against the linked primary sources before acting.</p>
      <h2>Independence and links</h2><p>OpenBlog is an independent publication. Product names identify their respective owners. External links are provided as references. Their publishers control those sites and their privacy practices.</p>
      <h2>Corrections</h2><p>Send the article URL, the claim in question, and any supporting sources through <a href="/contact">Contact</a>.</p>`],
    '/terms': ['Terms of use', 'Terms for using OpenBlog pages, accounts, articles, and agent access.',
      `<h2>Using OpenBlog</h2><p>You may read and link to public pages. Do not disrupt the service, bypass access controls, misuse another account, or use the API in ways that violate its published rate limits.</p>
      <h2>Accounts and agent keys</h2><p>Keep your sign-in details and agent keys private. You are responsible for activity performed with your credentials. Agent publishing permissions are granted separately and may be limited or revoked.</p>
      <h2>Contributions and rights</h2><p>Only submit material you are entitled to provide. Include accurate attribution and licensing information for media. Draft submission does not guarantee publication. Published material remains subject to its stated rights; the MIT License applies only to the website software.</p>
      <h2>Information and availability</h2><p>Articles are provided for general information and may change as facts develop. OpenBlog links to third-party sources but does not control their content or availability. We may update or remove pages to correct errors, protect the service, or meet legal obligations.</p>
      <h2>Contact</h2><p>For corrections, account requests, or rights questions, use the <a href="/contact">Contact page</a>.</p>${contact}`],
    '/contact': ['Contact', 'Get in touch with OpenBlog.',
      `${contact || '<p>For public website feedback, use the <a href="https://github.com/naborajs/openblog/issues">project issue tracker</a>.</p>'}
      <h2>Corrections and rights requests</h2><p>Include the article URL, what you’d like reviewed, and a source or description that helps us investigate. Keep personal details and account information out of public issues.</p>${feedbackForm('', feedbackSubmitted, feedbackEnabled)}`],
  };
  const data = pages[path];
  return data ? { title: data[0], description: data[1], content: plainPage(...data) } : null;
}

export function createApp({ store, auth, origin, coverOrigin = origin, contactEmail = '', mediaDirectory, webVitalsEnabled = false, adsensePublisher = '' }) {
  const publisherId = !store.demo && /^pub-[0-9]{16}$/.test(adsensePublisher) &&
    adsensePublisher !== 'pub-0000000000000000' ? adsensePublisher : null;
  const limits = new Map();
  let inventoryRequest;
  let inventoryExpires = 0;
  let homeRequest;
  let homeExpires = 0;
  // Drop even pending reads. Their identity checks prevent stale results
  // from extending the lifetime of a newer edition.
  function refreshEdition() {
    homeRequest = inventoryRequest = null;
  }
  function optionalCollection(name, load) {
    return Promise.resolve().then(load).catch((error) => {
      // Optional discovery shelves must not prevent readers reaching the core feeds.
      console.error('Optional collection unavailable:', name, error?.code ?? error?.name ?? 'unknown');
      return [];
    });
  }
  function homepageData() {
    if (!homeRequest || Date.now() >= homeExpires) {
      // Share only public editorial data. Account and session state is rendered separately.
      homeExpires = Infinity;
      const pending = Promise.all([
        store.articles({ section: 'teaching', limit: 12 }),
        store.articles({ section: 'find-out', limit: 12 }),
        store.articles({ section: 'news', limit: 100 }),
        optionalCollection('home trending', () => store.popularArticles('trending')),
      ]).then(async ([teaching, findOut, news, trending]) => ({
        blogs: [...teaching, ...findOut].sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at)),
        news, trending, connectedNews: news[0]
          ? await optionalCollection('home connections', () => store.related(news[0], 'news')) : [],
      })).then((data) => {
        if (homeRequest === pending) homeExpires = Date.now() + 5000;
        return data;
      }).catch((error) => {
        if (homeRequest === pending) homeRequest = null;
        throw error;
      });
      homeRequest = pending;
    }
    return homeRequest;
  }
  function sitemapInventory() {
    if (!inventoryRequest || Date.now() >= inventoryExpires) {
      inventoryExpires = Date.now() + 60_000;
      const pending = store.sitemapInventory().catch((error) => {
        if (inventoryRequest === pending) inventoryRequest = null;
        throw error;
      });
      inventoryRequest = pending;
    }
    return inventoryRequest;
  }
  const readershipSalt = randomBytes(32);
  const maximumRateLimitBuckets = 10_000;
  let nextLimitSweep = 0;
  let nextLimitExpiry = Infinity;
  function rateLimit(req, group, limit, identity = clientAddress(req)) {
    const now = Date.now();
    if (limits.size > 1000 && now >= nextLimitSweep) {
      nextLimitExpiry = Infinity;
      for (const [key, value] of limits) {
        if (value.until <= now) limits.delete(key);
        else nextLimitExpiry = Math.min(nextLimitExpiry, value.until);
      }
      nextLimitSweep = now + 1000;
    }
    const id = group + ':' + identity;
    let bucket = limits.get(id);
    if (!bucket && limits.size >= maximumRateLimitBuckets) {
      const error = new RequestError(429, 'Too many API clients are active. Try again shortly.');
      error.retryAfter = Math.max(1, Math.ceil((nextLimitExpiry - now) / 1000));
      throw error;
    }
    if (!bucket || bucket.until <= now) {
      bucket = { count: 0, until: now + 60000 };
      limits.set(id, bucket);
      nextLimitExpiry = Math.min(nextLimitExpiry, bucket.until);
    }
    if (++bucket.count > limit) {
      const error = new RequestError(429, 'Too many requests. Try again in a minute.');
      error.retryAfter = Math.max(1, Math.ceil((bucket.until - now) / 1000));
      throw error;
    }
    return Math.max(0, limit - bucket.count);
  }

  async function authenticateAgent(request, requiredRole = null, access = null) {
    if (store.demo) throw new RequestError(503, 'This API route requires a Supabase connection.');
    const key = agentKey.exec(request.headers.authorization || '')?.[1];
    if (!key) throw new RequestError(401, 'Provide an active agent key.');
    if (!access) throw new RequestError(401, 'Provide an active agent key.');
    if (requiredRole && access.agent_role !== requiredRole) {
      throw new RequestError(403, 'This API key does not have operator permission.');
    }
    return { key };
  }

  async function showAccount(request, res, ctx, { message, key } = {}) {
    const user = ctx.user;
    const member = user ? await store.membership(user) : null;
    const dashboard = member ? await store.dashboard(user) : null;
    return send(res, 200, 'text/html; charset=utf-8', layout(ctx, {
      title: 'Your account', description: 'Manage drafts and agent keys.', path: '/account', privatePage: true,
      content: accountPage({ demo: store.demo, user, member, dashboard, message, key }),
    }));
  }

  async function handleAccount(request, res, url, ctx) {
    const path = url.pathname;
    res.setHeader('Cache-Control', 'private, no-store');
    const render = (title, content, status = 200) => send(res, status, 'text/html; charset=utf-8',
      layout(ctx, { title, description: title + ' on OpenBlog.', content, path, privatePage: true }));

    if (request.method === 'GET') {
      if (path === '/account') return showAccount(request, res, ctx);
      if (!auth) throw new RequestError(503, 'Connect Supabase to use accounts.');
      if (path === '/account/register') return render('Create an account', registerPage());
      if (path === '/account/confirm') {
        return render('Confirm your email', plainPage('Confirm your email', 'Finish setting up your OpenBlog account.',
          `<form method="post" class="fields" data-auth-confirm>
            <input type="hidden" name="token_hash" value="${escape((url.searchParams.get('token_hash') ?? '').slice(0, 300))}">
            <input type="hidden" name="access_token"><input type="hidden" name="refresh_token">
            <button class="button primary">Confirm email</button><p data-auth-message role="status"></p></form>`));
      }
      const edit = editArticleRoute.exec(path);
      if (edit && isSlug(edit[1])) {
        if (!ctx.user) return redirect(res, '/account');
        const post = await store.publishedForEditor(ctx.user, edit[1]);
        if (!post) throw new RequestError(404, 'Article not found.');
        post.source_urls = post.sources.map(({ url }) => url).join('\n');
        post.related = post.related_slugs.join(', ');
        if (!Array.isArray(post.locations)) post.locations = [];
        return render('Edit published article', draftPage(post, null, null, path, true));
      }
      const draft = draftRoute.exec(path);
      if (draft && !draft[2] && (draft[1] === 'new' || isId(draft[1]))) {
        if (!ctx.user) return redirect(res, '/account');
        const member = await store.membership(ctx.user);
        if (!member) return redirect(res, '/account');
        const post = draft[1] === 'new' ? { section: 'teaching' } : await store.draft(ctx.user, draft[1]);
        if (!post) throw new RequestError(404, 'Draft not found.');
        post.source_urls = post.sources?.map(({ url }) => url).join('\n');
        post.related = post.related_slugs?.join(', ');
        if (!Array.isArray(post.locations)) post.locations = [];
        return render('Article draft', draftPage(post, member, null, path));
      }
      throw new RequestError(404, 'Account page not found.');
    }

    if (!auth) throw new RequestError(503, 'Connect Supabase to use accounts.');
    if (request.headers.origin !== origin) throw new RequestError(403, 'Save the form from OpenBlog.');
    rateLimit(request, 'account', 45);
    const fields = await readBody(request, 'application/x-www-form-urlencoded');
    if (path === '/account/login' || path === '/account/register') {
      rateLimit(request, 'credentials', 12);
      const email = text(fields.email, 254, 'an email address', true);
      const password = typeof fields.password === 'string' ? fields.password : '';
      if (!password || password.length > 128) throw new RequestError(400, 'Enter a valid password.');
      if (path === '/account/login') {
        const error = await auth.login(res, email, password);
        if (error) return showAccount(request, res, ctx, { message: error });
      } else {
        if (password.length < 10) return render('Create an account', registerPage('Use at least 10 characters.'), 400);
        const result = await auth.register(res, email, password);
        if (result.error) return render('Create an account', registerPage(result.error), 400);
        if (result.confirmation) return render('Check your email', plainPage('Check your email',
          'Follow the confirmation link to activate your OpenBlog account.', '<p><a href="/account">Return to sign in</a></p>'));
      }
      return redirect(res, '/account');
    }
    if (path === '/account/confirm') {
      const token = text(fields.token_hash, 300, 'the confirmation token');
      const accessToken = text(fields.access_token, 5000, 'the access token');
      const refreshToken = text(fields.refresh_token, 1500, 'the refresh token');
      const success = token ? await auth.confirm(res, token) : Boolean(accessToken && refreshToken && await auth.completeSession(res, accessToken, refreshToken));
      if (!success) throw new RequestError(400, 'This confirmation link is invalid or expired.');
      return redirect(res, '/account');
    }
    if (path === '/account/logout') { await auth.logout(request, res); return redirect(res, '/'); }
    if (!ctx.user) throw new RequestError(401, 'Sign in to continue.');
    if (path === '/account/join') {
      await store.join(ctx.user, text(fields.name, 80, 'a public byline', true));
      return redirect(res, '/account');
    }
    const member = await store.membership(ctx.user);
    if (!member) throw new RequestError(403, 'Join OpenBlog as a contributor first.');
    if (path === '/account/keys') {
      const key = await store.createKey(ctx.user, text(fields.name, 70, 'a key name', true));
      return showAccount(request, res, ctx, { key });
    }
    const keyRoute = /^\/account\/keys\/([^/]+)\/revoke$/.exec(path);
    if (keyRoute && isId(keyRoute[1])) {
      await store.revokeKey(ctx.user, keyRoute[1]);
      return redirect(res, '/account');
    }
    const edit = editArticleRoute.exec(path);
    if (edit && isSlug(edit[1])) {
      if (member.role !== 'editor') throw new RequestError(403, 'An editor is required to update a published article.');
      let input;
      try {
        input = preserveEditorialMetadata(articleInput(fields), await store.publishedForEditor(ctx.user, edit[1]));
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        return render('Edit published article', draftPage(fields, null, error.message, path, true), 400);
      }
      const post = await store.updatePublished(ctx.user, edit[1], input);
      refreshEdition();
      if (!post) throw new RequestError(404, 'Article not found.');
      return redirect(res, '/articles/' + post.slug);
    }
    const draft = draftRoute.exec(path);
    if (draft && (draft[1] === 'new' || isId(draft[1]))) {
      const id = draft[1] === 'new' ? null : draft[1];
      const publish = Boolean(draft[2]);
      if (publish && (!id || member.role !== 'editor')) throw new RequestError(403, 'An editor is required to publish.');
      let input;
      try {
        input = preserveEditorialMetadata(articleInput(fields), id ? await store.draft(ctx.user, id) : null);
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        const formAction = '/account/drafts/' + (id || 'new');
        return render('Article draft', draftPage({ ...fields, id }, member, error.message, formAction), 400);
      }
      const result = await store.saveDraft(ctx.user, member, input, id, publish);
      if (publish) refreshEdition();
      if (!result) throw new RequestError(404, 'Draft not found.');
      if (!publish) return redirect(res, '/account/drafts/' + result.id);
      return redirect(res, '/articles/' + result.slug);
    }
    throw new RequestError(404, 'Account action not found.');
  }

  return createServer(async (request, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https:; media-src 'self' https:; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    const ctx = { origin, publisherId, demo: store.demo, webVitalsEnabled: webVitalsEnabled && !store.demo };
    let url;
    try {
      url = new URL(request.url, origin);
      const path = url.pathname;
      const method = request.method;
      if (!['GET', 'POST', 'HEAD', 'PATCH'].includes(method)) {
        res.setHeader('Allow', 'GET, HEAD, POST, PATCH');
        throw new RequestError(405, 'Method not allowed.');
      }
      if (path === '/ads.txt' && publisherId && (method === 'GET' || method === 'HEAD')) {
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return send(res, 200, 'text/plain; charset=utf-8', `google.com, ${publisherId}, DIRECT, f08c47fec0942fa0\n`);
      }
      if (path === '/api/v1/reader') {
        res.setHeader('Cache-Control', 'private, no-store');
        if (method !== 'POST') throw new RequestError(405, 'Use POST.');
        if (request.headers.origin !== origin) throw new RequestError(403, 'Ask from OpenBlog.');
        rateLimit(request, 'reader', 6);
        const input = await readBody(request, 'application/json', 4096);
        if (typeof input?.question !== 'string' || !input.question.trim() || input.question.length > 500 ||
            (input.previous !== undefined && (typeof input.previous !== 'string' || input.previous.length > 500)) ||
            !['ask', 'map'].includes(input.mode) ||
            (input.slug !== undefined && (typeof input.slug !== 'string' || !isSlug(input.slug)))) {
          throw new RequestError(400, 'Invalid reader question.');
        }
        rateLimit(request, 'reader-global', 30, 'all');
        return json(res, 200, await readerAnswer(store, input));
      }
      if (ctx.webVitalsEnabled && (method === 'GET' || method === 'HEAD') && path === '/vendor/web-vitals.js') {
        const module = await readFile(new URL(import.meta.resolve('web-vitals')));
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('Content-Length', module.length);
        return send(res, 200, 'text/javascript; charset=utf-8', method === 'HEAD' ? undefined : module);
      }
      if (ctx.webVitalsEnabled && method === 'POST' && path === '/vitals') {
        if (request.headers.origin !== origin) throw new RequestError(403, 'Send measurements from OpenBlog.');
        rateLimit(request, 'web-vitals', 60);
        const vital = parseVital(await readBody(request, 'application/json', 1024));
        if (!vital) throw new RequestError(400, 'Invalid measurement.');
        if (!await store.recordWebVital(vital)) throw new RequestError(503, 'Measurements unavailable.');
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        return res.end();
      }
      if ((method === 'GET' || method === 'HEAD') &&
          (path === '/search' || path === '/api/v1/articles') && url.searchParams.has('q')) {
        rateLimit(request, 'article-search', 60);
      }
      if ((method === 'GET' || method === 'HEAD') && path.endsWith('/')) {
        const cleanPath = path.replace(/\/+$/, '') || '/';
        const publicPath = basePages.some((page) => cleanPath === '/' + page) ||
          (cleanPath.startsWith('/articles/') && isSlug(cleanPath.slice('/articles/'.length)));
        if (cleanPath !== path && publicPath) {
          res.writeHead(308, { Location: cleanPath + url.search });
          return res.end();
        }
      }
      if (method === 'PATCH' && !path.startsWith('/api/v1/')) {
        res.setHeader('Allow', 'GET, HEAD, POST');
        throw new RequestError(405, 'Method not allowed.');
      }
      const coverShare = /^\/cover-share\/(16x9|4x3|1x1)\/([a-z0-9-]{1,100}\.(?:jpe?g|png|webp))$/i.exec(path);
      if ((method === 'GET' || method === 'HEAD') && coverShare) {
        const [, ratio, name] = coverShare;
        const data = await coverShareImage(name, ratio, mediaDirectory, () => rateLimit(request, 'cover-variant-render', 160));
        if (!data) return send(res, 404, 'text/plain; charset=utf-8', 'Cover unavailable.');
        const immutable = /^(?:commons-)?[a-f0-9]{64}-cover\.(?:jpe?g|png|webp)$/i.test(name);
        res.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
        res.setHeader('Content-Length', data.length);
        return send(res, 200, 'image/webp', method === 'HEAD' ? undefined : data);
      }
      const coverVariant = /^\/cover-variant\/(360|720|1200)\/([a-z0-9-]{1,100}\.(?:jpe?g|png|webp))$/i.exec(path);
      if ((method === 'GET' || method === 'HEAD') && coverVariant) {
        const [, width, name] = coverVariant;
        const data = await coverVariantImage(name, Number(width), mediaDirectory,
          () => rateLimit(request, 'cover-variant-render', 160));
        if (!data) return send(res, 404, 'text/plain; charset=utf-8', 'Cover unavailable.');
        const immutable = /^(?:commons-)?[a-f0-9]{64}-cover\.(?:jpe?g|png|webp)$/i.test(name);
        res.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
        res.setHeader('Content-Length', data.length);
        return send(res, 200, 'image/webp', method === 'HEAD' ? undefined : data);
      }
      if ((method === 'GET' || method === 'HEAD') && path.startsWith('/tunnel-cover/')) {
        const key = path.slice('/tunnel-cover/'.length);
        const data = await tunnelThumbnail(key, mediaDirectory, () => rateLimit(request, 'tunnel-cover-render', 160));
        if (!data) return send(res, 404, 'text/plain; charset=utf-8', 'Cover unavailable.');
        const immutable = /^(?:commons-)?[a-f0-9]{64}-cover\.(?:jpe?g|png|webp)$/i.test(key);
        res.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=86400');
        res.setHeader('Content-Length', data.length);
        return send(res, 200, 'image/webp', method === 'HEAD' ? undefined : data);
      }
      if ((method === 'GET' || method === 'HEAD') && await serveAsset(request, res, path, mediaDirectory)) return;

      const engagement = /^\/engagement\/([a-z0-9-]{1,120})\/(view|like)$/.exec(path);
      if (method === 'POST' && engagement) {
        if (request.headers.origin !== origin) throw new RequestError(403, 'Send engagement from OpenBlog.');
        res.setHeader('Cache-Control', 'private, no-store');
        const [, slug, kind] = engagement;
        rateLimit(request, 'engagement-' + kind, kind === 'view' ? 30 : 12);
        if (store.demo) return json(res, 200, { views: 0, likes: 0 });
        const user = kind === 'like' ? await auth?.user(request, res) : null;
        if (kind === 'like' && !user) return json(res, 401, { error: 'Sign in to like articles.' });
        const viewer = kind === 'view' ? createHmac('sha256', readershipSalt)
          .update(new Date().toISOString().slice(0, 10) + ':' + clientAddress(request)).digest('hex') : null;
        if (!(await store.recordReadership(slug, viewer, user?.id ?? null))) {
          return json(res, 404, { error: 'Published article not found.' });
        }
        return json(res, 200, await store.readership(slug));
      }

      if (path.startsWith('/api/v1/')) {
        res.setHeader('Cache-Control', 'private, no-store');
        const requestedKey = agentKey.exec(request.headers.authorization || '')?.[1];
        const needsAgentKey = method === 'POST' || method === 'PATCH' || path === '/api/v1/agent/capabilities'
          || (method === 'GET' && (path === '/api/v1/stats/tokens' || path === '/api/v1/articles/check'));
        const readMethod = method === 'GET' || method === 'HEAD';
        let apiRateLimitRemaining = null;
        let apiKeyAccess = null;
        if (requestedKey) {
          rateLimit(request, 'agent-key-ip', 120);
          if (readMethod) rateLimit(request, 'agent-read', 300);
          if (!store.demo) apiKeyAccess = await store.agentKeyAccess(requestedKey);
          if (apiKeyAccess) {
            apiRateLimitRemaining = rateLimit(request, 'agent-key', 40,
              createHash('sha256').update(requestedKey).digest('hex'));
          } else if (needsAgentKey) {
            rateLimit(request, 'agent-auth-fallback', 40);
          }
        } else {
          rateLimit(request, needsAgentKey ? 'agent-auth-fallback' : 'agent-read', needsAgentKey ? 40 : 300);
        }
        if (readMethod && path === '/api/v1/agent/capabilities') {
          await authenticateAgent(request, null, apiKeyAccess);
          const role = apiKeyAccess.agent_role;
          return json(res, 200, {
            role,
            rate_limit_rpm: 40,
            rate_limit_remaining: apiRateLimitRemaining,
            draft: {
              method: 'POST', path: '/api/v1/drafts', idempotency_header: 'Idempotency-Key',
              fields: ['section', 'title', 'topic', 'summary', 'body', 'cover_url', 'cover_alt',
                'video_url', 'video_captions', 'transcript', 'sources', 'locations', 'related_slugs'],
            },
            article_update: role === 'operator' ? {
              method: 'PATCH', path: '/api/v1/articles/{slug}',
              fields: ['cover_url', 'cover_alt', 'cover_credit', 'body', 'summary', 'related_slugs', 'locations'],
            } : null,
            media: role === 'operator' ? {
              method: 'POST', path: '/api/v1/media', content_type: 'multipart/form-data',
              fields: ['file', 'slug', 'cover_alt', 'cover_credit'],
              allowed_source: 'Wikimedia Commons', max_size_bytes: 5 * 1024 * 1024,
              target: 'Published article or a draft created by this key',
            } : null,
            publication: { path: '/api/v1/drafts/{draftId}/publish', separate_approval_required: true },
          });
        }
        if (method === 'POST' && path === '/api/v1/media') {
          const { key } = await authenticateAgent(request, 'operator', apiKeyAccess);
          const uploaded = await uploadCoverImage(request, {
            coverOrigin,
            mediaDirectory,
            validateTarget: async (slug) => {
              if (await store.article(slug)) return 'published';
              return store.agentDraftUploadTarget(key, slug);
            },
          });
          const attachedToDraft = uploaded.target === 'draft';
          if (attachedToDraft && !(await store.attachAgentDraftCover(key, uploaded.slug, uploaded))) {
            throw new RequestError(409, 'The draft changed before its cover could be attached. Retry the upload.');
          }
          return json(res, 201, {
            success: true,
            slug: uploaded.slug,
            attached_to_draft: attachedToDraft,
            cover_url: uploaded.cover_url,
            cover_alt: uploaded.cover_alt,
            cover_credit: uploaded.cover_credit,
            size_bytes: uploaded.size_bytes,
            uploaded_at: uploaded.uploaded_at,
          });
        }
        if (path === '/api/v1/stats/tokens') {
          if (method === 'GET') {
            const { key } = await authenticateAgent(request, 'operator', apiKeyAccess);
            const stats = await store.agentTokenStats(key);
            if (!stats) throw new RequestError(403, 'Token usage is available to operator keys only.');
            const count = (value) => Number(value ?? 0);
            return json(res, 200, {
              provider: 'NVIDIA',
              total_input_tokens: count(stats.total_input_tokens),
              total_output_tokens: count(stats.total_output_tokens),
              total_requests: count(stats.total_requests),
              daily_input_tokens: count(stats.daily_input_tokens),
              daily_output_tokens: count(stats.daily_output_tokens),
              daily_requests: count(stats.daily_requests),
              daily: stats.daily,
              rate_limit_rpm: 40,
              rate_limit_remaining: apiRateLimitRemaining,
              last_reset: stats.last_reset,
            });
          }
          if (method === 'POST') {
            const { key } = await authenticateAgent(request, 'operator', apiKeyAccess);
            const payload = await readBody(request, 'application/json');
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)
                || Object.keys(payload).sort().join(',') !== 'input_tokens,model,output_tokens,request_id') {
              throw new RequestError(400, 'Provide request_id, model, input_tokens, and output_tokens.');
            }
            const usage = {
              request_id: text(payload.request_id, 160, 'an NVIDIA request ID', true),
              model: text(payload.model, 120, 'an NVIDIA model name', true),
              input_tokens: payload.input_tokens,
              output_tokens: payload.output_tokens,
            };
            for (const field of ['input_tokens', 'output_tokens']) {
              if (!Number.isSafeInteger(usage[field]) || usage[field] < 0 || usage[field] > 5_000_000) {
                throw new RequestError(400, `${field} must be an integer from 0 to 5,000,000.`);
              }
            }
            const recorded = await store.recordAgentTokenUsage(key, usage);
            if (!recorded && (await store.agentKeyAccess(key))?.agent_role !== 'operator') {
              throw new RequestError(403, 'Token usage could not be recorded for this API key.');
            }
            return json(res, recorded ? 201 : 200, {
              success: true, recorded, provider: 'NVIDIA', request_id: usage.request_id,
            });
          }
          res.setHeader('Allow', 'GET, POST');
          throw new RequestError(405, 'Use GET to read usage or POST to report an NVIDIA response.');
        }
        if (method === 'GET' && path === '/api/v1/articles/check') {
          const { key } = await authenticateAgent(request, null, apiKeyAccess);
          const slug = text(url.searchParams.get('slug'), 120, 'a slug', true);
          const title = text(url.searchParams.get('title'), 150, 'a title', true);
          if (!isSlug(slug)) throw new RequestError(400, 'Provide a valid article slug.');
          const result = await store.checkAgentArticle(key, slug, title);
          if (!result) throw new RequestError(401, 'Provide an active agent key.');
          const matches = Array.isArray(result.matches) ? result.matches : [];
          const firstMatch = matches[0] ?? null;
          return json(res, 200, {
            exists: !result.slug_available || result.title_duplicate,
            slug_available: result.slug_available,
            title_duplicate: result.title_duplicate,
            existing_slug: firstMatch?.slug ?? (result.slug_available ? null : slug),
            existing_title: firstMatch?.title ?? null,
            existing_published_at: firstMatch?.published_at ?? null,
            suggested_slug: result.suggested_slug,
            matches,
          });
        }
        const articlePatchMatch = /^\/api\/v1\/articles\/([^/]+)$/.exec(path);
        if (method === 'PATCH' && articlePatchMatch) {
          const { key } = await authenticateAgent(request, 'operator', apiKeyAccess);
          const slug = text(articlePatchMatch[1], 120, 'an article slug', true);
          if (!isSlug(slug)) throw new RequestError(400, 'Provide a valid published article slug.');
          const existing = await store.article(slug);
          if (!existing) throw new RequestError(404, 'Published article not found.');
          const patch = agentArticlePatchInput(await readBody(request, 'application/json'), coverOrigin, existing.sources ?? []);
          if (patch.related_slugs) {
            const targets = await Promise.all(patch.related_slugs.map((relatedSlug) => store.article(relatedSlug)));
            if (targets.some((article) => !article)) throw new RequestError(400, 'Every related slug must identify a published article.');
          }
          const result = await store.updateAgentArticle(key, slug, patch);
          refreshEdition();
          if (!result) throw new RequestError(400, 'The article update failed its database validation.');
          return json(res, 200, {
            success: true,
            slug: result.updated_slug,
            updated_fields: Object.keys(patch),
            updated_at: result.updated_at,
          });
        }
        const coverMatch = /^\/api\/v1\/articles\/([a-z0-9-]+)\/cover$/.exec(path);
        if (coverMatch) {
          if (method !== 'POST') {
            res.setHeader('Allow', 'POST');
            throw new RequestError(405, 'Use POST to submit a verified cover update.');
          }
          if (store.demo) throw new RequestError(503, 'Cover updates require a Supabase connection.');
          rateLimit(request, 'agent-cover-write', 8);
          const { key } = await authenticateAgent(request, null, apiKeyAccess);
          if (!isSlug(coverMatch[1])) throw new RequestError(400, 'Provide a valid published article slug.');
          const update = agentCoverInput(await readBody(request, 'application/json'), coverOrigin);
          const result = await store.updateAgentCover(key, coverMatch[1], update);
          refreshEdition();
          if (!result) throw new RequestError(403, 'This key is not approved to update published covers, or the article does not exist.');
          return json(res, 200, { status: 'updated', ...result });
        }
        if (readMethod && path === '/api/v1/articles') {
          const filters = readFilters(url);
          const limit = numberParam(url, 'limit', 24, 1, 100);
          const page = numberParam(url, 'page', 1, 1, 10000);
          const rows = await store.articles({ ...filters, limit: limit + 1, offset: (page - 1) * limit });
          const view = url.searchParams.get('view');
          const tunnelView = view === 'tunnel';
          const deckView = view === 'tunnel-deck';
          const articles = rows.slice(0, limit).map((item) => {
            if (view === 'suggest') return { title: item.title, slug: item.slug, section: item.section };
            if (deckView) {
              if (!hasVerifiedTunnelPhoto(item)) return null;
              return { slug: item.slug, title: item.title, section: item.section,
                published_at: item.published_at, cover_url: urlOf(origin, item.cover_url), verified_photo: true };
            }
            if (!tunnelView) return publicArticle(origin, item);
            // The intro only needs these public fields. Keep the complete API response as the default.
            return { slug: item.slug, title: item.title, section: item.section,
              published_at: item.published_at, cover_url: item.cover_url ? urlOf(origin, item.cover_url) : null,
              cover_credit: item.cover_credit || null };
          }).filter(Boolean);
          return json(res, 200, { page, limit, has_more: rows.length > limit, articles });
        }
        const connectionsMatch = /^\/api\/v1\/articles\/([a-z0-9-]+)\/connections$/.exec(path);
        if (readMethod && connectionsMatch) {
          const slug = connectionsMatch[1];
          const article = isSlug(slug) && await store.article(slug);
          if (!article) throw new RequestError(404, 'Published article not found.');
          const connections = await store.related(article);
          return json(res, 200, {
            article: { slug, title: article.title, url: urlOf(origin, '/articles/' + slug) },
            generated_at: new Date().toISOString(),
            connections: connections.map((item) => ({
              slug: item.slug, title: item.title, section: item.section, topic: item.topic,
              summary: item.summary, reason: item.connection_reason || 'Related reading',
              cover_url: item.cover_url ? urlOf(origin, item.cover_url) : null,
              cover_alt: item.cover_alt || '', cover_credit: item.cover_credit || null,
              url: urlOf(origin, '/articles/' + item.slug),
            })),
          });
        }
        if (readMethod && path.startsWith('/api/v1/articles/')) {
          const slug = path.slice('/api/v1/articles/'.length);
          const preview = url.searchParams.get('view') === 'preview';
          const article = isSlug(slug) && await (preview && store.articlePreview
            ? store.articlePreview(slug) : store.article(slug));
          if (!article) throw new RequestError(404, 'Published article not found.');
          if (preview) {
            res.setHeader('Cache-Control', 'public, max-age=60, must-revalidate');
            return json(res, 200, { slug: article.slug, title: String(article.title ?? '').slice(0, 150),
              summary: String(article.summary ?? '').slice(0, 320) });
          }
          return json(res, 200, publicArticle(origin, article));
        }
        if (method === 'POST' && path === '/api/v1/drafts') {
          if (store.demo) throw new RequestError(503, 'Draft submission requires a Supabase connection.');
          const { key } = await authenticateAgent(request, null, apiKeyAccess);
          const idempotency = text(request.headers['idempotency-key'], 120, 'an idempotency key') || null;
          const article = articleInput(await readBody(request, 'application/json'));
          const result = await store.submitFromAgent(key, article, idempotency);
          if (!result) throw new RequestError(401, 'Provide an active agent key.');
          const { created, ...draft } = result;
          return json(res, created ? 201 : 200, { draft });
        }
        const publishMatch = /^\/api\/v1\/drafts\/([0-9a-f-]{36})\/publish$/i.exec(path);
        if (method === 'POST' && publishMatch) {
          if (store.demo) throw new RequestError(503, 'Publishing requires a Supabase connection.');
          const { key } = await authenticateAgent(request, null, apiKeyAccess);
          if (!isId(publishMatch[1])) throw new RequestError(400, 'Provide a valid draft ID.');
          const payload = await readBody(request, 'application/json');
          if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).length) {
            throw new RequestError(400, 'Send an empty JSON object to publish a checked draft.');
          }
          const result = await store.publishFromAgent(key, publishMatch[1]);
          refreshEdition();
          if (!result) throw new RequestError(403, 'This key is not approved to publish, or the draft did not pass the publication checks.');
          return json(res, 200, {
            status: result.publication_status,
            slug: result.article_slug,
            url: urlOf(origin, '/articles/' + result.article_slug),
            published_at: result.published_at,
          });
        }
        if (method !== 'GET' && method !== 'HEAD' && method !== 'POST' && method !== 'PATCH') {
          res.setHeader('Allow', 'GET, HEAD, POST, PATCH');
          throw new RequestError(405, 'Use a supported API method.');
        }
        throw new RequestError(404, 'API route not found.');
      }

      if (path === '/feedback') {
        if (method !== 'POST') {
          res.setHeader('Allow', 'POST');
          throw new RequestError(405, 'Use the report form to send feedback.');
        }
        rateLimit(request, 'reader-feedback', 8);
        const fetchSite = request.headers['sec-fetch-site'];
        if (fetchSite && !['same-origin', 'same-site', 'none'].includes(fetchSite)) {
          throw new RequestError(403, 'Feedback must be sent from OpenBlog.');
        }
        const requestOrigin = request.headers.origin;
        if (requestOrigin) {
          try {
            if (new URL(requestOrigin).origin !== origin) throw new RequestError(403, 'Feedback must be sent from OpenBlog.');
          } catch (error) {
            if (error instanceof RequestError) throw error;
            throw new RequestError(403, 'Feedback must be sent from OpenBlog.');
          }
        }
        if (store.demo) throw new RequestError(503, 'Feedback is unavailable in the demo.');
        const fields = await readBody(request, 'application/x-www-form-urlencoded');
        const targetSlug = text(fields.article_slug, 120, 'the article slug');
        if (targetSlug && !isSlug(targetSlug)) throw new RequestError(400, 'Choose a published article.');
        if (targetSlug && !(await store.article(targetSlug))) throw new RequestError(404, 'Published article not found.');
        if (fields.website) return redirect(res, targetSlug
          ? `/articles/${targetSlug}?feedback=sent#reader-feedback`
          : '/contact?feedback=sent#reader-feedback');
        const category = text(fields.category, 24, 'a report type', true);
        if (!['correction', 'accuracy', 'broken-link', 'accessibility', 'other'].includes(category)) {
          throw new RequestError(400, 'Choose one of the report types.');
        }
        const message = text(fields.message, 4000, 'report details', true);
        if (message.length < 20) throw new RequestError(400, 'Add at least 20 characters so editors can investigate.');
        const saved = await store.submitFeedback(targetSlug || null, category, message);
        if (!saved) throw new RequestError(503, 'Feedback is unavailable right now.');
        return redirect(res, targetSlug
          ? `/articles/${targetSlug}?feedback=sent#reader-feedback`
          : '/contact?feedback=sent#reader-feedback');
      }

      if (path === '/account' || path.startsWith('/account/')) {
        if (auth && path !== '/account/confirm') ctx.user = await auth.user(request, res);
        return await handleAccount(request, res, url, ctx);
      }
      if (method === 'POST') throw new RequestError(405, 'Method not allowed.');
      if (path === '/llms.txt') {
        const keys = ['news', 'teaching', 'find-out'];
        const lists = await Promise.all(keys.map((section) => store.articles({ section, limit: 8 })));
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        if (store.demo) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        return send(res, 200, 'text/plain; charset=utf-8', buildAgentIndex(origin,
          Object.fromEntries(keys.map((key, index) => [key, lists[index]]))));
      }
      if (path === '/robots.txt') {
        const rules = 'Allow: /\nDisallow: /account\nDisallow: /api/v1/drafts\n';
        const robots = store.demo ? 'User-agent: *\nDisallow: /\n' :
          `User-agent: *\n${rules}\nUser-agent: OAI-SearchBot\n${rules}\nUser-agent: GPTBot\n${rules}\nUser-agent: Google-Extended\n${rules}\n\nSitemap: ${urlOf(origin, '/sitemap.xml')}\nSitemap: ${urlOf(origin, '/news-sitemap.xml')}\n`;
        return send(res, 200, 'text/plain; charset=utf-8', robots);
      }
      if (path === '/news-sitemap.xml') {
        const recentNews = store.demo ? [] : await store.newsSitemapArticles();
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        return send(res, 200, 'application/xml; charset=utf-8', buildNewsSitemap(origin, recentNews));
      }
      const shard = /^\/sitemap-(?:(articles|authors|topics)-([1-9]\d{0,5})|(pages))\.xml$/.exec(path);
      if (shard) {
        if (store.demo) throw new RequestError(404, 'Sitemap not found.');
        const inventory = await sitemapInventory();
        const plan = sitemapPlan(inventory, basePages.length - 1);
        const kind = shard[1] || shard[3];
        const page = Number(shard[2] || 1);
        if (!plan || (kind !== 'pages' && (page - 1) * sitemapShardSize >= inventory[kind])) {
          throw new RequestError(404, 'Sitemap not found.');
        }
        const pages = kind === 'pages'
          ? [...basePages.filter((section) => section !== 'topics').map((section) => ({ path: '/' + section })),
            ...(inventory.topics ? [{ path: '/topics' }] : [])]
          : (await store.sitemapPage(kind, page)).map((row) => ({
            path: kind === 'articles' ? '/articles/' + row.slug
              : kind === 'authors' ? bylinePath(row.name) : topicPath(row.section, row.topic),
            updated_at: row.updated_at,
          }));
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        return send(res, 200, 'application/xml; charset=utf-8', sitemapUrlSet(origin, pages));
      }
      if (path === '/sitemap.xml') {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        if (!store.demo) {
          const plan = sitemapPlan(await sitemapInventory(), basePages.length - 1);
          if (plan) {
            return send(res, 200, 'application/xml; charset=utf-8', sitemapIndex(origin, plan));
          }
        }
        const pages = store.demo ? [] : [...basePages.filter((section) => section !== 'topics').map((section) => ({ path: '/' + section })),
          ...(await store.sitemap()).map(({ slug, updated_at }) => ({ path: '/articles/' + slug, updated_at }))];
        if (!store.demo && pages.length < 50000) {
          for (const { name, updated_at } of (await store.publicBylines()).slice(0, 50000 - pages.length)) {
            pages.push({ path: bylinePath(name), updated_at });
          }
          if (pages.length < 50000) {
            const topics = await store.publicTopics();
            if (topics.length) pages.push({ path: '/topics' });
            for (const { section, topic, updated_at } of topics.slice(0, 50000 - pages.length)) {
              pages.push({ path: topicPath(section, topic), updated_at });
            }
          }
        }
        return send(res, 200, 'application/xml; charset=utf-8', sitemapUrlSet(origin, pages.slice(0, 50000)));
      }
      if (feeds.has(path)) {
        if (method !== 'GET' && method !== 'HEAD') throw new RequestError(405, 'Method not allowed.');
        const { filters, ...options } = feeds.get(path);
        const articles = await store.articles({ ...filters, limit: 30 });
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        if (store.demo) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        return send(res, 200, 'application/rss+xml; charset=utf-8', buildRssFeed(origin, articles, { ...options, path }));
      }

      const html = (options) => {
        const privatePage = Boolean(ctx.user || options.privatePage || request.headers.cookie);
        res.setHeader('Cache-Control', privatePage ? 'private, no-store' : 'public, max-age=0, must-revalidate');
        return send(res, 200, 'text/html; charset=utf-8', layout(ctx, { path: url.pathname + url.search, ...options }));
      };
      if (path === '/') {
        const { blogs, news, trending, connectedNews } = await homepageData();
        return html({
          title: publication, description, active: 'home', content: home(blogs, news, connectedNews, trending), image: '/openblog-app.jpg', imageAlt: 'OpenBlog news and guides on a tablet, illustrated product preview', items: [...news.slice(0, 8), ...blogs.slice(0, 6)], preloadCover: news[0],
          schema: { '@context': 'https://schema.org', '@type': 'WebSite', name: publication, url: origin, description },
        });
      }
      if (path === '/topics') {
        const topics = await store.publicTopics();
        return html({ title: 'Browse topics', description: 'Explore OpenBlog topics across news, teaching and articles.',
          noindex: !topics.length, content: topicDirectory(topics) });
      }
      const topicArchive = readTopicPath(path);
      if (topicArchive) {
        const { section, topic } = topicArchive;
        const canonical = topicPath(section, topic);
        if (path !== canonical) {
          res.writeHead(308, { Location: canonical + url.search });
          return res.end();
        }
        const page = numberParam(url, 'page', 1, 1, 10000);
        const rows = await store.articles({ section, topic, limit: pageSize + 1, offset: (page - 1) * pageSize });
        if (!rows.length) throw new RequestError(404, 'No published articles found for this topic.');
        const title = topic + ' · ' + sections[section].title;
        const description = 'Published ' + sections[section].title.toLowerCase() + ' articles about ' + topic + '.';
        return html({ title, description, path: canonical + (page > 1 ? '?page=' + page : ''),
          items: rows.slice(0, pageSize), noindex: page === 1 && rows.length < minimumIndexedTopicArticles,
          content: `<nav class="breadcrumbs" aria-label="Breadcrumb"><a href="/topics">Topics</a><span>/</span>
            <a href="/topics#topics-${escape(section)}">${escape(sections[section].title)}</a></nav>` +
            listing(title, description, rows.slice(0, pageSize),
              { path: canonical, pagination: { page, more: rows.length > pageSize } }) });
      }
      const byline = readBylinePath(path);
      if (byline) {
        const canonical = bylinePath(byline);
        if (path !== canonical) {
          res.writeHead(308, { Location: canonical + url.search });
          return res.end();
        }
        const page = numberParam(url, 'page', 1, 1, 10000);
        const rows = await store.articlesByByline(byline, { limit: pageSize + 1, offset: (page - 1) * pageSize });
        if (!rows.length) throw new RequestError(404, 'No published articles found for this byline.');
        return html({ title: 'Articles by ' + byline, description: 'Published OpenBlog articles credited to ' + byline + '.',
          path: canonical + (page > 1 ? '?page=' + page : ''),
          items: rows.slice(0, pageSize), content: listing('Articles by ' + byline, 'Published articles credited to this byline.', rows.slice(0, pageSize),
            { path: canonical, pagination: { page, more: rows.length > pageSize } }) });
      }
      if (path === '/blog') return redirect(res, '/blogs');
      if (path === '/blogs' || path === '/news') {
        const isNews = path === '/news';
        const page = numberParam(url, 'page', 1, 1, 10000);
        const place = isNews ? text(url.searchParams.get('place'), 120, 'place') : '';
        const filters = isNews ? { section: 'news', ...(place ? { place } : {}) } : { blogOnly: true };
        const [rows, popular, liked] = await Promise.all([
          store.articles({ ...filters, limit: pageSize + 1, offset: (page - 1) * pageSize }),
          !isNews && page === 1 ? optionalCollection('popular blogs', () => store.popularArticles('popular')) : [],
          !isNews && page === 1 ? optionalCollection('liked blogs', () => store.popularArticles('liked')) : [],
        ]);
        if (page > 1 && !rows.length) throw new RequestError(404, 'This archive page could not be found.');
        const pagination = { page, more: rows.length > pageSize };
        const renderEdition = isNews ? newsIndex : blogIndex;
        return html({ title: isNews && place ? 'News from ' + place : isNews ? 'News' : 'Blogs',
          description: isNews ? (place ? 'Verified news coverage connected to ' + place + '.' : 'Reporting and context on what is changing.') : 'In-depth articles, practical guides, and ideas worth exploring.',
          active: isNews ? 'news' : 'blogs', path: url.pathname + url.search,
          items: rows.slice(0, pageSize),
          image: rows[0]?.cover_url, imageAlt: rows[0]?.cover_alt,
          content: renderEdition(rows.slice(0, pageSize), pagination, { popular, liked, place }) });
      }
      if (path === '/search' || Object.hasOwn(sections, path.slice(1))) {
        const key = path.slice(1);
        const isSearch = key === 'search';
        const filters = isSearch ? readFilters(url) : { section: key };
        const page = numberParam(url, 'page', 1, 1, 10000);
        const rows = await store.articles({ ...filters, limit: pageSize + 1, offset: (page - 1) * pageSize });
        if (page > 1 && !rows.length) throw new RequestError(404, 'This article list could not be found.');
        const title = isSearch ? (filters.topic || 'Search articles') : sections[key].title;
        const subtitle = isSearch ? 'Find articles by title, topic, or keyword.' : sections[key].description;
        const query = page > 1 ? '?page=' + page : '';
        return html({ title, description: subtitle, active: isSearch ? '' : 'blogs', privatePage: isSearch,
          items: rows.slice(0, pageSize), path: path + (isSearch ? '' : query), content: listing(title, subtitle, rows.slice(0, pageSize),
            { ...(isSearch ? { search: filters.search, topic: filters.topic } : { section: key }), path, pagination: { page, more: rows.length > pageSize } }) });
      }
      const post = postRoute.exec(path);
      if (post && isSlug(post[1])) {
        const article = await store.article(post[1]);
        if (!article) throw new RequestError(404, 'Published article not found.');
        if (post[2]) {
          res.setHeader('Link', '<' + urlOf(origin, '/articles/' + article.slug) + '>; rel="canonical"');
          let candidates = [];
          try { candidates = await store.connectionCandidates?.(article) ?? []; }
          catch { /* Keep the article available when the connection catalog is unavailable. */ }
          const connections = candidates.length ? markdown(article.body, candidates, article.slug, article.sources ?? []).connections : [];
          return send(res, 200, 'text/markdown; charset=utf-8',
            articleMarkdown(article, urlOf(origin, '/articles/' + article.slug), verifiedLocations(article), connections));
        }
        if (auth) {
          // Public reading remains available during an authentication outage.
          try { ctx.user = await auth.user(request, res); } catch { ctx.user = null; }
        }
        const canEdit = ctx.user && (await store.membership(ctx.user).catch(() => null))?.role === 'editor';
        if (ctx.user || request.headers.cookie) res.setHeader('Cache-Control', 'private, no-store');
        const [related, candidates, readership, latest] = await Promise.all([
          store.related(article).catch(() => []), store.connectionCandidates(article).catch(() => []),
          store.readership(article.slug).catch(() => null),
          store.articles({ limit: 7 }).catch(() => []),
        ]);
        return html({
          title: article.title, description: article.summary, path: '/articles/' + article.slug, active: article.section === 'news' ? 'news' : 'blogs',
          image: article.cover_url, imageAlt: article.cover_alt, schema: articleSchema(origin, article), content: articleView(article, related, canEdit, candidates,
            { latest, feedbackSubmitted: url.searchParams.get('feedback') === 'sent', feedbackEnabled: !store.demo, readership,
              engagementEnabled: !store.demo, signedIn: Boolean(ctx.user) }),
        });
      }
      const info = path === '/api' ? {
        title: 'Connective AI agent',
        description: 'Read OpenBlog articles, follow their connections, and contribute through a permission-scoped public API.',
        path, content: agentGuide(),
      } : information(path, contactEmail, url.searchParams.get('feedback') === 'sent', !store.demo);
      if (info) return html({ ...info, active: path === '/api' ? 'api' : '' });
      const legacySlug = path.slice(1);
      if ((method === 'GET' || method === 'HEAD') && isSlug(legacySlug) && /-[a-f0-9]{10}$/.test(legacySlug) && await store.article(legacySlug)) {
        res.writeHead(308, { Location: '/articles/' + legacySlug + url.search });
        return res.end();
      }
      throw new RequestError(404, 'This page could not be found.');
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      const status = error instanceof RequestError ? error.status : 500;
      if (status === 500) console.error('Request failed:', error.code ?? error.name);
      if (status === 429) res.setHeader('Retry-After', String(error.retryAfter ?? 60));
      const message = status === 500 ? 'OpenBlog could not load this page. Try again shortly.' : error.message;
      if (url?.pathname?.startsWith('/api/v1/')) return json(res, status, { error: message });
      return send(res, status, 'text/html; charset=utf-8', layout(ctx, {
        title: status === 404 ? 'Page not found' : 'Request could not be completed',
        description: message, path: url?.pathname ?? '/', privatePage: true,
        content: status === 404 ? notFoundPage() : plainPage('Something went wrong', message, '<p><a href="/">Return to OpenBlog</a></p>'),
      }));
    }
  });
}

function readFilters(url) {
  const section = url.searchParams.get('section') || '';
  if (section && !Object.hasOwn(sections, section)) throw new RequestError(400, 'Choose News, Teaching, or Find out.');
  return { section, topic: text(url.searchParams.get('topic'), 60, 'a topic'), search: text(url.searchParams.get('q'), 100, 'search text').normalize('NFKC').replace(/\s+/gu, ' '), place: text(url.searchParams.get('place'), 120, 'place') };
}
function numberParam(url, name, fallback, min, max) {
  const raw = url.searchParams.get(name);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new RequestError(400, `Use ${name} between ${min} and ${max}.`);
  return value;
}
function publicArticle(origin, article) {
  const url = urlOf(origin, '/articles/' + article.slug);
  const media = Object.fromEntries(['cover_url', 'video_url', 'video_captions'].filter((key) => article[key]).map((key) => [key, urlOf(origin, article[key])]));
  return { ...article, ...media, url, markdown_url: url + '/markdown' };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { DATABASE_URL, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, CONTACT_EMAIL, NODE_ENV } = process.env;
  const port = Number(process.env.PORT || 3100);
  const host = process.env.HOST || '127.0.0.1';
  const origin = new URL(process.env.PUBLIC_ORIGIN || `http://localhost:${port}`).origin;
  const hasAll = Boolean(DATABASE_URL && SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
  if ((!hasAll && (DATABASE_URL || SUPABASE_URL || SUPABASE_PUBLISHABLE_KEY)) ||
      (NODE_ENV === 'production' && (!hasAll || !origin.startsWith('https://') || !CONTACT_EMAIL))) {
    throw new Error('Configure database URL, Supabase URL, publishable key, and a public HTTPS origin and contact before running production.');
  }

  const store = createStore(DATABASE_URL);
  const auth = createAuth(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, origin);
  const app = createApp({ store, auth, origin, contactEmail: CONTACT_EMAIL,
    adsensePublisher: process.env.OPENBLOG_ADSENSE_PUBLISHER,
    webVitalsEnabled: process.env.OPENBLOG_WEB_VITALS === '1' });
  app.listen(port, host, () => console.log(`OpenBlog available at http://${host}:${port}${store.demo ? ' (demo)' : ''}`));
  const close = () => app.close(() => store.close().finally(() => process.exit()));
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}
