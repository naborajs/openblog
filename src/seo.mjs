import { readBylinePath } from './bylines.mjs';
import { readTopicPath } from './topics.mjs';

const publication = 'OpenBlog';
const archives = new Set(['/news', '/blogs', '/teaching', '/find-out']);
const articleTypes = new Set(['Article', 'NewsArticle', 'BlogPosting']);
const pageTypes = new Map([
  ['/about', 'AboutPage'],
  ['/contact', 'ContactPage'],
]);

export function buildNewsSitemap(origin, articles, now = Date.now()) {
  const currentTime = now instanceof Date ? now.getTime() : typeof now === 'string' ? Date.parse(now) : Number(now);
  const cutoff = currentTime - 48 * 60 * 60 * 1000;
  const xmlText = (value) => String(value ?? '').replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '');
  const escapeXml = (value) => xmlText(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  })[char]);
  const seen = new Set();
  const entries = articles.filter((article) => {
    const published = Date.parse(article.published_at);
    return article.section === 'news' && article.slug && xmlText(article.title).trim() &&
      Number.isFinite(published) && published >= cutoff && published <= currentTime;
  }).sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at) || String(a.slug).localeCompare(String(b.slug), 'en'))
    .filter((article) => {
      if (seen.has(article.slug)) return false;
      seen.add(article.slug);
      return true;
    }).slice(0, 1000).map((article) => {
    const location = new URL('/articles/' + encodeURIComponent(article.slug), origin).href;
    const published = new Date(article.published_at).toISOString();
    return `<url><loc>${escapeXml(location)}</loc><news:news><news:publication><news:name>OpenBlog</news:name><news:language>en</news:language></news:publication><news:publication_date>${published}</news:publication_date><news:title>${escapeXml(article.title)}</news:title></news:news></url>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">${entries}</urlset>`;
}

function webUrl(value, origin) {
  if (!value || typeof value !== 'string') return null;
  try {
    const url = new URL(value, origin);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function buildPageSeo({ origin, path, title, description, image, imageAlt, schema, items = [], privatePage, demo, noindex = false }) {
  const requested = new URL(path, origin);
  const canonical = new URL(origin);
  canonical.pathname = requested.pathname;
  const place = canonical.pathname === '/news' ? (requested.searchParams.get('place') || '').trim().slice(0, 120) : '';
  if (place) canonical.searchParams.set('place', place);
  const archive = archives.has(canonical.pathname) || Boolean(readBylinePath(canonical.pathname)) || Boolean(readTopicPath(canonical.pathname));
  const page = archive ? Number(requested.searchParams.get('page')) : 1;
  const isPaged = Number.isSafeInteger(page) && page > 1 && page <= 10_000;
  if (isPaged) canonical.searchParams.set('page', String(page));
  const absolute = canonical.href;
  const isArticle = articleTypes.has(schema?.['@type']);
  const siteRoot = new URL('/', origin).href;
  const defaultImage = absolute === siteRoot ? '/openblog-app.jpg' : '/media/connected.webp';
  const articleImage = webUrl(image, origin);
  // Share images for articles must represent the article rather than the publication.
  const displayImage = articleImage || (!isArticle ? webUrl(defaultImage, origin) : null);
  const pageTitle = isPaged ? `${title} · Page ${page}` : title;
  const label = absolute === siteRoot && title === publication
    ? 'OpenBlog | News, practical guides, and connected ideas'
    : pageTitle === publication ? publication : `${pageTitle} | ${publication}`;
  const filtered = Boolean(place) || canonical.pathname === '/search';
  const indexable = !privatePage && !demo && !filtered && !noindex && requested.origin === canonical.origin;
  const result = {
    absolute, label, pageTitle, displayImage, isArticle, indexable,
    followOnly: (filtered || noindex) && !privatePage && !demo && requested.origin === canonical.origin,
    imageAlt: articleImage ? imageAlt : !isArticle ? 'OpenBlog editorial artwork' : '',
    // A noindex preview may still expose its existing article schema for editors and validators.
    metadata: isArticle && !indexable ? schema : null,
  };
  if (!indexable) return result;

  const publisher = { '@id': siteRoot + '#publisher' };
  const website = { '@id': siteRoot + '#website' };
  const pageId = { '@id': absolute + '#webpage' };
  const graph = [
    { '@type': 'Organization', ...publisher, name: publication, url: siteRoot,
      publishingPrinciples: new URL('/policy', origin).href,
      correctionsPolicy: new URL('/policy#corrections', origin).href,
      ethicsPolicy: new URL('/policy#original-reporting', origin).href,
      contactPoint: { '@type': 'ContactPoint', contactType: 'Editorial corrections', url: new URL('/contact', origin).href },
      logo: { '@type': 'ImageObject', url: new URL('/openblog-logo.png', origin).href, width: 512, height: 512 } },
    { '@type': 'WebSite', ...website, name: publication, url: siteRoot, inLanguage: 'en', publisher,
      ...(schema?.['@type'] === 'WebSite' && schema.description ? { description: schema.description } : {}) },
  ];
  const current = {
    '@type': archive ? 'CollectionPage' : pageTypes.get(canonical.pathname) || 'WebPage',
    ...pageId, url: absolute, name: pageTitle, description, inLanguage: 'en', isPartOf: website,
  };
  if (articleImage) current.primaryImageOfPage = { '@type': 'ImageObject', url: articleImage };
  if (isArticle && schema.datePublished) {
    current.datePublished = schema.datePublished;
    current.dateModified = schema.dateModified || schema.datePublished;
  }
  graph.push(current);
  if ((archive || absolute === siteRoot) && items.length) {
    const list = { '@id': absolute + '#stories' };
    const entries = items.filter(({ slug, title }) => slug && title).map(({ slug, title }) => ({
      '@type': 'ListItem', name: title, url: new URL('/articles/' + encodeURIComponent(slug), origin).href,
    }));
    if (entries.length) {
      current.mainEntity = list;
      graph.push({ '@type': 'ItemList', ...list, name: pageTitle, numberOfItems: entries.length,
        itemListOrder: 'https://schema.org/ItemListUnordered', itemListElement: entries });
    }
  }

  if (isArticle) {
    const isNews = schema['@type'] === 'NewsArticle';
    const archivePath = isNews ? '/news' : '/blogs';
    const id = { '@id': absolute + '#article' };
    const breadcrumbs = { '@id': absolute + '#breadcrumbs' };
    const article = { ...schema };
    delete article['@context'];
    if (Array.isArray(article.image)) {
      article.image = article.image.map((url) => webUrl(url, origin)).filter(Boolean);
      if (!article.image.length) delete article.image;
    }
    current.mainEntity = id;
    current.breadcrumb = breadcrumbs;
    graph.push(
      { ...article, ...id, '@type': isNews ? 'NewsArticle' : 'BlogPosting', url: absolute, publisher, mainEntityOfPage: pageId },
      { '@type': 'BreadcrumbList', ...breadcrumbs, itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Explore', item: siteRoot },
        { '@type': 'ListItem', position: 2, name: isNews ? 'News' : 'Blogs', item: new URL(archivePath, origin).href },
        { '@type': 'ListItem', position: 3, name: title, item: absolute },
      ] },
    );
  }
  result.metadata = { '@context': 'https://schema.org', '@graph': graph };
  return result;
}
