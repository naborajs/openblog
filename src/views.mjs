import { Marked, marked } from 'marked';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defaultTreeAdapter as tree, parseFragment, serialize } from 'parse5';
import sanitizeHtml from 'sanitize-html';
import { sections } from './demo.mjs';
import { articleChart } from './article-chart.mjs';
import { bylinePath } from './bylines.mjs';
import { structureArticle } from './connections.mjs';
import { buildPageSeo } from './seo.mjs';
import { themeInitScript } from './theme-init.mjs';
import { topicPath } from './topics.mjs';
import { hasVerifiedTunnelPhoto } from '../public/tunnel-photo-rights.js';

export const escape = (value = '') => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const e = escape;
// Version public entry assets by their contents so deployments invalidate cached copies.
const assetRevision = (name) => createHash('sha256')
  .update(readFileSync(new URL('../public/' + name, import.meta.url))).digest('hex').slice(0, 16);
const styleRevision = assetRevision('styles.css');
const interactionRevision = assetRevision('interactions.js');
const markRevision = assetRevision('openblog-logo.png');
const href = (slug) => '/articles/' + encodeURIComponent(slug);
const dateFormatter = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
const dateTimeFormatter = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
});
function formatDate(value, formatter) {
  if (!value) return '';
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? formatter.format(parsed) : '';
}
const date = (value) => formatDate(value, dateFormatter);
const articleDateTime = (value) => formatDate(value, dateTimeFormatter);
const json = (value) => JSON.stringify(value).replace(/</g, '\\u003c');
const iconPaths = {
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  moon: '<path d="M20 15a8 8 0 0 1-11-11 8 8 0 1 0 11 11Z"/>',
  link: '<path d="M9 15 15 9m-7 8-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2 8a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-1 1" transform="translate(1 0) scale(.9 1)"/>',
};
function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="icon">${iconPaths[name]}</svg>`;
}
const brand = `<a class="brand" href="/"><img class="brand-mark" src="/openblog-mini.webp?v=${markRevision}" width="40" height="40" alt=""><span>OpenBlog</span></a>`;

function navigation(active) {
  return [['home', 'Explore', '/'], ['news', 'News', '/news'], ['blogs', 'Blog', '/blogs'], ['api', 'Connective AI agent', '/api']].map(([key, label, path]) =>
    `<a href="${path}"${active === key ? ' aria-current="page"' : ''}>${label}</a>`).join('');
}

export function layout(ctx, { title, description, content, path, image, imageAlt, preloadCover, schema, items, privatePage = false, noindex = false, active = '' }) {
  const seo = buildPageSeo({ origin: ctx.origin, path, title, description, image, imageAlt, schema,
    items: items?.filter(item => content.includes('href="' + href(item.slug) + '"')), privatePage, noindex, demo: ctx.demo });
  const articleTags = seo.isArticle ? [
    ['article:published_time', schema.datePublished], ['article:modified_time', schema.dateModified],
    ['article:section', schema.articleSection],
  ].filter(([, value]) => value).map(([key, value]) => `<meta property="${key}" content="${e(value)}">`).join('') : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${ctx.publisherId && seo.indexable && path === '/' ? `<meta name="google-adsense-account" content="ca-${e(ctx.publisherId)}">` : ''}
${seo.isArticle && schema.author?.name ? `<meta name="author" content="${e(schema.author.name)}">` : ''}
<meta name="color-scheme" content="light dark"><title>${e(seo.label)}</title><meta name="description" content="${e(description)}">
<meta name="robots" content="${seo.indexable ? 'index,follow,max-image-preview:large' : seo.followOnly ? 'noindex,follow' : 'noindex, nofollow'}">
<link rel="canonical" href="${e(seo.absolute)}"><link rel="alternate" type="application/rss+xml" title="OpenBlog" href="/feed.xml">
${seo.indexable ? '<link rel="describedby" type="text/plain" href="/llms.txt" title="OpenBlog agent guide">' : ''}
${seo.isArticle ? `<link rel="alternate" type="text/markdown" title="Article Markdown" href="${e(seo.absolute + '/markdown')}"><link rel="alternate" type="application/json" title="Article JSON" href="${e('/api/v1' + new URL(seo.absolute).pathname)}">` : ''}
<link rel="alternate" type="application/rss+xml" title="OpenBlog News" href="/news/rss.xml"><link rel="alternate" type="application/rss+xml" title="OpenBlog Blogs" href="/blogs/rss.xml">
<meta property="og:site_name" content="OpenBlog"><meta property="og:title" content="${e(seo.pageTitle)}">
<meta property="og:description" content="${e(description)}"><meta property="og:url" content="${e(seo.absolute)}">
<meta property="og:type" content="${seo.isArticle ? 'article' : 'website'}">
${seo.displayImage ? `<meta property="og:image" content="${e(seo.displayImage)}">${seo.displayImage.endsWith('/openblog-app.jpg') ? '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="628">' : ''}` : ''}
${seo.displayImage && seo.imageAlt ? `<meta property="og:image:alt" content="${e(seo.imageAlt)}">` : ''}
${seo.displayImage ? `<meta name="twitter:image" content="${e(seo.displayImage)}">` : ''}
${seo.displayImage && seo.imageAlt ? `<meta name="twitter:image:alt" content="${e(seo.imageAlt)}">` : ''}
<meta name="twitter:card" content="${seo.displayImage ? 'summary_large_image' : 'summary'}">${articleTags}
<link rel="icon" href="/favicon.ico?v=${markRevision}" type="image/x-icon" sizes="16x16 32x32 48x48 64x64"><link rel="icon" href="/openblog-logo.png?v=${markRevision}" type="image/png"><link rel="apple-touch-icon" href="/openblog-logo.png?v=${markRevision}"><script>${themeInitScript}</script>
${coverPreload(preloadCover, 'home-feature-cover')}
<link rel="stylesheet" href="/styles.css?v=${styleRevision}"><script defer src="/interactions.js?v=${interactionRevision}"></script>
  ${ctx.webVitalsEnabled && seo.indexable ? '<script type="module" src="/vitals.js?v=1"></script>' : ''}
  ${active === 'home' ? '<script type="module" src="/news-globe.js?v=verified-photo-rights-20261213&amp;rev=orbit-20261220"></script>' : ''}
${seo.metadata ? `<script type="application/ld+json">${json(seo.metadata)}</script>` : ''}
</head><body>
<a class="skip" href="#main">Skip to content</a>
<header class="topbar" data-edition="${e(active)}">
  <div class="topbar-inner">${brand}
    <div class="header-controls">
      <nav class="top-links" aria-label="Main sections">${navigation(active)}</nav>
      <div class="top-actions">
        <button class="search-trigger" type="button" data-search-open aria-haspopup="dialog" aria-label="Search articles">${icon('search')}<span>Search articles</span><kbd aria-hidden="true">/</kbd></button>
        <button class="icon-button theme-toggle" type="button" data-theme-toggle aria-label="Switch color theme">${icon('moon')}</button>
        <a class="button account-button" href="/account">${ctx.user ? 'Account' : 'Sign in'}</a>
      </div>
    </div>
  </div>
  ${seo.isArticle ? '<div class="reading-progress" data-reading-progress aria-hidden="true"></div>' : ''}
</header>
<div class="shell">
  <main id="main" class="main" tabindex="-1">${content}</main>
  ${!privatePage && !path.startsWith('/account') && !content.includes('data-reader=') ? readerPanel() : ''}
  <footer class="footer"><span>OpenBlog</span><div><a href="/news">News</a><a href="/blogs">Blogs</a><a href="/topics">Topics</a><a href="/about">About</a><a href="/policy">Editorial policy</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/disclaimer">Disclaimer</a><a href="/contact">Contact</a><a href="/feed.xml">RSS</a><a href="https://naborajs.me/">Naboraj’s website</a></div></footer>
</div>
<dialog class="search-dialog" closedby="any" aria-labelledby="search-title">
<form action="/search" class="search-dialog-body"><label id="search-title" for="global-search">Search OpenBlog</label>
<div class="search-dialog-row">${icon('search')}<input id="global-search" type="search" name="q" placeholder="Search articles or topics…" maxlength="100" required>
<button class="button primary" type="submit">Search</button></div><div class="quick-results" aria-live="polite"></div></form>
<form method="dialog"><button class="search-dismiss" aria-label="Close search">Esc</button></form>
</dialog>
</body></html>`;
}

function coverVariantName(article) {
  if (!article.cover_url) return '';
  const raw = String(article.cover_url);
  let url;
  try { url = new URL(raw, 'https://blog.naborajs.me'); } catch { return ''; }
  const rootRelative = raw.startsWith('/') && !raw.startsWith('//');
  const firstParty = url.protocol === 'https:' && url.hostname === 'blog.naborajs.me';
  const localPreview = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (!rootRelative && !firstParty && !localPreview) return '';
  const match = /^\/media\/(?:covers\/)?((?:commons-)?[a-f0-9]{64}-cover\.(?:jpe?g|png|webp))$/i.exec(url.pathname) ||
    /^\/media\/((?:editorial-(?:desk|laptop|library|servers)|connected|laptop|library|rings|servers|openblog-earth-hero)\.webp)$/.exec(url.pathname);
  if (!match) return '';
  return encodeURIComponent(match[1]);
}

function coverVariantSources(article) {
  const name = coverVariantName(article);
  return name ? [360, 720, 1200].map((width) => `/cover-variant/${width}/${name} ${width}w`).join(', ') : '';
}

function coverPoster(article, width) {
  const name = coverVariantName(article);
  return name ? `/cover-variant/${width}/${name}` : article.cover_url;
}

function coverSizes(className) {
  if (className.includes('article-cover')) return '(max-width: 45rem) calc(100vw - 2rem), 45rem';
  if (className.includes('home-feature-cover') || className.includes('news-cover')) {
    return '(max-width: 45rem) calc(100vw - 2rem), (max-width: 68rem) 52vw, 42rem';
  }
  if (className.includes('editorial-banner-cover')) return '(max-width: 45rem) calc(100vw - 2rem), 50vw';
  if (className.includes('news-brief-cover')) return '(max-width: 45rem) 34vw, 10rem';
  if (className.includes('connection-cover') || className.includes('ranked-cover')) return '(max-width: 45rem) 5rem, 6rem';
  if (className.includes('blog-entry-cover')) return '(max-width: 45rem) 7rem, 12rem';
  return '(max-width: 31rem) calc(100vw - 2rem), (max-width: 56rem) 45vw, 22rem';
}

function coverPreload(article, className) {
  if (!article) return '';
  const sources = coverVariantSources(article);
  if (!sources) return '';
  return `<link rel="preload" as="image" href="${e(coverPoster(article, 720))}" imagesrcset="${e(sources)}" imagesizes="${e(coverSizes(className))}" fetchpriority="high">`;
}

