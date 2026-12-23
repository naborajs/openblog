import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { parseFragment } from 'parse5';
import sharp from 'sharp';
import { createAuth } from '../src/auth.mjs';
import { articleMarkdown } from '../src/article-markdown.mjs';
import { buildAgentIndex } from '../src/agent-index.mjs';
import { bylineEntity, bylinePath, readBylinePath } from '../src/bylines.mjs';
import { buildRssFeed } from '../src/feeds.mjs';
import { definitionTopic, topicMatches } from '../src/connections.mjs';
import { agentCoverInput, agentArticlePatchInput, articleInput } from '../src/content.mjs';
import { buildNewsSitemap, buildPageSeo } from '../src/seo.mjs';
import { createApp } from '../src/server.mjs';
import { createStore } from '../src/store.mjs';
import { sitemapIndex, sitemapPlan, sitemapShardSize, sitemapUrlSet } from '../src/sitemaps.mjs';
import { staticEncoding } from '../src/static-compression.mjs';
import { readTopicPath, topicPath } from '../src/topics.mjs';
import { parseVital, percentileUpperBound } from '../src/web-vitals.mjs';
import { listCoverNames, warmCoverVariants } from '../scripts/warm-cover-variants.mjs';
import { coverShareImage, coverVariantImage, tunnelThumbnail } from '../src/tunnel-thumbnails.mjs';
import { articleView, blogIndex, home, layout, listing, markdown, newsIndex } from '../src/views.mjs';
import { distributeRings, isSoftwareRenderer } from '../public/news-tunnel-3d.js';
import { hasVerifiedTunnelPhoto, tunnelDeckNeeds } from '../public/tunnel-photo-rights.js';

test('agent edits return actionable validation errors for editorial constraints', async () => {
  for (const constraint of ['agent_unique_prose', 'agent_unique_sources', 'agent_news_evidence']) {
    const store = createStore(null, { query: async () => {
      throw Object.assign(new Error('Constraint failed'), { code: '23514', constraint });
    } });
    await assert.rejects(store.updateAgentArticle('fixture-key', 'story', { body: 'New text' }),
      (error) => error.status === 422 && /before updating/.test(error.message));
  }
});

test('automated published edits retain evidence checks while human edits and unchanged bodies remain possible', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role openblog_runtime; create schema blog; ' +
      'create table blog.posts (status text, section text, agent_key_id text, body text, sources jsonb);');
    for (const file of ['202612160003_agent_unique_prose.sql', '202612160006_agent_news_multiple_citations.sql',
      '202612160009_agent_published_prose.sql']) {
      await db.exec(await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'));
    }
    const sources = [{ url: 'https://one.example/a' }, { url: 'https://two.example/b' }, { url: 'https://three.example/c' }];
    await db.query('insert into blog.posts values ($1, $2, null, $3, $4::jsonb)',
      ['published', 'news', 'Legacy body', JSON.stringify(sources)]);
    const update = (body) => db.query('update blog.posts set body = $1', [body]);
    await assert.rejects(update('No citations'), /two distinct listed sources/);
    const paragraph = 'A substantial paragraph with enough words to require editorial review. '.repeat(3).trim();
    await assert.rejects(update(paragraph + '\n\n' + paragraph), /repeated substantial paragraphs/);
    await update('First claim [1]. Second claim [2].');
    await update('First claim [1]. Second claim [2].');
    await db.exec("begin; select set_config('openblog.user_id', 'editor', true);");
    await update('Human editorial correction');
    await db.exec('commit');
    await assert.rejects(update('Another uncited automated edit'), /two distinct listed sources/);
    await db.query('update blog.posts set sources = $1::jsonb', [JSON.stringify(sources.slice(0, 2))]);
    await assert.rejects(update('Claims [1] and [2].'), /three distinct article sources/);
  } finally { await db.close(); }
});

test('agent news publication requires two distinct listed prose citations', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role openblog_runtime; create schema blog;');
    await db.exec('create table blog.posts (status text, section text, agent_key_id text, body text, sources jsonb);');
    await db.exec(await readFile(new URL('../supabase/migrations/202612160006_agent_news_multiple_citations.sql', import.meta.url), 'utf8'));
    await db.exec('create trigger evidence before update of status on blog.posts for each row execute function blog.check_agent_news_evidence();');
    const sources = JSON.stringify([{ url: 'https://one.example/a' }, { url: 'https://two.example/b' }]);
    for (const [body, expected] of [
      ['First [1]. Second [2].', true],
      ['First [1]. Again [1].', false],
      ['First [1]. Missing [999].', false],
      ['First [1]. [Second](https://two.example/b).', true],
      ['First [1]. \`example [2]\`.', false],
      ['First [1].\n\`\`\`js\n[2]\n\`\`\`', false],
      ['First [1].\n~~~\n[2]\n~~~', false],
      ['First [1]. [2](https://other.example/).', false],
    ]) {
      const result = await db.query('select blog.agent_news_citations_sufficient($1, $2::jsonb) as ok', [body, sources]);
      assert.equal(result.rows[0].ok, expected, body);
    }
    await db.exec('grant usage on schema blog to openblog_runtime; grant select, insert, update on blog.posts to openblog_runtime; set role openblog_runtime;');
    await db.query("insert into blog.posts values ('draft', 'news', 'agent', $1, $2::jsonb)", ['First [1].', sources]);
    await assert.rejects(db.exec("update blog.posts set status = 'published'"), /two distinct listed sources/);
    await db.exec("update blog.posts set body = 'First [1]. Second [2].', status = 'published'");
    assert.equal((await db.query('select status from blog.posts')).rows[0].status, 'published');
  } finally {
    await db.close();
  }
});

test('homepage shares concurrent public editorial reads and retries failures', async (t) => {
  let reads = 0;
  let fail = true;
  const store = { ...createStore(), articles: async () => {
    reads++;
    if (fail) throw new Error('Temporary outage');
    return [];
  }, popularArticles: async () => [] };
  const app = createApp({ store, auth: null, origin: 'https://blog.example' });
  const base = await listen(app);
  t.after(() => close(app));
  assert.equal((await fetch(base + '/')).status, 500);
  fail = false;
  reads = 0;
  const responses = await Promise.all(Array.from({ length: 8 }, () => fetch(base + '/')));
  assert.ok(responses.every((response) => response.status === 200));
  await Promise.all(responses.map((response) => response.text()));
  assert.equal(reads, 3, 'one query per section across concurrent requests');
});

test('editor forms preserve source titles and reject unverified replacement of credited covers', async (t) => {
  const prior = { cover_url: '/media/cover.jpg', cover_credit: { creator: 'Photographer' },
    sources: [{ url: 'https://example.org/report', title: 'Original report title' }] };
  let saved;
  const store = { demo: false, membership: async () => ({ role: 'editor' }),
    publishedForEditor: async () => prior, updatePublished: async (_user, slug, input) => {
      saved = input; return { slug };
    } };
  const app = createApp({ store, auth: { user: async () => ({ id: 'editor' }) }, origin: 'https://blog.example' });
  const base = await listen(app);
  t.after(() => close(app));
  const fields = { section: 'news', title: 'Report', summary: 'Summary', body: 'Body',
    cover_url: prior.cover_url, cover_alt: 'Cover', source_urls: 'https://example.org/report' };
  const submit = () => fetch(base + '/account/articles/report', { method: 'POST', redirect: 'manual',
    headers: { Origin: 'https://blog.example' }, body: new URLSearchParams(fields) });
  assert.equal((await submit()).status, 303);
  assert.equal(saved.sources[0].title, 'Original report title');
  saved = null;
  fields.cover_url = '/media/other.jpg';
  assert.equal((await submit()).status, 400);
  assert.equal(saved, null);
  fields.cover_url = prior.cover_url;
  fields.locations = '{"name":"unfinished"';
  const invalid = await submit();
  assert.equal(invalid.status, 400);
  assert.match(await invalid.text(), /\{&quot;name&quot;:&quot;unfinished&quot;/);
  assert.equal(saved, null);
});

test('articles with invalid dates remain readable without publishing invalid schema dates', async (t) => {
  const store = createStore();
  const [original] = await store.articles({ limit: 1 });
  const article = { ...original, published_at: 'invalid', updated_at: null };
  const app = createApp({ store: { ...store, demo: false, article: async () => article }, auth: null, origin: 'https://blog.example' });
  const base = await listen(app);
  t.after(() => close(app));
  const response = await fetch(base + '/articles/' + article.slug);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.doesNotMatch(html, /article:published_time|article:modified_time|Invalid Date/);
  const schema = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
  const entry = schema['@graph'].find((item) => item['@type'] === 'BlogPosting' || item['@type'] === 'NewsArticle');
  assert.ok(entry);
  assert.equal(entry.datePublished, undefined);
  assert.equal(entry.dateModified, undefined);
});

test('news cards omit invalid publication timestamps without breaking the page', () => {
  const article = { ...editorialFixture('invalid-date', '/media/example.jpg'), section: 'news', published_at: 'invalid' };
  const html = newsIndex([article], { page: 1, more: false });
  assert.match(html, /invalid-date/);
  assert.doesNotMatch(html, /Invalid Date|datetime="invalid"/);
});

test('public byline URLs round trip and reject unsafe names', () => {
  for (const name of ['OpenBlog Editorial', 'José O’Neil', 'A & B']) {
    assert.equal(readBylinePath(bylinePath(name)), name);
  }
  for (const name of ['..', 'A/B', 'A\\B', ' bad', '\ud800', 'A\nB']) assert.equal(bylinePath(name), null);
  assert.equal(readBylinePath('/authors/%E0%A4'), null);
  assert.equal(bylineEntity('OpenBlog Editorial', 'https://blog.example')['@type'], 'Organization');
});

test('sitemap indexes expose bounded root-level shards without external URLs', async (t) => {
  assert.equal(sitemapPlan({ articles: 100, authors: 2, topics: 3 }, 12), null);
  const inventory = { articles: 50001, authors: 1001, topics: 1001 };
  const plan = sitemapPlan(inventory, 12);
  assert.equal(sitemapShardSize, 10000);
  assert.ok(plan.some(([kind, page]) => kind === 'articles' && page === 6));
  assert.match(sitemapIndex('https://blog.example', plan), /https:\/\/blog\.example\/sitemap-articles-6\.xml/);
  const xml = sitemapUrlSet('https://blog.example', [
    { path: '/articles/a', updated_at: '2026-12-01' }, { path: '//evil.example/' },
    { path: '/\\\\evil.example/' }, { path: '/articles/b', updated_at: 'invalid' },
  ]);
  assert.match(xml, /<lastmod>2026-12-01T00:00:00.000Z<\/lastmod>/);
  assert.doesNotMatch(xml, /evil\.example|Invalid Date/);
  const store = { ...createStore(), demo: false, sitemapInventory: async () => inventory,
    sitemapPage: async (kind, page) => kind === 'articles' && page === 6
      ? [{ slug: 'last-story', updated_at: '2026-12-01' }] : [] };
  const app = createApp({ store, auth: null, origin: 'https://blog.example' });
  const base = await listen(app);
  t.after(() => close(app));
  assert.match(await (await fetch(base + '/sitemap.xml')).text(), /<sitemapindex/);
  assert.match(await (await fetch(base + '/sitemap-articles-6.xml')).text(), /\/articles\/last-story/);
  assert.match(await (await fetch(base + '/sitemap-pages.xml')).text(), /https:\/\/blog\.example\//);
  assert.equal((await fetch(base + '/sitemap-articles-7.xml')).status, 404);
});

test('agent index exposes bounded safe Markdown links and public discovery metadata', async (t) => {
  const story = { slug: 'safe-story', section: 'news', title: 'A ](bad)\n# injected', summary: 'A report',
    published_at: '2026-12-01T00:00:00Z' };
  const index = buildAgentIndex('https://blog.example', { news: [
    story, story, { ...story, slug: '../private' }, { ...story, section: 'teaching', slug: 'wrong-section' },
    ...Array.from({ length: 12 }, (_, i) => ({ ...story, slug: 'story-' + i })),
  ] });
  assert.equal((index.match(/\/markdown\)/g) ?? []).length, 8);
  assert.match(index, /https:\/\/blog\.example\/articles\/safe-story\/markdown/);
  assert.doesNotMatch(index, /\.\.\/private|wrong-section|\n# injected/);
  const store = { ...createStore(), demo: false, articles: async ({ section }) => section === 'news' ? [story] : [] };
  const app = createApp({ store, auth: null, origin: 'https://blog.example' });
  const base = await listen(app);
  t.after(() => close(app));
  const response = await fetch(base + '/llms.txt');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/plain/);
  assert.match(await response.text(), /## Recent news/);
  assert.equal((await fetch(base + '/llms.txt', { method: 'HEAD' })).status, 200);
  const home = await (await fetch(base + '/')).text();
  assert.match(home, /rel="describedby"[^>]*href="\/llms\.txt"/);
});

test('topic archives separate sections and only index substantial coverage', async (t) => {
  const path = topicPath('news', 'AI & security');
  assert.deepEqual(readTopicPath(path), { section: 'news', topic: 'AI & security' });
  assert.equal(topicPath('unknown', 'AI'), null);
  assert.equal(topicPath('news', 'General news'), null);
  assert.equal(readTopicPath('/topics/news/%2F'), null);
  const item = { slug: 'example', title: 'Example', summary: 'A report', section: 'news',
    topic: 'AI & security', published_at: '2026-12-01T00:00:00Z' };
  const store = { ...createStore(), demo: false,
    articles: async ({ section, topic }) => section === 'news' && topic === 'AI & security' ? [item, item, item] : topic === 'Small' ? [item] : [],
    publicTopics: async () => [{ section: 'news', topic: 'AI & security', article_count: 3 }],
    publicBylines: async () => [], sitemap: async () => [] };
  const app = createApp({ store, auth: null, origin: 'https://blog.example' });
  const base = await listen(app);
  t.after(() => close(app));
  const html = await (await fetch(base + path)).text();
  assert.match(html, /index,follow,max-image-preview:large/);
  assert.match(html, /CollectionPage/);
  const directory = await (await fetch(base + '/topics')).text();
  assert.match(directory, /Browse topics/);
  assert.match(directory, /href="\/topics\/news\/AI%20%26%20security"/);
  assert.match(directory, /3 articles/);
  assert.match(await (await fetch(base + topicPath('news', 'Small'))).text(), /noindex,follow/);
  assert.equal((await fetch(base + topicPath('teaching', 'AI & security'))).status, 404);
  assert.match(await (await fetch(base + '/sitemap.xml')).text(), /\/topics\/news\/AI%20%26%20security/);
  assert.match(await (await fetch(base + '/sitemap.xml')).text(), /<loc>https:\/\/blog\.example\/topics<\/loc>/);
});

test('empty topic directories stay out of the sitemap', async (t) => {
  const store = { ...createStore(), demo: false, sitemap: async () => [],
    publicBylines: async () => [], publicTopics: async () => [] };
  const app = createApp({ store, auth: null, origin: 'https://blog.example' });
  const base = await listen(app);
  t.after(() => close(app));
  assert.match(await (await fetch(base + '/topics')).text(), /noindex,follow/);
  assert.doesNotMatch(await (await fetch(base + '/sitemap.xml')).text(), /<loc>https:\/\/blog\.example\/topics<\/loc>/);
});

test('byline archives paginate, use canonical metadata and appear in the sitemap', async (t) => {
  const name = 'A & B';
  const item = { slug: 'example', title: 'Example', summary: 'A report', section: 'news', topic: 'World',
    author_name: name, published_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z' };
  const store = { ...createStore(), demo: false,
    articlesByByline: async (credit, { offset }) => credit === name ? (offset ? [item] : Array(13).fill(item)) : [],
    publicBylines: async () => [{ name, updated_at: item.updated_at }], sitemap: async () => [] };
  const app = createApp({ store, auth: null, origin: 'https://blog.example' });
  const base = await listen(app);
  t.after(() => close(app));
  const path = bylinePath(name);
  const html = await (await fetch(base + path + '?page=2')).text();
  assert.match(html, /Articles by A &amp; B/);
  assert.match(html, /canonical" href="https:\/\/blog.example\/authors\/A%20%26%20B\?page=2"/);
  assert.match(html, /CollectionPage/);
  assert.match(await (await fetch(base + '/sitemap.xml')).text(), /\/authors\/A%20%26%20B/);
  assert.equal((await fetch(base + '/authors/unknown')).status, 404);
  assert.equal((await fetch(base + '/authors/%2F')).status, 404);
});

test('web vitals accept only bounded anonymous measurements and estimate p75', () => {
  const input = { metric: 'LCP', page: 'article', device: 'mobile', value: 2100 };
  assert.deepEqual(parseVital(input), { metric: 'LCP', page: 'article', device: 'mobile', bucket: 4 });
  for (const invalid of [{ ...input, url: '/secret' }, { ...input, metric: {} }, { ...input, value: -1 },
    { ...input, value: Infinity }, { ...input, value: 600001 }, { ...input, page: 'private' },
    { ...input, metric: 'CLS', value: 11 }, null]) assert.equal(parseVital(invalid), null);
  assert.deepEqual(percentileUpperBound('LCP', [{ bucket: 2, samples: '3' }, { bucket: 4, samples: '1' }]),
    { samples: 4, upperBound: 1500 });
  assert.equal(percentileUpperBound('INP', []), null);
});

test('web vitals are opt-in, origin checked, and reject extra fields', async (t) => {
  const recorded = [];
  const store = { ...createStore(), demo: false, recordWebVital: async (value) => { recorded.push(value); return true; } };
  const app = createApp({ store, auth: null, origin: 'https://blog.example', webVitalsEnabled: true });
  const base = await listen(app);
  t.after(() => close(app));
  assert.match(await (await fetch(base + '/about')).text(), /src="\/vitals.js/);
  assert.equal((await fetch(base + '/vendor/web-vitals.js')).status, 200);
  const post = (body, origin = 'https://blog.example') => fetch(base + '/vitals', {
    method: 'POST', headers: { 'Content-Type': 'application/json', origin }, body: JSON.stringify(body),
  });
  const input = { metric: 'CLS', page: 'news', device: 'desktop', value: 0.08 };
  assert.equal((await post(input, 'https://evil.example')).status, 403);
  assert.equal((await post({ ...input, url: '/private' })).status, 400);
  assert.equal((await post(input)).status, 204);
  assert.deepEqual(recorded, [{ metric: 'CLS', page: 'news', device: 'desktop', bucket: 4 }]);
  const off = createApp({ store, auth: null, origin: 'https://blog.example' });
  const offBase = await listen(off);
  t.after(() => close(off));
  assert.doesNotMatch(await (await fetch(offBase + '/about')).text(), /src="\/vitals.js/);
  assert.equal((await fetch(offBase + '/vendor/web-vitals.js')).status, 404);
});

test('web vital histogram migration restricts roles and aggregates samples', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role openblog_runtime; create schema blog;');
    await db.exec(await readFile(new URL('../supabase/migrations/202612150003_web_vitals.sql', import.meta.url), 'utf8'));
    const store = createStore(null, { query: (sql, values) => db.query(sql, values) });
    const vital = parseVital({ metric: 'INP', page: 'home', device: 'mobile', value: 175 });
    await store.recordWebVital(vital);
    await store.recordWebVital(vital);
    assert.equal((await db.query('select samples from blog.web_vital_histogram')).rows[0].samples, 2);
    assert.equal((await db.query("select has_table_privilege('anon', 'blog.web_vital_histogram', 'select') as allowed")).rows[0].allowed, false);
    assert.equal((await db.query("select relrowsecurity from pg_class where oid = 'blog.web_vital_histogram'::regclass")).rows[0].relrowsecurity, true);
  } finally { await db.close(); }
});

test('cover cache inventory is bounded, resumable, and ignores unrelated files', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'openblog-cover-inventory-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first = 'a'.repeat(64) + '-cover.jpg';
  const second = 'commons-' + 'b'.repeat(64) + '-cover.webp';
  await mkdir(join(directory, 'covers'));
  await writeFile(join(directory, first), 'fixture');
  await writeFile(join(directory, 'covers', second), 'fixture');
  await writeFile(join(directory, 'unrelated.jpg'), 'ignored');
  assert.deepEqual((await listCoverNames(directory)).names, [first, second]);
  const page = await warmCoverVariants({ directory, limit: 1 });
  assert.equal(page.mode, 'inventory');
  assert.equal(page.nextAfter, first);
  assert.equal((await warmCoverVariants({ directory, after: first, limit: 1 })).nextAfter, null);
  await assert.rejects(warmCoverVariants({ directory, after: '../bad' }), /valid cover filename/);
  await assert.rejects(warmCoverVariants({ directory, limit: 0 }), /limit/);
});

test('share cache warming is opt-in and leaves inventory read-only', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'openblog-share-warm-'));
  const name = 'c'.repeat(64) + '-cover.webp';
  const source = join(directory, name);
  const key = createHash('sha256').update(source).digest('hex');
  t.after(async () => {
    for (const suffix of ['', '-cover-360', '-cover-720', '-cover-1200', '-share-16x9', '-share-4x3', '-share-1x1']) {
      await unlink(join(tmpdir(), 'openblog-tunnel-v1', key + suffix + '.webp')).catch(() => {});
    }
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(source, await sharp({ create: { width: 320, height: 200, channels: 3, background: '#234567' } }).webp().toBuffer());
  assert.equal((await warmCoverVariants({ directory, includeShare: true })).variants, 0);
  assert.equal((await warmCoverVariants({ directory, execute: true })).variants, 4);
  const result = await warmCoverVariants({ directory, execute: true, includeShare: true });
  assert.equal(result.variants, 7);
  assert.deepEqual(result.failures, []);
});

test('RSS feeds escape and order content and expose separate public archives', async () => {
  const articles = [
    { slug: 'older', title: 'Older', summary: 'Older summary', section: 'teaching', published_at: '2026-12-01T00:00:00Z' },
    { slug: 'newer', title: 'A & B <report>', summary: 'A\u0001 summary', author_name: 'A & B', section: 'news', published_at: '2026-12-02T00:00:00Z' },
    { slug: 'newer', title: 'Duplicate', published_at: '2025-01-01' },
    { slug: '../bad', title: 'Invalid', published_at: '2026-12-03' },
    { slug: 'bad-date', title: 'Invalid', published_at: 'not a date' },
  ];
  const xml = buildRssFeed('https://blog.example', articles, { title: 'News', path: '/news/rss.xml', homePath: '/news' });
  assert.match(xml, /A &amp; B &lt;report&gt;/);
  assert.match(xml, /<link>https:\/\/blog\.example\/news<\/link>/);
  assert.match(xml, /href="https:\/\/blog\.example\/news\/rss\.xml"/);
  assert.match(xml, /<dc:creator>A &amp; B<\/dc:creator>/);
  assert.doesNotMatch(xml, /\u0001|Duplicate|bad-date|\.\.\/bad/);
  assert.equal((xml.match(/<item>/g) || []).length, 2);
  assert(xml.indexOf('/articles/newer') < xml.indexOf('/articles/older'));
  const store = { demo: false, async articles({ section, blogOnly }) {
    return articles.slice(0, 2)
      .filter((item) => section ? item.section === section : blogOnly ? item.section !== 'news' : true);
  } };
  const server = createApp({ store, auth: null, origin: 'https://blog.example' });
  const base = await listen(server);
  try {
    for (const [path, present, absent] of [['/news/rss.xml', 'newer', 'older'], ['/blogs/rss.xml', 'older', 'newer']]) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /application\/rss\+xml/);
      const feed = await response.text();
      assert(feed.includes('/articles/' + present));
      assert(!feed.includes('/articles/' + absent));
      assert.equal((await fetch(base + path, { method: 'HEAD' })).status, 200);
    }
  } finally { await close(server); }
});

