export const sitemapShardSize = 10000;

// Keep the familiar single URL set for small sites. Larger archives use
// independently bounded files, including author and topic archives.
export function sitemapPlan({ articles = 0, authors = 0, topics = 0 }, staticPages) {
  const counts = { articles, authors, topics };
  if (Object.values(counts).some((count) => !Number.isSafeInteger(count) || count < 0)) {
    throw new Error('Invalid sitemap inventory.');
  }
  if (articles <= 49990 && authors <= 1000 && topics <= 1000 &&
      articles + authors + topics + staticPages + 1 <= 50000) return null;
  const shards = [['pages', 1]];
  for (const [kind, count] of Object.entries(counts)) {
    for (let page = 1; page <= Math.ceil(count / sitemapShardSize); page++) {
      if (shards.length >= 50000) throw new Error('Sitemap index exceeds the supported size.');
      shards.push([kind, page]);
    }
  }
  return shards;
}

const escapeXml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[char]);

export function sitemapUrlSet(origin, pages) {
  const site = new URL(origin);
  const entries = pages.flatMap(({ path, updated_at }) => {
      if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return [];
      let location;
      try { location = new URL(path, site); } catch { return []; }
      if (location.origin !== site.origin || location.href.length >= 2048) return [];
      const lastmod = updated_at ? new Date(updated_at) : null;
      return [`<url><loc>${escapeXml(location.href)}</loc>${lastmod && Number.isFinite(lastmod.getTime())
        ? `<lastmod>${lastmod.toISOString()}</lastmod>` : ''}</url>`];
    }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`;
}

export function sitemapIndex(origin, shards) {
  const entries = shards.map(([kind, page]) => {
    const path = kind === 'pages' ? '/sitemap-pages.xml' : `/sitemap-${kind}-${page}.xml`;
    return `<sitemap><loc>${escapeXml(new URL(path, origin).href)}</loc></sitemap>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</sitemapindex>`;
}