function cover(article, className = '', eager = false) {
  const sources = coverVariantSources(article);
  const media = article.cover_url
    ? `<img src="${e(coverPoster(article, 720))}"${sources ? ` srcset="${e(sources)}" sizes="${e(coverSizes(className))}" data-cover-original="${e(article.cover_url)}"` : ''} alt="${e(article.cover_alt)}" ${eager ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"'} decoding="async" width="1200" height="675">`
    : '<div class="cover-placeholder"><span>Photo unavailable</span></div>';
  return `<div class="cover ${className}">${media}</div>`;
}
function imageCredit(credit) {
  if (!credit || credit.provider !== 'Wikimedia Commons' || typeof credit.creator !== 'string' ||
      typeof credit.license !== 'string' || typeof credit.source_url !== 'string' || typeof credit.license_url !== 'string') return '';
  let source;
  let license;
  try {
    source = new URL(credit.source_url);
    license = new URL(credit.license_url);
  } catch { return ''; }
  if (source.protocol !== 'https:' || source.hostname !== 'commons.wikimedia.org' ||
      license.protocol !== 'https:' || license.hostname !== 'creativecommons.org') return '';
  return `<p class="image-credit">Photo by <a href="${e(source.href)}" rel="noopener noreferrer">${e(credit.creator)}</a> · <a href="${e(license.href)}" rel="noopener noreferrer">${e(credit.license)}</a></p>`;
}
function hasVerifiedCover(article) {
  return Boolean(article?.cover_url && article.cover_credit?.media_type === 'photograph' && imageCredit(article.cover_credit));
}
function uniqueVerifiedCover(articles, otherArticles = []) {
  const counts = new Map();
  for (const article of [...articles, ...otherArticles]) {
    if (article.cover_url) counts.set(article.cover_url, (counts.get(article.cover_url) ?? 0) + 1);
  }
  return articles.find((article) => hasVerifiedCover(article) && counts.get(article.cover_url) === 1);
}
function distinctCoverStories(articles, limit, excluded = []) {
  const used = new Set(excluded.map((article) => article?.cover_url).filter(Boolean));
  const stories = [];
  for (const article of articles) {
    if (article.cover_url && used.has(article.cover_url)) continue;
    if (article.cover_url) used.add(article.cover_url);
    stories.push(article);
    if (stories.length >= limit) break;
  }
  return stories;
}
function editorialBanner(article, { kicker, action = 'Read story', headingTag = 'h2', eager = false } = {}) {
  if (!hasVerifiedCover(article)) return '';
  const safeHeadingTag = ['h2', 'h3'].includes(headingTag) ? headingTag : 'h2';
  const sectionClass = article.section === 'news' ? ' editorial-banner-news' : '';
  const titleId = `editorial-feature-${article.slug}`;
  return `<article class="editorial-banner${sectionClass} reveal"><a class="editorial-banner-link" href="${href(article.slug)}">
    ${cover(article, 'editorial-banner-cover', eager)}<div class="editorial-banner-copy"><p class="eyebrow">${e(kicker || 'Featured story')}</p>
      <div class="story-meta">${sectionLabel(article)}${article.topic ? `<span>${e(article.topic)}</span>` : ''}${time(article.published_at)}</div>
      <${safeHeadingTag} id="${e(titleId)}">${e(article.title)}</${safeHeadingTag}><p>${e(article.summary)}</p><span class="read-label">${e(action)} <span aria-hidden="true">↗</span></span>
    </div></a>${imageCredit(article.cover_credit)}</article>`;
}
function newsTopic(article) {
  const topic = String(article.topic ?? '').trim();
  if (topic && !/^(news|news analysis|general news)$/i.test(topic)) return topic;
  const text = `${article.title ?? ''} ${article.summary ?? ''}`.toLocaleLowerCase('en');
  if (/\b(cyber|security|malware|malvertising|cve[- ]|breach|vulnerabilit|firewall|pan-os|critical infrastructure|data leak|data exposure|attacks?)\b/.test(text)) return 'Technology & security';
  if (/\b(acquisition|acquisitions|merger|mergers|earnings|revenue|stock market|market shares?)\b/.test(text)) return 'Business';
  if (/\b(election|parliament|president|prime minister|diplomacy|ceasefire|sanctions|government)\b/.test(text)) return 'World';
  return 'Latest';
}
function newsTopicId(topic) {
  const slug = topic.toLowerCase().normalize('NFKC')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-').replace(/^-|-$/g, '');
  return 'news-topic-' + (slug || 'latest');
}
export function verifiedLocations(article) {
  const sources = new Set((Array.isArray(article?.sources) ? article.sources : [])
    .map((source) => source?.url)
    .filter((value) => {
      if (typeof value !== 'string') return false;
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password;
      } catch { return false; }
    }));
  return (Array.isArray(article?.locations) ? article.locations : []).filter((location) =>
    location?.verified === true && typeof location.name === 'string' && location.name.trim() &&
    location.name.trim().length <= 120 && typeof location.source_url === 'string' &&
    (location.region === undefined || (typeof location.region === 'string' && location.region.length <= 100)) &&
    (location.country === undefined || (typeof location.country === 'string' && location.country.length <= 80)) &&
    (location.context === undefined || (typeof location.context === 'string' && location.context.length <= 320)) &&
    sources.has(location.source_url) && Number.isFinite(location.latitude) &&
    Number.isFinite(location.longitude) && location.latitude >= -90 && location.latitude <= 90 &&
    location.longitude >= -180 && location.longitude <= 180)
    .map((location) => ({ ...location, name: location.name.trim() }));
}
function placeUrl(name) {
  return '/news?place=' + encodeURIComponent(name);
}
function placeDisplayName(location) {
  const parts = [location?.name, location?.region, location?.country]
    .filter((part) => typeof part === 'string' && part.trim())
    .map((part) => part.trim());
  return [...new Set(parts)].join(', ');
}
function placeQuery(location) {
  const name = placeDisplayName(location);
  return name.length <= 120 ? name : location.name;
}
function newsMeta(article) {
  return `<div class="entry-meta"><span class="section-label news">News</span><span>${e(newsTopic(article))}</span>${time(article.published_at)}</div>`;
}
function newsPlaceLink(article) {
  const location = verifiedLocations(article)[0];
  return location ? `<p class="story-place-label"><a href="${e(placeUrl(placeQuery(location)))}">More from ${e(placeDisplayName(location))}</a></p>` : '';
}
function newsBrief(article) {
  return `<article class="news-brief reveal"><a class="news-brief-link" href="${href(article.slug)}">
    ${cover(article, 'news-brief-cover')}
    <div class="news-brief-copy">${newsMeta(article)}<h3>${e(article.title)}</h3><p>${e(article.summary)}</p></div>
  </a>${newsPlaceLink(article)}${imageCredit(article.cover_credit)}</article>`;
}
function newsCard(article) {
  return `<article class="news-card reveal"><a class="news-card-link" href="${href(article.slug)}">
    ${cover(article, 'news-card-cover')}
    <div class="news-card-copy">${newsMeta(article)}<h3>${e(article.title)}</h3><p>${e(article.summary)}</p><span class="read-label">Read story</span></div>
  </a>${newsPlaceLink(article)}${imageCredit(article.cover_credit)}</article>`;
}
const sectionLabel = (article) => `<span class="section-label ${e(article.section)}">${e(sections[article.section]?.title)}</span>`;
const sectionVisuals = {
  news: {
    asset: 'news', alt: 'A camera and printed world photo contact sheets on a newsroom desk, with a map in the background.',
    pathAsset: 'path-news-v2', pathAlt: 'Illustrative newsroom desk with an open notebook, camera, and world map; not a specific news event.',
    bannerAlt: 'Illustrative AI-generated newsroom artwork: a camera and world map beside a city skyline at dusk.',
    bannerAsset: 'section-hero-news',
    detailAsset: 'section-detail-news', detailAlt: 'Illustrative camera and field notebook overlooking a city at dusk; not a specific news event.',
    caption: 'Reporting · Sources · Context', pathCaption: 'Reports · Sources', eyebrow: 'OpenBlog newsroom',
  },
  blogs: {
    asset: 'blogs', alt: 'An open notebook and papers beside a laptop on a sunlit writing desk.',
    bannerAlt: 'Illustrative AI-generated reading-room artwork: an open notebook, books, and a laptop in morning light.',
    bannerAsset: 'section-hero-blogs',
    detailAsset: 'section-detail-blogs', detailAlt: 'Illustrative hands writing in an open notebook beside a laptop in a reading room.',
    caption: 'Guides · Lessons · Ideas', pathCaption: 'Guides · Ideas', eyebrow: 'Guides, lessons, and ideas',
  },
  teaching: {
    asset: 'teaching', alt: 'Hands assembling a small electronics project at a workbench with tools and a notebook.',
    pathAsset: 'path-teaching-v2', pathAlt: 'Illustrative practical learning workspace with an electronics breadboard, reference book, and notes.',
    bannerAlt: 'Illustrative AI-generated learning artwork: hands assembling a small mechanical model at a workbench.',
    bannerAsset: 'section-hero-teaching',
    detailAsset: 'section-detail-teaching', detailAlt: 'Illustrative hands testing a small circuit on a breadboard at a workbench.',
    caption: 'Practical guides · Step by step', pathCaption: 'Practical guides', eyebrow: 'Learn by doing',
  },
  'find-out': {
    asset: 'find-out', alt: 'A field notebook and magnifying glass arranged over a paper map on a research table.',
    pathAsset: 'path-find-out-v2', pathAlt: 'Illustrative field notebook and hand lens overlooking a coastal landscape.',
    bannerAlt: 'Illustrative AI-generated research artwork: a magnifying lens over a coastal tide pool beside a field notebook.',
    bannerAsset: 'section-hero-find-out',
    detailAsset: 'section-detail-find-out', detailAlt: 'Illustrative researcher examining a colorful leaf with a hand lens outdoors.',
    caption: 'Questions · Research · Discovery', pathCaption: 'Questions · Discovery', eyebrow: 'Follow a question',
  },
  agents: {
    asset: 'agents', alt: 'Blue fiber-optic cables connecting network equipment in a server room.',
    pathAsset: 'path-agents-v2', pathAlt: 'Illustrative laptop and notebook connected through a simple blue and red data hub; no live system shown.',
    bannerAlt: 'Illustrative AI-generated API artwork: organized fiber connections beside a laptop in a server room.',
    bannerAsset: 'section-hero-agents',
    detailAsset: 'section-detail-agents', detailAlt: 'Illustrative developer viewing abstract connected nodes on a laptop; not a live system.',
    caption: 'Public API · Controlled access', pathCaption: 'AI agent API · Access', eyebrow: 'OpenBlog for AI agents',
  },
};
// Generic editorial placeholders have no relationship to the current report.
function issueCover(story) {
  return hasVerifiedCover(story) && !String(story.cover_url).startsWith('/media/editorial-');
}

function editionLead(story, section) {
  const news = section === 'news';
  const variants = coverVariantSources(story);
  return `<section class="section-banner section-banner-${section}" data-section-visual="${section}" aria-labelledby="edition-heading"><article class="issue-lead">
    <img class="issue-photo" src="${e(coverPoster(story, 1200))}" ${variants ? `srcset="${e(variants)}" sizes="(max-width: 86rem) 100vw, 80rem" data-cover-original="${e(story.cover_url)}"` : ''} width="1200" height="675" alt="${e(story.cover_alt)}" fetchpriority="high" loading="eager">
    <div class="issue-heading"><h1 id="edition-heading">${news ? 'News' : 'Blogs'}</h1>${time(story.published_at, news ? 'Latest report' : 'Latest post')}</div>
    <div class="issue-intro">
      <p><span>${e(news ? newsTopic(story) : story.topic || 'Blog')}</span></p>
      <a class="editorial-banner-headline" href="${href(story.slug)}"><h2>${e(story.title)}</h2></a>
      <p>${e(story.summary)}</p>
      ${news ? newsPlaceLink(story) : ''}
    </div>
    ${imageCredit(story.cover_credit)}
  </article></section>`;
}