test('organization structured data references the published 512px brand logo', async () => {
  const result = buildPageSeo({
    origin: 'https://blog.example.org', path: '/', title: 'OpenBlog',
    description: 'News and guides', schema: { '@type': 'WebSite' }, demo: false,
  });
  const organization = result.metadata['@graph'].find((entry) => entry['@type'] === 'Organization');
  assert.equal(organization.logo.url, 'https://blog.example.org/openblog-logo.png');
  const image = await sharp(await readFile(new URL('../public/openblog-logo.png', import.meta.url))).metadata();
  assert.equal(image.format, 'png');
  assert.equal(image.width, organization.logo.width);
  assert.equal(image.height, organization.logo.height);
  assert.ok(image.width >= 112);
});

test('bundled editorial artwork has responsive, bounded and revalidated variants', async (t) => {
  const store = createStore();
  const app = createApp({ store, auth: null, origin: 'http://localhost:3100' });
  const base = await listen(app);
  t.after(async () => { await close(app); await store.close(); });
  const homeHtml = await (await fetch(base + '/')).text();
  assert.match(homeHtml, /\/cover-variant\/360\/editorial-servers\.webp 360w/);
  const response = await fetch(base + '/cover-variant/360/editorial-servers.webp');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/webp');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).width, 360);
  for (const path of ['/cover-variant/360/unknown.webp', '/cover-variant/361/editorial-servers.webp',
    '/cover-variant/360/mark.png']) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
  const newsHtml = await (await fetch(base + '/news')).text();
  assert.match(newsHtml, /<section class="news-card-grid news-loaded-grid" data-edition-feed aria-label="More news">/);
});

test('public HTML compresses while credentials and query responses remain uncompressed', async (t) => {
  const store = createStore();
  const app = createApp({ store, auth: null, origin: 'http://localhost:3100' });
  const base = await listen(app);
  t.after(async () => { await close(app); await store.close(); });
  const identity = await fetch(base + '/news', { headers: { 'Accept-Encoding': 'identity' } });
  const html = await identity.text();
  assert.equal(identity.headers.get('content-encoding'), null);
  assert.match(identity.headers.get('vary'), /Accept-Encoding/i);
  for (const encoding of ['gzip', 'br']) {
    const compressed = await fetch(base + '/news', { headers: { 'Accept-Encoding': encoding } });
    assert.equal(compressed.headers.get('content-encoding'), encoding);
    assert.ok(Number(compressed.headers.get('content-length')) < Buffer.byteLength(html));
    assert.equal(await compressed.text(), html);
  }
  for (const [path, extra] of [['/news', { cookie: 'session=example' }], ['/news', { authorization: 'Bearer example' }],
    ['/news?place=London', {}], ['/account', {}]]) {
    const response = await fetch(base + path, { headers: { 'Accept-Encoding': 'gzip', ...extra } });
    assert.equal(response.headers.get('content-encoding'), null, path);
    await response.text();
  }
});

test('news card titles and place links remain separate in the parsed document', () => {
  const location = { name: 'London', country: 'United Kingdom', context: 'The report concerns London.',
    latitude: 51.5, longitude: -.12, verified: true, source_url: 'https://example.org/report' };
  const stories = ['lead', 'brief', 'card', 'other'].map((slug) => ({ ...editorialFixture(slug, '/media/example.jpg', 'news'),
    sources: [{ url: location.source_url }], locations: [location] }));
  const root = parseFragment(newsIndex(stories, { page: 1, more: false }));
  const descendants = (node) => [node, ...(node.childNodes ?? []).flatMap(descendants)];
  const attr = (node, name) => node.attrs?.find((item) => item.name === name)?.value || '';
  const nodes = descendants(root);
  for (const story of stories) {
    const link = nodes.find((node) => node.tagName === 'a' && attr(node, 'href') === '/articles/' + story.slug);
    assert.ok(link, story.slug + ' story link');
    assert.ok(descendants(link).some((node) => ['h2', 'h3'].includes(node.tagName)), story.slug + ' linked title');
    assert.ok(!descendants(link).some((node) => node !== link && node.tagName === 'a'));
  }
  assert.equal(nodes.filter((node) => node.tagName === 'a' && attr(node, 'href') === '/news?place=London%2C%20United%20Kingdom').length, stories.length);
});

test('filtered news preserves its canonical page and internal search stays out of the index', () => {
  const options = { origin: 'https://blog.naborajs.me', title: 'News', description: 'News reports.', demo: false };
  const filtered = buildPageSeo({ ...options, path: '/news?utm_source=example&page=2&place=New%20Delhi' });
  assert.equal(filtered.absolute, 'https://blog.naborajs.me/news?place=New+Delhi&page=2');
  assert.equal(filtered.indexable, false);
  assert.equal(filtered.followOnly, true);
  const page = layout({ origin: options.origin, demo: false }, { ...options, path: '/news?place=London', content: '' });
  assert.match(page, /name="robots" content="noindex,follow"/);
  const search = buildPageSeo({ ...options, path: '/search?q=private+query&page=2' });
  assert.equal(search.absolute, 'https://blog.naborajs.me/search');
  assert.equal(search.indexable, false);
  assert.equal(search.followOnly, true);
  const archive = buildPageSeo({ ...options, path: '/news?page=2&utm_source=example' });
  assert.equal(archive.absolute, 'https://blog.naborajs.me/news?page=2');
  assert.equal(archive.indexable, true);
  assert.equal(buildPageSeo({ ...options, path: '/news?place=London', demo: true }).followOnly, false);
});

test('responsive cover preloads match the image candidates and skip external covers', () => {
  const hash = 'a'.repeat(64);
  const lead = { ...editorialFixture('preload-news', `/media/${hash}-cover.jpg`), section: 'news' };
  const render = (preloadCover) => layout({ origin: 'https://blog.naborajs.me', demo: false }, {
    title: 'OpenBlog', description: 'News and guides.', path: '/', active: 'home', preloadCover, content: home([], [preloadCover]),
  });
  const page = render(lead);
  const preload = /<link rel="preload" as="image"[^>]*imagesrcset="([^"]+)" imagesizes="([^"]+)" fetchpriority="high">/.exec(page);
  const image = /class="cover home-feature-cover"><img[^>]*srcset="([^"]+)" sizes="([^"]+)"/.exec(page);
  assert.ok(preload && image);
  assert.equal(preload[1], image[1]);
  assert.equal(preload[2], image[2]);
  assert.ok(page.includes('href="/cover-variant/720/' + hash + '-cover.jpg"'));
  assert.ok(page.includes('src="/cover-variant/720/' + hash + '-cover.jpg"'));
  assert.ok(page.includes('data-cover-original="/media/' + hash + '-cover.jpg"'));
  assert.doesNotMatch(render({ ...lead, cover_url: 'https://example.org/cover.jpg' }), /<link rel="preload" as="image"/);
});

const alice = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'alice@example.test' };
const ed = { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'editor@example.test' };
const extra = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'extra@example.test' };
const actors = [alice, ed, extra];
const sample = {
  section: 'teaching', title: 'How publishing works', topic: 'Supabase', summary: 'An answer with references.',
  body: '## The answer\n\nPublished text belongs here.',
  sources: [{ title: 'Example', url: 'https://example.org/' }],
};
const strictSample = {
  section: 'teaching', title: 'A checked example article', summary: 'A sourced article used to exercise the automatic publishing gate.',
  topic: 'Publishing',
  body: '## Direct answer\n\n' + Array(700).fill('evidence').join(' ') +
    '\n\n## What the sources establish\n\nThe sources are deliberately distinct for this test.\n\n### Limits\n\nThis fixture does not claim real-world facts.',
  cover_url: 'https://blog.naborajs.me/media/covers/commons-' + 'a'.repeat(64) + '-cover.jpg',
  cover_alt: 'A simple illustration for a test article about publishing.',
  sources: [
    { title: 'Primary source one', url: 'https://publisher-one.example.org/report' },
    { title: 'Primary source two', url: 'https://publisher-two.example.net/documentation' },
    { title: 'Independent reference', url: 'https://publisher-three.example.com/analysis' },
  ],
};
const coverCredit = (hash) => ({
  provider: 'Wikimedia Commons', creator: 'Example photographer', license: 'CC BY 4.0',
  source_url: 'https://commons.wikimedia.org/wiki/File:Example_photo.jpg',
  license_url: 'https://creativecommons.org/licenses/by/4.0/', sha256: hash,
  media_type: 'photograph', visual_review: 'A real exterior photograph with no generated overlays.',
  relevance: 'The visible network equipment matches the article topic and is not a generic illustration.',
});
const editorialFixture = (slug, coverUrl, section = 'teaching') => ({
  slug, section, title: `A useful guide: ${slug}`, topic: 'Editorial design',
  summary: 'A short, source-backed description for this image-led feature.',
  published_at: '2026-12-09T05:00:00Z', cover_url: coverUrl,
  cover_alt: 'A real photograph related to the guide topic.', cover_credit: coverCredit('a'.repeat(64)),
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
function close(server) {
  server.closeIdleConnections();
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test('authentication never forwards credentials or API keys through redirects', async (t) => {
  let received = 0;
  const sink = createServer((req, res) => { received++; res.end('{}'); });
  const sinkUrl = await listen(sink);
  t.after(() => close(sink));
  const provider = createServer((req, res) => {
    res.writeHead(307, { Location: sinkUrl + '/capture' });
    res.end();
  });
  const providerUrl = await listen(provider);
  t.after(() => close(provider));
  const auth = createAuth(providerUrl, 'test-public-key', 'https://blog.example');
  await assert.rejects(auth.login({ setHeader() {} }, 'test@example.org', 'test-password'));
  assert.equal(received, 0);
});

test('session completion verifies once and rejects mismatched refreshed identities', async (t) => {
  let checks = 0;
  let refreshedId = 'owner';
  const provider = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/auth/v1/user') {
      checks++;
      return res.end(JSON.stringify({ id: 'owner' }));
    }
    res.end(JSON.stringify({ user: { id: refreshedId }, access_token: 'access', refresh_token: 'refresh' }));
  });
  const url = await listen(provider);
  t.after(() => close(provider));
  const auth = createAuth(url, 'fixture-key', 'https://blog.example');
  const headers = [];
  const response = { setHeader: (...args) => headers.push(args) };
  assert.equal(await auth.completeSession(response, 'access', 'refresh'), true);
  assert.equal(checks, 1);
  assert.equal(headers.length, 1);
  refreshedId = 'other';
  assert.equal(await auth.completeSession(response, 'access', 'refresh'), false);
  assert.equal(checks, 2);
  assert.equal(headers.length, 1);
});

