import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeReviewReason, reviewStoryPlaces } from '../scripts/review-story-places.mjs';
import { prepareStoryPlacePatch } from '../scripts/prepare-story-place.mjs';

const source = 'https://example.org/report';
const location = { name: 'Paris', country: 'France', context: 'The event took place in Paris.',
  latitude: 48.86, longitude: 2.35, verified: true, source_url: source };

test('place patches preserve existing records and require article evidence', () => {
  const article = { slug: 'paris-report', section: 'news', sources: [{ url: source }], locations: [] };
  assert.deepEqual(prepareStoryPlacePatch(article, [location]), {
    slug: 'paris-report', patch: { locations: [location] },
  });
  const second = { ...location, name: 'Lyon', latitude: 45.76, longitude: 4.84 };
  assert.deepEqual(prepareStoryPlacePatch({ ...article, locations: [location] }, [second]).patch.locations, [location, second]);
  for (const candidate of [{ ...location, verified: false }, { ...location, source_url: 'https://example.org/other' }, location]) {
    assert.throws(() => prepareStoryPlacePatch({ ...article, locations: [location] }, [candidate]));
  }
  assert.throws(() => prepareStoryPlacePatch({ ...article, section: 'teaching' }, [location]));
  assert.throws(() => prepareStoryPlacePatch(article, []));
});

test('geography review requires a complete, cited, verified location', () => {
  const article = { locations: [location], sources: [{ url: source }] };
  assert.equal(placeReviewReason(article), null);
  assert.equal(placeReviewReason({}), 'missing-locations');
  for (const change of [{ country: '' }, { context: '' }, { verified: false }, { latitude: 91 },
    { longitude: NaN }, { source_url: 'https://example.org/other' }, { region: '' }]) {
    assert.equal(placeReviewReason({ ...article, locations: [{ ...location, ...change }] }), 'incomplete-location');
  }
  assert.equal(placeReviewReason({ ...article, sources: [{ url: 'http://example.org/report' }] }), 'incomplete-location');
});

function fixture() {
  const calls = [];
  const articles = Array.from({ length: 23 }, (_, index) => ({ slug: `story-${index}`, section: 'news',
    title: `Story ${index}`, sources: [{ url: source }], locations: index === 1 ? [location] : [] }));
  const fetcher = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    const parsed = new URL(url);
    let value;
    if (parsed.pathname === '/api/v1/articles') {
      const page = Number(parsed.searchParams.get('page'));
      value = { articles: articles.slice((page - 1) * 20, page * 20), has_more: page * 20 < articles.length };
    } else value = articles.find((article) => parsed.pathname.endsWith('/' + article.slug));
    return Response.json(value);
  };
  return { calls, fetcher };
}

test('review resumes at the next record across pages without repeating valid records', async () => {
  const { fetcher, calls } = fixture();
  const options = { origin: 'https://example.org', fetcher, paceMs: 0 };
  const first = await reviewStoryPlaces({ ...options, limit: 2 });
  assert.deepEqual(first.queue.map((item) => item.slug), ['story-0', 'story-2']);
  assert.equal(first.nextCursor, '1:3');
  const second = await reviewStoryPlaces({ ...options, cursor: '1:19', limit: 5 });
  assert.deepEqual(second.queue.map((item) => item.slug), ['story-19', 'story-20', 'story-21', 'story-22']);
  assert.equal(second.nextCursor, null);
  assert.ok(calls.every((url) => url.startsWith('https://example.org/')));
});

test('review rejects unsafe origins, invalid cursors and inconsistent detail', async () => {
  for (const origin of ['http://example.org', 'https://user:pass@example.org', 'https://example.org/path']) {
    await assert.rejects(reviewStoryPlaces({ origin }), /origin/);
  }
  await assert.rejects(reviewStoryPlaces({ cursor: '1:20' }), /Invalid cursor/);
  const fetcher = async (url) => Response.json(url.includes('?')
    ? { articles: [{ slug: 'story', section: 'news' }], has_more: false }
    : { slug: 'different', section: 'news', sources: [] });
  await assert.rejects(reviewStoryPlaces({ fetcher, paceMs: 0 }), /does not match/);
});