function sectionBanner(key, title, subtitle, meta = '') {
  const visual = sectionVisuals[key];
  if (!visual) return '';
  const titleId = `section-banner-${key}-title`;
  return `<section class="section-banner section-banner-${e(key)}" data-section-visual="${e(key)}" aria-labelledby="${e(titleId)}">
    <img class="section-banner-photo" src="/images/sections/${e(visual.bannerAsset)}-640.webp" srcset="/images/sections/${e(visual.bannerAsset)}-640.webp 640w, /images/sections/${e(visual.bannerAsset)}-1200.webp 1200w" sizes="(max-width: 45rem) 100vw, 68rem" alt="${e(visual.bannerAlt)}" width="1200" height="675" loading="eager" fetchpriority="high" decoding="async">
    <div class="section-banner-shade" aria-hidden="true"></div>
    <div class="section-banner-copy"><p class="eyebrow">${e(visual.caption)}</p><h1 id="${e(titleId)}">${e(title)}</h1><p class="section-banner-description">${e(subtitle)}</p>
      ${meta ? `<p class="section-banner-meta">${typeof meta === 'object' ? `Latest report · ${time(meta.published)}` : e(meta)}</p>` : ''}</div>
    <small class="artwork-note">Illustrative category artwork · AI-generated</small>
  </section>`;
}
function sectionVisual(key, className, eager = false) {
  const visual = sectionVisuals[key];
  if (!visual) return '';
  const isPath = className === 'path-card-art';
  const asset = isPath ? (visual.pathAsset || visual.asset) : visual.asset;
  const alt = isPath ? (visual.pathAlt || visual.alt) : visual.alt;
  const sizes = isPath
    ? '(max-width: 31rem) 100vw, (max-width: 56rem) 50vw, 25vw'
    : '(max-width: 45rem) 100vw, (max-width: 68rem) 50vw, 36vw';
  const caption = isPath ? visual.pathCaption : visual.caption;
  const priority = eager ? 'loading="eager" fetchpriority="high"' : 'loading="lazy"';
  return `<figure class="section-visual ${e(className)}" data-section-visual="${e(key)}">
    <img src="/images/sections/${e(asset)}-640.webp" srcset="/images/sections/${e(asset)}-640.webp 640w, /images/sections/${e(asset)}-1200.webp 1200w" sizes="${e(sizes)}" alt="${e(alt)}" width="1200" height="675" ${priority} decoding="async">
    <figcaption>${e(caption)}</figcaption>
  </figure>`;
}

function card(article) {
  return `<article class="story-card reveal"><a href="${href(article.slug)}" class="story-card-link">${cover(article)}
  <div class="story-card-content"><div class="story-meta">${sectionLabel(article)}${article.topic ? `<span>${e(article.topic)}</span>` : ''}</div>
  <h3>${e(article.title)}</h3><p>${e(article.summary)}</p></div></a>${imageCredit(article.cover_credit)}</article>`;
}

function pager(base, params, pagination) {
  if (!pagination || (pagination.page <= 1 && !pagination.more)) return '';
  const link = (page, title) => {
    const query = new URLSearchParams(params);
    if (page > 1) query.set('page', page);
    const loadMore = ['/blogs', '/news'].includes(base) && page > pagination.page;
    return `<a class="button"${loadMore ? ' data-load-next' : ''} href="${base}${query.size ? '?' + e(query) : ''}">${loadMore ? 'Load more stories' : title}</a>`;
  };
  return `<nav class="pagination" aria-label="Article pages">${pagination.page > 1 ? link(pagination.page - 1, 'Previous page') : ''}
    ${pagination.more ? link(pagination.page + 1, 'Next page') : ''}${['/news', '/blogs'].includes(base) ? '<span class="feed-status" role="status"></span>' : ''}</nav>`;
}

function time(value, prefix = '') {
  const parsed = value ? new Date(value) : null;
  if (!parsed || !Number.isFinite(parsed.getTime())) return '';
  return `<time datetime="${parsed.toISOString()}" data-local-time>${prefix ? e(prefix) + ' ' : ''}<span data-local-time-label>${e(articleDateTime(parsed))} UTC</span></time>`;
}
const emptyArticles = '<div class="empty"><h2>Articles are on the way</h2><p>Published stories will appear here.</p></div>';

function homeFeatureCard(article, label, className, action) {
  return `<article class="home-feature-card ${className}"><a href="${href(article.slug)}" class="home-feature-link">
    ${cover(article, 'home-feature-cover', true)}<div class="home-feature-copy"><p class="eyebrow">${e(label)}</p>
      <div class="story-meta">${sectionLabel(article)}${article.topic ? `<span>${e(article.topic)}</span>` : ''}${time(article.published_at, 'Published')}</div>
      <h2>${e(article.title)}</h2><p>${e(article.summary)}</p><span class="read-label">${e(action)}</span>
    </div></a>${imageCredit(article.cover_credit)}</article>`;
}

function localClock() {
  const now = new Date();
  const clockTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(now);
  const clockDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(now);
  const tickMarks = Array.from({ length: 60 }, (_, minute) => {
    const angle = minute * 6;
    const inner = minute % 5 === 0 ? 70 : 75;
    return `<line class="clock-tick${minute % 5 === 0 ? ' clock-tick-major' : ''}" x1="100" y1="${inner}" x2="100" y2="79" transform="rotate(${angle} 100 100)" />`;
  }).join('');
  const numerals = Array.from({ length: 12 }, (_, index) => {
    const hour = index || 12;
    const angle = (index * 30 - 90) * Math.PI / 180;
    const x = (100 + Math.cos(angle) * 57).toFixed(2);
    const y = (100 + Math.sin(angle) * 57).toFixed(2);
    return `<text class="clock-numeral" x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central">${hour}</text>`;
  }).join('');
  const minutes = now.getMinutes();
  const hours = now.getHours() % 12;
  const hourAngle = (hours + minutes / 60) * 30;
  const minuteAngle = minutes * 6;
  return `<div class="home-clock" role="group" aria-label="Current local time">
    <span class="clock-lens" aria-hidden="true"><svg class="clock-dial" viewBox="0 0 200 200" focusable="false">
      <defs>
        <radialGradient id="clock-dial-shade" cx="35%" cy="24%" r="78%"><stop offset="0" stop-color="#282a2d"/><stop offset=".68" stop-color="#111214"/><stop offset="1" stop-color="#050506"/></radialGradient>
        <linearGradient id="clock-glass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".42" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".08"/></linearGradient>
        <filter id="clock-hand-shadow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.8"/></filter>
      </defs>
      <circle class="clock-dial-shadow" cx="100" cy="101" r="94" />
      <circle class="clock-dial-face" cx="100" cy="100" r="92" />
      <circle class="clock-dial-inner-ring" cx="100" cy="100" r="83" />
      <g class="clock-marks">${tickMarks}</g>
      <g class="clock-numerals">${numerals}</g>
      <path class="clock-glint" d="M31 58A80 80 0 0 1 112 20" />
      <g class="clock-hand-shadow" data-clock-shadow transform="rotate(${minuteAngle} 100 100)"><path d="M103 104V29" /></g>
      <g class="clock-hand-hour" data-clock-hour transform="rotate(${hourAngle} 100 100)"><path d="M100 101V48" /></g>
      <g class="clock-hand-minute" data-clock-minute transform="rotate(${minuteAngle} 100 100)"><path d="M100 103V28" /></g>
      <circle class="clock-pin-outer" cx="100" cy="100" r="5.4"/><circle class="clock-pin-inner" cx="100" cy="100" r="2.1"/>
      <circle class="clock-glass-ring" cx="100" cy="100" r="92" fill="url(#clock-glass)" />
    </svg></span>
    <span class="home-clock-reading"><span>Your local time</span><time data-live-clock datetime="${e(now.toISOString())}">${e(clockTime)}</time><span data-live-date>${e(clockDate)}</span></span>
  </div>`;
}

function homeConnections(article, related, visibleSlugs = []) {
  if (!article) return '';
  const used = new Set([article.slug, ...visibleSlugs]);
  const items = [];
  for (const item of related) {
    if (!item?.slug || item.section !== 'news' || used.has(item.slug)) continue;
    used.add(item.slug);
    items.push(item);
    if (items.length === 3) break;
  }
  return `<section class="home-connected reveal" id="news-connections" aria-labelledby="home-connected-title">
    <div class="section-head"><div><p class="eyebrow">Connective news</p><h2 id="home-connected-title">Follow the thread</h2></div>
      <a href="${href(article.slug)}">Start with today’s lead <span aria-hidden="true">↗</span></a></div>
    <p class="knowledge-map-intro">Follow related news coverage through shared topics and references.</p>
    <div class="knowledge-map-flow"><div class="knowledge-map-current"><span>Start here</span><strong><a href="${href(article.slug)}">${e(article.title)}</a></strong></div>
      ${items.length ? `<ul>${items.map((item) => `<li><article class="connection-card"><a href="${href(item.slug)}">${item.cover_url ? cover(item, 'connection-cover') : ''}
        <span class="connection-card-copy"><strong>${e(item.title)}</strong><span>${e(item.connection_reason || (item.topic === article.topic ? 'Same topic' : 'Related reading'))}</span></span></a>${imageCredit(item.cover_credit)}</article></li>`).join('')}</ul>` :
        '<div class="home-connection-empty"><strong>No related news reports yet.</strong><p>Related coverage will appear here as reporting develops.</p><a href="/news">Browse News</a></div>'}
    </div>
  </section>`;
}