test('public articles remain readable and private-cache safe when auth is unavailable', async (t) => {
  const store = createStore();
  const articles = await store.articles({ limit: 1 });
  const app = createApp({ store, auth: { user: async () => { throw new Error('Provider unavailable'); } },
    origin: 'http://localhost:3100' });
  const base = await listen(app);
  t.after(() => close(app));
  const response = await fetch(base + '/articles/' + articles[0].slug, { headers: { cookie: 'ob_access=expired' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.match(await response.text(), /Sign in to like|article-header/);
});
const sessionCookie = (email) => 'ob_access=' + actors.find((user) => user.email === email).id;

test('static compression negotiates accepted encodings and identity', () => {
  assert.equal(staticEncoding('br, gzip'), 'br');
  assert.equal(staticEncoding('br;q=0, gzip;q=0.8'), 'gzip');
  assert.equal(staticEncoding('gzip;q=0, br;q=0'), null);
  assert.equal(staticEncoding('br;q=0.4, identity;q=1'), null);
  assert.equal(staticEncoding('*;q=0.5, br;q=0'), 'gzip');
});

test('public link audit follows sitemap indexes and refuses redirects outside its origin', async () => {
  let inventoryFailures = 0;
  let allowExternalRedirect = false;
  let invalidCanonical = false;
  let reuseSecondCover = false;
  let invalidCoverCredit = false;
  let missingCoverAsset = false;
  let includeStoryLocation = false;
  let invalidStoryLocation = false;
  let incompleteStoryLocation = false;
  let invalidStoryLocationSource = false;
  let missingNewsTitle = false;
  let staleNewsPublicationDate = false;
  let externalTargetRequested = false;
  let origin = '';
  let canaryOrigin = '';
  const canary = createServer((_request, response) => {
    externalTargetRequested = true;
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('The audit must never reach this different origin.');
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url, origin);
    const send = (type, body, status = 200) => {
      response.writeHead(status, { 'content-type': type });
      response.end(body);
    };
    const page = (path, title, body) => send('text/html', `<!doctype html><html lang="en"><head>
      <title>${title} | OpenBlog</title><meta name="description" content="${title} explains this example page and its context.">
      <meta name="robots" content="index,follow"><link rel="canonical" href="${origin}${invalidCanonical && path === '/one' ? '/two' : path}">
      <meta property="og:type" content="article"><script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsArticle","headline":"${title}","datePublished":"2026-12-12T10:00:00+05:30","author":{"@type":"Person","name":"OpenBlog test"},"image":["${origin}/cover.jpg"]}</script>
      </head><body>${body}</body></html>`);
    if (url.pathname === '/robots.txt') return send('text/plain', `User-agent: *\nSitemap: ${origin}/sitemap.xml\nSitemap: /news-sitemap.xml\n`);
    if (url.pathname === '/sitemap.xml') return send('application/xml', `<sitemapindex><sitemap><loc>${origin}/pages.xml</loc></sitemap></sitemapindex>`);
    if (url.pathname === '/pages.xml') return send('application/xml', `<urlset><url><loc>${origin}/one</loc></url><url><loc>${origin}/two</loc></url></urlset>`);
    if (url.pathname === '/news-sitemap.xml') {
      const publishedAt = new Date(Date.now() - (staleNewsPublicationDate ? 48 * 60 * 60 * 1000 + 1000 : 0)).toISOString();
      return send('application/xml', `<?xml version="1.0" encoding="UTF-8"?>
        <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
          xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
          <url><loc>${origin}/one</loc><news:news><news:publication><news:name>OpenBlog</news:name>
            <news:language>en</news:language></news:publication><news:publication_date>${publishedAt}</news:publication_date>
            <news:title>${missingNewsTitle ? '' : 'One'}</news:title></news:news></url>
        </urlset>`);
    }
    if (url.pathname === '/api/v1/articles') {
      if (inventoryFailures !== 0) {
        if (inventoryFailures > 0) inventoryFailures--;
        return send('application/json', '{}', 503);
      }
      const firstHash = 'a'.repeat(64);
      const secondHash = 'b'.repeat(64);
      const coverCredit = (sha256) => ({ provider: 'Wikimedia Commons', creator: 'OpenBlog test', license: 'CC BY 4.0',
        source_url: 'https://commons.wikimedia.org/wiki/File:Example.jpg', license_url: 'https://creativecommons.org/licenses/by/4.0/',
        sha256, media_type: 'photograph', visual_review: 'A verified test photograph.', relevance: 'A test article cover.' });
      const storyLocations = includeStoryLocation ? [{ name: 'Kyiv',
        ...(incompleteStoryLocation ? {} : { country: 'Ukraine', context: 'The cited report places the incident in Kyiv.' }),
        latitude: invalidStoryLocation ? 91 : 50.4501, longitude: 30.5234, source_url: 'https://example.org/kyiv-report', verified: true }] : [];
      return send('application/json', JSON.stringify({ has_more: false, articles: [
        { slug: 'one', section: 'news', cover_url: `${origin}/media/${firstHash}-cover.jpg`, cover_alt: 'A news photograph.', cover_credit: coverCredit(firstHash), locations: storyLocations },
        { slug: 'two', section: 'teaching', cover_url: `${origin}/media/${reuseSecondCover ? firstHash : secondHash}-cover.jpg`, cover_alt: 'A teaching photograph.', cover_credit: invalidCoverCredit ? null : coverCredit(secondHash) },
      ] }));
    }
    if (url.pathname === '/api/v1/articles/one') return send('application/json', JSON.stringify({
      slug: 'one', sources: [{ title: 'Kyiv report', url: invalidStoryLocationSource
        ? 'https://example.org/another-report' : 'https://example.org/kyiv-report' }],
    }));
    if (/^\/media\/[a-f0-9]{64}-cover\.jpg$/.test(url.pathname)) {
      if (missingCoverAsset && url.pathname.includes('b'.repeat(64))) return send('text/plain', 'missing', 404);
      response.writeHead(206, { 'content-type': 'image/jpeg', 'content-range': 'bytes 0-0/1' });
      return response.end(Buffer.from([0xff]));
    }
    if (url.pathname === '/one') {
      const externalLink = allowExternalRedirect ? '<a href="/away">Away</a>' : '';
      return page('/one', 'One', `<main id="top"><a href="/two#section">Next</a><a href="/redirect">Redirect</a>${externalLink}</main>`);
    }
    if (url.pathname === '/two') return page('/two', 'Two', '<section id="section"><a href="/one#top">Back</a></section>');
    if (url.pathname === '/redirect') {
      response.writeHead(302, { location: '/two' });
      return response.end();
    }
    if (url.pathname === '/away') {
      response.writeHead(302, { location: `${canaryOrigin}/outside` });
      return response.end();
    }
    if (url.hostname === 'example.com') externalTargetRequested = true;
    return send('text/plain', 'missing', 404);
  });
  origin = await listen(server);
  canaryOrigin = await listen(canary);
  const script = fileURLToPath(new URL('../scripts/audit-public-links.mjs', import.meta.url));
  const runAudit = (jsonOnly = false) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      cwd: process.cwd(),
      env: { ...process.env, OPENBLOG_AUDIT_ORIGIN: origin, OPENBLOG_AUDIT_CONCURRENCY: '2', OPENBLOG_AUDIT_TIMEOUT_MS: '3000', OPENBLOG_AUDIT_JSON_ONLY: jsonOnly ? '1' : '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });

  try {
    const machine = await runAudit(true);
    assert.equal(machine.code, 0, machine.stderr + machine.stdout);
    const report = JSON.parse(machine.stdout);
    assert.equal(report.sitemapPages, 2);
    assert.deepEqual(report.failures, []);
    assert.equal(report.articleMedia.inventoryComplete, true);
    inventoryFailures = 1;
    const recovered = await runAudit(true);
    assert.equal(recovered.code, 0, recovered.stderr + recovered.stdout);
    assert.equal(JSON.parse(recovered.stdout).articleMedia.inventoryComplete, true);
    inventoryFailures = -1;
    const incomplete = await runAudit(true);
    assert.equal(incomplete.code, 1);
    const partialReport = JSON.parse(incomplete.stdout);
    assert.equal(partialReport.partial, true);
    assert.equal(partialReport.articleMedia.inventoryComplete, false);
    inventoryFailures = 0;
    const valid = await runAudit();
    assert.equal(valid.code, 0, valid.stderr + valid.stdout);
    assert.match(valid.stdout, /"sitemapPages": 2/);
    assert.match(valid.stdout, /"checkedSeoPages": 2/);
    assert.match(valid.stdout, /"checkedFragments": 2/);
    assert.match(valid.stdout, /"seoWarnings": \[\]/);
    assert.match(valid.stdout, /"publishedArticles": 2/);
    assert.match(valid.stdout, /"uniqueCoverAssets": 2/);
    assert.match(valid.stdout, /"incompleteRightsRecords": 0/);
    assert.match(valid.stdout, /"reusedCoverGroups": 0/);
    assert.match(valid.stdout, /"brokenCoverAssets": 0/);
    assert.match(valid.stdout, /"newsArticles": 1/);
    assert.match(valid.stdout, /"newsWithPlaceContext": 0/);
    assert.match(valid.stdout, /"newsWithoutPlaceContext": 1/);
    assert.match(valid.stdout, /"reason": "missing-locations"/);
    assert.match(valid.stdout, /"detailUrl": "http:\/\/127\.0\.0\.1:\d+\/api\/v1\/articles\//);
    missingNewsTitle = true;
    const missingNewsTitleAudit = await runAudit();
    assert.equal(missingNewsTitleAudit.code, 1, missingNewsTitleAudit.stderr + missingNewsTitleAudit.stdout);
    assert.match(missingNewsTitleAudit.stdout, /"issue": "title"/);
    missingNewsTitle = false;
    staleNewsPublicationDate = true;
    const staleNewsDateAudit = await runAudit();
    assert.equal(staleNewsDateAudit.code, 1, staleNewsDateAudit.stderr + staleNewsDateAudit.stdout);
    assert.match(staleNewsDateAudit.stdout, /"issue": "publication-date-window"/);
    staleNewsPublicationDate = false;
    includeStoryLocation = true;
    const locatedNews = await runAudit();
    assert.equal(locatedNews.code, 0, locatedNews.stderr + locatedNews.stdout);
    assert.match(locatedNews.stdout, /"newsWithPlaceContext": 1/);
    assert.match(locatedNews.stdout, /"placeContextCoveragePercent": 100/);
    invalidStoryLocationSource = true;
    const unreferencedPlace = await runAudit();
    assert.equal(unreferencedPlace.code, 1, unreferencedPlace.stderr + unreferencedPlace.stdout);
    assert.match(unreferencedPlace.stdout, /"kind": "story-location-source-mismatch"/);
    assert.match(unreferencedPlace.stdout, /"newsWithUnmatchedLocationSources": 1/);
    invalidStoryLocationSource = false;
    incompleteStoryLocation = true;
    const incompleteLocation = await runAudit();
    assert.equal(incompleteLocation.code, 0, incompleteLocation.stderr + incompleteLocation.stdout);
    assert.match(incompleteLocation.stdout, /"newsWithPlaceContext": 0/);
    assert.match(incompleteLocation.stdout, /"reason": "incomplete-context-or-evidence"/);
    incompleteStoryLocation = false;
    invalidStoryLocation = true;
    const invalidLocation = await runAudit();
    assert.equal(invalidLocation.code, 0, invalidLocation.stderr + invalidLocation.stdout);
    assert.match(invalidLocation.stdout, /"newsWithPlaceContext": 0/);
    assert.match(invalidLocation.stdout, /"newsWithoutPlaceContext": 1/);
    includeStoryLocation = false;
    invalidStoryLocation = false;
    invalidCanonical = true;
    const wrongCanonical = await runAudit();
    assert.equal(wrongCanonical.code, 1, wrongCanonical.stderr + wrongCanonical.stdout);
    assert.match(wrongCanonical.stdout, /"issue": "canonical-target"/);
    invalidCanonical = false;
    allowExternalRedirect = true;
    const blocked = await runAudit();
    assert.equal(blocked.code, 1, blocked.stderr + blocked.stdout);
    assert.match(blocked.stdout, /Audit refused a redirect outside the configured origin/);
    assert.equal(externalTargetRequested, false);
    allowExternalRedirect = false;
    invalidCoverCredit = true;
    const rightsWarning = await runAudit(true);
    assert.equal(rightsWarning.code, 0, rightsWarning.stderr + rightsWarning.stdout);
    assert.match(rightsWarning.stdout, /"incompleteRightsRecords": 1/);
    assert.match(rightsWarning.stdout, /"kind": "incomplete-photo-rights"/);
    assert.deepEqual(JSON.parse(rightsWarning.stdout).articleMedia.coverReviewQueue.map(({ slug, reasons }) => [slug, reasons]),
      [['two', ['incomplete-rights']]]);
    invalidCoverCredit = false;
    reuseSecondCover = true;
    const duplicateCover = await runAudit(true);
    assert.equal(duplicateCover.code, 0, duplicateCover.stderr + duplicateCover.stdout);
    assert.deepEqual(JSON.parse(duplicateCover.stdout).articleMedia.coverReviewQueue.map(({ slug, reasons }) => [slug, reasons]),
      [['one', ['reused-cover']], ['two', ['incomplete-rights', 'reused-cover']]]);
    assert.match(duplicateCover.stdout, /"reusedCoverGroups": 1/);
    assert.match(duplicateCover.stdout, /"articlesUsingReusedCovers": 2/);
    reuseSecondCover = false;
    missingCoverAsset = true;
    const brokenCover = await runAudit();
    assert.equal(brokenCover.code, 1, brokenCover.stderr + brokenCover.stdout);
    assert.match(brokenCover.stdout, /"kind": "cover-asset"/);
  } finally {
    await Promise.all([close(server), close(canary)]);
  }
});

test('software WebGL renderers select the canvas fallback', () => {
  assert.equal(isSoftwareRenderer('ANGLE (SwiftShader Device)'), true);
  assert.equal(isSoftwareRenderer('Mesa llvmpipe'), true);
  assert.equal(isSoftwareRenderer('AMD Radeon Graphics'), false);
  assert.equal(isSoftwareRenderer(null), false);
});

test('news tunnel rings carry every cover with consistent density and room for a long flight', () => {
  for (const count of [80, 120, 160, 276]) {
    const rings = distributeRings(count);
    assert.equal(rings.reduce((total, size) => total + size, 0), count);
    assert.ok(rings.length >= Math.round(count / 8) || rings.length === 32);
    assert.ok(rings.every((size) => size >= 1 && size <= 9));
  }
  assert.equal(distributeRings(160).length, 20);
});

test('the homepage lead image is eager and uses responsive first-party cover variants', () => {
  const hash = 'b'.repeat(64);
  const lead = { ...editorialFixture('lead-news', `https://blog.naborajs.me/media/${hash}-cover.jpg`), section: 'news' };
  const page = layout({ origin: 'https://blog.naborajs.me', demo: false }, {
    title: 'OpenBlog', description: 'OpenBlog news and guides.', content: home([], [lead]), path: '/', active: 'home',
  });
  assert.match(page, /class="cover home-feature-cover"><img[^>]*loading="eager" fetchpriority="high"/);
  assert.match(page, /news-globe\.js\?v=verified-photo-rights-20261213/);
  assert.match(page, /href="\/articles\/lead-news" data-slug="lead-news"/);
  assert.match(page, /openblog-earth-hero\.webp[^>]*loading="lazy" decoding="async"/);
  assert.doesNotMatch(page, /openblog-earth-hero\.webp[^>]*fetchpriority="high"/);
  assert.match(page, new RegExp(`srcset="\\/cover-variant\\/360\\/${hash}-cover\\.jpg 360w, \\/cover-variant\\/720\\/${hash}-cover\\.jpg 720w, \\/cover-variant\\/1200\\/${hash}-cover\\.jpg 1200w"`));
  assert.match(page, /sizes="\(max-width: 45rem\) calc\(100vw - 2rem\), \(max-width: 68rem\) 52vw, 42rem"/);
});

test('Explore tunnel template includes only credited Wikimedia photographs', () => {
  const verifiedNews = { ...editorialFixture('verified-news-photo', '/media/verified-news.jpg'), section: 'news' };
  const verifiedBlog = editorialFixture('verified-blog-photo', '/media/verified-blog.jpg');
  const uncredited = { ...editorialFixture('uncredited-photo', '/media/uncredited.jpg'), section: 'news', cover_credit: null };
  const invalidSource = { ...editorialFixture('invalid-source-photo', '/media/invalid-source.jpg'), section: 'news',
    cover_credit: { ...coverCredit('c'.repeat(64)), source_url: 'https://commons.wikimedia.org.example/wiki/File:Photo.jpg' } };
  const diagram = { ...editorialFixture('diagram-cover', '/media/diagram.jpg'), section: 'news',
    cover_credit: { ...coverCredit('d'.repeat(64)), media_type: 'diagram' } };
  const page = home([verifiedBlog], [verifiedNews, uncredited, invalidSource, diagram]);
  const tunnel = page.match(/<template data-tunnel-covers>([\s\S]*?)<\/template>/)?.[1] ?? '';
  const slugs = [...tunnel.matchAll(/data-slug="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(slugs, ['verified-news-photo', 'verified-blog-photo']);
});

test('news retains non-Latin stories and links colliding topics to distinct shelves', () => {
  const stories = [
    ['one', '首都の交通', '鉄道の更新', 'Transport'],
    ['two', 'दिल्ली का मौसम', 'बारिश की चेतावनी', 'Weather'],
    ['three', '서울 소식', '시의 새 계획', 'World'],
    ['four', '東京の研究', '新しい発表', 'AI & Safety'],
    ['five', '研究報告', '別の発表', 'AI / Safety'],
    ['six', 'नई खबर', 'अलग विवरण', 'भारत'],
  ].map(([slug, title, summary, topic]) => ({ slug, title, summary, topic, section: 'news',
    published_at: '2026-12-01T00:00:00Z' }));
  const html = newsIndex(stories, { page: 1, more: false });
  for (const story of stories) assert.ok(html.includes(story.title), story.title);
  const links = [...html.matchAll(/href="#(news-topic-[^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(links).size, links.length);
  for (const id of links) assert.equal(html.split(`id="${id}"`).length - 1, 1);
  assert.ok(links.some((id) => id.includes('भारत')));
});

test('the coverage map groups reports at the same verified place', () => {
  const source = 'https://example.org/location-report';
  const london = { name: 'London', country: 'United Kingdom', context: 'The report identifies London as the location.',
    latitude: 51.5072, longitude: -0.1276, verified: true, source_url: source };
  const news = ['first-report', 'second-report'].map((slug) => ({
    ...editorialFixture(slug, '/media/example.jpg', 'news'), sources: [{ url: source }], locations: [london],
  }));
  const page = home([], news);
  const map = page.match(/<section class="home-coverage[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.equal((map.match(/class="home-map-pin"/g) || []).length, 1);
  assert.equal((map.match(/class="map-report-link"/g) || []).length, 2);
  assert.match(map, /The report identifies London as the location\./);
  assert.match(map, /href="\/news\?place=London%2C%20United%20Kingdom"/);
  assert.match(map, /href="\/articles\/second-report"/);
});

test('article place maps plot only verified, cited coordinates', () => {
  const source = 'https://example.org/location-report';
  const article = { ...editorialFixture('mapped-report', '/media/example.jpg', 'news'), body: 'A report from London.', sources: [{ url: source }],
    locations: [{ name: 'London', country: 'United Kingdom', context: 'The report concerns London.',
      latitude: 51.5072, longitude: -0.1276, verified: true, source_url: source }] };
  const html = articleView(article, []);
  assert.match(html, /class="article-place-map"/);
  assert.match(html, /cx="399\.72" cy="76\.99"/);
  assert.match(html, /aria-hidden="true" focusable="false"/);
  assert.match(html, /Natural Earth/);
  assert.doesNotMatch(articleView({ ...article, sources: [] }, []), /article-place-map/);
  assert.doesNotMatch(articleView({ ...article, locations: [{ ...article.locations[0], verified: false }] }, []), /article-place-map/);
});

test('tunnel photo verifier accepts supported credits and rejects incomplete or unsafe records', () => {
  const story = { cover_url: '/media/verified.jpg', cover_credit: coverCredit('a'.repeat(64)) };
  assert.equal(hasVerifiedTunnelPhoto(story), true);
  assert.equal(hasVerifiedTunnelPhoto({ cover: story.cover_url, credit: story.cover_credit }), true);
  assert.equal(hasVerifiedTunnelPhoto({ ...story, cover_credit: { ...story.cover_credit, media_type: 'diagram' } }), false);
  assert.equal(hasVerifiedTunnelPhoto({ ...story, cover_credit: { ...story.cover_credit, relevance: '' } }), false);
  assert.equal(hasVerifiedTunnelPhoto({ ...story, cover_credit: { ...story.cover_credit, sha256: 'not-a-hash' } }), false);
  assert.equal(hasVerifiedTunnelPhoto({ ...story, cover_credit: {
    ...story.cover_credit, source_url: 'https://commons.wikimedia.org.example/wiki/File:Example.jpg',
  } }), false);
  assert.equal(hasVerifiedTunnelPhoto({ ...story, cover_credit: {
    ...story.cover_credit, license_url: 'https://creativecommons.org/licenses/by/4.0/?redirect=example.org',
  } }), false);
  assert.equal(hasVerifiedTunnelPhoto({ ...story, cover_credit: { ...story.cover_credit, license: 'CC BY-SA 4.0' } }), false);
  for (const changes of [
    { license: 'CC BY 3.0', license_url: 'https://creativecommons.org/licenses/by/4.0/' },
    { license: 'CC0 1.0', license_url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
    { license: 'Public domain', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
    { source_url: 'https://commons.wikimedia.org:8443/wiki/File:Example.jpg' },
    { license_url: 'https://creativecommons.org:8443/licenses/by/4.0/' },
  ]) assert.equal(hasVerifiedTunnelPhoto({ ...story, cover_credit: { ...story.cover_credit, ...changes } }), false);
  assert.equal(hasVerifiedTunnelPhoto({ ...story, cover_credit: {
    ...story.cover_credit, license: 'Public domain', license_url: 'https://creativecommons.org/publicdomain/mark/1.0/',
  } }), true);
  assert.equal(hasVerifiedTunnelPhoto({ ...story, cover_credit: {
    ...story.cover_credit, license: 'CC0 1.0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/deed.en',
  } }), true);
  assert.equal(hasVerifiedTunnelPhoto({ ...story, cover_url: '', cover_credit: story.cover_credit }), false);
});

test('editorial feature banners use credited unique covers and keep the article list complete', () => {
  const featured = editorialFixture('feature-story', '/media/feature.jpg');
  const duplicateCover = editorialFixture('duplicate-photo-story', '/media/shared.jpg');
  const secondDuplicate = editorialFixture('second-shared-photo-story', '/media/shared.jpg');
  const supporting = editorialFixture('supporting-story', '/media/supporting.jpg');
  const rows = [featured, duplicateCover, secondDuplicate, supporting];

  const sectionPage = listing('Teaching', 'Practical guides.', rows, {
    section: 'teaching', path: '/teaching', pagination: { page: 1, more: false },
  });
  assert.match(sectionPage, /class="section-banner section-banner-teaching"/);
  assert.match(sectionPage, /section-hero-teaching-640\.webp 640w, \/images\/sections\/section-hero-teaching-1200\.webp 1200w/);
  assert.match(sectionPage, /alt="Illustrative AI-generated learning artwork:/);
  assert.match(sectionPage, /Illustrative category artwork/);
  assert.match(sectionPage, /class="editorial-banner/);
  const bannerImage = (html) => html.match(/class="cover editorial-banner-cover"><img[^>]+>/)?.[0];
  assert.match(bannerImage(sectionPage), /loading="eager" fetchpriority="high"/);
  const exploreBanner = bannerImage(home([featured], []));
  assert.match(exploreBanner, /loading="lazy"/);
  assert.doesNotMatch(exploreBanner, /fetchpriority="high"/);
  assert.equal((sectionPage.match(/href="\/articles\/feature-story"/g) ?? []).length, 1);
  assert.match(sectionPage, /href="\/articles\/supporting-story"/);
  assert.match(sectionPage, /href="\/articles\/duplicate-photo-story"/);
  assert.match(sectionPage, /href="\/articles\/second-shared-photo-story"/);
  assert.equal((sectionPage.match(/src="\/media\/feature\.jpg"/g) ?? []).length, 1);
  assert.match(sectionPage, /Photo by <a href="https:\/\/commons\.wikimedia\.org/);

  const singleFeatureListing = listing('Teaching', 'Practical guides.', [featured], {
    section: 'teaching', path: '/teaching', pagination: { page: 1, more: false },
  });
  assert.match(singleFeatureListing, /class="editorial-banner/);
  assert.doesNotMatch(singleFeatureListing, /No articles found/);

  const archive = blogIndex(rows, { page: 1, more: false });
  assert.match(archive, /class="section-banner section-banner-blogs"/);
  assert.match(archive, /class="editorial-banner/);
  assert.equal((archive.match(/href="\/articles\/feature-story"/g) ?? []).length, 1);
  assert.match(archive, /href="\/articles\/duplicate-photo-story"/);
  assert.match(archive, /href="\/articles\/second-shared-photo-story"/);
  const singleFeatureArchive = blogIndex([featured], { page: 1, more: false });
  assert.match(singleFeatureArchive, /class="editorial-banner/);
  assert.doesNotMatch(singleFeatureArchive, /Articles are on the way/);

  const laterPage = listing('Teaching', 'Practical guides.', rows, {
    section: 'teaching', path: '/teaching', pagination: { page: 2, more: false },
  });
  const searchPage = listing('Search', 'Search results.', rows, {
    search: 'guide', path: '/search', pagination: { page: 1, more: false },
  });
  assert.doesNotMatch(laterPage, /class="editorial-banner/);
  assert.doesNotMatch(searchPage, /class="editorial-banner/);
  const diagram = editorialFixture('diagram-only', '/media/diagram.jpg');
  diagram.cover_credit = { ...coverCredit('b'.repeat(64)), media_type: 'diagram' };
  const diagramPage = listing('Teaching', 'Practical guides.', [diagram], {
    section: 'teaching', path: '/teaching', pagination: { page: 1, more: false },
  });
  assert.doesNotMatch(diagramPage, /class="editorial-banner/);
});

test('article validation and HTML rendering reject unsafe input', () => {
  for (const source of ['javascript:alert(1)', '//untrusted.example/article', 'https://user:pass@example.org/']) {
    assert.throws(() => articleInput({ ...sample, sources: [{ url: source }] }), /HTTPS/);
  }
  assert.throws(() => articleInput({ ...sample, cover_url: '/media/image.webp' }), /image description/);
  assert.throws(() => articleInput({ ...sample, video_url: '/media/lesson.mp4' }), /transcript/);
  const digest = 'a'.repeat(64);
  const verifiedCover = agentCoverInput({
    cover_url: `https://blog.naborajs.me/media/covers/commons-${digest}-cover.jpg`,
    cover_alt: 'A technician tests a network switch in a lab.', cover_credit: coverCredit(digest),
  }, 'https://blog.naborajs.me');
  assert.equal(verifiedCover.cover_credit.sha256, digest);
  const verifiedCcBy25Cover = agentCoverInput({
    cover_url: `https://blog.naborajs.me/media/covers/commons-${digest}-cover.jpg`,
    cover_alt: 'A technician tests a network switch in a lab.',
    cover_credit: { ...coverCredit(digest), license: 'CC BY 2.5', license_url: 'https://creativecommons.org/licenses/by/2.5' },
  }, 'https://blog.naborajs.me');
  assert.equal(verifiedCcBy25Cover.cover_credit.license, 'CC BY 2.5');
  for (const changes of [
    { license: 'CC BY 2.0', license_url: 'https://creativecommons.org/licenses/by/4.0' },
    { license: 'CC0', license_url: 'https://creativecommons.org/publicdomain/mark/1.0' },
    { license: 'Public domain', license_url: 'https://creativecommons.org/publicdomain/zero/1.0' },
    { license_url: 'https://creativecommons.org:8443/licenses/by/4.0' },
    { source_url: 'https://commons.wikimedia.org:8443/wiki/File:Photo.jpg' },
  ]) {
    assert.throws(() => agentCoverInput({
      cover_url: `https://blog.naborajs.me/media/covers/commons-${digest}-cover.jpg`,
      cover_alt: 'A technician tests a network switch in a lab.',
      cover_credit: { ...coverCredit(digest), ...changes },
    }, 'https://blog.naborajs.me'), /matching Wikimedia Commons file page and supported license link/);
  }
  const publicDomainCover = agentCoverInput({
    cover_url: `https://blog.naborajs.me/media/covers/commons-${digest}-cover.jpg`,
    cover_alt: 'A technician tests a network switch in a lab.',
    cover_credit: { ...coverCredit(digest), license: 'Public domain', license_url: 'https://creativecommons.org/publicdomain/mark/1.0' },
  }, 'https://blog.naborajs.me');
  assert.equal(publicDomainCover.cover_credit.license, 'Public domain');
  assert.throws(() => agentCoverInput({
    cover_url: `https://blog.naborajs.me/media/covers/commons-${digest}-cover.jpg`,
    cover_alt: 'A technician tests a network switch in a lab.',
    cover_credit: { ...coverCredit(digest), license: 'CC BY-SA 4.0', license_url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
  }, 'https://blog.naborajs.me'), /CC BY, CC0, or public-domain/);
  const cc0CoverCredit = {
    ...coverCredit(digest),
    license: 'CC0',
    license_url: 'https://creativecommons.org/publicdomain/zero/1.0/deed.en',
  };
  const verifiedCc0Cover = agentCoverInput({
    cover_url: `https://blog.naborajs.me/media/covers/commons-${digest}-cover.jpg`,
    cover_alt: 'A technician tests a network switch in a lab.', cover_credit: cc0CoverCredit,
  }, 'https://blog.naborajs.me');
  assert.equal(verifiedCc0Cover.cover_credit.license, 'CC0');
  assert.throws(() => agentCoverInput({
    cover_url: `https://blog.naborajs.me/media/covers/commons-${digest}-cover.jpg`,
    cover_alt: 'A technician tests a network switch in a lab.',
    cover_credit: { ...cc0CoverCredit, license_url: 'https://creativecommons.org/publicdomain/zero/1.0/deed.en/other' },
  }, 'https://blog.naborajs.me'), /matching Wikimedia Commons file page and supported license link/);
  assert.throws(() => agentCoverInput({
    cover_url: 'https://other.example/media/covers/commons-' + digest + '-cover.jpg',
    cover_alt: 'A photo.', cover_credit: coverCredit(digest),
  }, 'https://blog.naborajs.me'), /first-party cover path/);
  assert.throws(() => agentCoverInput({
    cover_url: `https://blog.naborajs.me/media/covers/commons-${digest}-cover.jpg`,
    cover_alt: 'A diagram.', cover_credit: { ...coverCredit(digest), media_type: 'diagram' },
  }, 'https://blog.naborajs.me'), /photo-rights record/);
  assert.throws(() => agentCoverInput({
    cover_url: `https://blog.naborajs.me/media/covers/commons-${digest}-cover.jpg`,
    cover_alt: 'A photo.', cover_credit: coverCredit(digest), title: 'Try to edit the article',
  }, 'https://blog.naborajs.me'), /only the verified cover/);
  const placeDetails = { region: 'Greater London', country: 'United Kingdom',
    context: 'The cited report identifies London as the location of the announced work.' };
  const located = articleInput({ ...sample, locations: [{
    ...placeDetails, name: 'London', latitude: 51.5072, longitude: -0.1276,
    source_url: 'https://example.org/', verified: true,
  }] });
  assert.equal(located.locations[0].name, 'London');
  assert.equal(located.locations[0].country, 'United Kingdom');
  assert.equal(located.locations[0].context, placeDetails.context);
  assert.throws(() => articleInput({ ...sample, locations: [{
    ...placeDetails, name: 'London', latitude: 91, longitude: 0, source_url: 'https://example.org/', verified: true,
  }] }), /coordinates must be in range/);
  assert.throws(() => articleInput({ ...sample, locations: [{
    ...placeDetails, name: 'London', latitude: 51, longitude: 0, source_url: 'https://other.example/', verified: true,
  }] }), /cite one of this article’s HTTPS sources/);
  assert.throws(() => articleInput({ ...sample, locations: [{
    name: 'London', country: 'United Kingdom', latitude: 51, longitude: 0,
    source_url: 'https://example.org/', verified: true,
  }] }), /source-backed location context/);
  assert.throws(() => agentArticlePatchInput({ locations: [{
    ...placeDetails, name: 'Unverified', latitude: 51, longitude: 0, source_url: 'https://example.org/', verified: false,
  }] }, 'https://blog.naborajs.me', sample.sources), /explicitly verified/);
  const mappedPage = home([], [{ ...located, section: 'news', slug: 'mapped-story', published_at: '2026-11-30T10:00:00Z' }]);
  assert.match(mappedPage, /class="home-map-pin" href="\/articles\/mapped-story"[^>]*aria-label="London, Greater London, United Kingdom: How publishing works"/);
  assert.match(mappedPage, /href="https:\/\/example\.org\/" target="_blank" rel="noopener noreferrer">Location source/);
  const locationArticle = articleView({ ...located, slug: 'mapped-story', published_at: '2026-11-30T10:00:00Z' }, []);
  assert.match(locationArticle, /class="article-location-context"/);
  assert.match(locationArticle, /href="\/news\?place=London"/);
  assert.match(locationArticle, /The cited report identifies London as the location of the announced work\./);
  const mismatchedLocationArticle = articleView({ ...located, slug: 'unmapped-story', published_at: '2026-11-30T10:00:00Z', locations: [{
    ...located.locations[0], source_url: 'https://unrelated.example/',
  }] }, []);
  assert.doesNotMatch(mismatchedLocationArticle, /article-location-context/);
  const linked = articleInput({ ...sample, body: '[Related lesson](/articles/related-lesson#heading-start)' });
  assert.deepEqual(linked.related_slugs, ['related-lesson']);
  const html = markdown('## First answer\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n## First answer');
  assert.deepEqual(html.headings.map(({ id }) => id), ['heading-first-answer', 'heading-first-answer-2']);
  const international = markdown('## 東京のニュース\n\n本文。\n\n## 東京のニュース\n\n## भारत');
  assert.deepEqual(international.headings.map(({ id }) => id), [
    'heading-東京のニュース', 'heading-東京のニュース-2', 'heading-भारत',
  ]);
  assert.match(international.bodyHtml, /id="heading-東京のニュース"/);
  assert.doesNotMatch(html.bodyHtml, /script|javascript|alert/);
  const connected = markdown('## Parent\n\nSupabase and SupabaseX.\n\n### Child\n\nSupabase again. `TLS` and [TLS](https://example.com).\n\n#### Grandchild\n\nEscaped <em>summary</em>.', [
    { slug: 'supabase', title: 'What is Supabase?' },
    { slug: 'tls-one', title: 'TLS' },
    { slug: 'tls-two', title: 'What is TLS?' },
    { slug: 'self', title: 'Grandchild' },
  ], 'self');
  assert.equal(connected.headings[0].children[0].children[0].summary, 'Escaped summary.');
  assert.equal((connected.bodyHtml.match(/href="\/articles\/supabase"/g) ?? []).length, 1);
  assert.doesNotMatch(connected.bodyHtml, /\/articles\/(?:tls-|self)/);
  assert.doesNotMatch(connected.bodyHtml, /<details|<summary/);
  assert.match(connected.bodyHtml, /<section class="reading-section"><h2 id="heading-parent">/);
  assert.equal(definitionTopic('What is TLS?'), 'TLS');
  assert.equal(definitionTopic('What does an API actually do?'), 'API');
  assert.equal(definitionTopic("Why I Don't Use WordPress for My Personal Site"), 'WordPress');
  assert.equal(topicMatches('C++ helps here, but C+++ is a different token.', 'C++'), true);
  assert.equal(topicMatches('SupabaseX is not the same token.', 'Supabase'), false);

  const cited = markdown('## Evidence\n\nConfirmed [1][2], with an invalid [9]. Keep `[1]` in code.', [], 'cited', [
    { title: 'First source', url: 'https://one.example/' },
    { title: 'Second source', url: 'https://two.example/' },
  ]);
  assert.match(cited.bodyHtml, /href="#source-1" class="source-citation" aria-label="Source 1">\[1\]<\/a>/);
  assert.match(cited.bodyHtml, /href="#source-2" class="source-citation" aria-label="Source 2">\[2\]<\/a>/);
  assert.doesNotMatch(cited.bodyHtml, /href="#source-9"/);
  assert.match(cited.bodyHtml, /<code>\[1\]<\/code>/);

  const view = articleView({
    slug: 'cited', section: 'teaching', topic: 'Research', title: 'A cited article', summary: 'A short summary.',
    body: '## Evidence\n\nThis is supported [1].', published_at: '2026-11-28T00:00:00.000Z',
    sources: [{ title: 'First source', url: 'https://one.example/' }],
  }, [{ slug: 'connected-idea', title: 'A connected idea', connection_reason: 'Shared topic', topic: 'Research' }]);
  assert.match(view, /<li id="source-1"><a href="https:\/\/one\.example\/"/);
  assert.ok(view.indexOf('class="knowledge-map"') < view.indexOf('class="sources"'));
});

test('unsafe source URLs stay inert in citations and the source list', () => {
  const sources = [
    { title: 'Safe source', url: 'https://example.org/report' },
    { title: 'Unsafe source', url: 'javascript:alert(1)' },
    { title: 'Credentials', url: 'https://user:pass@example.org/' },
  ];
  const body = 'Evidence [1], [2], and [3].';
  const rendered = markdown(body, [], 'safe-sources', sources).bodyHtml;
  assert.match(rendered, /href="#source-1"/);
  assert.doesNotMatch(rendered, /href="#source-[23]"/);
  const view = articleView({ slug: 'safe-sources', section: 'news', title: 'Sources',
    summary: 'Summary', body, sources, published_at: '2026-12-01T00:00:00Z' }, []);
  assert.match(view, /Unsafe source \(link unavailable\)/);
  assert.doesNotMatch(view, /javascript:alert|user:pass/);
});

test('Markdown exports preserve numbered source references and reject unsafe URLs', async () => {
  const article = { slug: 'source-export', title: 'Source export', summary: 'Summary',
    author_name: 'Editor', published_at: '2026-12-01T00:00:00Z', body: 'Claims [1] and [2].',
    sources: [{ title: 'A [report]', url: 'https://example.org/report' },
      { title: 'Unsafe', url: 'javascript:alert(1)' }] };
  const server = createApp({ store: { demo: true, article: async () => article }, auth: null,
    origin: 'http://127.0.0.1:3100' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/articles/source-export/markdown');
    assert.equal(response.status, 200);
    const markdown = await response.text();
    assert.ok(markdown.includes('1. [A \\[report\\]](<https://example.org/report>)'));
    assert.ok(markdown.includes('2. Unsafe (link unavailable)'));
    assert.doesNotMatch(markdown, /javascript:alert/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('news front page groups topical stories, credits photos, and suppresses exact duplicates', () => {
  const photo = (slug, title, summary, topic = 'News Analysis') => ({
    slug, title, summary, section: 'news', topic, published_at: '2026-11-27T00:00:00.000Z',
    cover_url: 'https://blog.naborajs.me/media/covers/commons-' + 'a'.repeat(64) + '-cover.jpg',
    cover_alt: 'A real photograph of a network security appliance in a laboratory.',
    cover_credit: coverCredit('a'.repeat(64)),
  });
  const lead = photo('security-advisory', 'Security advisory confirms an exploited vulnerability',
    'A security vendor confirms an actively exploited vulnerability in a network appliance.');
  const html = newsIndex([
    lead,
    { ...lead, slug: 'duplicate-security-advisory' },
    photo('business-update', 'A company announces an acquisition', 'The company confirmed an acquisition agreement with a closing date.'),
    photo('world-update', 'Parliament announces a new vote', 'Lawmakers announced a vote for next week.'),
    photo('security-follow-up', 'Researchers publish security findings about Meta Business accounts',
      'A malvertising campaign targeted Meta Business accounts and exposed a separate vulnerability.'),
  ], { page: 1, more: false });

  assert.equal((html.match(/Security advisory confirms an exploited vulnerability/g) ?? []).length, 1);
  assert.match(html, /aria-label="News topics"/);
  assert.match(html, /href="#news-topic-technology-security"/);
  assert.match(html, /id="news-topic-technology-security"/);
  assert.match(html, /news-card-copy.*?<span>Technology &amp; security<\/span>/s);
  assert.match(html, /Business/);
  assert.match(html, /class="image-credit"/);
  assert.match(html, /Photo by/);

  const healthLead = photo('health-update', 'Public health agency reports an outbreak update',
    'Officials describe the latest response to the outbreak.', 'Health');
  const healthHtml = newsIndex([healthLead, lead,
    photo('business-update', 'A company announces an acquisition', 'The company confirmed an acquisition agreement with a closing date.'),
    photo('world-update', 'Parliament announces a new vote', 'Lawmakers announced a vote for next week.'),
    photo('security-follow-up', 'Researchers publish security findings about Meta Business accounts',
      'A malvertising campaign targeted Meta Business accounts and exposed a separate vulnerability.'),
  ], { page: 1, more: false });
  assert.equal((healthHtml.match(/Public health agency reports an outbreak update/g) ?? []).length, 1);
  assert.match(healthHtml, /<span>Health<\/span>/);
  assert.doesNotMatch(healthHtml, /href="#news-topic-health"/);
  const londonNews = { ...lead, slug: 'london-news', locations: [{ name: 'London', latitude: 51.5072,
    longitude: -0.1276, source_url: 'https://publisher.example/report', verified: true }],
    sources: [{ title: 'Report', url: 'https://publisher.example/report' }] };
  const londonHtml = newsIndex([londonNews], { page: 1, more: false }, { place: 'London' });
  assert.match(londonHtml, /Showing news linked to <strong>London<\/strong>/);
  assert.match(londonHtml, /Clear place filter/);
  const exploreWithPlace = home([], [londonNews]);
  assert.match(exploreWithPlace, /Showing up to 12 verified places from recent newsroom coverage/);
  assert.doesNotMatch(exploreWithPlace, /Mapped from the latest five news reports/);
  const londonPageTwo = newsIndex([londonNews], { page: 2, more: true }, { place: 'London' });
  assert.match(londonPageTwo, /href="\/news\?place=London&amp;page=3"/);
});

test('tunnel deck demand counts distinct covers and fills either section shortage', () => {
  const covers = (prefix, count) => Array.from({ length: count }, (_, index) => ({ cover: prefix + index }));
  assert.deepEqual(tunnelDeckNeeds(covers('news', 90), covers('blog', 30), 120), { news: false, blogs: false });
  assert.deepEqual(tunnelDeckNeeds(covers('news', 20), covers('blog', 100), 120), { news: true, blogs: false });
  assert.deepEqual(tunnelDeckNeeds(covers('news', 110), covers('blog', 10), 120), { news: false, blogs: true });
  assert.deepEqual(tunnelDeckNeeds(covers('news', 90), covers('news', 90), 120), { news: true, blogs: true });
  assert.deepEqual(tunnelDeckNeeds([], [], 160), { news: true, blogs: true });
});

test('the opt-in tunnel projection preserves photo metadata and pagination', async () => {
  const store = createStore();
  const story = { ...editorialFixture('projection-story', '/media/example.jpg', 'news'),
    cover_credit: coverCredit('a'.repeat(64)), sources: [{ url: 'https://example.org/report' }] };
  const server = createApp({ store: { ...store, articles: async () => [story, { ...story, slug: 'next-story' }] },
    auth: null, origin: 'https://blog.example' });
  const base = await listen(server);
  try {
    const full = await (await fetch(base + '/api/v1/articles?limit=1')).json();
    const compact = await (await fetch(base + '/api/v1/articles?limit=1&view=tunnel')).json();
    assert.equal(compact.has_more, true);
    assert.equal(compact.page, full.page);
    assert.deepEqual(compact.articles[0], Object.fromEntries(
      ['slug', 'title', 'section', 'published_at', 'cover_url', 'cover_credit'].map((key) => [key, full.articles[0][key]])));
    assert.ok(full.articles[0].sources);
    assert.equal(compact.articles[0].sources, undefined);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('article previews omit full text and preserve the default article API', async () => {
  const store = createStore();
  const story = { slug: 'preview-story', title: 'A useful title', summary: 'A useful summary', body: 'Full article',
    sources: [{ url: 'https://example.org/report' }] };
  const server = createApp({ store: { ...store, article: async (slug) => slug === story.slug ? story : null,
    articlePreview: async (slug) => slug === story.slug ? { slug, title: story.title, summary: story.summary } : null },
    auth: null, origin: 'https://blog.example' });
  const base = await listen(server);
  try {
    const response = await fetch(base + '/api/v1/articles/preview-story?view=preview');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { slug: story.slug, title: story.title, summary: story.summary });
    assert.equal((await (await fetch(base + '/api/v1/articles/preview-story')).json()).body, story.body);
    assert.equal((await fetch(base + '/api/v1/articles/missing?view=preview')).status, 404);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('Markdown exports include the contextual links shown on the article page', async () => {
  const store = createStore();
  const original = await store.article('how-knowledge-stays-connected');
  const story = { ...original, body: '## Context\n\nAn API connects two programs.' };
  const app = createApp({ store: { ...store, article: async () => story,
    connectionCandidates: async () => [{ slug: 'what-an-api-actually-does', title: 'What does an API actually do?' }] },
    auth: null, origin: 'https://blog.example' });
  const base = await listen(app);
  try {
    const html = await (await fetch(base + '/articles/' + story.slug)).text();
    const response = await fetch(base + '/articles/' + story.slug + '/markdown');
    const output = await response.text();
    assert.match(html, /href="\/articles\/what-an-api-actually-does" class="topic-link"/);
    assert.match(output, /## Connected reading/);
    assert.match(output, /https:\/\/blog\.example\/articles\/what-an-api-actually-does/);
    assert.match(articleMarkdown(story, 'https://blog.example/articles/' + story.slug, [],
      [{ slug: '../unsafe', label: 'Unsafe' }]), /Canonical URL/);
    assert.doesNotMatch(articleMarkdown(story, 'https://blog.example/articles/' + story.slug, [],
      [{ slug: '../unsafe', label: 'Unsafe' }]), /Connected reading/);
  } finally { await new Promise((resolve) => app.close(resolve)); }
});

test('article reading survives auxiliary service failures without showing false engagement', async (t) => {
  const store = createStore();
  const story = await store.article('how-knowledge-stays-connected');
  const unavailable = async () => { throw new Error('Unavailable'); };
  const app = createApp({ store: { ...store, article: async () => story, related: unavailable,
    connectionCandidates: unavailable, readership: unavailable, membership: unavailable },
    auth: { user: async () => ({ id: 'reader' }) }, origin: 'https://blog.example' });
  const base = await listen(app);
  t.after(() => close(app));
  const response = await fetch(base + '/articles/' + story.slug);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const html = await response.text();
  assert.match(html, /Knowledge is better connected/);
  assert.doesNotMatch(html, /data-readership=|Edit article/);
});

test('Markdown remains available when the connection catalog fails', async () => {
  const store = createStore();
  const story = await store.article('how-knowledge-stays-connected');
  const app = createApp({ store: { ...store, article: async () => story,
    connectionCandidates: async () => { throw new Error('Catalog unavailable'); } },
    auth: null, origin: 'https://blog.example' });
  const base = await listen(app);
  try {
    const response = await fetch(base + '/articles/' + story.slug + '/markdown');
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Knowledge is better connected/);
  } finally { await new Promise((resolve) => app.close(resolve)); }
});

test('the compact tunnel deck includes only server-verified photos without credit payloads', async () => {
  const store = createStore();
  const story = editorialFixture('verified-story', '/media/example.jpg', 'news');
  const server = createApp({ store: { ...store, articles: async () => [story, { ...story, slug: 'unverified', cover_credit: null }] },
    auth: null, origin: 'https://blog.example' });
  const base = await listen(server);
  try {
    const result = await (await fetch(base + '/api/v1/articles?limit=2&view=tunnel-deck')).json();
    assert.equal(result.has_more, false);
    assert.equal(result.articles.length, 1);
    assert.deepEqual(Object.keys(result.articles[0]).sort(),
      ['slug', 'title', 'section', 'published_at', 'cover_url', 'verified_photo'].sort());
    assert.equal(result.articles[0].verified_photo, true);
    assert.equal(result.articles[0].slug, story.slug);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('the story map explains incomplete legacy location context', () => {
  const story = { ...editorialFixture('legacy-place', '/media/example.jpg', 'news'),
    sources: [{ url: 'https://example.org/report' }],
    locations: [{ name: 'London', latitude: 51.5, longitude: -0.12, verified: true,
      source_url: 'https://example.org/report' }] };
  assert.match(home([], [story]), /Location context is incomplete\. Check the linked source for details\./);
  story.locations[0].country = 'United Kingdom';
  story.locations[0].context = 'The report describes an event in London.';
  assert.match(home([], [story]), /The report describes an event in London\./);
  assert.doesNotMatch(home([], [story]), /Location context is incomplete/);
});

test('news sitemap contains only current news and safely escapes text', () => {
  const now = Date.parse('2026-12-08T12:00:00.000Z');
  const xml = buildNewsSitemap('https://blog.naborajs.me', [
    { section: 'news', slug: 'current-report', title: 'A & B <report>', published_at: '2026-12-08T11:00:00Z' },
    { section: 'news', slug: 'old-report', title: 'Too old', published_at: '2026-12-06T10:00:00Z' },
    { section: 'news', slug: 'future-report', title: 'Not published yet', published_at: '2026-12-08T13:00:00Z' },
    { section: 'teaching', slug: 'current-guide', title: 'A guide', published_at: '2026-12-08T11:30:00Z' },
  ], now);
  assert.match(xml, /<loc>https:\/\/blog\.naborajs\.me\/articles\/current-report<\/loc>/);
  assert.match(xml, /A &amp; B &lt;report&gt;/);
  assert.equal((xml.match(/<news:news>/g) ?? []).length, 1);
  assert.doesNotMatch(xml, /old-report|future-report|current-guide/);
});

test('cover variants and tunnel thumbnails support nested Commons media', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'openblog-nested-cover-'));
  const nested = join(directory, 'covers');
  const name = `commons-${'b'.repeat(64)}-cover.webp`;
  const source = join(nested, name);
  const cacheKey = createHash('sha256').update(source).digest('hex');
  t.after(async () => {
    for (const suffix of ['', '-cover-360', '-share-16x9', '-share-4x3', '-share-1x1']) await unlink(join(tmpdir(), 'openblog-tunnel-v1', cacheKey + suffix + '.webp')).catch(() => {});
    await unlink(source).catch(() => {});
    await rmdir(nested).catch(() => {});
    await rmdir(directory);
  });
  await mkdir(nested);
  await writeFile(source, await sharp({ create: { width: 640, height: 360, channels: 3, background: '#235a8a' } }).webp().toBuffer());
  const variant = await coverVariantImage(name, 360, directory);
  assert(variant);
  assert.equal((await sharp(variant).metadata()).width, 360);
  const tile = await tunnelThumbnail(name, directory);
  assert(tile);
  assert((await sharp(tile).metadata()).width <= 420);
  assert.equal(await coverVariantImage('../' + name, 360, directory), null);
  for (const [ratio, height] of [['16x9', 675], ['4x3', 900], ['1x1', 1200]]) {
    const share = await coverShareImage(name, ratio, directory);
    const metadata = await sharp(share).metadata();
    assert.equal(metadata.width, 1200);
    assert.equal(metadata.height, height);
  }
  assert.equal(await coverShareImage(name, '999x999', directory), null);
  assert.equal(await coverShareImage('../' + name, '1x1', directory), null);
  const app = createApp({ store: createStore(), auth: null, origin: 'https://blog.example', mediaDirectory: directory });
  const base = await listen(app);
  t.after(() => close(app));
  const response = await fetch(base + '/cover-share/4x3/' + name);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/webp');
  assert.match(response.headers.get('cache-control'), /immutable/);
  assert.equal((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).height, 900);
});

test('article schema exposes only supported first-party share crops', async (t) => {
  const store = createStore();
  const [original] = await store.articles({ limit: 1 });
  const name = `commons-${'a'.repeat(64)}-cover.jpg`;
  let article = { ...original, cover_url: '/media/covers/' + name };
  const origin = 'https://blog.example';
  const app = createApp({ store: { ...store, demo: false, article: async () => article }, auth: null, origin });
  const base = await listen(app);
  t.after(() => close(app));
  const readSchema = async () => {
    const html = await (await fetch(base + '/articles/' + article.slug)).text();
    const graph = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1])['@graph'];
    return graph.find((node) => ['NewsArticle', 'BlogPosting'].includes(node['@type']));
  };
  assert.deepEqual((await readSchema()).image, ['16x9', '4x3', '1x1'].map((ratio) => `${origin}/cover-share/${ratio}/${name}`));
  article = { ...article, cover_url: 'https://images.example.org/photo.jpg' };
  assert.deepEqual((await readSchema()).image, [article.cover_url]);
  assert.equal((await fetch(base + '/cover-share/2x1/' + name)).status, 404);
  assert.equal((await fetch(base + '/cover-share/1x1/unknown.jpg')).status, 404);
});

test('news sitemap orders, deduplicates, caps and sanitizes entries', () => {
  const now = '2026-12-15T12:00:00Z';
  const rows = Array.from({ length: 1002 }, (_, index) => ({ section: 'news', slug: `story-${index}`,
    title: `Story ${index}\u0001 & context`, published_at: new Date(Date.parse(now) - (1002 - index) * 1000).toISOString() }));
  rows.push({ ...rows[1001], title: 'Older duplicate', published_at: '2026-12-15T10:00:00Z' });
  const xml = buildNewsSitemap('https://example.org', rows, now);
  assert.equal((xml.match(/<url>/g) || []).length, 1000);
  assert(xml.indexOf('/story-1001<') < xml.indexOf('/story-1000<'));
  assert.equal((xml.match(/\/story-1001</g) || []).length, 1);
  assert(!xml.includes('\u0001'));
  assert(xml.includes('&amp; context'));
});

test('article markup excludes unverified and unsupported locations', async () => {
  const store = createStore();
  const slug = 'how-knowledge-stays-connected';
  const original = await store.article(slug);
  const source = original.sources[0].url;
  const location = { name: 'London', country: 'United Kingdom', latitude: 51.5, longitude: -0.12, verified: true, source_url: source };
  const fixture = { ...original, locations: [location, { ...location, name: 'Paris', verified: false },
    { ...location, name: 'Rome', source_url: 'https://example.org/unsupported' }, { ...location, name: 'Invalid', latitude: 100 }] };
  const server = createApp({ store: { ...store, article: async (id) => id === slug ? fixture : store.article(id) }, auth: null, origin: 'http://localhost:3100' });
  const base = await listen(server);
  try {
    const html = await (await fetch(base + '/articles/' + slug)).text();
    const schema = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    assert.deepEqual(schema.contentLocation.map((place) => place.name), ['London, United Kingdom']);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('demo serves pages, media, and the public API without writing data', async () => {
  const server = createApp({ store: createStore(), auth: null, origin: 'http://localhost:3100' });
  const base = await listen(server);
  try {
    for (const [path, destination] of [['/news/?page=2', '/news?page=2'], ['/about/', '/about'],
      ['/articles/how-knowledge-stays-connected/', '/articles/how-knowledge-stays-connected']]) {
      const response = await fetch(base + path, { redirect: 'manual' });
      assert.equal(response.status, 308, path);
      assert.equal(response.headers.get('location'), destination);
    }
    assert.equal((await fetch(base + '/api/v1/articles/', { redirect: 'manual' })).status, 404);
    for (const path of ['/', '/blogs', '/news', '/teaching', '/find-out', '/about', '/privacy', '/policy', '/disclaimer', '/terms', '/contact', '/api', '/account', '/feed.xml', '/sitemap.xml', '/news-sitemap.xml']) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200, path);
    }
    const blogResponse = await fetch(base + '/blogs');
    assert.equal(blogResponse.headers.get('cache-control'), 'public, max-age=0, must-revalidate');
    assert.equal(blogResponse.headers.get('strict-transport-security'), 'max-age=31536000');
    const plainCss = await (await fetch(base + '/styles.css', { headers: { 'Accept-Encoding': 'identity' } })).text();
    for (const encoding of ['br', 'gzip']) {
      const compressedCss = await fetch(base + '/styles.css', { headers: { 'Accept-Encoding': encoding } });
      assert.equal(compressedCss.headers.get('content-encoding'), encoding);
      assert.equal(compressedCss.headers.get('vary'), 'Accept-Encoding');
      assert(Number(compressedCss.headers.get('content-length')) < Buffer.byteLength(plainCss));
      assert.equal(await compressedCss.text(), plainCss);
      const head = await fetch(base + '/styles.css', { method: 'HEAD', headers: { 'Accept-Encoding': encoding } });
      assert.equal(head.headers.get('content-length'), compressedCss.headers.get('content-length'));
      assert.equal(await head.text(), '');
    }
    const blogs = await blogResponse.text();
    const themeScript = blogs.match(/<script>([^<]*openblog-theme[\s\S]*?)<\/script>/)?.[1];
    assert(themeScript, 'the theme initializer runs before styles');
    const themeHash = createHash('sha256').update(themeScript).digest('base64');
    assert(blogResponse.headers.get('content-security-policy').includes(`'sha256-${themeHash}'`));
    assert.doesNotMatch(blogs, /<script src="\/theme\.js">/);
    const blogArticle = await (await fetch(base + '/articles/how-knowledge-stays-connected')).text();
    assert.match(blogArticle, /"@type":"BlogPosting"/);
    const newsArticle = await (await fetch(base + '/articles/read-a-technology-release')).text();
    assert.match(newsArticle, /"@type":"NewsArticle"/);
    const explore = await (await fetch(base + '/')).text();
    const news = await (await fetch(base + '/news')).text();
    const teaching = await (await fetch(base + '/teaching')).text();
    const findOut = await (await fetch(base + '/find-out')).text();
    const agentGuide = await (await fetch(base + '/api')).text();
    assert.match(explore, /<details data-explore-sections>/);
    assert.doesNotMatch(explore, /<details open data-explore-sections>/);
    assert.match(explore, /<h2 id="home-title">About OpenBlog<\/h2>/);
    assert.match(explore, /class="home-hero"/);
    assert.match(explore, /openblog-earth-hero\.webp/);
    assert.match(explore, /data-tunnel-skip aria-label="Skip intro">Skip<\/button>/);
    assert.match(explore, /data-live-clock/);
    assert.match(await (await fetch(base + '/terms')).text(), /Terms of use/);
    assert.match(await (await fetch(base + '/news-sitemap.xml')).text(), /xmlns:news="http:\/\/www\.google\.com\/schemas\/sitemap-news\/0\.9"/);
    assert.match(explore, /<h1 id="home-newsroom-title">Latest news<\/h1>/);
    assert.match(explore, /Connective news/);
    assert.match(explore, /No verified places in this feed yet/);
    assert.match(explore, /fetchpriority="high"/);
    assert.match(explore, /Latest report/);
    assert.match(explore, /href="#explore-teaching"/);
    assert.match(explore, /id="explore-teaching"/);
    assert.match(explore, /href="#explore-find-out"/);
    assert.match(explore, /id="explore-find-out"/);
    assert.match(explore, /Latest stories for your agent/);
    assert.doesNotMatch(explore, /24\/7|real[- ]time news/i);
    assert.match(explore, /aria-label="Explore article sections and agent access"/);
    for (const path of ['/news', '/teaching', '/find-out', '/api']) assert.match(explore, new RegExp(`href="${path}"`));
    assert.match(blogs, /class="blog-archive"/);
    assert.match(blogs, /class="section-banner section-banner-blogs"/);
    assert.match(blogs, /<details class="browse-dropdown">/);
    assert.match(blogs, /href="\/teaching"/);
    assert.match(blogs, /href="\/find-out"/);
    assert.doesNotMatch(blogs, /How to read a technology release/);
    assert.match(news, /class="news-headlines"/);
    assert.match(news, /class="section-banner section-banner-news"/);
    assert.match(news, /Latest report ·/);
    assert.match(teaching, /class="section-banner section-banner-teaching"/);
    assert.match(findOut, /class="section-banner section-banner-find-out"/);
    assert.doesNotMatch(news, /What happens when you open a website/);
    assert.match(agentGuide, /class="agent-guide"/);
    assert.match(agentGuide, /class="section-banner section-banner-agents"/);
    assert.match(agentGuide, /Discover connected reading/);
    assert.match(agentGuide, /For every news draft, research the main event place in its cited reporting/);
    assert.match(agentGuide, /Publishing stays separately controlled/);
    const markResponse = await fetch(base + '/mark.svg');
    assert.match(markResponse.headers.get('content-type'), /image\/svg/);
    assert.match(await markResponse.text(), /OpenBlog connected knowledge mesh/);
    const logoResponse = await fetch(base + '/openblog-logo.png');
    assert.equal(logoResponse.status, 200);
    assert.match(logoResponse.headers.get('content-type'), /image\/png/);
    const logo = await sharp(Buffer.from(await logoResponse.arrayBuffer())).metadata();
    assert.equal(logo.width, 512);
    assert.equal(logo.height, 512);
    for (const section of ['news', 'blogs', 'teaching', 'find-out', 'agents']) {
      for (const width of [640, 1200]) {
        const image = await fetch(base + `/images/sections/${section}-${width}.webp`);
        assert.equal(image.status, 200, `${section} ${width}px section image`);
        assert.match(image.headers.get('content-type'), /image\/webp/);
        assert.ok(Number(image.headers.get('content-length')) > 0);
        const banner = await fetch(base + `/images/sections/${section}-banner-${width}.webp`);
        assert.equal(banner.status, 200, `${section} ${width}px banner image`);
        assert.match(banner.headers.get('content-type'), /image\/webp/);
        assert.ok(Number(banner.headers.get('content-length')) > 0);
        const hero = await fetch(base + `/images/sections/section-hero-${section}-${width}.webp`);
        assert.equal(hero.status, 200, `${section} ${width}px section hero image`);
        assert.match(hero.headers.get('content-type'), /image\/webp/);
        assert.ok(Number(hero.headers.get('content-length')) > 0);
      }
    }
    const encodedTraversal = await fetch(base + '/images/sections/%2e%2e%2fmark.svg');
    assert.equal(encodedTraversal.status, 404);
    assert.match(explore, /data-section-visual="news"/);
    assert.match(explore, /data-section-visual="teaching"/);
    assert.match(explore, /data-section-visual="find-out"/);
    assert.match(explore, /data-section-visual="agents"/);
    assert.match(blogs, /data-section-visual="blogs"/);
    for (const [section, html] of Object.entries({ news, blogs, teaching, 'find-out': findOut, agents: agentGuide })) {
      assert.ok(html.includes(`/images/sections/section-hero-${section}-640.webp`), `${section} uses its own section hero image`);
      assert.ok(html.includes(`/images/sections/section-hero-${section}-1200.webp`), `${section} offers a larger hero image`);
      assert.match(html, /Illustrative AI-generated/);
      assert.match(html, /fetchpriority="high"/);
    }
    assert.match(news, /Reporting · Sources · Context/);
    assert.match(agentGuide, /Public API · Controlled access/);
    const article = await (await fetch(base + '/articles/what-happens-when-you-open-a-website')).text();
    assert.match(article, /VideoObject/);
    assert.match(article, /Related reading/);
    assert.match(article, /class="mobile-toc"/);
    assert.match(article, /class="connection-card"/);
    assert.doesNotMatch(article, /<details class="mobile-toc"/);
    assert.match(article, /<time datetime="2026-11-24T10:00:00\.000Z" data-local-time>Published <span data-local-time-label>[^<]+ UTC<\/span><\/time>/);
    assert.match(article, /datetime="2026-11-24T10:00:00\.000Z"/);
    assert.match(article, /web-request.vtt/);
    const version = await fetch(base + '/articles/what-happens-when-you-open-a-website/markdown');
    assert.match(version.headers.get('content-type'), /markdown/);
    assert.match(await version.text(), /Canonical URL/);
    const range = await fetch(base + '/media/web-request.mp4', { headers: { Range: 'bytes=0-99' } });
    assert.equal(range.status, 206);
    assert.equal((await range.arrayBuffer()).byteLength, 100);
    const list = await (await fetch(base + '/api/v1/articles?section=teaching&limit=1')).json();
    assert.equal(list.articles.length, 1);
    assert.equal(list.has_more, true);
    const connections = await (await fetch(base + '/api/v1/articles/what-happens-when-you-open-a-website/connections')).json();
    assert.equal(connections.article.slug, 'what-happens-when-you-open-a-website');
    assert.ok(Array.isArray(connections.connections));
    assert.match(connections.generated_at, /^\d{4}-\d\d-/);
    assert.ok(connections.connections.length > 0);
    assert(connections.connections.some((connection) => connection.cover_url?.startsWith('http://localhost:')));
    for (const connection of connections.connections) {
      assert.equal((await fetch(base + new URL(connection.url).pathname)).status, 200, connection.url);
      assert.match(connection.url, /^http:\/\/localhost:\d+\/articles\//);
    }
    const query = await (await fetch(base + '/search?q=technology+release')).text();
    assert.match(query, /How to read a technology release/);
    assert.doesNotMatch(query, /What makes a source useful/);
    assert.match(await (await fetch(base + '/robots.txt')).text(), /Disallow: \//);
    assert.equal((await fetch(base + '/articles/unknown')).status, 404);
    assert.equal((await fetch(base + '/news?page=9999')).status, 404);
  } finally { await close(server); }
});

test('Supabase schema isolates drafts and agent keys through the HTTP publishing flow', async () => {
  const db = new PGlite();
  await db.exec('create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key);');
  await db.exec(await readFile(new URL('../supabase/migrations/202611240001_openblog.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202611250001_reader_feedback.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202611260001_agent_publish_gate.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202611260002_require_verified_commons_covers.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202611260003_verified_agent_cover_updates.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202611260004_accept_cc0_deed_urls.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202611270001_accept_cc_by_25.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202611280001_agent_research_api.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202611280002_agent_draft_cover_upload.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202611300001_verified_story_locations.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612030001_article_engagement.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612090001_story_place_context.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612150001_article_search.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612150002_agent_citation_gate.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612160003_agent_unique_prose.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612160004_agent_unique_sources.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612160005_agent_news_inline_evidence.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612160006_agent_news_multiple_citations.sql', import.meta.url), 'utf8'));
  const repeatedParagraph = 'A substantial paragraph describing how the evidence was collected and which limitations apply to the reported result.';
  for (const [body, expected] of [
    [repeatedParagraph + '\n\n' + repeatedParagraph.toUpperCase(), true],
    [repeatedParagraph + '\n\nA different paragraph.', false],
    ['~~~\n' + repeatedParagraph + '\n\n' + repeatedParagraph + '\n~~~', false],
    ['\x60\x60\x60text\n' + repeatedParagraph + '\n\n' + repeatedParagraph + '\n\x60\x60\x60', false],
  ]) {
    const result = await db.query('select blog.agent_has_repeated_prose($1) as repeated', [body]);
    assert.equal(result.rows[0].repeated, expected);
  }
  for (const [body, sources, expected] of [
    ['A claim [1][2].', [{}, {}], true],
    ['Missing [3].', [{}, {}], false],
    ['Invalid [0].', [{}], false],
    ['Inline `[9]` and [1](https://example.org).', [{}], true],
    ['```\n[9]\n```\n~~~\n[8]\n~~~', [], true],
    ['No sources [1].', null, false],
  ]) {
    const result = await db.query('select blog.agent_citations_valid($1, $2::jsonb) as valid',
      [body, JSON.stringify(sources)]);
    assert.equal(result.rows[0].valid, expected, body);
  }
  const invalidStoredLocation = await db.query(
    "select blog.valid_story_locations($1::jsonb, $2::jsonb) as valid",
    [JSON.stringify([{ name: 'Nowhere', latitude: 95, longitude: 0, source_url: sample.sources[0].url, verified: true }]), JSON.stringify(sample.sources)],
  );
  assert.equal(invalidStoredLocation.rows[0].valid, false, 'the database rejects coordinates outside the valid world range');
  for (const actor of actors) await db.query('insert into auth.users values ($1)', [actor.id]);
  const pool = {
    query: (...args) => db.query(...args),
    connect: async () => ({ query: async (...args) => {
      const result = await db.query(...args);
      return { ...result, rowCount: result.command === 'SELECT' ? result.rows.length : result.affectedRows ?? result.rows.length };
    }, release() {} }),
  };
  const provider = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    const token = req.headers.authorization?.slice(7);
    if (req.url === '/auth/v1/user') {
      const user = actors.find(({ id }) => id === token);
      res.statusCode = user ? 200 : 401;
      return res.end(JSON.stringify(user ?? {}));
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const info = JSON.parse(raw || '{}');
    const user = actors.find(({ email, id }) => email === info.email || id === info.refresh_token) || alice;
    if (req.url?.startsWith('/auth/v1/token') || req.url === '/auth/v1/verify') {
      return res.end(JSON.stringify({ user, access_token: user.id, refresh_token: user.id, expires_in: 600 }));
    }
    if (req.url?.startsWith('/auth/v1/signup')) return res.end('{}');
    res.statusCode = 404;
    res.end('{}');
  });
  const providerUrl = await listen(provider);
  const origin = 'http://localhost:3100';
  const mediaDirectory = await mkdtemp(join(tmpdir(), 'openblog-agent-media-'));
  const store = createStore(null, pool);
  const app = createApp({ store, auth: createAuth(providerUrl, 'fixture-publishable-key', origin), origin,
    coverOrigin: 'https://blog.naborajs.me', mediaDirectory });
  const base = await listen(app);
  const form = (path, fields, actor, requestOrigin = origin) => fetch(base + path, {
    method: 'POST', redirect: 'manual',
    body: new URLSearchParams(fields),
    headers: { Origin: requestOrigin, ...(actor ? { Cookie: sessionCookie(actor.email) } : {}) },
  });

  try {
    await db.exec('set role openblog_runtime;');
    const login = await form('/account/login', { email: alice.email, password: 'long-password' });
    assert.equal(login.status, 303);
    assert.match(login.headers.get('set-cookie'), /HttpOnly/);
    const register = await form('/account/register', { email: alice.email, password: 'long-password' });
    assert.match(await register.text(), /Check your email/);
    const confirm = await form('/account/confirm', { token_hash: 'fixture-signup-token' });
    assert.equal(confirm.status, 303);
    assert.match(confirm.headers.get('set-cookie'), /HttpOnly/);
    assert.equal((await form('/account/join', { name: 'Alice' }, alice, 'https://elsewhere.example')).status, 403);
    for (const [actor, name] of [[alice, 'Alice'], [ed, 'Editor'], [extra, 'Extra']]) {
      assert.equal((await form('/account/join', { name }, actor)).status, 303);
    }
    await db.exec('reset role;');
    await db.query("update blog.memberships set role = 'editor' where user_id = $1", [ed.id]);
    await db.exec('set role openblog_runtime;');
    await assert.rejects(db.query('select secret_hash from blog.api_keys'), /permission denied/);
    await assert.rejects(db.query('select agent_role from blog.api_keys'), /permission denied/);
    await assert.rejects(db.query('select * from blog.agent_token_usage'), /permission denied/);
    const createKey = await form('/account/keys', { name: 'Hermes' }, alice);
    const key = /ob_[a-zA-Z0-9_-]{43}/.exec(await createKey.text())?.[0];
    assert.ok(key);
    const approvedKeyResponse = await form('/account/keys', { name: 'Hermes approved' }, alice);
    const approvedKey = /ob_[a-zA-Z0-9_-]{43}/.exec(await approvedKeyResponse.text())?.[0];
    assert.ok(approvedKey);
    await db.exec('reset role;');
    await db.query("update blog.api_keys set auto_publish = true, agent_role = 'operator' where name = 'Hermes approved'");
    await db.exec('set role openblog_runtime;');
    await assert.rejects(db.query('select auto_publish from blog.api_keys'), /permission denied/);
    await assert.rejects(db.query("update blog.api_keys set agent_role = 'operator'"), /permission denied/);
    await assert.rejects(db.query("update blog.posts set cover_credit = '{}'::jsonb"), /permission denied/);
    const preflight = (token) => fetch(base + '/api/v1/agent/capabilities', {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
    assert.equal((await preflight()).status, 401);
    const contributorAccess = await (await preflight(key)).json();
    assert.equal(contributorAccess.role, 'contributor');
    assert.equal(contributorAccess.media, null);
    assert.equal(contributorAccess.article_update, null);
    assert.ok(contributorAccess.draft.fields.includes('locations'));
    const operatorAccess = await (await preflight(approvedKey)).json();
    assert.equal(operatorAccess.role, 'operator');
    assert.equal(operatorAccess.media.path, '/api/v1/media');
    assert.equal(operatorAccess.article_update.method, 'PATCH');
    assert.equal(operatorAccess.article_update.path, '/api/v1/articles/{slug}');
    assert.ok(operatorAccess.article_update.fields.includes('locations'));
    assert.equal(operatorAccess.publication.separate_approval_required, true);
    const sendDraft = () => fetch(base + '/api/v1/drafts', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': 'day-one' },
      body: JSON.stringify(sample),
    });
    const first = await sendDraft();
    assert.equal(first.status, 201);
    const { draft } = await first.json();
    const repeat = await sendDraft();
    assert.equal(repeat.status, 200);
    assert.equal((await repeat.json()).draft.id, draft.id);
    const ownDraftCheck = await fetch(base + '/api/v1/articles/check?slug=how-publishing-works-check&title=How%20publishing%20works', {
      headers: { Authorization: 'Bearer ' + key },
    });
    assert.equal(ownDraftCheck.status, 200);
    assert.equal((await ownDraftCheck.json()).existing_slug, draft.slug);
    assert.equal((await fetch(base + '/api/v1/articles/check?slug=any-article&title=How%20publishing%20works')).status, 401);
    assert.equal((await fetch(base + '/articles/' + draft.slug)).status, 404);
    assert.equal((await fetch(base + '/account/drafts/' + draft.id, { headers: { Cookie: sessionCookie(extra.email) } })).status, 404);
    const deniedPublish = await fetch(base + '/api/v1/drafts/' + draft.id + '/publish', {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(deniedPublish.status, 403);
    const invalidAutoDraft = await fetch(base + '/api/v1/drafts', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey, 'Content-Type': 'application/json', 'Idempotency-Key': 'invalid-content' },
      body: JSON.stringify(sample),
    });
    assert.equal(invalidAutoDraft.status, 201);
    const invalidAuto = (await invalidAutoDraft.json()).draft;
    const rejectedContent = await fetch(base + '/api/v1/drafts/' + invalidAuto.id + '/publish', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey, 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(rejectedContent.status, 403);
    const validAutoDraft = await fetch(base + '/api/v1/drafts', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey, 'Content-Type': 'application/json', 'Idempotency-Key': 'valid-article' },
      body: JSON.stringify({ ...strictSample, cover_url: null, cover_alt: null }),
    });
    assert.equal(validAutoDraft.status, 201);
    const validAuto = (await validAutoDraft.json()).draft;
    assert.equal(await store.agentDraftUploadTarget(approvedKey, validAuto.slug), 'draft');
    const draftImageBytes = await readFile(new URL('../public/media/openblog-earth-hero.webp', import.meta.url));
    const draftImageDigest = createHash('sha256').update(draftImageBytes).digest('hex');
    const draftCoverForm = new FormData();
    draftCoverForm.append('file', new Blob([draftImageBytes], { type: 'image/webp' }), 'untrusted-name.webp');
    draftCoverForm.append('slug', validAuto.slug);
    draftCoverForm.append('alt_text', 'A conceptual Earth image used as an isolated cover-upload fixture.');
    draftCoverForm.append('cover_credit', JSON.stringify({
      ...coverCredit(draftImageDigest),
      visual_review: 'Local test fixture metadata; it does not assert production image rights.',
      relevance: 'An isolated upload fixture used to verify draft attachment and publish gating.',
    }));
    const draftCoverResponse = await fetch(base + '/api/v1/media', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey }, body: draftCoverForm,
    });
    assert.equal(draftCoverResponse.status, 201, await draftCoverResponse.clone().text());
    const draftCover = await draftCoverResponse.json();
    assert.equal(draftCover.attached_to_draft, true);
    assert.equal(draftCover.slug, validAuto.slug);
    assert.equal(draftCover.cover_url, `https://blog.naborajs.me/media/${draftImageDigest}-cover.webp`);
    const otherDraftCoverForm = new FormData();
    otherDraftCoverForm.append('file', new Blob([draftImageBytes], { type: 'image/webp' }), 'fixture.webp');
    otherDraftCoverForm.append('slug', draft.slug);
    otherDraftCoverForm.append('alt_text', 'An image submitted against another API key draft.');
    otherDraftCoverForm.append('cover_credit', JSON.stringify({ ...coverCredit(draftImageDigest) }));
    const otherDraftUpload = await fetch(base + '/api/v1/media', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey }, body: otherDraftCoverForm,
    });
    assert.equal(otherDraftUpload.status, 404, 'an operator key cannot attach media to another key’s draft');
    assert.equal((await readdir(mediaDirectory)).filter((name) => !name.startsWith('.')).length, 1,
      'a rejected cross-key draft upload leaves no additional media file');
    await db.exec('reset role;');
    const storedDraftCover = await db.query('select cover_url, cover_alt, cover_credit from blog.posts where slug = $1', [validAuto.slug]);
    assert.equal(storedDraftCover.rows[0].cover_url, draftCover.cover_url);
    assert.equal(storedDraftCover.rows[0].cover_credit.sha256, draftImageDigest);
    await db.exec('set role openblog_runtime;');
    const autoPublishRequest = () => fetch(base + '/api/v1/drafts/' + validAuto.id + '/publish', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey, 'Content-Type': 'application/json' }, body: '{}',
    });
    await db.exec('reset role;');
    await db.query("update blog.posts set sources = jsonb_set(sources, '{2,url}', to_jsonb((sources->0->>'url') || '#section')) where id = $1", [validAuto.id]);
    await db.exec('set role openblog_runtime;');
    const duplicateSources = await autoPublishRequest();
    assert.equal(duplicateSources.status, 422, 'fragments do not make duplicate sources independent');
    assert.match((await duplicateSources.json()).error, /distinct article sources/);
    await db.exec('reset role;');
    await db.query('update blog.posts set sources = $1::jsonb where id = $2', [JSON.stringify(strictSample.sources), validAuto.id]);
    await db.query("update blog.posts set section = 'news', body = $1 where id = $2", [strictSample.body + '\n\n```\n[1]\n```', validAuto.id]);
    await db.exec('set role openblog_runtime;');
    const missingEvidence = await autoPublishRequest();
    assert.equal(missingEvidence.status, 422, 'citations inside code do not support news claims');
    assert.match((await missingEvidence.json()).error, /two distinct listed sources/);
    await db.exec('reset role;');
    await db.query("update blog.posts set body = $1 where id = $2", [strictSample.body + '\n\nEvidence [1].', validAuto.id]);
    await db.exec('set role openblog_runtime;');
    assert.equal((await autoPublishRequest()).status, 422, 'one cited source is insufficient');
    await db.exec('reset role;');
    await db.query("update blog.posts set body = $1 where id = $2", [strictSample.body + '\n\nEvidence [1] and [2].', validAuto.id]);
    await db.exec('set role openblog_runtime;');
    const checkEdition = async paths => {
      for (const path of paths) {
        const response = await fetch(base + path);
        assert.equal(response.status, 200, path);
        assert.match(response.headers.get('cache-control'), /max-age=0, must-revalidate/, path);
        assert.ok((await response.text()).includes(validAuto.slug), 'new publication missing from ' + path);
      }
    };
    await fetch(base + '/').then(r => r.text());
    const publishNews = await autoPublishRequest();
    assert.equal(publishNews.status, 200, 'two listed inline sources permit news publication');
    await checkEdition(['/', '/news/rss.xml', '/news-sitemap.xml', '/sitemap.xml', '/llms.txt']);
    await db.exec('reset role;');
    await db.query("update blog.posts set status = 'draft', section = 'teaching', published_at = null where id = $1", [validAuto.id]);
    await db.exec('set role openblog_runtime;');
    await db.exec('reset role;');
    await db.query('update blog.posts set body = $1 where id = $2', [strictSample.body + '\n\nUnsupported claim [99].', validAuto.id]);
    await db.exec('set role openblog_runtime;');
    assert.equal((await autoPublishRequest()).status, 403, 'unresolved citations block publication');
    await db.exec('reset role;');
    await db.query('update blog.posts set body = $1 where id = $2',
      [strictSample.body + '\n\n' + repeatedParagraph + '\n\n' + repeatedParagraph, validAuto.id]);
    await db.exec('set role openblog_runtime;');
    const repeatedResponse = await autoPublishRequest();
    assert.equal(repeatedResponse.status, 422);
    assert.match((await repeatedResponse.json()).error, /repeated substantial paragraphs/);
    await db.exec('reset role;');
    await db.query('update blog.posts set body = $1 where id = $2', [strictSample.body, validAuto.id]);
    await db.exec('set role openblog_runtime;');
    const autoPublished = await autoPublishRequest();
    assert.equal(autoPublished.status, 200);
    const publication = await autoPublished.json();
    assert.equal(publication.status, 'published');
    assert.equal(publication.slug, validAuto.slug);
    await checkEdition(['/blogs/rss.xml', '/feed.xml', '/sitemap.xml', '/llms.txt']);
    assert.equal((await (await fetch(base + '/api/v1/articles/' + validAuto.slug)).json()).title, strictSample.title);
    const newDigest = 'b'.repeat(64);
    const coverUpdate = {
      cover_url: 'https://blog.naborajs.me/media/covers/commons-' + newDigest + '-cover.jpg',
      cover_alt: 'A technician tests a network switch in a lab.', cover_credit: coverCredit(newDigest),
    };
    const coverPath = '/api/v1/articles/' + validAuto.slug + '/cover';
    const sendCoverUpdate = (token, payload = coverUpdate) => fetch(base + coverPath, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    assert.equal((await sendCoverUpdate(key)).status, 403, 'ordinary agent keys cannot replace published covers');
    assert.equal((await sendCoverUpdate(approvedKey, { ...coverUpdate, title: 'Forbidden text edit' })).status, 400);
    const coverSaved = await sendCoverUpdate(approvedKey);
    assert.equal(coverSaved.status, 200);
    const coverResult = await coverSaved.json();
    assert.equal(coverResult.status, 'updated');
    assert.equal(coverResult.updated_slug, validAuto.slug);
    assert.equal(coverResult.updated_cover_credit.sha256, newDigest);
    const coverReadback = await (await fetch(base + '/api/v1/articles/' + validAuto.slug)).json();
    assert.equal(coverReadback.cover_url, coverUpdate.cover_url);
    assert.equal(coverReadback.cover_credit.creator, 'Example photographer');
    assert.equal(coverReadback.title, strictSample.title, 'the cover route does not edit article text');
    assert.equal(coverReadback.body, strictSample.body, 'the cover route preserves the published article body');
    assert.equal(coverReadback.published_at, publication.published_at, 'the original publication time is preserved');
    const attributedArticle = await (await fetch(base + '/articles/' + validAuto.slug)).text();
    assert.match(attributedArticle, /Photo by <a[^>]+>Example photographer<\/a>/);
    assert.match(attributedArticle, /href="https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/"/);
    const cc0Digest = 'c'.repeat(64);
    const cc0CoverUpdate = {
      cover_url: 'https://blog.naborajs.me/media/covers/commons-' + cc0Digest + '-cover.jpg',
      cover_alt: 'A technician tests a network switch in a lab.',
      cover_credit: {
        ...coverCredit(cc0Digest),
        license: 'CC0',
        license_url: 'https://creativecommons.org/publicdomain/zero/1.0/deed.en',
      },
    };
    const cc0CoverSaved = await sendCoverUpdate(approvedKey, cc0CoverUpdate);
    assert.equal(cc0CoverSaved.status, 200, 'the approved route accepts the canonical Commons CC0 deed URL');
    const cc0Readback = await (await fetch(base + '/api/v1/articles/' + validAuto.slug)).json();
    assert.equal(cc0Readback.cover_credit.license, 'CC0');
    assert.equal(cc0Readback.cover_credit.sha256, cc0Digest);
    assert.equal(cc0Readback.body, strictSample.body, 'CC0 cover metadata cannot edit article text');
    const cc0Article = await (await fetch(base + '/articles/' + validAuto.slug)).text();
    assert.match(cc0Article, /href="https:\/\/creativecommons\.org\/publicdomain\/zero\/1\.0\/deed\.en"/);
    const ccBy25Digest = 'd'.repeat(64);
    const ccBy25CoverUpdate = {
      cover_url: 'https://blog.naborajs.me/media/covers/commons-' + ccBy25Digest + '-cover.jpg',
      cover_alt: 'A technician tests a network switch in a lab.',
      cover_credit: {
        ...coverCredit(ccBy25Digest), license: 'CC BY 2.5',
        license_url: 'https://creativecommons.org/licenses/by/2.5',
      },
    };
    const ccBy25CoverSaved = await sendCoverUpdate(approvedKey, ccBy25CoverUpdate);
    assert.equal(ccBy25CoverSaved.status, 200, 'the approved route accepts CC BY 2.5 with attribution');
    const ccBy25Readback = await (await fetch(base + '/api/v1/articles/' + validAuto.slug)).json();
    assert.equal(ccBy25Readback.cover_credit.license, 'CC BY 2.5');
    assert.equal(ccBy25Readback.cover_credit.sha256, ccBy25Digest);
    const ccBy25Article = await (await fetch(base + '/articles/' + validAuto.slug)).text();
    assert.match(ccBy25Article, /href="https:\/\/creativecommons\.org\/licenses\/by\/2\.5"/);
    const nonOperatorStats = await fetch(base + '/api/v1/stats/tokens', { headers: { Authorization: 'Bearer ' + key } });
    assert.equal(nonOperatorStats.status, 403, 'contributor keys cannot read NVIDIA usage');
    const blankStats = await fetch(base + '/api/v1/stats/tokens', { headers: { Authorization: 'Bearer ' + approvedKey } });
    assert.equal(blankStats.status, 200);
    assert.equal((await blankStats.json()).total_requests, 0);
    const usagePayload = { request_id: 'nvidia-response-001', model: 'nvidia/example-model', input_tokens: 1234, output_tokens: 234 };
    const reportUsage = () => fetch(base + '/api/v1/stats/tokens', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(usagePayload),
    });
    const usageSaved = await reportUsage();
    assert.equal(usageSaved.status, 201);
    assert.equal((await usageSaved.json()).recorded, true);
    const usageRetry = await reportUsage();
    assert.equal(usageRetry.status, 200);
    assert.equal((await usageRetry.json()).recorded, false, 'the same provider request is idempotent');
    const usageStats = await (await fetch(base + '/api/v1/stats/tokens', {
      headers: { Authorization: 'Bearer ' + approvedKey },
    })).json();
    assert.equal(usageStats.total_input_tokens, 1234);
    assert.equal(usageStats.total_output_tokens, 234);
    assert.equal(usageStats.total_requests, 1);
    assert.equal(usageStats.daily_requests, 1);
    assert.equal(usageStats.rate_limit_rpm, 40);
    assert.ok(usageStats.rate_limit_remaining < 40);
    assert.match(usageStats.last_reset, /^\d{4}-\d\d-/);
    const invalidUsage = await fetch(base + '/api/v1/stats/tokens', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...usagePayload, request_id: 'bad-count', input_tokens: 5_000_001 }),
    });
    assert.equal(invalidUsage.status, 400);

    const imageBytes = await readFile(new URL('../public/media/openblog-earth-hero.webp', import.meta.url));
    const imageDigest = createHash('sha256').update(imageBytes).digest('hex');
    const uploadForm = new FormData();
    uploadForm.append('file', new Blob([imageBytes], { type: 'image/webp' }), '../../client-name.webp');
    uploadForm.append('slug', validAuto.slug);
    uploadForm.append('alt_text', 'A conceptual Earth illustration used to verify the media upload route.');
    uploadForm.append('cover_credit', JSON.stringify({
      ...coverCredit(imageDigest),
      visual_review: 'Test fixture metadata for the upload route; source rights are not asserted by this test.',
      relevance: 'Temporary fixture only, verifying file hashing and route behavior in an isolated directory.',
    }));
    const mediaUpload = await fetch(base + '/api/v1/media', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey }, body: uploadForm,
    });
    assert.equal(mediaUpload.status, 201);
    const uploaded = await mediaUpload.json();
    assert.equal(uploaded.success, true);
    assert.equal(uploaded.size_bytes, imageBytes.length);
    assert.equal(uploaded.cover_alt, 'A conceptual Earth illustration used to verify the media upload route.');
    assert.equal(uploaded.cover_url, `https://blog.naborajs.me/media/${imageDigest}-cover.webp`);
    assert.equal((await readdir(mediaDirectory)).filter((name) => !name.startsWith('.')).length, 1);
    const publicImage = await fetch(base + new URL(uploaded.cover_url).pathname);
    assert.equal(publicImage.status, 200);
    assert.equal(publicImage.headers.get('content-type'), 'image/webp');
    assert.equal(publicImage.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(publicImage.headers.get('content-security-policy').includes("media-src 'self' https:"), true);
    const tile = await fetch(base + `/tunnel-cover/${imageDigest}-cover.webp`);
    assert.equal(tile.status, 200);
    assert.equal(tile.headers.get('content-type'), 'image/webp');
    assert.equal(tile.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert((await tile.arrayBuffer()).byteLength < imageBytes.length);
    for (const width of [360, 720, 1200]) {
      const variant = await fetch(base + `/cover-variant/${width}/${imageDigest}-cover.webp`);
      assert.equal(variant.status, 200);
      assert.equal(variant.headers.get('content-type'), 'image/webp');
      assert.equal(variant.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      const bytes = Buffer.from(await variant.arrayBuffer());
      const metadata = await sharp(bytes).metadata();
      assert.equal(metadata.width, width);
      assert(bytes.length < imageBytes.length);
    }
    assert.equal((await fetch(base + `/cover-variant/999/${imageDigest}-cover.webp`)).status, 404);
    assert.equal((await fetch(base + '/cover-variant/360/../../server.mjs')).status, 404);
    assert.equal((await fetch(base + '/tunnel-cover/legacy/invalid-file.txt')).status, 404);

    const svgForm = new FormData();
    svgForm.append('file', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: 'image/svg+xml' }), 'icon.svg');
    const rejectedSvg = await fetch(base + '/api/v1/media', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey }, body: svgForm,
    });
    assert.equal(rejectedSvg.status, 415, 'SVG uploads are rejected');
    const invalidRasterForm = new FormData();
    invalidRasterForm.append('file', new Blob(['not really a PNG'], { type: 'image/png' }), 'fake.png');
    invalidRasterForm.append('slug', validAuto.slug);
    invalidRasterForm.append('alt_text', 'A malformed PNG test file.');
    invalidRasterForm.append('cover_credit', JSON.stringify(coverCredit('e'.repeat(64))));
    const invalidRaster = await fetch(base + '/api/v1/media', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey }, body: invalidRasterForm,
    });
    assert.equal(invalidRaster.status, 415, 'the declared MIME type must match raster file bytes');
    const png = await sharp({ create: { width: 320, height: 180, channels: 3, background: '#345678' } }).png().toBuffer();
    const truncatedForm = new FormData();
    truncatedForm.append('file', new Blob([png.subarray(0, 33)], { type: 'image/png' }), 'truncated.png');
    truncatedForm.append('slug', validAuto.slug);
    truncatedForm.append('alt_text', 'A truncated image fixture.');
    truncatedForm.append('cover_credit', JSON.stringify(coverCredit(createHash('sha256').update(png.subarray(0, 33)).digest('hex'))));
    const truncatedUpload = await fetch(base + '/api/v1/media', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey }, body: truncatedForm,
    });
    assert.equal(truncatedUpload.status, 415, 'a valid image header cannot stand in for a decodable image');
    const oversizedForm = new FormData();
    oversizedForm.append('file', new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'image/jpeg' }), 'large.jpg');
    const oversizedUpload = await fetch(base + '/api/v1/media', {
      method: 'POST', headers: { Authorization: 'Bearer ' + approvedKey }, body: oversizedForm,
    });
    assert.equal(oversizedUpload.status, 413, 'files larger than 5 MiB are rejected');
    assert.equal((await readdir(mediaDirectory)).filter((name) => !name.startsWith('.')).length, 1,
      'rejected uploads leave no published files behind');
    const contributorPatch = await fetch(base + '/api/v1/articles/' + validAuto.slug, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ summary: 'Not authorized.' }),
    });
    assert.equal(contributorPatch.status, 403, 'contributor keys cannot edit published articles');
    const forbiddenPatch = await fetch(base + '/api/v1/articles/' + validAuto.slug, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + approvedKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Changed title' }),
    });
    assert.equal(forbiddenPatch.status, 400, 'the API rejects fields outside the update allowlist');
    const beforeAgentPatch = await (await fetch(base + '/api/v1/articles/' + validAuto.slug)).json();
    const locationValidation = await db.query(
      'select blog.valid_story_locations($1::jsonb, $2::jsonb) as valid',
      [JSON.stringify([{ name: 'London', region: 'Greater London', country: 'United Kingdom',
        context: 'The cited report identifies London as the location of the announced work.',
        latitude: 51.5072, longitude: -0.1276, source_url: strictSample.sources[0].url, verified: true }]), JSON.stringify(strictSample.sources)],
    );
    assert.equal(locationValidation.rows[0].valid, true, 'database location validation accepts a cited in-range point');
    const agentPatch = await fetch(base + '/api/v1/articles/' + validAuto.slug, {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + approvedKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cover_url: uploaded.cover_url, cover_alt: uploaded.cover_alt, cover_credit: uploaded.cover_credit,
        summary: 'A revised summary that stays within the approved article fields.',
        body: '## Revised explanation\n\nThe body has been carefully updated.', related_slugs: [],
        locations: [{ name: 'London', region: 'Greater London', country: 'United Kingdom',
          context: 'The cited report identifies London as the location of the announced work.',
          latitude: 51.5072, longitude: -0.1276, source_url: strictSample.sources[0].url, verified: true }],
      }),
    });
    assert.equal(agentPatch.status, 200, await agentPatch.clone().text());
    assert.deepEqual((await agentPatch.json()).updated_fields.sort(), ['body', 'cover_alt', 'cover_credit', 'cover_url', 'locations', 'related_slugs', 'summary'].sort());
    const afterAgentPatch = await (await fetch(base + '/api/v1/articles/' + validAuto.slug)).json();
    assert.equal(afterAgentPatch.cover_url, uploaded.cover_url);
    assert.equal(afterAgentPatch.cover_credit.sha256, imageDigest);
    assert.equal(afterAgentPatch.summary, 'A revised summary that stays within the approved article fields.');
    assert.equal(afterAgentPatch.body, '## Revised explanation\n\nThe body has been carefully updated.');
    const bodySearch = await (await fetch(base + '/api/v1/articles?q=carefully+updated')).json();
    assert.ok(bodySearch.articles.some((item) => item.slug === validAuto.slug), 'search includes published article bodies');
    const filteredBodySearch = await store.articles({ search: 'carefully updated', section: 'teaching' });
    assert.equal(filteredBodySearch.some((item) => item.slug === validAuto.slug), afterAgentPatch.section === 'teaching');
    const partialSearch = await store.articles({ search: 'revised summ' });
    assert.ok(partialSearch.some((item) => item.slug === validAuto.slug), 'partial title or summary search remains available');
    assert.deepEqual(afterAgentPatch.related_slugs, []);
    assert.deepEqual(afterAgentPatch.locations, [{ name: 'London', region: 'Greater London', country: 'United Kingdom',
      context: 'The cited report identifies London as the location of the announced work.',
      latitude: 51.5072, longitude: -0.1276, source_url: strictSample.sources[0].url, verified: true }]);
    const londonArticles = await (await fetch(base + '/api/v1/articles?place=London&limit=5')).json();
    assert.ok(londonArticles.articles.some((item) => item.slug === validAuto.slug));
    const locatedListArticle = londonArticles.articles.find((item) => item.slug === validAuto.slug);
    assert.deepEqual(locatedListArticle.sources, strictSample.sources,
      'article listings include cited sources so verified place context can be rendered');
    for (const place of ['Greater London', 'United Kingdom']) {
      const matching = await (await fetch(base + '/api/v1/articles?place=' + encodeURIComponent(place) + '&limit=5')).json();
      assert.ok(matching.articles.some((item) => item.slug === validAuto.slug), `${place} should match the canonical location hierarchy`);
    }
    const parisArticles = await (await fetch(base + '/api/v1/articles?place=Paris&limit=5')).json();
    assert.equal(parisArticles.articles.some((item) => item.slug === validAuto.slug), false);
    const mapLocation = [{ name: 'London', region: 'Greater London', country: 'United Kingdom',
      context: 'The cited report identifies London as the location of the announced work.',
      latitude: 51.5072, longitude: -0.1276, source_url: strictSample.sources[0].url, verified: true }];
    await db.exec('reset role;');
    await db.query(`insert into blog.posts (author_name, slug, section, title, topic, summary, body, sources, locations, status, published_at)
      values ($1, $2, 'news', $3, $4, $5, $6, $7::jsonb, $8::jsonb, 'published', now())`,
    ['OpenBlog test desk', 'geographic-context-news-test', 'Verified London transport update', 'World',
      'A database-backed news fixture for geographic context rendering.', '## Report\n\nA source-backed location fixture.',
      JSON.stringify(strictSample.sources), JSON.stringify(mapLocation)]);
    await db.exec(`insert into blog.posts (author_name, slug, section, title, summary, body, status, published_at) values
      ('Test', 'sitemap-old-news', 'news', 'Old', 'Summary', 'Body', 'published', now() - interval '49 hours'),
      ('Test', 'sitemap-future-news', 'news', 'Future', 'Summary', 'Body', 'published', now() + interval '1 day'),
      ('Test', 'sitemap-draft-news', 'news', 'Draft', 'Summary', 'Body', 'draft', null)`);
    await db.exec('set role openblog_runtime;');
    const newsSitemap = await store.newsSitemapArticles();
    assert.ok(newsSitemap.some((article) => article.slug === 'geographic-context-news-test'));
    assert.ok(newsSitemap.every((article) => !['sitemap-old-news', 'sitemap-future-news', 'sitemap-draft-news'].includes(article.slug)));
    assert.ok(newsSitemap.every((article) => Object.keys(article).sort().join(',') === 'published_at,section,slug,title'));
    const newsSitemapXml = await (await fetch(base + '/news-sitemap.xml')).text();
    assert.match(newsSitemapXml, /geographic-context-news-test/);
    assert.doesNotMatch(newsSitemapXml, /sitemap-(?:old|future|draft)-news/);
    const locatedNewsApi = await (await fetch(base + '/api/v1/articles?section=news&place=London&limit=5')).json();
    assert.ok(locatedNewsApi.articles.some((item) => item.slug === 'geographic-context-news-test'));
    const mappedHomepage = await (await fetch(base + '/')).text();
    assert.match(mappedHomepage, /class="home-map-pin" href="\/articles\/geographic-context-news-test"/);
    const mappedNewsPage = await (await fetch(base + '/news')).text();
    assert.match(mappedNewsPage, /href="\/news\?place=London%2C%20Greater%20London%2C%20United%20Kingdom"/);
    const mappedArticlePage = await (await fetch(base + '/articles/geographic-context-news-test')).text();
    assert.match(mappedArticlePage, /class="article-location-context"/);
    assert.match(mappedArticlePage, /The cited report identifies London as the location of the announced work\./);
    const articleHtml = await (await fetch(base + '/articles/' + validAuto.slug)).text();
    const schemaJson = articleHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
    assert(schemaJson, 'article pages include structured data');
    const schemaGraph = JSON.parse(schemaJson)['@graph'];
    const indexedArticle = schemaGraph.find((node) => ['NewsArticle', 'BlogPosting'].includes(node['@type']));
    const breadcrumb = schemaGraph.find((node) => node['@type'] === 'BreadcrumbList');
    assert.equal(indexedArticle.url, origin + '/articles/' + validAuto.slug);
    assert.equal(breadcrumb.itemListElement[2].item, indexedArticle.url);
    assert.deepEqual(indexedArticle.contentLocation, [{
      '@type': 'Place', name: 'London, Greater London, United Kingdom',
      description: 'The cited report identifies London as the location of the announced work.',
      geo: { '@type': 'GeoCoordinates', latitude: 51.5072, longitude: -0.1276 },
      address: { '@type': 'PostalAddress', addressLocality: 'London', addressRegion: 'Greater London', addressCountry: 'United Kingdom' },
    }]);
    const constraintState = await db.query("select conname, convalidated from pg_catalog.pg_constraint where conrelid = 'blog.posts'::regclass and conname = 'posts_locations_match_sources'");
    assert.equal(constraintState.rows.length, 1, 'the location check is attached to blog.posts');
    assert.equal(afterAgentPatch.title, beforeAgentPatch.title);
    assert.equal(afterAgentPatch.author_name, beforeAgentPatch.author_name);
    assert.deepEqual(afterAgentPatch.sources, beforeAgentPatch.sources);
    assert.equal(afterAgentPatch.published_at, beforeAgentPatch.published_at);
    const missingArticlePatch = await fetch(base + '/api/v1/articles/no-such-article', {
      method: 'PATCH', headers: { Authorization: 'Bearer ' + approvedKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ summary: 'This should not be saved.' }),
    });
    assert.equal(missingArticlePatch.status, 404);
    const duplicateCheck = await fetch(base + '/api/v1/articles/check?slug=checked-example&title=A%20checked%20example%20article', {
      headers: { Authorization: 'Bearer ' + approvedKey },
    });
    assert.equal(duplicateCheck.status, 200);
    const duplicateResult = await duplicateCheck.json();
    assert.equal(duplicateResult.exists, true);
    assert.equal(duplicateResult.title_duplicate, true);
    assert.equal(duplicateResult.existing_slug, validAuto.slug);
    assert.notEqual(duplicateResult.suggested_slug, 'checked-example');
    const retryPublish = await (await autoPublishRequest()).json();
    assert.equal(retryPublish.published_at, publication.published_at);
    assert.equal((await form('/account/drafts/' + draft.id + '/publish', sample, alice)).status, 403);
    const sourceArticle = { ...sample, body: sample.body + '\n\nSupabase handles data storage.' };
    const published = await form('/account/drafts/' + draft.id + '/publish', sourceArticle, ed);
    assert.equal(published.status, 303);
    assert.equal(published.headers.get('location'), '/articles/' + draft.slug);
    const engagement = (slug, action, actor, requestOrigin = origin) => fetch(base + `/engagement/${slug}/${action}`, {
      method: 'POST', headers: { Origin: requestOrigin, ...(actor ? { Cookie: sessionCookie(actor.email) } : {}) },
    });
    assert.equal((await engagement(draft.slug, 'view', null, 'https://elsewhere.example')).status, 403);
    assert.equal((await engagement('missing-story', 'view')).status, 404);
    assert.equal((await engagement(draft.slug, 'like')).status, 401);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(await (await engagement(draft.slug, 'view')).json(), { views: 1, likes: attempt });
      assert.deepEqual(await (await engagement(draft.slug, 'like', alice)).json(), { views: 1, likes: 1 });
    }
    assert.match(await (await fetch(base + '/blogs')).text(), /Most liked blogs/);
    assert.match(await (await fetch(base + '/blogs')).text(), /Popular blogs/);
    await assert.rejects(db.query('select * from blog.article_views'), /permission denied/);
    const feedback = await form('/feedback', {
      article_slug: draft.slug, category: 'correction', message: 'Please verify the linked source for this explanation.'
    });
    assert.equal(feedback.status, 303);
    assert.equal(feedback.headers.get('location'), `/articles/${draft.slug}?feedback=sent#reader-feedback`);
    assert.equal((await form('/feedback', {
      article_slug: draft.slug, category: 'correction', message: 'Please verify the linked source for this explanation.'
    }, null, 'https://elsewhere.example')).status, 403);
    assert.equal((await form('/feedback', {
      article_slug: draft.slug, category: 'unknown', message: 'Please verify the linked source for this explanation.'
    })).status, 400);
    await assert.rejects(db.query('select * from blog.reader_feedback'), /permission denied/);
    await assert.rejects(db.query("update blog.reader_feedback set message = 'changed report text with enough characters'"), /permission denied/);
    await assert.rejects(db.query("insert into blog.reader_feedback (article_slug, category, message) values ('not-published', 'correction', 'This article is not published yet.')"), /row-level security/);
    await db.exec('reset role;');
    assert.equal((await db.query('select count(*)::int as reports from blog.reader_feedback')).rows[0].reports, 1);
    await db.exec('set role anon;');
    await assert.rejects(db.query("insert into blog.reader_feedback (category, message) values ('other', 'This anonymous direct insert is blocked.')"), /permission denied/);
    await assert.rejects(db.query('select * from blog.reader_feedback'), /permission denied/);
    await db.exec('set role openblog_runtime;');
    const detail = await (await fetch(base + '/api/v1/articles/' + draft.slug)).json();
    assert.equal(detail.title, sample.title);
    assert.equal(detail.author_name, 'Alice');
    assert.equal(detail.author_id, undefined);
    assert.match(await (await fetch(base + '/blogs')).text(), /How publishing works/);
    assert.doesNotMatch(await (await fetch(base + '/news')).text(), /How publishing works/);
    assert.match(await (await fetch(base + '/robots.txt')).text(), /User-agent: OAI-SearchBot\nAllow: \//);
    assert.match(await (await fetch(base + '/sitemap.xml')).text(), new RegExp(draft.slug));
    const publicPath = '/articles/' + draft.slug;
    const topic = { ...sample, title: 'What is Supabase?', topic: 'Database' };
    const targetDraft = await form('/account/drafts/new', topic, alice);
    const targetPath = targetDraft.headers.get('location');
    assert.match(targetPath, /^\/account\/drafts\//);
    const privateOtherDraftCheck = await fetch(base + '/api/v1/articles/check?slug=supabase-before-publication&title=What%20is%20Supabase%3F', {
      headers: { Authorization: 'Bearer ' + key },
    });
    assert.equal(privateOtherDraftCheck.status, 200);
    const otherDraftCheck = await privateOtherDraftCheck.json();
    assert.equal(otherDraftCheck.title_duplicate, false, 'another contributor’s private draft is not disclosed');
    assert.deepEqual(otherDraftCheck.matches, []);
    const beforePublishConnections = await (await fetch(base + '/api/v1/articles/' + draft.slug + '/connections')).json();
    assert.equal(beforePublishConnections.connections.some((item) => item.title === 'What is Supabase?'), false);
    assert.doesNotMatch(await (await fetch(base + publicPath)).text(), /class="topic-link"/);
    const targetPublished = await form(targetPath + '/publish', topic, ed);
    const targetArticle = targetPublished.headers.get('location');
    assert.match(targetArticle, /^\/articles\//);
    const afterPublishConnections = await (await fetch(base + '/api/v1/articles/' + draft.slug + '/connections')).json();
    assert.equal(afterPublishConnections.connections.some((item) => item.title === 'What is Supabase?'), true);
    for (const connection of afterPublishConnections.connections) {
      assert.equal((await fetch(base + new URL(connection.url).pathname)).status, 200, connection.url);
    }
    const linkedOlderArticle = await (await fetch(base + publicPath)).text();
    assert.ok(linkedOlderArticle.includes(`href="${targetArticle}" class="topic-link">Supabase</a>`));
    assert.equal((await (await fetch(base + '/api/v1' + publicPath)).json()).body, sourceArticle.body);
    const editPath = '/account' + publicPath;
    const editorHeaders = { Cookie: sessionCookie(ed.email) };
    assert.doesNotMatch(await (await fetch(base + publicPath)).text(), /Edit article/);
    assert.match(await (await fetch(base + publicPath, { headers: editorHeaders })).text(), /Edit article/);
    assert.match(await (await fetch(base + editPath, { headers: editorHeaders })).text(), /Edit published article/);
    assert.equal((await fetch(base + editPath, { headers: { Cookie: sessionCookie(alice.email) } })).status, 404);
    const revised = { ...sample, title: 'Updated published article' };
    assert.equal((await form(editPath, revised, alice)).status, 403);
    const saved = await form(editPath, revised, ed);
    assert.equal(saved.status, 303);
    assert.equal(saved.headers.get('location'), publicPath);
    const updated = await (await fetch(base + '/api/v1' + publicPath)).json();
    assert.equal(updated.title, revised.title);
    assert.equal(updated.published_at, detail.published_at);
    const account = await (await fetch(base + '/account', { headers: { Cookie: sessionCookie(alice.email) } })).text();
    assert.doesNotMatch(account, new RegExp(key));
    const revoke = /<strong>Hermes<\/strong><small>[^<]*<\/small><\/div>\s*<form method="post" action="([^"]+\/revoke)"/.exec(account)?.[1];
    assert.ok(revoke);
    assert.equal((await form(revoke, {}, alice)).status, 303);
    assert.equal((await sendDraft()).status, 401);
  } finally {
    await close(app);
    await close(provider);
    await db.close();
    await rm(mediaDirectory, { recursive: true, force: true });
  }
});

test('agent API rate limits bearer keys to 40 requests per minute and returns Retry-After', async () => {
  const firstKey = 'ob_' + 'a'.repeat(43);
  const secondKey = 'ob_' + 'b'.repeat(43);
  const thirdKey = 'ob_' + 'c'.repeat(43);
  const validKeys = new Set([firstKey, secondKey, thirdKey]);
  const server = createApp({ store: {
    demo: false,
    articles: async () => [],
    agentKeyAccess: async (key) => validKeys.has(key) ? { agent_role: 'contributor' } : null,
  }, auth: null, origin: 'http://localhost:3100' });
  const base = await listen(server);
  const request = (key) => fetch(base + '/api/v1/articles?limit=1', { headers: { Authorization: 'Bearer ' + key } });
  try {
    for (let index = 0; index < 40; index++) assert.equal((await request(firstKey)).status, 200);
    const limited = await request(firstKey);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.equal((await request(secondKey)).status, 200, 'another key receives its own bucket');
    for (let index = 0; index < 3400; index++) {
      const invalidKey = 'ob_' + index.toString(36).padStart(43, '0');
      const clientIp = `198.${18 + Math.floor(index / 65536)}.${Math.floor(index / 256) % 256}.${index % 256}`;
      const result = await fetch(base + '/api/v1/articles?limit=1', {
        headers: { Authorization: 'Bearer ' + invalidKey, 'X-Forwarded-For': clientIp },
      });
      assert.equal(result.status, 200, 'invalid credentials on public reads must not consume bearer-key buckets');
    }
    assert.equal((await request(thirdKey)).status, 200,
      'many distinct invalid tokens must not exhaust the in-memory bucket cap for a valid key');
  } finally { await close(server); }
});

test('contextual catalog shares concurrent reads and refreshes after a published edit', async () => {
  let reads = 0;
  let title = 'What is Supabase?';
  const client = {
    async query(sql) {
      if (sql.startsWith('update blog.posts')) { title = 'What is PostgreSQL?'; return { rows: [{ slug: 'definition' }] }; }
      return { rows: [] };
    },
    release() {},
  };
  const store = createStore(null, {
    async query() { reads++; return { rows: [{ slug: 'definition', title }] }; },
    async connect() { return client; },
  });
  const article = { slug: 'guide', body: 'Supabase and PostgreSQL.' };
  const [first, second] = await Promise.all([store.connectionCandidates(article), store.connectionCandidates(article)]);
  assert.deepEqual(first, second);
  assert.equal(reads, 1);
  assert.equal(first[0].title, 'What is Supabase?');
  await store.updatePublished({ id: 'editor' }, 'definition', {});
  const refreshed = await store.connectionCandidates(article);
  assert.equal(reads, 2);
  assert.equal(refreshed[0].title, 'What is PostgreSQL?');
});

test('connection candidates retain Unicode case folds and ignore ambiguous terms', async () => {
  const rows = [
    { slug: 'system', title: 'What is System?' },
    { slug: 'kernel', title: 'What is Kernel?' },
    { slug: 'cafe', title: 'What is Caf\u00e9?' },
    { slug: 'shared-one', title: 'What is Shared?' },
    { slug: 'shared-two', title: 'Understanding Shared' },
    { slug: 'self', title: 'What is Self?' },
  ];
  const store = createStore(null, { query: async () => ({ rows }), end: async () => {} });
  const result = await store.connectionCandidates({ slug: 'self', body: '\u017fystem, \u212aernel and Caf\u00e9 and Shared Self systems.' });
  assert.deepEqual(result.map(({ slug }) => slug).sort(), ['cafe', 'kernel', 'system']);
  assert.deepEqual(await store.connectionCandidates({ slug: 'self', body: 'Nothing relevant.' }), []);
});

test('rendered contextual links resolve Unicode case folds and reject folded ambiguities', async () => {
  const rows = [
    { slug: 'system', title: 'What is System?' },
    { slug: 'greek', title: 'What is Σίσυφος?' },
    { slug: 'ambiguous-one', title: 'What is Cosmos?' },
    { slug: 'ambiguous-two', title: 'What is Coſmos?' },
  ];
  const body = 'A ſystem and Σίσυφος connect to Coſmos.';
  const store = createStore(null, { query: async () => ({ rows }) });
  const candidates = await store.connectionCandidates({ slug: 'other', body });
  assert.deepEqual(candidates.map(({ slug }) => slug).sort(), ['greek', 'system']);
  const result = markdown(body, rows, 'other');
  assert.match(result.bodyHtml, /href="\/articles\/system"[^>]*>ſystem<\/a>/);
  assert.match(result.bodyHtml, /href="\/articles\/greek"[^>]*>Σίσυφος<\/a>/);
  assert.doesNotMatch(result.bodyHtml, /\/articles\/ambiguous/);
});

test('embedded article images use safe schemes and private lazy loading', () => {
  const body = '![Photo](https://images.example.org/photo.jpg)\n\n' +
    '<img src="/media/local.jpg" alt="Local" referrerpolicy="unsafe-url">\n\n' +
    '![Insecure](http://images.example.org/insecure.jpg)\n\n![Relative](//images.example.org/tracker.jpg)';
  const html = markdown(body).bodyHtml;
  const images = [...html.matchAll(/<img\b[^>]*>/g)].map((match) => match[0]);
  assert.equal(images.length, 2);
  for (const image of images) {
    assert.match(image, /loading="lazy"/);
    assert.match(image, /decoding="async"/);
    assert.match(image, /referrerpolicy="no-referrer"/);
  }
  assert.doesNotMatch(html, /insecure\.jpg|tracker\.jpg|unsafe-url/);
});

test('cached connection definitions preserve ordering and exclude only the current article', async () => {
  const rows = [
    { slug: 'first', title: 'What is Supabase?' },
    { slug: 'second', title: 'Understanding Supabase' },
    { slug: 'long', title: 'What is PostgreSQL replication?' },
  ];
  let reads = 0;
  const store = createStore(null, { query: async () => { reads++; return { rows }; } });
  const body = 'Supabase supports PostgreSQL replication.';
  const current = await store.connectionCandidates({ slug: 'first', body });
  assert.deepEqual(current.map(({ slug }) => slug), ['long', 'second']);
  const other = await store.connectionCandidates({ slug: 'other', body });
  assert.deepEqual(other.map(({ slug }) => slug), ['long']);
  assert.equal(reads, 1);
});

test('topic links match sentence endings without splitting identifiers', () => {
  for (const [text, term, expected] of [
    ['Use Supabase.', 'Supabase', true], ['Supabase... Next', 'Supabase', true],
    ['Node.js', 'Node', false], ['Node.js.', 'Node.js', true],
    ['my-Supabase', 'Supabase', false], ['C++.', 'C++', true],
  ]) assert.equal(topicMatches(text, term), expected, text);
  const html = markdown('Use Supabase. Then read about Node.js.', [
    { slug: 'supabase', title: 'What is Supabase?' }, { slug: 'node', title: 'What is Node?' },
    { slug: 'node-js', title: 'What is Node.js?' },
  ], 'current').bodyHtml;
  assert.match(html, /href="\/articles\/supabase"/);
  assert.match(html, /href="\/articles\/node-js"/);
  assert.doesNotMatch(html, /href="\/articles\/node"/);
});

test('sitemap inventory and pages include only published eligible archive entries', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema blog;
      create table blog.posts (slug text, author_name text, section text, topic text, updated_at timestamptz, status text);
      insert into blog.posts values
        ('a', 'Writer', 'news', 'Science', now(), 'published'),
        ('b', 'Writer', 'news', 'Science', now(), 'published'),
        ('c', 'Writer', 'news', 'Science', now(), 'published'),
        ('d', 'Other', 'teaching', 'Small', now(), 'published'),
        ('draft', 'Private', 'news', 'Science', now(), 'draft');`);
    const store = createStore(null, db);
    assert.deepEqual(await store.sitemapInventory(), { articles: 4, authors: 2, topics: 1 });
    assert.deepEqual((await store.sitemapPage('articles', 1)).map(({ slug }) => slug), ['a', 'b', 'c', 'd']);
    assert.deepEqual((await store.sitemapPage('authors', 1)).map(({ name }) => name), ['Other', 'Writer']);
    assert.deepEqual((await store.sitemapPage('topics', 1)).map(({ section, topic }) => ({ section, topic })),
      [{ section: 'news', topic: 'Science' }]);
    await assert.rejects(store.sitemapPage('unknown', 1));
  } finally { await db.close(); }
});

test('qualified place filters distinguish same-named cities in both search paths', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema blog;
      create table blog.posts (slug text, title text, summary text, section text, topic text, body text,
        cover_url text, cover_alt text, cover_credit jsonb, video_url text, video_captions text, transcript text,
        related_slugs text[], sources jsonb, locations jsonb,
        author_name text, published_at timestamptz, updated_at timestamptz, status text);`);
    const source = 'https://example.org/report';
    const places = [
      { name: 'London', region: 'Greater London', country: 'United Kingdom', latitude: 51.5, longitude: -0.12 },
      { name: 'London', region: 'Ontario', country: 'Canada', latitude: 42.98, longitude: -81.23 },
    ];
    for (const [index, place] of places.entries()) {
      const location = { ...place, context: 'The report describes events in this city.', source_url: source, verified: true };
      await db.query(`insert into blog.posts (slug, title, summary, section, body, sources, locations, published_at, status)
        values ($1, 'City report', 'City news', 'news', 'City report', $2::jsonb, $3::jsonb, now(), 'published')`,
      ['city-' + index, JSON.stringify([{ url: source }]), JSON.stringify([location])]);
    }
    const store = createStore(null, db);
    for (const search of ['', 'city']) {
      assert.deepEqual((await store.articles({ search, place: 'London' })).map(({ slug }) => slug).sort(), ['city-0', 'city-1']);
      assert.deepEqual((await store.articles({ search, place: 'London, Ontario, Canada' })).map(({ slug }) => slug), ['city-1']);
      assert.deepEqual(await store.articles({ search, place: 'London, Ontario, United Kingdom' }), []);
    }
    const article = await store.article('city-1');
    assert.match(articleView(article, []), /href="\/news\?place=London%2C%20Ontario%2C%20Canada"/);
    assert.match(articleView(article, []), /href="\/news\?place=London"/);
  } finally { await db.close(); }
});

test('related articles retain explicit and topical links and use the search index', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema blog;
      create table blog.posts (slug text, title text, topic text, summary text, section text,
        cover_url text, cover_alt text, cover_credit jsonb, related_slugs text[], status text);
      insert into blog.posts (slug, title, topic, summary, section, related_slugs, status) values
        ('current', 'Database migration', 'SQL', 'Moving data', 'teaching', array['explicit'], 'published'),
        ('explicit', 'A different subject', 'Other', 'Notes', 'teaching', '{}', 'published'),
        ('topic', 'Another guide', 'SQL', 'Notes', 'teaching', '{}', 'published'),
        ('text', 'Database maintenance', 'Storage', 'Notes', 'teaching', '{}', 'published'),
        ('reverse', 'Unrelated subject', 'Other', 'Notes', 'teaching', array['current'], 'published'),
        ('hindi', 'समाचार विश्लेषण', 'भारत', 'विस्तृत जानकारी', 'teaching', '{}', 'published'),
        ('hidden', 'Database draft', 'SQL', 'Notes', 'teaching', '{}', 'draft');`);
    await db.exec(await readFile(new URL('../supabase/migrations/202612160007_related_article_search.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('../supabase/migrations/202612160008_related_reverse_links.sql', import.meta.url), 'utf8'));
    const store = createStore(null, db);
    const related = await store.related({ slug: 'current', title: 'Database migration', topic: 'SQL',
      summary: 'Moving data', related_slugs: ['explicit'] }, 'teaching');
    assert.deepEqual(related.map(({ slug }) => slug).sort(), ['explicit', 'reverse', 'text', 'topic']);
    const hindi = await store.related({ slug: 'other', title: 'समाचार विश्लेषण', topic: '',
      summary: 'विस्तृत जानकारी', related_slugs: [] }, 'teaching');
    assert.deepEqual(hindi.map(({ slug }) => slug), ['hindi']);
    await db.exec('set enable_seqscan = off');
    const plan = await db.query(`explain select slug from blog.posts where status = 'published' and
      to_tsvector('english'::regconfig, coalesce(title, '') || ' ' || coalesce(topic, '') || ' ' ||
        coalesce(summary, '')) @@ websearch_to_tsquery('english', 'database')`);
    assert.match(plan.rows.map((row) => row['QUERY PLAN']).join('\\n'), /posts_published_related_search/);
    const reversePlan = await db.query("explain select slug from blog.posts where status = 'published' and related_slugs @> array['current']");
    assert.match(reversePlan.rows.map((row) => row['QUERY PLAN']).join('\\n'), /posts_published_related_links/);
  } finally { await db.close(); }
});

test('ranked search prefers title matches, filters drafts, and uses the published index', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema blog;
      create table blog.posts (slug text, title text, summary text, section text, topic text, body text,
        cover_url text, cover_alt text, cover_credit jsonb, video_url text, sources jsonb, locations jsonb,
        author_name text, published_at timestamptz, updated_at timestamptz, status text);
      insert into blog.posts (slug, title, summary, section, topic, body, locations, published_at, status) values
        ('title', 'Database migration', 'Intro', 'teaching', 'SQL', 'A guide', '[]', '2026-01-01', 'published'),
        ('body', 'Release notes', 'Intro', 'news', 'Software', 'Database migration details', '[]', '2026-02-01', 'published'),
        ('hidden', 'Database migration', 'Intro', 'news', 'SQL', 'Private draft', '[]', '2026-03-01', 'draft');`);
    await db.exec(await readFile(new URL('../supabase/migrations/202612150001_article_search.sql', import.meta.url), 'utf8'));
    const store = createStore(null, db);
    assert.deepEqual((await store.articles({ search: 'database migration' })).map(({ slug }) => slug), ['title', 'body']);
    assert.deepEqual((await store.articles({ search: 'database migration', section: 'news' })).map(({ slug }) => slug), ['body']);
    assert.deepEqual((await store.articles({ search: 'migratio' })).map(({ slug }) => slug), ['title']);
    assert.deepEqual(await store.articles({ search: 'database migration', limit: 1, offset: 2 }), []);
    assert.deepEqual((await store.articles({ search: 'migrat datab' })).map(({ slug }) => slug), ['title']);
    assert.deepEqual(await store.articles({ search: '-database' }), [], 'negative-only queries do not return unrelated articles');
    const source = 'https://example.org/london';
    const location = { name: 'London', latitude: 51.5, longitude: -0.12, verified: true, source_url: source };
    for (const [slug, place, sources] of [
      ['geo-good', location, [{ url: source }]],
      ['geo-unverified', { ...location, verified: false }, [{ url: source }]],
      ['geo-no-source', location, []],
      ['geo-invalid-coordinates', { ...location, latitude: 'unknown' }, [{ url: source }]],
    ]) {
      await db.query(`insert into blog.posts (slug, title, section, body, sources, locations, published_at, status)
        values ($1, 'Geographic report', 'news', 'Report', $2::jsonb, $3::jsonb, now(), 'published')`,
      [slug, JSON.stringify(sources), JSON.stringify([place])]);
    }
    for (const search of ['', 'geographic']) {
      assert.deepEqual((await store.articles({ search, place: 'London' })).map(({ slug }) => slug), ['geo-good']);
    }
    await db.exec('set enable_seqscan = off');
    const plan = await db.query(`explain select slug from blog.posts where status = 'published' and
      to_tsvector('english'::regconfig, coalesce(title, '') || ' ' || coalesce(topic, '') || ' ' ||
        coalesce(summary, '') || ' ' || coalesce(body, '')) @@ websearch_to_tsquery('english', 'database migration')`);
    assert.match(plan.rows.map((row) => row['QUERY PLAN']).join('\n'), /posts_published_search/);
    await db.exec("update blog.posts set author_name = 'Public Credit' where slug in ('title', 'body', 'hidden')");
    await db.exec(await readFile(new URL('../supabase/migrations/202612160001_byline_archive_index.sql', import.meta.url), 'utf8'));
    assert.deepEqual((await store.articlesByByline('Public Credit')).map(({ slug }) => slug), ['body', 'title']);
    assert.deepEqual((await store.articlesByByline('Public Credit', { limit: 1, offset: 1 })).map(({ slug }) => slug), ['title']);
    assert.deepEqual((await store.publicBylines()).map(({ name }) => name), ['Public Credit']);
    await db.exec("update blog.posts set section = 'news', topic = 'World' where slug in ('body', 'hidden', 'geo-good', 'geo-unverified')");
    await db.exec(await readFile(new URL('../supabase/migrations/202612160002_topic_archive_index.sql', import.meta.url), 'utf8'));
    assert.deepEqual((await store.publicTopics()).map(({ section, topic }) => ({ section, topic })), [{ section: 'news', topic: 'World' }]);
  } finally { await db.close(); }
});

