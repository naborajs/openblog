import { isSlug } from './content.mjs';

// Keep editorial text on a single Markdown line and prevent link injection.
function label(value, fallback) {
  const clean = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180) : '';
  return (clean || fallback).replace(/[\\[\]()*_`<>]/g, '\\$&');
}

export function buildAgentIndex(origin, collections = {}) {
  const root = new URL('/', origin);
  const url = (path) => new URL(path, root).href;
  const lines = [
    '# OpenBlog', '',
    '> OpenBlog publishes news, practical guides and explainers with links to supporting sources.',
    '', 'Use the Markdown article links for readable content. Check publication dates and cited sources before relying on a report.',
    'Public pages may be indexed and cited with attribution. Respect robots.txt, rate limits and article rights.',
    '', '## Site resources', '',
    ...[
      ['About OpenBlog', '/about'], ['Editorial policy', '/policy'], ['Privacy', '/privacy'],
      ['Public API guide', '/api'], ['News', '/news'], ['Blogs', '/blogs'],
      ['Topics', '/topics'], ['RSS', '/feed.xml'], ['Sitemap', '/sitemap.xml'],
    ].map(([name, path]) => `- [${name}](${url(path)})`),
  ];
  for (const [key, title] of [['news', 'Recent news'], ['teaching', 'Recent guides'], ['find-out', 'Recent explainers']]) {
    const seen = new Set();
    const entries = (Array.isArray(collections[key]) ? collections[key] : []).filter((article) => {
      if (article?.section !== key || !isSlug(article.slug) || seen.has(article.slug)) return false;
      seen.add(article.slug);
      return true;
    }).slice(0, 8);
    if (!entries.length) continue;
    lines.push('', '## ' + title, '', ...entries.map((article) =>
      `- [${label(article.title, article.slug)}](${url('/articles/' + article.slug + '/markdown')})`));
  }
  return lines.join('\n') + '\n';
}