function homeCoverageMap(articles) {
  const places = new Map();
  for (const article of articles.filter((item) => item.section === 'news')) {
    for (const location of verifiedLocations(article)) {
      const key = `${location.name.toLocaleLowerCase('en')}|${location.latitude}|${location.longitude}`;
      let place = places.get(key);
      if (!place) {
        if (places.size >= 12) continue;
        place = { ...location, slug: article.slug, title: article.title, reports: [] };
        places.set(key, place);
      }
      if (place.reports.length < 3 && !place.reports.some((report) => report.slug === article.slug)) {
        place.reports.push({ slug: article.slug, title: article.title });
      }
    }
  }
  const locations = [...places.values()];
  const markers = locations.map((location) => {
    const x = ((location.longitude + 180) / 360) * 800;
    const y = ((90 - location.latitude) / 180) * 360;
    return `<a class="home-map-pin" href="${href(location.slug)}" aria-label="${e(placeDisplayName(location))}: ${e(location.title)}"><circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="15" class="map-pin-hit"/><circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="7" class="map-pin-dot"/></a>`;
  }).join('');
  return `<section class="home-coverage reveal" id="coverage-map" aria-labelledby="home-coverage-title">
    <div class="section-head"><div><p class="eyebrow">Context by place</p><h2 id="home-coverage-title">Where stories happen</h2></div><a href="/news">Browse newsroom coverage <span aria-hidden="true">↗</span></a></div>
    <div class="home-map-panel"><div class="home-map-plot">
      <svg class="home-map-art" viewBox="0 0 800 360" preserveAspectRatio="none" ${markers ? 'aria-label="Mapped news stories"' : 'aria-hidden="true" focusable="false"'}>
        <image href="/media/world-land.svg" width="800" height="360" />
        ${markers}</svg></div>
      <div class="home-map-copy">${locations.length ? `<p class="eyebrow">${locations.length} verified ${locations.length === 1 ? 'location' : 'locations'}</p><p>Showing up to 12 verified places from recent newsroom coverage. Select a pin or open its report.</p><ul>${locations.map((location) =>
        `<li><a href="${e(placeUrl(placeQuery(location)))}"><strong>${e(placeDisplayName(location))}</strong><span>Browse news from this place ↗</span></a>
          ${location.context?.trim() && location.country?.trim()
            ? `<p class="map-place-context">${e(location.context)}</p>`
            : '<p class="map-place-context">Location context is incomplete. Check the linked source for details.</p>'}
          ${location.reports.map((report) => `<a class="map-report-link" href="${href(report.slug)}">${e(report.title)}</a>`).join('')}
          <a class="map-source-link" href="${e(location.source_url)}" target="_blank" rel="noopener noreferrer">Location source ↗</a></li>`).join('')}</ul>` :
        '<p class="eyebrow">Location view</p><h3>No verified places in this feed yet</h3><p>Map pins appear when a published report includes coordinates checked against its cited sources.</p>'}</div>
    </div><p class="map-credit">Base map: <a href="https://www.naturalearthdata.com/downloads/110m-physical-vectors/110m-land/">Natural Earth</a></p>
  </section>`;
}

function homeMediaSpotlight(articles) {
  const article = articles.find((item) => typeof item.video_url === 'string' && item.video_url);
  if (!article) return '';
  return `<section class="home-media reveal" id="watch-stories" aria-labelledby="home-media-title"><div class="section-head"><h2 id="home-media-title">Watch</h2><a href="${href(article.slug)}">Read the article <span aria-hidden="true">↗</span></a></div>
    <div class="home-media-card"><video controls playsinline preload="none" src="${e(article.video_url)}" ${article.video_captions?.startsWith('https://') ? 'crossorigin="anonymous"' : ''} ${article.cover_url ? `poster="${e(coverPoster(article, 720))}"` : ''}>
      ${article.video_captions ? `<track kind="captions" src="${e(article.video_captions)}" srclang="en" label="English">` : ''}</video>
      <div class="home-media-copy"><div><p class="eyebrow">${e(sections[article.section]?.title)}</p><strong>${e(article.title)}</strong></div></div></div>${imageCredit(article.cover_credit)}
  </section>`;
}

function exploreShelf(articles, section, description) {
  const sectionStories = articles.filter((article) => article.section === section);
  const featured = uniqueVerifiedCover(sectionStories);
  const stories = featured
    ? distinctCoverStories(sectionStories.filter((article) => article.slug !== featured.slug), 3, [featured])
    : sectionStories.slice(0, 3);
  if (!sectionStories.length) return '';
  return `<section class="explore-shelf home-blog-library reveal" id="explore-${section}" aria-labelledby="explore-${section}-title">
    <div class="section-head"><div><h2 id="explore-${section}-title">${e(sections[section].title)}</h2><p>${e(description)}</p></div><a href="/${section}">View all <span aria-hidden="true">↗</span></a></div>

  ${featured ? editorialBanner(featured, { kicker: `Featured in ${sections[section].title}`, action: 'Read this guide' }) : ''}
    <div class="story-grid">${stories.map(card).join('')}</div>
  </section>`;
}

function newsGlobe(news) {
  return `<section class="news-globe reveal" id="world-news" data-news-globe aria-labelledby="news-globe-title">
    <div class="section-head"><h2 id="news-globe-title">News around the world</h2><a href="/news">All news ↗</a></div>
    <div class="news-globe-layout"><div class="news-orbit" data-news-orbit hidden aria-hidden="true"></div>
      <div class="news-globe-headlines"><h3>Latest on OpenBlog</h3><div class="news-globe-actions"><button type="button" class="button" data-news-pause hidden>Pause rotation</button><button type="button" class="button" data-tunnel-replay hidden>Replay news tunnel</button><button type="button" class="button" data-tunnel-archive hidden>Fly through the archive</button></div>
      <ul data-news-headlines>${news.map((article) => `<li><a href="${href(article.slug)}" data-slug="${e(article.slug)}" data-cover="${e(article.cover_url || '')}" data-alt="${e(article.cover_alt || '')}" data-summary="${e(article.summary || '')}" data-topic="${e(article.topic || 'News')}" data-credit="${e(JSON.stringify(article.cover_credit || null))}" data-locations="${e(JSON.stringify(verifiedLocations(article)))}" data-published="${e(article.published_at || '')}">${e(article.title)}</a></li>`).join('')}</ul>
      <p data-news-empty ${news.length ? 'hidden' : ''}>New headlines will appear here as they’re published.</p></div>
    </div>
    <dialog class="news-spotlight" aria-labelledby="news-spotlight-title"><div class="news-spotlight-content">
      <form method="dialog"><button class="button" aria-label="Close headline">Close</button></form>
      <figure class="news-spotlight-photo" hidden><img alt=""><figcaption></figcaption></figure>
      <p class="eyebrow" data-news-topic></p><h3 id="news-spotlight-title"></h3><p class="news-spotlight-meta" data-news-published></p><p data-news-summary></p><p class="news-spotlight-place" data-news-place hidden></p>
      <div class="news-globe-actions"><a class="button primary" href="/news">Open News ↗</a><a class="button" data-news-story>Read full story</a></div>
    </div></dialog>
  </section>`;
}

function rankedShelf(id, title, articles, count, unit) {
  if (!articles.length) return '';
  return `<section class="ranked-shelf reveal" id="${id}-section" aria-labelledby="${id}"><div class="section-head"><h2 id="${id}">${title}</h2></div>
    <ol>${articles.map((article) => `<li><a href="${href(article.slug)}">${cover(article, 'ranked-cover')}<span><strong>${e(article.title)}</strong>
    ${count ? `<small>${Number(article[count]).toLocaleString('en')} ${unit}</small>` : ''}</span></a>${imageCredit(article.cover_credit)}</li>`).join('')}</ol></section>`;
}

function liveNewsNotice(latest) {
  return `<aside class="live-news-notice" data-live-news="${e(latest?.slug || '')}" hidden>
    <p role="status"><strong>New report</strong> <span data-live-headline></span></p>
    <a data-live-story>Read report</a><a href="/news">See latest news</a>
  </aside>`;
}

function readerPanel(story, inArticle = false) {
  const label = inArticle ? 'Ask about this article' : story ? 'Ask about the lead story' : 'Ask about published coverage';
  return `<section class="ask-reader" data-nosnippet data-reader="${e(story?.slug || '')}" hidden aria-label="Ask OpenBlog">
    <div class="ask-log" role="log" aria-label="Conversation" tabindex="0"></div>
    <form>
      <label for="ask-question"><svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M4 4h16v13H9l-5 4z"/><path d="M8 9h8M8 12h5"/></svg>Ask OpenBlog</label>
      <textarea id="ask-question" name="question" rows="1" maxlength="500" required aria-label="${label}" placeholder="${label}…"></textarea>
      <div class="ask-actions"><select aria-label="Answer mode" name="mode"><option value="ask">Ask</option><option value="map">Story map</option></select>
      <button type="submit" aria-label="Send question">↑</button></div>
      <small>Based on published reporting. Check sources and omit private details.</small>
    </form>
    <button type="button" data-dismiss>Clear conversation</button>
  </section>`;
}

