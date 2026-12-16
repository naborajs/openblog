import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleQualitySignals, reviewArticleQuality } from '../scripts/review-article-quality.mjs';

test('flags repeated paragraphs and headings without treating them as proof of errors', () => {
  const paragraph = 'Research notes connect observations to their original sources and help readers find context.';
  const signals = articleQualitySignals({
    body: '## Introduction\n\n' + paragraph + '\n\n## Introduction\n\n' + paragraph,
    summary: 'A summary', sources: [{ url: 'https://example.org' }],
  });
  assert.ok(signals.repeatedWords > 0);
  assert.deepEqual(signals.repeatedHeadings, [{ heading: 'introduction', count: 2 }]);
  assert.equal(signals.repeated.length, 1);
  assert.equal(signals.missingSources, false);
  assert.equal(signals.missingSummary, false);
  assert.equal(articleQualitySignals({ body: 'Short' }).missingSources, true);
});

test('flags unsafe or repeated sources and missing numbered citations in prose', () => {
  const signals = articleQualitySignals({
    body: 'Claims [1] and [3] need evidence. Code `[8]` and [2](https://example.org).\n\n```\n[9]\n```',
    summary: 'Summary',
    sources: [{ url: 'https://example.org' }, { url: 'https://example.org/' }, { url: 'http://example.org' }],
  });
  assert.deepEqual(signals.invalidSources, [3]);
  assert.equal(signals.duplicateSources, 1);
  assert.deepEqual(signals.unresolvedCitations, [3]);
});

test('news review distinguishes inline source evidence from uncited source lists', () => {
  const story = { section: 'news', summary: 'Summary', sources: [{ url: 'https://example.org/report' }] };
  assert.equal(articleQualitySignals({ ...story, body: 'A report describes the event.' }).missingInlineEvidence, true);
  assert.equal(articleQualitySignals({ ...story, body: 'A report describes the event [1].' }).missingInlineEvidence, false);
  assert.equal(articleQualitySignals({ ...story, body: 'The [report](https://example.org/report) describes it.' }).missingInlineEvidence, false);
  assert.equal(articleQualitySignals({ ...story, body: 'An example uses `[1]`.\n\n```\n[1]\n```' }).missingInlineEvidence, true);
  assert.equal(articleQualitySignals({ ...story, body: 'An [unlisted source](https://other.example/report).' }).missingInlineEvidence, true);
  assert.equal(articleQualitySignals({ ...story, section: 'teaching', body: 'A guide.' }).missingInlineEvidence, false);
});

test('ignores repeated code, quotations and list items when reviewing prose', () => {
  const text = 'A repeated example contains enough text to be detected if treated as a prose paragraph.';
  const fence = '\x60\x60\x60';
  const signals = articleQualitySignals({
    body: [fence, '## Example', text, '', text, fence, '', '> ' + text, '', '> ' + text,
      '', '- ' + text, '', '- ' + text].join('\n'),
    summary: 'Summary', sources: [{ url: 'https://example.org' }],
  });
  assert.equal(signals.repeatedWords, 0);
  assert.deepEqual(signals.repeatedHeadings, []);
});

test('reviews long uncited news paragraphs even when another paragraph cites a source', () => {
  const prose = 'The local authority described the response and shared additional details about the timeline with residents. ';
  const story = { section: 'news', summary: 'Summary', sources: [{ url: 'https://example.org/report' }],
    body: prose + '[1].\n\n' + prose + 'Further details remain unconfirmed.\n\n```\n' + prose + '\n```' };
  const signals = articleQualitySignals(story);
  assert.equal(signals.missingInlineEvidence, false);
  assert.equal(signals.uncitedNewsParagraphs, 1);
  assert.equal(signals.uncitedNewsExcerpts.length, 1);
  assert.equal(articleQualitySignals({ ...story, section: 'teaching' }).uncitedNewsParagraphs, 0);
  assert.equal(articleQualitySignals({ ...story, body: `[Report](https://example.org/report) ${prose}` }).uncitedNewsParagraphs, 0);
});

test('queues first-hand testing claims for evidence review without declaring them false', () => {
  const signals = articleQualitySignals({
    title: 'Redis commands tested on this host',
    body: 'The examples were tested on this host. The output is verbatim output.\n\n' +
      '\x60\x60\x60\nverified here\n\x60\x60\x60',
    summary: 'A guide', sources: [{ url: 'https://example.org' }],
  });
  assert.equal(signals.experienceClaims.length, 3);
  assert(signals.experienceClaims.some((claim) => claim.includes('tested on this host')));
  assert(!signals.experienceClaims.some((claim) => claim.includes('verified here')));
});

test('reviews bounded pages and resumes at the next article', async () => {
  const articles = Array.from({ length: 22 }, (_, i) => ({
    slug: 'story-' + i, title: 'Story ' + i, body: 'A unique article ' + i,
    summary: 'Summary', sources: i === 20 ? [] : [{ url: 'https://example.org' }],
  }));
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, 'error');
    const parsed = new URL(url);
    if (parsed.pathname === '/api/v1/articles') {
      const page = Number(parsed.searchParams.get('page'));
      return Response.json({ articles: articles.slice((page - 1) * 20, page * 20), has_more: page * 20 < articles.length });
    }
    return Response.json(articles.find((article) => parsed.pathname.endsWith('/' + article.slug)));
  };
  const options = { origin: 'https://example.org', fetcher, paceMs: 0 };
  const first = await reviewArticleQuality({ ...options, cursor: '1:19', maxArticles: 2 });
  assert.equal(first.scanned, 2);
  assert.equal(first.nextCursor, '2:1');
  assert.deepEqual(first.queue.map((item) => item.slug), ['story-20']);
  const last = await reviewArticleQuality({ ...options, cursor: first.nextCursor, maxArticles: 2 });
  assert.equal(last.nextCursor, null);
  assert.equal(last.scanned, 1);
});

test('rejects unsafe origins, bounds and mismatched details', async () => {
  await assert.rejects(reviewArticleQuality({ origin: 'http://example.org' }), /origin/);
  await assert.rejects(reviewArticleQuality({ cursor: '1:20' }), /bounds/);
  await assert.rejects(reviewArticleQuality({ maxArticles: 101 }), /bounds/);
  const fetcher = async (url) => Response.json(url.includes('?')
    ? { articles: [{ slug: 'story' }], has_more: false } : { slug: 'other', body: '' });
  await assert.rejects(reviewArticleQuality({ fetcher, paceMs: 0 }), /Invalid article detail/);
});
