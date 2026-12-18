import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { compareSourceDates, fetchSourceHtml, publicationDates, reviewNewsDates } from '../scripts/review-news-dates.mjs';

test('rejects impossible publication dates and orders evidence by instant', () => {
  assert.deepEqual(publicationDates(
    '<meta property="article:published_time" content="2026-02-30">' +
    '<meta property="article:published_time" content="2026-12-15T24:00:00Z">' +
    '<meta property="article:published_time" content="2024-02-29T12:00:00Z">'
  ), ['2024-02-29T12:00:00.000Z']);
  assert.equal(compareSourceDates('2026-12-16', ['2026-02-30']).state, 'unknown');
  assert.equal(compareSourceDates('2026-12-16', ['2026-12-15', '2026-02-27']).state, 'ambiguous');
  assert.equal(compareSourceDates('2026-12-16', ['2026-12-15T13:00:00+02:00', '2026-12-15T12:00:00Z']).ageDays, 0);
});

test('extracts publication metadata without confusing modifications or page timestamps', () => {
  const html = `<meta property="article:modified_time" content="2026-12-15T10:00:00Z">
    <meta property="article:published_time" content="2026-02-27T10:00:00Z">
    <script type="application/ld+json">{"@graph":[{"@type":"NewsArticle","datePublished":"2026-02-27T10:00:00Z"},
      {"@type":"WebPage","datePublished":"2026-12-15"}]}</script>
    <script type="application/ld+json">broken</script><time datetime="2026-12-16">Today</time>`;
  assert.deepEqual(publicationDates(html), ['2026-02-27T10:00:00.000Z']);
  assert.deepEqual(publicationDates('x'.repeat(524289)), []);
});

test('flags date differences as review signals and preserves unknown or ambiguous cases', () => {
  assert.equal(compareSourceDates('2026-12-16', ['2026-02-27T00:00:00.000Z']).state, 'older-source-review');
  assert.equal(compareSourceDates('2026-12-16', ['2026-12-15T00:00:00.000Z']).state, 'within-window');
  assert.equal(compareSourceDates('2026-12-16', ['2026-12-20T00:00:00.000Z']).state, 'later-source-review');
  assert.equal(compareSourceDates('2026-12-16', []).state, 'unknown');
  assert.equal(compareSourceDates('2026-12-16', ['2026-02-27', '2026-12-15']).state, 'ambiguous');
  assert.equal(compareSourceDates('invalid', ['2026-12-15']).state, 'unknown');
});

test('rejects private DNS and unsafe URLs before sending requests', async () => {
  let sent = false;
  const options = { resolveHost: async () => [{ address: '127.0.0.1', family: 4 }], send: () => { sent = true; } };
  await assert.rejects(fetchSourceHtml('https://example.org/report', options), /Blocked/);
  await assert.rejects(fetchSourceHtml('https://127.0.0.1/report', options), /Blocked/);
  assert.equal(sent, false);
});

test('editorial redirects are opt-in, bounded and revalidate each destination', async () => {
  const requests = [], lookups = [];
  const send = (url, _options, callback) => {
    requests.push(url.hostname);
    const response = Readable.from([Buffer.from('<article>Report</article>')]);
    response.statusCode = url.hostname === 'example.org' ? 301 : 200;
    response.headers = response.statusCode === 301
      ? { location: 'https://www.example.org/report' } : { 'content-type': 'text/html' };
    queueMicrotask(() => callback(response));
    const req = new EventEmitter(); req.end = () => {}; return req;
  };
  const resolveHost = async (host) => { lookups.push(host); return [{ address: '93.184.216.34', family: 4 }]; };
  await assert.rejects(fetchSourceHtml('https://example.org/report', { send, resolveHost }), /unavailable/);
  requests.length = 0; lookups.length = 0;
  assert.match(await fetchSourceHtml('https://example.org/report', { send, resolveHost, maxRedirects: 3 }), /Report/);
  assert.deepEqual(requests, ['example.org', 'www.example.org']);
  assert.deepEqual(lookups, requests);
  await assert.rejects(fetchSourceHtml('https://example.org/report', { send, maxRedirects: 1,
    resolveHost: async (host) => [{ address: host.startsWith('www.') ? '127.0.0.1' : '93.184.216.34', family: 4 }] }), /Blocked/);
  await assert.rejects(fetchSourceHtml('https://example.org/report', { send, resolveHost, maxRedirects: 4 }), /Invalid/);
});

test('reports restricted sources and removes URL query strings', async () => {
  const result = await reviewNewsDates({ slug: 'story', section: 'news', published_at: '2026-12-16',
    sources: [{ url: 'https://example.org/report?token=secret' }, { url: 'http://localhost/' },
      { url: 'https://example.org/unavailable' }] }, {
    load: async (url) => {
      if (url.includes('unavailable')) throw Error('restricted');
      return '<meta property="article:published_time" content="2026-02-27">';
    },
  });
  assert.equal(result.results[0].source, 'https://example.org/report');
  assert.equal(result.results[0].state, 'older-source-review');
  assert.equal(result.results[1].state, 'blocked');
  assert.equal(result.results[2].state, 'unavailable');
});