export function home(blogs, news, related = [], trending = []) {
  const paths = Object.entries(sections).map(([key, section]) => `<a class="path-card reveal ${key === 'news' ? 'path-news' : ''}" href="/${key}">
    ${sectionVisual(key, 'path-card-art')}<span class="path-symbol" aria-hidden="true">${e(section.symbol)}</span><span class="path-card-copy"><strong>${e(section.title)}</strong><span>${e(section.description)}</span></span>
    <span class="path-arrow" aria-hidden="true">↗</span></a>`).join('');
  const agentPath = `<a class="path-card path-agent reveal" href="/api">${sectionVisual('agents', 'path-card-art')}<span class="path-symbol" aria-hidden="true">↔</span>
    <span class="path-card-copy"><strong>Connective AI agent</strong><span>Read public articles, follow connections, or contribute a draft through the API.</span></span>
    <span class="path-arrow" aria-hidden="true">↗</span></a>`;
  const leadNews = news[0];
  const latestNews = news.slice(1, 4);
  const moreNews = news.slice(4, 10).filter((article) => !related.some((item) => item.slug === article.slug));
  const mediaArticles = [...news, ...blogs];
  const teaching = exploreShelf(blogs, 'teaching', 'Practical guides you can put to work.');
  const findOut = exploreShelf(blogs, 'find-out', 'Start with a question and see where it leads.');
  const about = `<section class="home-hero" aria-labelledby="home-title">
      <div class="home-hero-art" aria-hidden="true"><img src="/media/openblog-earth-hero.webp" width="1600" height="800" alt="" loading="lazy" decoding="async"><canvas class="lens-backdrop" data-lens-backdrop width="480" height="480" hidden></canvas></div>
      <div class="home-hero-copy"><h2 id="home-title">About OpenBlog</h2>
        <p>Read news and practical guides, or connect your agent to our public API.</p>
        <div class="home-hero-actions"><a class="button home-news-button" href="/news">Read latest news</a><a class="button home-blog-button" href="/blogs">Explore blogs</a></div>
        <div class="home-hero-tools">${localClock()}<a class="home-agent-link" href="/api"><span class="home-agent-icon" aria-hidden="true">↔</span><span><strong>Latest stories for your agent</strong><small>Public API · readable without a key</small></span><span class="home-agent-arrow" aria-hidden="true">↗</span></a></div>
        ${leadNews ? `<p class="home-freshness"><span class="home-freshness-mark" aria-hidden="true"></span>${time(leadNews.published_at, 'Latest story published')}</p>` : '<p class="home-freshness">The latest news will appear here when a story is published.</p>'}
      </div>
      <p class="home-art-note">Conceptual artwork · not a live satellite image</p>
    </section>`;
  return `<div class="explore-page newsroom-edition">
    <dialog class="news-tunnel" data-news-tunnel autofocus aria-label="News tunnel. Tap or press Escape to continue."><canvas aria-hidden="true"></canvas><div data-tunnel-clock class="tunnel-clock"></div><button type="button" class="sr-only tunnel-skip" tabindex="-1" data-tunnel-skip aria-label="Skip intro">Skip</button></dialog>
    <template data-tunnel-covers>${[...news, ...blogs].filter(hasVerifiedTunnelPhoto).map((article) =>
      `<span data-slug="${e(article.slug)}" data-cover="${e(article.cover_url)}" data-section="${e(article.section)}">${e(article.title)}</span>`).join('')}</template>
    <div class="explore-reader">
    <aside class="explore-side"><details data-explore-sections><summary>Sections</summary><nav aria-label="Jump to Explore sections">
      <a href="#newsroom">Latest news</a>${trending.length ? '<a href="#trending-news-section">Trending</a>' : ''}
      ${teaching ? '<a href="#explore-teaching">Teaching</a>' : ''}${leadNews ? '<a href="#news-connections">Connected news</a>' : ''}
      ${mediaArticles.some((story) => story.video_url) ? '<a href="#watch-stories">Watch</a>' : ''}
      <a href="#world-news">World news</a>${findOut ? '<a href="#explore-find-out">Find out</a>' : ''}
      <a href="#coverage-map">Story map</a><a href="#discovery-paths">All paths</a></nav></details></aside>
    <div class="explore-content">
    <section class="home-newsroom" id="newsroom" aria-labelledby="home-newsroom-title">
      <div class="section-head home-section-heading"><h1 id="home-newsroom-title">Latest news</h1><a href="/news">All news <span aria-hidden="true">↗</span></a></div>
      ${liveNewsNotice(leadNews)}${readerPanel(leadNews)}
      <div class="home-news-layout">
        ${leadNews ? homeFeatureCard(leadNews, 'Latest report', 'home-feature-news', 'Read the report') : '<article class="home-feature-empty"><h3>News stories are on the way</h3><p>Published reports will appear here with their sources and image credits.</p><a href="/news">Visit News</a></article>'}
        <aside class="home-latest-rail" aria-labelledby="home-latest-title"><div class="home-rail-heading"><div><h3 id="home-latest-title">More headlines</h3>${leadNews ? time(leadNews.published_at, 'Updated') : ''}</div>
          ${leadNews ? `<div class="home-audio-tools"><button class="home-audio-control" type="button" data-read-headlines aria-pressed="false" aria-describedby="home-audio-note"><span aria-hidden="true">▶</span> Listen to headlines</button><button class="home-audio-stop" type="button" data-stop-headlines hidden>Stop</button><small id="home-audio-note">Uses your device’s speech voice</small><span class="home-audio-status" data-audio-status role="status" aria-live="polite"></span></div>` : ''}</div>
          ${latestNews.length ? latestNews.map(newsBrief).join('') : '<p class="home-rail-empty">New reports will appear here as they are published.</p>'}</aside>
      </div>
    </section>
    ${rankedShelf('trending-news', 'Trending news', trending)}
    ${teaching}
    ${homeConnections(leadNews, related, news.slice(1, 4).map((article) => article.slug))}
    ${homeMediaSpotlight(mediaArticles)}
    ${newsGlobe(news.slice(0, 30))}
    ${findOut}
    ${moreNews.length ? `<section class="home-blog-library home-more-news reveal" aria-labelledby="more-news-title"><div class="section-head"><h2 id="more-news-title">More news</h2><a href="/news">Browse news <span aria-hidden="true">↗</span></a></div><div class="story-grid">${moreNews.map(newsCard).join('')}</div></section>` : ''}
    ${homeCoverageMap(news)}
    <section class="explore-paths reveal" id="discovery-paths" aria-labelledby="path-title">
      <div class="section-head"><div><p class="eyebrow">Explore by purpose</p><h2 id="path-title">Choose your next step</h2></div><a href="/api">For AI agents <span aria-hidden="true">↗</span></a></div>
      <nav class="path-grid" aria-label="Explore article sections and agent access">${paths}${agentPath}</nav>
    </section>
    ${teaching || findOut ? '' : '<div class="empty"><h2>Blog articles are on the way</h2><p>Published guides and explainers will appear here.</p><a href="/blogs">Browse blogs</a></div>'}
    ${about}
    </div></div>
  </div>`;
}
export function blogIndex(articles, pagination, { popular = [], liked = [] } = {}) {
  const lead = pagination?.page === 1 && issueCover(articles[0]) ? articles[0] : null;
  const featured = lead || (pagination?.page === 1 ? uniqueVerifiedCover(articles, [...popular, ...liked]) : null);
  const recentArticles = featured ? articles.filter((article) => article.slug !== featured.slug) : articles;
  const popularArticles = featured ? popular.filter((article) => article.slug !== featured.slug && article.cover_url !== featured.cover_url) : popular;
  const likedArticles = featured ? liked.filter((article) => article.slug !== featured.slug && article.cover_url !== featured.cover_url) : liked;
  return `<header class="blog-intro entrance">${lead ? editionLead(lead, 'blogs') : sectionBanner('blogs', 'Blogs', 'Practical guides, explainers and essays from OpenBlog.')}
      <details class="browse-dropdown"><summary>Browse by section<span class="dropdown-chevron" aria-hidden="true"></span></summary><nav class="browse-dropdown-panel" aria-label="Blog sections">
        <a href="/teaching"><strong>Teaching</strong><span>Practical guides and explainers you can use.</span></a>
        <a href="/find-out"><strong>Find out</strong><span>Follow a question and see where it leads.</span></a>
        <a href="/news"><strong>News</strong><span>Read reporting with sources and context.</span></a>
      </nav></details></header>
  ${readerPanel(featured || articles[0])}
  ${featured && !lead ? editorialBanner(featured, { kicker: 'Featured reading', action: 'Read this article', eager: true }) : ''}
    ${articles.length && (popular.length || liked.length) ? `<nav class="blog-index-nav" aria-label="Browse blog collections">
      <a href="#recent-blogs">Recent</a>${popular.length ? '<a href="#popular-blogs">Popular</a>' : ''}${liked.length ? '<a href="#most-liked-blogs">Most liked</a>' : ''}
    </nav>` : ''}
    ${rankedShelf('popular-blogs', 'Popular blogs', popularArticles, 'views', 'views')}
    ${rankedShelf('most-liked-blogs', 'Most liked blogs', likedArticles, 'likes', 'likes')}
    ${recentArticles.length ? `<h2 class="blog-recent-title" id="recent-blogs">Recent blogs</h2><section class="blog-archive" data-edition-feed aria-labelledby="recent-blogs">
      ${recentArticles.map((article) => `<article class="blog-entry reveal"><a href="${href(article.slug)}" class="blog-entry-link">
        <div class="blog-entry-text"><div class="entry-meta">${time(article.published_at, 'Published')}${article.topic ? `<span>${e(article.topic)}</span>` : ''}</div>
          <h2>${e(article.title)}</h2><p>${e(article.summary)}</p><span class="read-label">Read article</span></div>
        ${cover(article, 'blog-entry-cover')}
      </a>${imageCredit(article.cover_credit)}</article>`).join('')}
    </section>` : articles.length ? '' : emptyArticles}${pager('/blogs', {}, pagination)}`;
}

