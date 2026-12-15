import { isSlug } from './content.mjs';
import { sections } from './demo.mjs';

const maxFeedItems = 30;
const invalidXmlChars = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
const xmlEntities = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

function xmlText(value) {
  return String(value ?? '').replace(invalidXmlChars, '');
}

function escapeXml(value) {
  return xmlText(value).replace(/[&<>"']/g, (char) => xmlEntities[char]);
}

function parseTimestamp(value) {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : Number.NaN;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return Number.NaN;
    const time = Date.parse(trimmed);
    return Number.isFinite(time) ? time : Number.NaN;
  }
  return Number.NaN;
}

function itemCategories(article) {
  const candidates = [];
  if (typeof article.section === 'string') {
    const sectionKey = article.section.trim();
    if (sectionKey) candidates.push(sections[sectionKey]?.title ?? sectionKey);
  }
  if (typeof article.topic === 'string') {
    candidates.push(article.topic);
  }
  if (Array.isArray(article.categories)) {
    for (const category of article.categories) {
      if (typeof category === 'string') candidates.push(category);
    }
  }
  const seen = new Set();
  const categories = [];
  for (const value of candidates) {
    const cleaned = xmlText(value).trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    categories.push(cleaned);
  }
  return categories;
}

/**
 * Build an RSS 2.0 XML feed for published articles.
 */
export function buildRssFeed(origin, articles = [], options = {}) {
  const {
    title = 'OpenBlog',
    path = '/feed.xml',
    homePath = '/',
    description = '',
  } = options ?? {};

  const baseUrl = new URL('/', origin);
  const resolvedSelf = new URL(path || '/feed.xml', baseUrl);
  const selfUrl = resolvedSelf.origin === baseUrl.origin
    ? resolvedSelf.href
    : new URL('/feed.xml', baseUrl).href;
  const resolvedHome = new URL(homePath, baseUrl);
  const homeUrl = resolvedHome.origin === baseUrl.origin ? resolvedHome.href : baseUrl.href;

  const valid = [];
  if (Array.isArray(articles)) {
    for (const article of articles) {
      if (!article || typeof article !== 'object') continue;
      if (!isSlug(article.slug)) continue;
      const publishedMs = parseTimestamp(article.published_at);
      if (!Number.isFinite(publishedMs)) continue;
      valid.push({ article, slug: article.slug, publishedMs });
    }
  }

  valid.sort((a, b) => b.publishedMs - a.publishedMs || a.slug.localeCompare(b.slug, 'en'));

  const seenSlugs = new Set();
  const items = [];
  for (const entry of valid) {
    if (seenSlugs.has(entry.slug)) continue;
    seenSlugs.add(entry.slug);
    items.push(entry);
    if (items.length >= maxFeedItems) break;
  }

  const channelTitle = xmlText(title ?? 'OpenBlog').trim() || 'OpenBlog';
  const channelDescription = xmlText(description ?? '');

  const itemXml = items.map(({ article, slug, publishedMs }) => {
    const link = new URL('/articles/' + encodeURIComponent(slug), baseUrl).href;
    const pubDate = new Date(publishedMs).toUTCString();
    const rawCreator = typeof article.author_name === 'string'
      ? article.author_name
      : typeof article.author === 'string' ? article.author : '';
    const creator = xmlText(rawCreator).trim();
    const categories = itemCategories(article)
      .map((category) => `<category>${escapeXml(category)}</category>`)
      .join('');

    return `<item><title>${escapeXml(article.title ?? '')}</title><link>${escapeXml(link)}</link><guid isPermaLink="true">${escapeXml(link)}</guid><pubDate>${escapeXml(pubDate)}</pubDate><description>${escapeXml(article.summary ?? '')}</description>${creator ? `<dc:creator>${escapeXml(creator)}</dc:creator>` : ''}${categories}</item>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>${escapeXml(channelTitle)}</title><link>${escapeXml(homeUrl)}</link><description>${escapeXml(channelDescription)}</description><language>en</language><atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml"/>${itemXml}</channel></rss>`;
}
