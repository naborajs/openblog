import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.mjs';
import { blogIndex, newsIndex, layout } from '../src/views.mjs';
import { aperture } from '../public/news-tunnel-3d.js';

test('tunnel has two equal openings and a narrower waist', () => {
  assert.equal(aperture(0), aperture(1));
  assert.ok(aperture(.5) < aperture(.25) && aperture(.25) < aperture(0));
});

test('archive mastheads use the first actual cover with attribution and no duplicate headline', () => {
  for (const section of ['news', 'teaching']) {
    const story = { section, slug: 'newest', title: 'A new observation', summary: 'The first reading.',
      published_at: '2026-12-18T00:00:00Z', cover_url: '/media/' + 'a'.repeat(64) + '-cover.jpg',
      cover_alt: 'Recording equipment', cover_credit: { provider: 'Wikimedia Commons', media_type: 'photograph',
        creator: 'Test photographer', license: 'CC BY', source_url: 'https://commons.wikimedia.org/wiki/File:Example.jpg',
        license_url: 'https://creativecommons.org/licenses/by/4.0/' } };
    const render = section === 'news' ? newsIndex : blogIndex;
    const html = render([story], { page: 1, more: false });
    assert.match(html, /class="issue-photo" src="\/cover-variant\/1200\/a{64}-cover.jpg"/);
    assert.doesNotMatch(html, /Illustrative category artwork/);
    assert.match(html, /Test photographer/);
    assert.equal(html.split(story.title).length, 2);
  }
});

test('only configured publications provide a seller record and no ad runtime is loaded', async t => {
  const origin = 'https://example.org';
  const id = 'pub-1234567890123456';
  for (const [publisher, demo, enabled] of [[id, false, true], [id, true, false], ['', false, false], ['pub-0000000000000000', false, false]]) {
    const app = createApp({ store: { demo }, origin, adsensePublisher: publisher });
    await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
    t.after(() => app.close());
    const response = await fetch('http://127.0.0.1:' + app.address().port + '/ads.txt');
    assert.equal(response.status, enabled ? 200 : 404);
    if (enabled) assert.equal(await response.text(), 'google.com, ' + id + ', DIRECT, f08c47fec0942fa0\n');
  }
  const html = layout({ origin, publisherId: id }, { path: '/', content: '', title: 'OpenBlog', description: 'Test' });
  assert.ok(html.includes('content="ca-' + id + '"'));
  assert.doesNotMatch(html, /adsbygoogle/);
});