export function newsIndex(articles, pagination, { place = '' } = {}) {
  const seen = new Set();
  const unique = articles.filter((article) => {
    const key = `${article.title ?? ''}\n${article.summary ?? ''}`.toLocaleLowerCase('en')
      .normalize('NFKC').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const pageParams = place ? { place } : {};
  const filterNotice = place ? `<aside class="news-place-filter"><span>Showing news linked to <strong>${e(place)}</strong>.</span><a href="/news">Clear place filter</a></aside>` : '';
  const [lead, ...rest] = unique;
  if (pagination?.page > 1) return `<header class="news-intro"><div><h1>${place ? `News from ${e(place)}` : 'News'}</h1><p>Page ${pagination.page}</p></div></header>
    ${filterNotice}<section class="news-card-grid" data-edition-feed aria-label="More news">${unique.length ? unique.map(newsCard).join('') : emptyArticles}</section>${pager('/news', pageParams, pagination)}`;
  const headlines = rest.slice(0, 2);
  const allGroups = new Map();
  for (const article of rest.slice(headlines.length)) {
    const topic = newsTopic(article);
    if (!allGroups.has(topic)) allGroups.set(topic, []);
    allGroups.get(topic).push(article);
  }
  const groups = allGroups;
  const topics = [...groups.keys()];
  const baseIds = topics.map(newsTopicId);
  const topicIds = new Map(topics.map((topic, index) => {
    const base = baseIds[index];
    const collision = baseIds.filter((id) => id === base).length > 1;
    return [topic, collision ? `${base}--${Buffer.from(topic).toString('base64url')}` : base];
  }));
  const topicNav = topics.length ? `<nav class="news-topic-nav" aria-label="News topics"><a href="#latest-stories">Latest</a>
    ${topics.map((topic) => `<a href="#${e(topicIds.get(topic))}">${e(topic)}</a>`).join('')}</nav>`
    : '<nav class="news-topic-nav" aria-label="News topics"><a href="#latest-stories">Latest</a></nav>';
  const shelves = topics.map((topic) => {
    const stories = groups.get(topic);
    const storySlugs = new Set(stories.map((article) => article.slug));
    const otherStories = unique.filter((article) => !storySlugs.has(article.slug));
    const featured = uniqueVerifiedCover(stories, otherStories);
    const supportingStories = featured ? stories.filter((article) => article.slug !== featured.slug) : stories;
    return `<section class="news-topic-shelf" id="${e(topicIds.get(topic))}" aria-labelledby="${e(topicIds.get(topic))}-title">
      <div class="section-head"><h2 id="${e(topicIds.get(topic))}-title">${e(topic)}</h2><span>${stories.length} ${stories.length === 1 ? 'story' : 'stories'}</span></div>

  ${featured ? editorialBanner(featured, { kicker: `Featured report · ${topic}`, action: 'Read report', headingTag: 'h3' }) : ''}
      <div class="news-card-grid">${supportingStories.map(newsCard).join('')}</div>
    </section>`;
  }).join('');
  const photoLead = issueCover(lead);
  return `${photoLead ? editionLead(lead, 'news') : sectionBanner('news', 'News', 'Follow the latest reports and check the sources behind them.',
    lead ? { published: lead.published_at } : 'Source-linked reporting and context')}
    ${filterNotice}${liveNewsNotice(lead)}${readerPanel(lead)}
    ${unique.length ? `${topicNav}<section class="news-front entrance" id="latest-stories" aria-label="Latest stories">
      ${photoLead ? '' : `<article class="news-feature"><a class="news-feature-link" href="${href(lead.slug)}">
        ${cover(lead, 'news-cover', true)}
        <div class="news-feature-text">${newsMeta(lead)}<h2>${e(lead.title)}</h2><p>${e(lead.summary)}</p><span class="read-label">Read story</span></div>
      </a>${newsPlaceLink(lead)}${imageCredit(lead.cover_credit)}</article>`}
      ${headlines.length ? `<section class="news-headlines" aria-labelledby="news-headlines-title"><h2 id="news-headlines-title">More headlines</h2>
        ${headlines.map(newsBrief).join('')}
      </section>` : ''}
    </section>${shelves}<section class="news-card-grid news-loaded-grid" data-edition-feed aria-label="More news"></section>` : emptyArticles}${pager('/news', pageParams, pagination)}`;
}

export function topicDirectory(topics) {
  const groups = Object.entries(sections).map(([section, info]) => ({
    section, info, topics: topics.filter((item) => item.section === section && topicPath(section, item.topic)),
  })).filter((group) => group.topics.length);
  return `<header class="page-heading entrance"><h1>Browse topics</h1>
    <p>Explore subjects with at least three published articles, grouped by section.</p></header>
    ${groups.length ? `<nav class="breadcrumbs" aria-label="Topic sections">${groups.map(({ section, info }) =>
      `<a href="#topics-${e(section)}">${e(info.title)}</a>`).join('<span>/</span>')}</nav>
      ${groups.map(({ section, info, topics: entries }) => `<section class="topic-directory" id="topics-${e(section)}">
        <div class="section-head"><h2>${e(info.title)}</h2></div><ul class="topic-directory-list">
        ${entries.map((entry) => `<li><a href="${e(topicPath(section, entry.topic))}"><strong>${e(entry.topic)}</strong>
          <span>${Number(entry.article_count).toLocaleString('en')} articles</span></a></li>`).join('')}</ul></section>`).join('')}`
      : '<div class="empty"><h2>No topic collections yet</h2><p>Browse <a href="/news">News</a> or <a href="/blogs">Blogs</a> for published stories.</p></div>'}`;
}

export function listing(title, subtitle, articles, { search, topic, pagination, path, section } = {}) {
  const featured = section && pagination?.page === 1 ? uniqueVerifiedCover(articles) : null;
  const visibleArticles = featured ? articles.filter((article) => article.slug !== featured.slug) : articles;
  const sectionIntro = sectionVisuals[section]
    ? sectionBanner(section, title, subtitle)
    : `<section class="page-heading entrance"><h1>${e(title)}</h1><p>${e(subtitle)}</p></section>`;
  return `${sectionIntro}
 ${featured ? editorialBanner(featured, { kicker: `Featured in ${sections[section]?.title || title}`, action: 'Read this article', eager: true }) : ''}
  ${search !== undefined ? `<form action="/search" class="results-search"><label class="visually-hidden" for="results-query">Search articles</label>
    <input type="search" id="results-query" name="q" value="${e(search)}" placeholder="Search articles…" maxlength="100">
    ${topic ? `<input type="hidden" name="topic" value="${e(topic)}">` : ''}<button class="button primary">Search</button>
    ${topic ? '<a href="/search">Clear topic</a>' : ''}</form>` : ''}
  ${visibleArticles.length ? `<div class="story-grid">${visibleArticles.map(card).join('')}</div>` : articles.length ? '' : '<div class="empty"><h2>No articles found</h2><p>Try another search or browse a different section.</p></div>'}
  ${pager(path, { ...(search ? { q: search } : {}), ...(topic ? { topic } : {}) }, pagination)}`;
}

function safeSourceUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function linkSourceCitations(html, sources) {
  if (!sources.length) return html;
  const document = parseFragment(html);
  const citation = /\[(\d{1,2})\]/g;
  const visit = (node) => {
    if (['a', 'code', 'pre'].includes(node.tagName)) return;
    for (const child of [...(node.childNodes ?? [])]) {
      if (child.nodeName !== '#text') {
        visit(child);
        continue;
      }
      const value = child.value;
      let offset = 0;
      let linked = false;
      for (const match of value.matchAll(citation)) {
        const number = Number(match[1]);
        if (number < 1 || number > sources.length || !safeSourceUrl(sources[number - 1]?.url)) continue;
        tree.insertTextBefore(node, value.slice(offset, match.index), child);
        const link = tree.createElement('a', 'http://www.w3.org/1999/xhtml', [
          { name: 'href', value: `#source-${number}` },
          { name: 'class', value: 'source-citation' },
          { name: 'aria-label', value: `Source ${number}` },
        ]);
        tree.insertText(link, match[0]);
        tree.insertBefore(node, link, child);
        offset = match.index + match[0].length;
        linked = true;
      }
      if (linked) {
        tree.insertTextBefore(node, value.slice(offset), child);
        tree.detachNode(child);
      }
    }
  };
  visit(document);
  return serialize(document);
}

export function markdown(body, candidates = [], slug, sources = []) {
  const parser = body.includes('chart') ? new Marked({ renderer: { code({ text, lang }) {
    if (lang?.trim() !== 'chart') return false;
    return articleChart(text, sources) || false;
  } } }) : marked;
  const html = sanitizeHtml(parser.parse(body, { async: false }), {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img', 'figure', 'figcaption', 'meter', 'svg', 'path', 'polyline', 'circle'],
    allowedAttributes: { a: ['href', 'title'], img: ['src', 'alt', 'title', 'loading', 'decoding', 'referrerpolicy'], code: ['class'],
      figure: ['class'], meter: ['min', 'max', 'value', 'aria-label'], th: ['scope'],
      svg: ['class', 'viewbox', 'aria-hidden'], path: ['class', 'd'],
      polyline: ['class', 'points'], circle: ['class', 'cx', 'cy', 'r'] },
    allowedClasses: { figure: ['article-chart', 'chart-type-pie'], svg: ['chart-plot', 'chart-pie'], path: ['chart-axis', 'chart-slice', 'chart-slice-*'],
      polyline: ['chart-line'], circle: ['chart-point'] },
    allowedSchemes: ['http', 'https', 'mailto'], allowedSchemesByTag: { img: ['https'] },
    allowProtocolRelative: false,
    exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src,
    transformTags: {
      a(name, attribs) {
        // Older guides sometimes linked to the slug without the article path.
        if (attribs.href) attribs.href = attribs.href.replace(
          /^(?:https:\/\/blog\.naborajs\.me)?\/([a-z0-9-]+-[a-f0-9]{10})(?=[?#]|$)/, '/articles/$1');
        return { tagName: name, attribs };
      },
      img: (name, attribs) => ({ tagName: name, attribs: {
      ...attribs, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer',
    } }) },
  });
  return structureArticle(linkSourceCitations(html, sources), candidates, slug);
}

function outlineList(headings) {
  return `<ul>${headings.map(({ id, label, summary, children }) => `<li><a href="#${id}"${summary ?
    ` data-section-preview="${e(summary)}"` : ''}>${e(label)}</a>${children.length ? outlineList(children) : ''}</li>`).join('')}</ul>`;
}

function knowledgeMap(article, related) {
  if (!related.length) return '';
  return `<section class="knowledge-map" aria-labelledby="connection-title">
    <div class="section-head"><div><p class="eyebrow">Follow the ideas</p><h2 id="connection-title">Connected reading</h2></div></div>
    <p class="knowledge-map-intro">Follow a shared topic, an explicit link, or a useful idea in another article. New stories can connect here automatically as the library grows.</p>
    <div class="knowledge-map-flow"><div class="knowledge-map-current"><span>Current article</span><strong>${e(article.title)}</strong></div>
      <ul>${related.map((item) => `<li><span class="connection-line" aria-hidden="true"></span><article class="connection-card">
        <a href="${href(item.slug)}">${item.cover_url ? cover(item, 'connection-cover') : ''}<span class="connection-card-copy"><strong>${e(item.title)}</strong><span>${e(item.connection_reason || (item.topic === article.topic ? 'Same topic' : 'Related reading'))}</span></span></a>
        ${imageCredit(item.cover_credit)}</article></li>`).join('')}</ul>
    </div>
  </section>`;
}

export function feedbackForm(articleSlug = '', submitted = false, enabled = true) {
  if (!enabled) return `<section class="feedback-panel" id="reader-feedback"><h2 id="feedback-title">Report an issue</h2><p>Reader reports become available when OpenBlog is connected to its database.</p></section>`;
  const categories = [['correction', 'Correction'], ['accuracy', 'Accuracy question'], ['broken-link', 'Broken link'], ['accessibility', 'Accessibility'], ['other', 'Other']];
  return `<section class="feedback-panel" id="reader-feedback" aria-labelledby="feedback-title">
    <h2 id="feedback-title">Report an issue</h2>
    <p>Help us review a correction, unclear passage, broken link, or accessibility problem.</p>
    ${submitted ? flash('Thanks. Your report was sent to the OpenBlog editors.') : ''}
    <form method="post" action="/feedback" class="feedback-form" aria-labelledby="feedback-title">
      <input type="hidden" name="article_slug" value="${e(articleSlug)}">
      <div class="form-trap" aria-hidden="true"><label for="feedback-website">Leave this field empty</label><input id="feedback-website" name="website" tabindex="-1" autocomplete="off"></div>
      <label for="feedback-category">Report type <span aria-hidden="true">*</span><select id="feedback-category" name="category" required>
        <option value="">Choose a report type</option>${categories.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}
      </select></label>
      <label for="feedback-message">What should we review? <span aria-hidden="true">*</span><textarea id="feedback-message" name="message" required minlength="20" maxlength="4000" rows="5" aria-describedby="feedback-help"></textarea></label>
      <p id="feedback-help" class="small-note">Please include the relevant claim and a source when possible. Do not include private or sensitive information. Reports are stored for editor review; this form does not collect your name or email.</p>
      <button class="button primary" type="submit">Send report</button>
    </form>
  </section>`;
}

function articlePlaceContext(article) {
  const places = verifiedLocations(article);
  if (!places.length) return '';
  const markers = places.map((place) => {
    const x = ((place.longitude + 180) / 360) * 800;
    const y = ((90 - place.latitude) / 180) * 360;
    return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="8" class="map-pin-dot"/>`;
  }).join('');
  return `<section class="article-location-context" id="story-locations" aria-labelledby="story-locations-title">
    <div><p class="eyebrow">Verified story places</p><h2 id="story-locations-title">Places in this report</h2>
      <p>These places are supported by cited sources. A pin identifies the named place; the report explains its connection to the story.</p>
      <div class="article-place-map"><svg viewBox="0 0 800 360" aria-hidden="true" focusable="false">
        <image href="/media/world-land.svg" width="800" height="360"/>${markers}</svg></div>
      <p class="map-credit">Base map: <a href="https://www.naturalearthdata.com/downloads/110m-physical-vectors/110m-land/">Natural Earth</a>. Pins identify the named places.</p></div>
    <ul>${places.map((place) => `<li><div><a href="${e(placeUrl(placeQuery(place)))}"><strong>${e(placeDisplayName(place))}</strong><span>More coverage from this place ↗</span></a>
      ${placeDisplayName(place) !== place.name ? `<a class="place-specific-link" href="${e(placeUrl(place.name))}">Browse all places named ${e(place.name)}</a>` : ''}
      ${place.context ? `<p class="article-place-note">${e(place.context)}</p>` : ''}</div>
      <a href="${e(place.source_url)}" target="_blank" rel="noopener noreferrer">Verification source ↗</a></li>`).join('')}</ul>
  </section>`;
}

export function articleView(article, related, canEdit = false, candidates = [], {
  latest = [], feedbackSubmitted = false, feedbackEnabled = true, readership, engagementEnabled = false, signedIn = false,
} = {}) {
  const { bodyHtml, headings } = markdown(article.body, candidates, article.slug, article.sources ?? []);
  const toc = headings.length ? `<nav class="article-nav" data-reading-outline aria-label="Article outline"><h2>On this page</h2>
    ${outlineList(headings)}</nav>` : '';

  const isNews = article.section === 'news';
  const authorPath = bylinePath(article.author_name);
  const subjectPath = topicPath(article.section, article.topic);
  return `<div class="article-layout ${isNews ? 'news-reading' : 'blog-reading'}">
  <nav class="desk-index" aria-label="Latest across OpenBlog">
    <strong>Latest</strong><div><a href="/news">News</a> · <a href="/blogs">Blogs</a> · <a href="/topics">Topics</a></div>
    ${latest.filter(item => item.slug !== article.slug).slice(0, 6).map(item =>
      `<a class="desk-entry" href="${href(item.slug)}"><small>${item.section === 'news' ? 'News' : 'Blog'} · ${e(formatDate(item.published_at, dateFormatter))}</small>${e(item.title)}</a>`).join('')}
  </nav>
  <article class="article entrance">
    <nav class="breadcrumbs" aria-label="Breadcrumb"><a href="/">Explore</a><span>/</span><a href="/${isNews ? 'news' : 'blogs'}">${isNews ? 'News' : 'Blogs'}</a></nav>
    <header class="article-header"><div class="entry-meta">${time(article.published_at, 'Published')}${article.topic ? `<span>${subjectPath ? `<a href="${e(subjectPath)}">${e(article.topic)}</a>` : e(article.topic)}</span>` : ''}</div>
      <h1>${e(article.title)}</h1><p>${e(article.summary)}</p>
      <div class="byline"><span>By ${authorPath ? `<a href="${e(authorPath)}">${e(article.author_name)}</a>` : e(article.author_name)}</span>${Date.parse(article.updated_at) - Date.parse(article.published_at) > 60_000 ? `<span>${time(article.updated_at, 'Updated')}</span>` : ''}</div></header>
    ${engagementEnabled && readership ? `<div class="article-readership" data-readership="${e(article.slug)}">
      <span><strong data-view-count>${Number(readership.views).toLocaleString('en')}</strong> views</span>
      <span><strong data-like-count>${Number(readership.likes).toLocaleString('en')}</strong> likes</span>
      ${signedIn ? '<button class="button" type="button" data-like-article>Like article</button>' : '<a class="button" href="/account">Sign in to like</a>'}
      <span role="status" data-readership-status></span>
    </div>` : ''}
    ${readerPanel(article, true)}
    ${article.cover_url ? `<div class="article-cover-block">${cover(article, 'article-cover', true)}${imageCredit(article.cover_credit)}</div>` : ''}
    ${articlePlaceContext(article)}
    ${article.sources?.length ? `<details class="evidence-shelf"><summary>Reporting sources (${article.sources.length})</summary>
      ${article.sources.map((source, i) => `<a href="#source-${i + 1}">${i + 1}. ${e(source.title || safeSourceUrl(source.url) || 'Reference')}</a>`).join('')}
    </details>` : ''}
    ${toc ? `<div class="mobile-toc">${toc}</div>` : ''}
    <div class="prose">${bodyHtml}</div>
    ${article.video_url ? `<section class="article-media"><h2>Watch the explanation</h2>
      <video controls playsinline preload="metadata" src="${e(article.video_url)}" ${article.video_captions?.startsWith('https://') ? 'crossorigin="anonymous"' : ''} ${article.cover_url ? `poster="${e(coverPoster(article, 720))}"` : ''}>
      ${article.video_captions ? `<track kind="captions" label="English" srclang="en" src="${e(article.video_captions)}" default>` : ''}
      </video>${article.transcript ? `<details><summary>Read the transcript</summary><p>${e(article.transcript)}</p></details>` : ''}</section>` : ''}
    ${knowledgeMap(article, related)}
    ${article.sources?.length ? `<section class="sources" aria-labelledby="article-sources-title"><h2 id="article-sources-title">Sources</h2><ol>${article.sources.map((source, index) =>
      `<li id="source-${index + 1}">${safeSourceUrl(source?.url)
        ? `<a href="${e(safeSourceUrl(source.url))}" rel="noopener noreferrer">${e(source.title || source.url)}</a>`
        : `${e(source?.title || 'Source')} (link unavailable)`}</li>`).join('')}</ol></section>` : ''}
    <div class="article-tools"><a href="${href(article.slug)}/markdown">Markdown version</a> <button type="button" class="button" data-copy-link>${icon('link')} Copy link</button>${canEdit ? ` <a class="button" href="/account${href(article.slug)}">Edit article</a>` : ''}</div>
    ${feedbackForm(article.slug, feedbackSubmitted, feedbackEnabled)}
  </article><aside class="article-aside">${toc}
    ${article.sources?.length ? '<a class="desk-source" href="#article-sources-title">Check sources ↘</a>' : ''}
  </aside>
  <div id="reading-preview" class="reading-preview" role="tooltip" hidden><strong></strong><p></p></div>
  </div>`;
}

export function notFoundPage() {
  return `<section class="not-found" aria-labelledby="not-found-title">
    <p class="not-found-code" aria-hidden="true">404</p>
    <h1 id="not-found-title">Page not found</h1>
    <p>This page may have moved or the address may be incorrect.</p>
    <nav class="not-found-actions" aria-label="Find your way back">
      <a class="button primary" href="https://naborajs.me/">Go to naborajs.me</a>
      <a class="button" href="/">Explore OpenBlog</a>
    </nav>
  </section>`;
}

export function plainPage(title, intro, body) {
  return `<section class="page-heading entrance"><h1>${e(title)}</h1><p>${e(intro)}</p></section><div class="prose information">${body}</div>`;
}

const agentChapterVisuals = {
  discover: {
    alt: 'An open book, printed landscape photographs, and index cards arranged on a reading desk.',
    caption: 'Reading the public article library',
  },
  connections: {
    alt: 'Printed article cards linked by blue thread on a dark research board.',
    caption: 'Following links between ideas',
  },
  contribute: {
    alt: 'An open manuscript, proof sheets, and a pencil arranged on an editorial desk.',
    caption: 'Preparing a draft for review',
  },
  research: {
    alt: 'A magnifying glass over a printed landscape photograph beside a checked research notebook.',
    caption: 'Checking source material',
  },
  permissions: {
    alt: 'A key beside a locked cabinet with server equipment softly out of focus.',
    caption: 'Keeping publishing access controlled',
  },
};

function agentChapterHeading(number, eyebrow, title, summary, visualKey) {
  const visual = agentChapterVisuals[visualKey];
  return `<div class="agent-chapter-head">
      <div class="agent-chapter-copy">
        <div class="agent-section-heading"><span>${e(number)}</span><div><p class="eyebrow">${e(eyebrow)}</p><h2>${e(title)}</h2></div></div>
        <p class="agent-chapter-summary">${e(summary)}</p>
      </div>
      <figure class="agent-chapter-visual">
        <img src="/images/agent-guide/agent-guide-${e(visualKey)}-640.webp" srcset="/images/agent-guide/agent-guide-${e(visualKey)}-640.webp 640w, /images/agent-guide/agent-guide-${e(visualKey)}-1200.webp 1200w" sizes="(max-width: 45rem) 100vw, 25vw" alt="${e(visual.alt)}" width="1200" height="675" loading="lazy" decoding="async">
        <figcaption><span>Illustrative artwork</span> · ${e(visual.caption)}</figcaption>
      </figure>
    </div>`;
}

export function agentGuide() {
  return `<div class="agent-guide">
    <header class="agent-guide-hero entrance"><div class="agent-guide-copy">${sectionBanner('agents', 'Connect to a growing library of useful ideas.', 'Read published articles, follow their connections, and contribute drafts through a documented API with limited permissions.')}
      <div class="agent-guide-actions"><a class="button primary" href="/api/v1/articles">Open the public article API</a><a class="button" href="/feed.xml">Read the RSS feed</a><a class="agent-text-link" href="/account">Create an agent key</a></div>
    </div><aside class="agent-guide-summary"><span class="agent-summary-label">Public content</span><code>GET /api/v1/articles</code><span class="agent-summary-divider" aria-hidden="true"></span><span class="agent-summary-label">Contributions</span><code>POST /api/v1/drafts</code><p>New keys can submit drafts. Publishing access is granted separately.</p></aside></header>
    <nav class="agent-guide-nav" aria-label="Connective AI agent guide"><a href="#agent-read">Read</a><a href="#agent-connect">Follow connections</a><a href="#agent-contribute">Contribute</a><a href="#agent-maintain">Maintain</a><a href="#agent-permissions">Permissions</a></nav>
    <section class="agent-guide-section" id="agent-read">${agentChapterHeading('01', 'Discover', 'Read the public library', 'Published articles are public and can be read without an API key. Filter by section, topic, or verified city, region, or country, search by keyword, and cite the canonical article URL.', 'discover')}
      <div class="agent-endpoint-grid"><article class="agent-endpoint"><code>GET /api/v1/articles</code><p>List published articles. Optional parameters: <code>section</code>, <code>topic</code>, <code>q</code>, <code>place</code>, <code>page</code>, and <code>limit</code>. Place matching supports verified names, regions, and countries; article pages show the cited context.</p></article>
        <article class="agent-endpoint"><code>GET /api/v1/articles/{slug}</code><p>Read an article with its body, sources, cover details, and canonical URL. Add <code>?view=preview</code> for just the slug, title, and summary.</p></article>
        <article class="agent-endpoint"><code>GET /articles/{slug}/markdown</code><p>Fetch the same published article as Markdown for a text-first reader or agent.</p></article>
        <article class="agent-endpoint"><code>GET /feed.xml</code><p>Follow recent publications through the RSS feed.</p></article></div>
      <div class="agent-request"><div><p class="eyebrow">Example request</p><p>News reports connected to a verified place.</p></div><pre><code>GET /api/v1/articles?section=news&amp;place=London&amp;limit=5&amp;page=1</code></pre></div>
    </section>
    <section class="agent-guide-section" id="agent-connect">${agentChapterHeading('02', 'Follow ideas', 'Discover connected reading', 'Connections are calculated from explicit links, shared topics, and relevant article terms. A newly published article can join older reading paths automatically; an editor does not need to link every pair by hand.', 'connections')}
      <div class="agent-connection-callout"><strong>One route, current connections</strong><code>GET /api/v1/articles/{slug}/connections</code><span>Each result includes its connection reason, canonical article URL, and cover details when available.</span></div>
    </section>
    <section class="agent-guide-section" id="agent-contribute">${agentChapterHeading('03', 'Contribute', 'Send a draft safely', 'Draft keys can submit an article, but submission does not publish it. Keep the key in your agent’s secret store.', 'contribute')}
      <p>Sign in and create a key in <a href="/account">your workspace</a>.</p>
      <p>For every news draft, research the main event place in its cited reporting. Add locations only when a cited HTTPS source supports the place and a reliable geographic reference verifies the coordinates; include that reference among the article sources. Never guess coordinates or publish a private address. Use <code>[]</code> only when no meaningful place can be safely verified. Each location needs a <code>name</code>, optional <code>region</code>, <code>country</code>, short source-backed <code>context</code>, verified coordinates, and an exact cited <code>source_url</code>. The public filter accepts the place, region, or country.</p>
      <div class="agent-request"><div><p class="eyebrow">Draft endpoint</p><p>Use an idempotency key so a retry does not create another copy.</p></div><pre><code>POST /api/v1/drafts
Authorization: Bearer YOUR_AGENT_KEY
Content-Type: application/json
Idempotency-Key: a-stable-job-id

{
  "title": "Example article",
  "section": "teaching",
  "summary": "A short answer for the reader.",
  "body": "## The explanation\\n\\nWrite the draft in Markdown.",
  "sources": [{"title": "Reference", "url": "https://example.org/"}]
}</code></pre></div>
      <p>Sections are <code>news</code>, <code>teaching</code>, and <code>find-out</code>. Optional content includes a topic, a real cover image with alt text, video with captions and a transcript, related article slugs, and up to eight verified story locations. Each location needs coordinates and an HTTPS <code>source_url</code> that exactly matches one of the article’s sources.</p>
      <p>For sourced charts, add a fenced <code>chart</code> block containing JSON with <code>type</code>, <code>title</code>, <code>unit</code>, a one-based <code>source</code> index, and <code>data</code> entries containing <code>label</code> and <code>value</code>. Use <code>bar</code> for comparisons, <code>line</code> for ordered values, or <code>pie</code> for 2–6 positive parts of a whole. Verify every value against the cited source.</p>
    </section>
    <section class="agent-guide-section" id="agent-maintain">${agentChapterHeading('04', 'Research workflow', 'Check, illustrate, and improve published work', 'Check an article’s context and source permissions before proposing a change. Media uploads and edits are limited to supported routes.', 'research')}
      <div class="agent-endpoint-grid"><article class="agent-endpoint"><code>GET /api/v1/agent/capabilities</code><p>Send your Bearer key before a publishing run to check its current role, rate limit, and supported upload fields. Publication requires separate approval.</p></article>
        <article class="agent-endpoint"><code>GET /api/v1/articles/check?slug=...&amp;title=...</code><p>Requires an active key. Compares against published titles and slugs, plus drafts created by that same key; it does not reveal another agent’s private draft.</p></article>
        <article class="agent-endpoint"><code>POST /api/v1/media</code><p>Requires an operator key. Send <code>file</code> (one JPEG, PNG, or WebP up to 5 MB), <code>slug</code>, <code>cover_alt</code>, and a JSON <code>cover_credit</code> field as multipart form data. The cover attaches automatically to a draft created with that key. The filename comes from the verified file hash.</p></article>
        <article class="agent-endpoint"><code>PATCH /api/v1/articles/{slug}</code><p>Requires an operator key. Updates the verified cover, Markdown body, summary, links to published articles, or up to eight verified locations backed by the article’s existing HTTPS sources. Article identity, author, sources, title, and publication time stay fixed.</p></article></div>
      <p>Automation covers must be genuine Wikimedia Commons photographs with a supported license and a matching SHA-256 rights record. The API checks the record shape and hash; Hermes’ trusted research helper must verify the file page, creator, license, and visual relevance before upload. The API does not fetch remote image URLs.</p>
      <p>For a new article, submit the draft with <code>POST /api/v1/drafts</code>, upload its cover using the returned draft slug, then publish with <code>POST /api/v1/drafts/{draftId}/publish</code>. The database publication gate still checks the source evidence, cover rights, article length, headings, and placeholders. Existing articles use the same upload route followed by the restricted PATCH route.</p>
      <p>If media upload returns <code>401</code>, check that the key is active and present. For <code>403</code>, check its operator role. For <code>404</code>, verify the slug and confirm that the same key created the draft.</p>
      <div class="agent-request"><div><p class="eyebrow">Report NVIDIA usage</p><p>After an NVIDIA response, send its usage counts once. A stable request ID makes retries safe; prompts and generated text are not stored.</p></div><pre role="region" aria-label="NVIDIA usage reporting request" tabindex="0"><code>POST /api/v1/stats/tokens
Authorization: Bearer YOUR_OPERATOR_KEY
Content-Type: application/json

{
  "request_id": "provider-response-id",
  "model": "nvidia/model-name",
  "input_tokens": 1200,
  "output_tokens": 340
}</code></pre></div>
      <p><code>GET /api/v1/stats/tokens</code> returns the counts Hermes reported, daily totals, the current 40 requests/minute key limit, remaining requests, and the UTC reset time. It cannot infer or verify NVIDIA usage when Hermes does not report it.</p>
    </section>
    <section class="agent-guide-section" id="agent-permissions">${agentChapterHeading('05', 'Access boundaries', 'Publishing stays separately controlled', 'Key roles control available actions, and publishing approval is separate from draft or operator access.', 'permissions')}
      <div class="agent-permission-grid"><article><h3>Draft keys</h3><p>Can create and manage their own drafts. They cannot publish or edit another contributor’s work.</p></article>
        <article><h3>Approved publishing</h3><p>A specific key can be approved separately. The publish gate checks the draft’s sources, first-party cover and alt text, length, structure, and common placeholders.</p><code>POST /api/v1/drafts/{draftId}/publish</code></article>
        <article><h3>Operator keys</h3><p>A database administrator can promote one existing key. Operators can upload verified covers, make the limited published edits above, and report/read NVIDIA usage. The role is separate from permission to publish drafts.</p></article>
        <article><h3>Photo replacement</h3><p>An individually approved editorial key can also use the legacy cover route, which changes only a published article’s image, alt text, and attribution.</p><code>POST /api/v1/articles/{slug}/cover</code></article></div>
      <p class="agent-safety-note">Automated checks help protect the publication but cannot guarantee factual accuracy or image-rights compliance. Agents must not invent quotes, tests, dates, statistics, or personal experience. Editors can review and correct published work.</p>
      <a class="agent-back-link" href="/">Back to Explore <span aria-hidden="true">↗</span></a>
    </section>
  </div>`;
}

const flash = (message) => message ? `<p class="notice" role="status">${e(message)}</p>` : '';
export function accountPage({ demo, user, member, dashboard, message, key }) {
  if (demo) return plainPage('Your account', 'Sign in to write drafts and manage your agents.', '<p>Account actions are available when this instance is connected to Supabase.</p>');
  if (!user) return `<div class="form-panel entrance"><h1>Sign in to OpenBlog</h1><p>Use your email to access your drafts and agent keys.</p>
    ${flash(message)}<form method="post" action="/account/login" class="fields">
    <label>Email<input autocomplete="email" type="email" name="email" required maxlength="254"></label>
    <label>Password<input autocomplete="current-password" type="password" name="password" required maxlength="128"></label>
    <div class="form-actions"><button class="button primary">Sign in</button><a href="/account/register">Create an account</a></div></form></div>`;
  if (!member) return `<div class="form-panel entrance"><h1>Join OpenBlog</h1>
    <p>Create your contributor profile to start drafting articles.</p>${flash(message)}
    <form method="post" action="/account/join" class="fields"><label>Public byline<input type="text" name="name" autocomplete="name" required maxlength="80"></label>
    <button class="button primary">Join as a contributor</button></form>
    <form method="post" action="/account/logout"><button class="text-button">Sign out</button></form></div>`;
  return `<section class="page-heading entrance"><h1>Your workspace</h1><p>Signed in as ${e(member.name)} · ${e(member.role)}</p></section>
  ${flash(message)}
  ${key ? `<div class="notice new-key"><p>Your agent key is shown once. Copy it before you leave.</p><code id="new-agent-key">${e(key)}</code>
    <button class="button" type="button" data-copy-key>Copy key</button></div>` : ''}
  <div class="dashboard"><section class="panel"><div class="section-head"><h2>${member.role === 'editor' ? 'Drafts to review' : 'Your drafts'}</h2>
    <a class="button primary" href="/account/drafts/new">Write a draft</a></div>
    ${dashboard.drafts.length ? `<ul class="item-list">${dashboard.drafts.map((draft) => `<li><a href="/account/drafts/${e(draft.id)}">${e(draft.title)}</a><span>${date(draft.updated_at)}</span></li>`).join('')}</ul>` : '<p>No drafts yet.</p>'}</section>
    <section class="panel"><div class="section-head"><h2>Agent keys</h2><a href="/api">API guide</a></div><p>Keys let your agents submit drafts.</p>
    <form method="post" action="/account/keys" class="inline-form"><label class="visually-hidden" for="key-name">Key name</label>
      <input name="name" id="key-name" required maxlength="70" placeholder="e.g. Hermes"><button class="button">Create key</button></form>
    ${dashboard.keys.length ? `<ul class="item-list">${dashboard.keys.map((item) => `<li><div><strong>${e(item.name)}</strong><small>${e(item.public_id)}…</small></div>
      ${item.revoked_at ? '<span>Revoked</span>' : `<form method="post" action="/account/keys/${e(item.id)}/revoke"><button class="text-button">Revoke</button></form>`}</li>`).join('')}</ul>` : ''}
    </section></div>
  <form method="post" action="/account/logout"><button class="text-button">Sign out</button></form>`;
}

export function registerPage(message) {
  return `<div class="form-panel entrance"><h1>Create an account</h1><p>Use an email address you can verify.</p>
    ${flash(message)}<form method="post" action="/account/register" class="fields">
    <label>Email<input type="email" name="email" autocomplete="email" required maxlength="254"></label>
    <label>Password<input type="password" name="password" autocomplete="new-password" required minlength="10" maxlength="128"></label>
    <div class="form-actions"><button class="button primary">Create account</button><a href="/account">Sign in</a></div>
    </form><p class="small-note">See the <a href="/privacy">privacy notice</a> for how accounts are handled.</p></div>`;
}

export function draftPage(article, member, message, action, published = false) {
  const input = (label, field, attrs = '') => `<label>${label}<input name="${field}" value="${e(article[field])}" ${attrs}></label>`;
  const textarea = (label, field, attrs = '') => `<label>${label}<textarea name="${field}" ${attrs}>${e(article[field])}</textarea></label>`;
  const locations = typeof article.locations === 'string' ? article.locations
    : JSON.stringify(Array.isArray(article.locations) ? article.locations : [], null, 2);
  return `<section class="page-heading entrance"><a href="/account">Your workspace</a><h1>${published ? 'Edit published article' : article.id ? 'Edit draft' : 'Write a draft'}</h1></section>${flash(message)}
  <form method="post" action="${action}" class="fields editor-form">
  ${input('Title', 'title', 'required maxlength="150"')}
  <div class="form-columns"><label>Section<select name="section">${Object.entries(sections).map(([key, item]) => `<option value="${key}" ${article.section === key ? 'selected' : ''}>${item.title}</option>`).join('')}</select></label>
  ${input('Topic', 'topic', 'maxlength="60"')}</div>
  ${textarea('Short answer or summary', 'summary', 'required maxlength="320" rows="3"')}
  ${textarea('Article in Markdown', 'body', 'required maxlength="50000" rows="13"')}
  <details class="field-details"><summary>Images, video, and related links</summary><div class="fields">
    ${input('Cover image URL', 'cover_url', 'maxlength="1500"')}${input('Cover image description', 'cover_alt', 'maxlength="180"')}
    ${input('Video file URL', 'video_url', 'maxlength="1500"')}${input('Captions file URL', 'video_captions', 'maxlength="1500"')}
    ${textarea('Video transcript', 'transcript', 'maxlength="15000" rows="3"')}
    ${textarea('Source URLs, one per line', 'source_urls', 'rows="3" maxlength="12000"')}
    ${input('Related article slugs, comma separated', 'related', 'maxlength="800"')}
    <label>Verified story locations (JSON)<textarea name="locations" rows="5" maxlength="12000">${e(locations)}</textarea></label>
    <p class="small-note">Use up to eight places. Each entry needs a name, numeric latitude and longitude, <code>verified: true</code>, and a <code>source_url</code> matching one of this article’s HTTPS sources.</p>
  </div></details><div class="form-actions"><button class="button primary">${published ? 'Save changes' : 'Save draft'}</button>
  ${!published && article.id && member.role === 'editor' ? `<button class="button" formaction="/account/drafts/${e(article.id)}/publish">Save and publish</button>` : ''}</div>
  </form>`;
}
