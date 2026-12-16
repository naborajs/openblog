import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareSnapshots, periodEnding, searchSnapshot, sitePrefix, summarizeRows } from '../scripts/monitor-search-visibility.mjs';

const site = 'https://blog.naborajs.me/';
const page = site + 'articles/example';
const row = (query, clicks, impressions, position) => ({ keys: [page, query], clicks, impressions, position });

test('visibility rows are grouped with impression-weighted positions and strict property validation', () => {
  const rows = summarizeRows([row('guide', 2, 10, 2), row('guide', 3, 30, 6), row('empty', 0, 0, 0)], site);
  assert.deepEqual(rows[0], { page, query: 'guide', clicks: 5, impressions: 40, ctr: .125, position: 5 });
  assert.equal(rows[1].position, null);
  assert.throws(() => summarizeRows([{ ...row('guide', 1, 2, 3), keys: ['https://evil.example/', 'guide'] }], site));
  assert.throws(() => summarizeRows([row('guide', -1, 2, 3)], site));
  assert.throws(() => sitePrefix('https://blog.naborajs.me/not-a-prefix'));
  assert.throws(() => periodEnding('2026-02-30', 7));
  assert.deepEqual(periodEnding('2026-12-15', 7), { start: '2026-12-09', end: '2026-12-15', days: 7 });
});

test('comparison distinguishes missing observations from zero and rejects mismatched baselines', () => {
  const base = { version: 1, site, scope: 'overall', period: periodEnding('2026-12-08', 7),
    rows: summarizeRows([row('guide', 2, 10, 6), row('old', 1, 5, 3)], site) };
  const current = { ...base, period: periodEnding('2026-12-15', 7),
    rows: summarizeRows([row('guide', 3, 15, 4), row('new', 1, 2, 8)], site) };
  const changes = compareSnapshots(current, base);
  assert.deepEqual(changes.map(({ query, status, positionImprovement }) => [query, status, positionImprovement]),
    [['guide', 'observed-in-both', 2], ['new', 'newly-observed', null], ['old', 'not-observed', null]]);
  assert.equal(changes[0].clicksChange, 1);
  assert.throws(() => compareSnapshots(current, { ...base, scope: 'generativeAi' }));
});

test('read-only snapshot requests analytics and sampled indexed status without exposing credentials', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options, body: options.body ? JSON.parse(options.body) : null });
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    assert.equal(options.redirect, 'error');
    if (url.includes('index:inspect')) return Response.json({ inspectionResult: { indexStatusResult: {
      verdict: 'PASS', coverageState: 'Submitted and indexed', googleCanonical: page } } });
    if (url.endsWith('/sitemaps')) return Response.json({ sitemap: [{ path: site + 'sitemap.xml', errors: '0', isPending: false }] });
    return Response.json({ rows: [row('guide', 2, 10, 4)] });
  };
  const result = await searchSnapshot({ site, period: periodEnding('2026-12-15', 7), token: 'test-token', inspect: 1, fetcher });
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].body.dimensions, ['page', 'query']);
  assert.equal(calls[1].body.inspectionUrl, page);
  assert.equal(result.inspections[0].verdict, 'PASS');
  assert.equal(calls[2].options.method, 'GET');
  assert.equal(result.sitemaps.entries[0].path, site + 'sitemap.xml');
  assert.doesNotMatch(JSON.stringify(result), /test-token/);
  const partial = await searchSnapshot({ site, period: periodEnding('2026-12-15', 7), token: 'test-token', inspect: 1,
    fetcher: async (url) => url.includes('index:inspect') ? Response.json({}, { status: 403 }) : url.endsWith('/sitemaps')
      ? Response.json({ sitemap: [] }) : Response.json({ rows: [row('guide', 1, 2, 3)] }) });
  assert.match(partial.inspections[0].error, /403/);
});

test('generative AI reporting uses page dimensions without inventing query or position data', async () => {
  const period = periodEnding('2026-12-15', 7);
  const fetcher = async (url, options) => {
    if (url.endsWith('/sitemaps')) return Response.json({ sitemap: [] });
    const body = JSON.parse(options.body);
    assert.equal(body.scope, 'generativeAi');
    assert.deepEqual(body.dimensions, ['page']);
    return Response.json({ rows: [{ keys: [page], clicks: 2, impressions: 10 }, { keys: [page], clicks: 1, impressions: 5 }] });
  };
  const result = await searchSnapshot({ site, period, scope: 'generativeAi', token: 'test-token', fetcher });
  assert.deepEqual(result.rows, [{ page, query: null, clicks: 3, impressions: 15, ctr: .2, position: null }]);
  assert.equal(compareSnapshots(result, result)[0].positionImprovement, null);
  assert.throws(() => summarizeRows([row('unsupported', 1, 2, 3)], site, { scope: 'generativeAi' }));
});

test('Discover and Google News use page-only metrics and cannot be compared across surfaces', async () => {
  const period = periodEnding('2026-12-15', 7);
  for (const [type, scope] of [['discover', 'overall'], ['discover', 'generativeAi'], ['googleNews', 'overall']]) {
    const fetcher = async (url, options) => {
      if (url.endsWith('/sitemaps')) return Response.json({ sitemap: [] });
      const body = JSON.parse(options.body);
      assert.equal(body.type, type);
      assert.equal(body.scope, scope);
      assert.deepEqual(body.dimensions, ['page']);
      return Response.json({ rows: [{ keys: [page], clicks: 3, impressions: 12 }] });
    };
    const snapshot = await searchSnapshot({ site, period, type, scope, token: 'test', fetcher });
    assert.equal(snapshot.type, type);
    assert.deepEqual(snapshot.rows, [{ page, query: null, clicks: 3, impressions: 12, ctr: .25, position: null }]);
    assert.throws(() => compareSnapshots(snapshot, { ...snapshot, type: 'web' }));
  }
  await assert.rejects(searchSnapshot({ site, period, type: 'googleNews', scope: 'generativeAi', token: 'test' }));
  assert.throws(() => summarizeRows([row('query', 1, 2, 3)], site, { type: 'discover' }));
});
