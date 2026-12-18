import { isSlug } from './content.mjs';

function inline(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().replace(/[\\[\]<>*_\x60]/g, '\\$&');
}

function httpsUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function timestamp(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function linked(label, url) {
  return url ? '[' + inline(label) + '](<' + url + '>)' : inline(label);
}

function coverUrl(value, canonical) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const base = new URL(canonical);
    const url = new URL(value, base);
    return !url.username && !url.password && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && url.origin === base.origin)) ? url.href : null;
  } catch { return null; }
}

export function articleMarkdown(article, canonical, locations = [], connections = []) {
  const published = timestamp(article.published_at);
  const updated = timestamp(article.updated_at);
  const byline = [article.author_name ? 'By ' + inline(article.author_name) : '', published].filter(Boolean).join(' · ');
  const sections = ['# ' + inline(article.title), article.summary, byline];
  if (updated && published && updated > published) sections.push('Updated: ' + updated);
  const image = coverUrl(article.cover_url, canonical);
  if (image) sections.push('![' + inline(article.cover_alt || article.title) + '](<' + image + '>)');
  sections.push(article.body);
  const connected = (Array.isArray(connections) ? connections : []).flatMap((connection) => {
    if (!isSlug(connection?.slug) || connection.slug === article.slug || !connection.label) return [];
    return ['- ' + linked(connection.label, new URL('/articles/' + connection.slug, canonical).href)];
  });
  if (connected.length) sections.push('## Connected reading\n\n' + connected.join('\n'));
  const sources = (Array.isArray(article.sources) ? article.sources : []).map((source, index) => {
    const url = httpsUrl(source?.url);
    const title = source?.title || 'Source';
    return (index + 1) + '. ' + (url ? linked(title, url) : inline(title) + ' (link unavailable)');
  });
  if (sources.length) sections.push('## Sources\n\n' + sources.join('\n'));
  const places = locations.filter((place) => place && typeof place.name === 'string').map((place) => {
    const name = [...new Set([place.name, place.region, place.country].filter(Boolean))].join(', ');
    const source = httpsUrl(place.source_url);
    return '- ' + inline(name) + (place.context ? ' — ' + inline(place.context) : '') +
      (source ? ' (' + linked('Location source', source) + ')' : '');
  });
  if (places.length) sections.push('## Geographic context\n\n' + places.join('\n'));
  const credit = article.cover_credit;
  if (article.cover_url && credit?.creator && credit?.license) {
    const source = httpsUrl(credit.source_url);
    const license = httpsUrl(credit.license_url);
    sections.push('## Cover credit\n\n' + linked(credit.creator, source) + ' · ' + linked(credit.license, license) +
      (article.cover_alt ? '\n\n' + inline(article.cover_alt) : ''));
  }
  if (article.transcript) sections.push('## Video transcript\n\n' + article.transcript);
  sections.push('Canonical URL: ' + canonical);
  sections.push('Connections: ' + new URL('/api/v1/articles/' + encodeURIComponent(article.slug) + '/connections', canonical).href);
  return sections.filter(Boolean).join('\n\n');
}