test('demo search ranks body and title matches before pagination', async () => {
  const { demoArticles } = await import('../src/demo.mjs');
  const original = [...demoArticles];
  try {
    demoArticles.splice(0, demoArticles.length,
      { slug: 'title', title: 'Database migration', topic: 'SQL', summary: 'Intro', body: 'Steps', section: 'teaching', published_at: '2026-01-01' },
      { slug: 'body', title: 'Release notes', topic: 'Software', summary: 'Intro', body: 'Database migration details', section: 'news', published_at: '2026-02-01' });
    const store = createStore();
    assert.deepEqual((await store.articles({ search: 'database migration' })).map(({ slug }) => slug), ['title', 'body']);
    assert.deepEqual((await store.articles({ search: 'database migration', section: 'news' })).map(({ slug }) => slug), ['body']);
    assert.deepEqual((await store.articles({ search: 'migratio' })).map(({ slug }) => slug), ['title']);
    assert.deepEqual((await store.articles({ search: 'database migration', offset: 1, limit: 1 })).map(({ slug }) => slug), ['body']);
  } finally { demoArticles.splice(0, demoArticles.length, ...original); }
});

test('public search shares a bounded rate limit across the page and API', async () => {
  const store = createStore();
  const app = createApp({ store, auth: null, origin: 'http://localhost:3100' });
  const base = await listen(app);
  try {
    for (let i = 0; i < 60; i++) {
      const response = await fetch(base + '/api/v1/articles?q=database');
      assert.equal(response.status, 200);
      await response.text();
    }
    const blocked = await fetch(base + '/search?q=database');
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    assert.equal((await fetch(base + '/api/v1/articles')).status, 200);
  } finally { await close(app); await store.close(); }
});

