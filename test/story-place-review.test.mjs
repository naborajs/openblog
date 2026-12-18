import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeReviewReason, reviewStoryPlaces } from '../scripts/review-story-places.mjs';
import { prepareStoryPlacePatch } from '../scripts/prepare-story-place.mjs';
import { parseGeoNamesLine, suggestStoryPlaces } from '../scripts/suggest-story-places.mjs';
import { editorialSourceText, researchStoryPlaces } from '../scripts/research-story-places.mjs';

const source = 'https://example.org/report';
const location = { name: 'Paris', country: 'France', context: 'The event took place in Paris.',
  latitude: 48.86, longitude: 2.35, verified: true, source_url: source };

function geonamesRow(id, name, country, lat = '48.86', lon = '2.35') {
  return [id, name, name, '', lat, lon, 'P', 'PPL', country, '', '11', '', '', '', '100', '', '', 'Europe/Paris', '2026-01-01'].join('\t');
}

test('place suggestions require a listed source and preserve ambiguity for review', async () => {
  const article = { slug: 'report', section: 'news', title: 'Paris hosts a summit', body: 'Delegates meet in Paris.', sources: [{ url: source }] };
  const evidence = [{ url: source, text: 'Delegates arrived in Paris for the summit.' },
    { url: 'https://example.org/unlisted', text: 'The summit moved to London.' }];
  const result = await suggestStoryPlaces(article, evidence, [geonamesRow('1', 'Paris', 'FR'),
    geonamesRow('2', 'Paris', 'US', '33.66', '-95.55'), geonamesRow('3', 'London', 'GB')]);
  assert.equal(result.status, 'editorial-review-required');
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].ambiguous, true);
  assert.equal(result.matches[0].candidateCount, 2);
  assert.equal(result.matches[0].candidates[0].evidence[0].url, source);
  assert.equal(result.matches[0].candidates[0].verified, undefined);
  assert.deepEqual((await suggestStoryPlaces(article, [], [geonamesRow('1', 'Paris', 'FR')])).matches, []);
  await assert.rejects(suggestStoryPlaces({ ...article, section: 'teaching' }, evidence, []));
});

test('gazetteer parser rejects invalid coordinates and caps ambiguous results', async () => {
  assert.equal(parseGeoNamesLine(geonamesRow('1', 'Paris', 'FR', '91')), null);
  assert.equal(parseGeoNamesLine('not a record'), null);
  const article = { section: 'news', title: 'Paris report', sources: [{ url: source }] };
  const result = await suggestStoryPlaces(article, [{ url: source, text: 'Paris report' }],
    Array.from({ length: 12 }, (_, i) => geonamesRow(String(i + 1), 'Paris', 'FR')));
  assert.equal(result.matches[0].candidateCount, 12);
  assert.equal(result.matches[0].candidates.length, 10);
  assert.equal(result.matches[0].truncated, true);
});

test('country and administrative region suggestions retain their feature codes', async () => {
  const adminRow = (id, name, code) => {
    const fields = geonamesRow(id, name, 'FR').split('\t');
    fields[6] = 'A'; fields[7] = code;
    return fields.join('\t');
  };
  const article = { section: 'news', title: 'France and Normandy report', sources: [{ url: source }] };
  const result = await suggestStoryPlaces(article, [{ url: source, text: 'France and Normandy report' }],
    [adminRow('1', 'France', 'PCLI'), adminRow('2', 'Normandy', 'ADM1'), adminRow('3', 'France', 'AREA')]);
  assert.deepEqual(result.matches.map(({ candidates }) => candidates[0].featureCode), ['PCLI', 'ADM1']);
  assert.equal(parseGeoNamesLine(adminRow('3', 'France', 'AREA')), null);
});

test('source research extracts editorial evidence and keeps failed sources for review', async () => {
  const html = '<nav>London</nav><main><article><h1>Paris summit</h1><p>Delegates met in Paris.</p>' +
    '<script>London</script><aside>London</aside></article></main><footer>London</footer>';
  assert.match(editorialSourceText(html), /Delegates met in Paris/);
  assert.doesNotMatch(editorialSourceText(html), /London/);
  assert.equal(editorialSourceText('<div>No editorial landmark</div>'), '');
  const calls = [];
  const article = { slug: 'summit', section: 'news', title: 'Paris summit', sources: [
    { url: source }, { url: 'https://example.org/unavailable' }, { url: 'http://127.0.0.1/' }, { url: source },
  ] };
  const result = await researchStoryPlaces(article, [geonamesRow('1', 'Paris', 'FR'), geonamesRow('2', 'London', 'GB')], {
    load: async (url) => { calls.push(url); if (url !== source) throw new Error('Unavailable'); return html; },
  });
  assert.deepEqual(calls, [source, 'https://example.org/unavailable']);
  assert.deepEqual(result.observations.map(({ state }) => state), ['read', 'unavailable', 'blocked', 'duplicate']);
  assert.equal(result.matches[0].candidates[0].name, 'Paris');
  assert.equal(result.matches[0].candidates[0].verified, undefined);
});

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