test('article exports expose sourced context, credits and discoverable alternate formats', () => {
  const article = {
    slug: 'context-story', title: 'A [story]', summary: 'Summary', author_name: 'Editor',
    published_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z',
    body: 'A claim [1].', sources: [{ title: 'Report', url: 'https://example.org/report' }],
    cover_url: '/media/cover.jpg', cover_alt: 'A city skyline',
    cover_credit: { creator: 'Photographer', license: 'CC BY 4.0',
      source_url: 'https://example.org/photo', license_url: 'https://creativecommons.org/licenses/by/4.0/' },
  };
  const canonical = 'https://blog.example/articles/context-story';
  const output = articleMarkdown(article, canonical, [
    { name: 'Paris', country: 'France', context: 'Capital of France.', source_url: 'https://example.org/report' },
  ]);
  assert.match(output, /# A \\\[story\\\]/);
  assert.match(output, /Updated: 2026-12-02T00:00:00.000Z/);
  assert.match(output, /Paris, France/);
  assert.match(output, /Location source/);
  assert.match(output, /Photographer/);
  assert.ok(output.includes('![A city skyline](<https://blog.example/media/cover.jpg>)'));
  for (const cover_url of ['javascript:alert(1)', 'https://user:pass@example.org/cover.jpg', 'http://example.org/cover.jpg']) {
    assert.doesNotMatch(articleMarkdown({ ...article, cover_url }, canonical), /!\[/);
  }
  assert.match(output, /https:\/\/blog.example\/api\/v1\/articles\/context-story\/connections/);
  const html = layout({ origin: 'https://blog.example' }, {
    title: 'A story', description: 'Summary', path: '/articles/context-story',
    schema: { '@type': 'BlogPosting' }, content: '<p>Story</p>',
  });
  assert.match(html, /type="text\/markdown"[^>]+href="https:\/\/blog.example\/articles\/context-story\/markdown"/);
  assert.match(html, /type="application\/json"[^>]+href="\/api\/v1\/articles\/context-story"/);
  const homeHtml = layout({ origin: 'https://blog.example' }, {
    title: 'Home', description: 'Summary', path: '/', content: '<p>Home</p>',
  });
  assert.doesNotMatch(homeHtml, /title="Article Markdown"/);
});

test('discovery failures leave home and blog feeds available', async (t) => {
  const store = createStore();
  const news = editorialFixture('available-news', '/media/example.jpg', 'news');
  const blog = editorialFixture('available-guide', '/media/example.jpg');
  const fail = async () => { throw new Error('Discovery unavailable'); };
  const app = createApp({
    store: { ...store, articles: async ({ section, blogOnly } = {}) =>
      section === 'news' ? [news] : section === 'teaching' || blogOnly ? [blog] : [],
    popularArticles: fail, related: fail },
    auth: null, origin: 'http://localhost:3100',
  });
  const base = await listen(app);
  t.after(() => close(app));
  const homeResponse = await fetch(base + '/');
  assert.equal(homeResponse.status, 200);
  assert.match(await homeResponse.text(), /available-news/);
  const blogResponse = await fetch(base + '/blogs');
  assert.equal(blogResponse.status, 200);
  assert.match(await blogResponse.text(), /available-guide/);
});

test('rendered asset revisions track the served file contents', async () => {
  const html = layout({ origin: 'https://blog.example' }, {
    title: 'Test', description: 'Test page', path: '/', content: '<p>Test</p>',
  });
  for (const asset of ['styles.css', 'interactions.js']) {
    const bytes = await readFile(new URL('../public/' + asset, import.meta.url));
    const revision = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    assert(html.includes('/' + asset + '?v=' + revision));
  }
});

test('legacy article links gain canonical paths without touching external links', () => {
  const { bodyHtml: html } = markdown('[A](/setup-123456789a#install) [B](https://example.org/setup-123456789a)');
  assert.ok(html.includes('href="/articles/setup-123456789a#install"'));
  assert.ok(html.includes('href="https://example.org/setup-123456789a"'));
});
