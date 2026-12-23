import test from 'node:test';
import assert from 'node:assert/strict';
import { readerAnswer } from '../src/reader.mjs';
import { createApp } from '../src/server.mjs';

const row = { slug: 'start', title: 'Initial report', body: 'First report', summary: 'Overview', cover_url: '/media/covers/story.webp' };
const later = { ...row, slug: 'update', title: 'Later', cover_url: 'https://example.org/tracker.png' };
const store = { articles: async () => [row], article: async () => row, related: async () => [row, later] };
const question = { mode: 'map', question: 'What happened?', previous: 'Initial report', slug: 'start' };

test('Maps deduplicate published articles and keep private processing details out of the response', async () => {
  const result = await readerAnswer(store, question, {
    key: 'fake-secret',
    request: async (url, options) => {
      assert.equal(new URL(url).hostname, 'integrate.api.nvidia.com');
      assert.equal(options.redirect, 'error');
      assert.equal(JSON.parse(JSON.parse(options.body).messages[1].content).previousQuestion, 'Initial report');
      return Response.json({ choices: [{ message: { content: 'A later report followed [2].' } }] });
    },
  });
  assert.equal(result.answer, 'A later report followed [2].');
  assert.deepEqual(result.references.map(r => r.slug), ['start', 'update']);
  assert.equal(result.references[0].cover, row.cover_url);
  assert.doesNotMatch(JSON.stringify(result), /tracker|fake-secret|First report/);
});

test('Invalid citations, timeouts and absent credentials leave working source cards', async () => {
  for (const options of [
    { key: '' },
    { key: 'test', request: async () => { throw Error('timeout'); } },
    { key: 'test', request: async () => Response.json({ choices: [{ message: { content: 'Unsupported [3]' } }] }) },
  ]) {
    const result = await readerAnswer(store, question, options);
    assert.equal(result.answer, null);
    assert.equal(result.digest, "[1] Overview\n\n[2] Overview");
    assert.equal(result.references.length, 2);
  }
});

test('Reader rejects off-site posts and oversized context before inference', async t => {
  const app = createApp({ store, origin: 'https://example.org' });
  await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  for (const [origin, status] of [['https://elsewhere.org', 403], ['https://example.org', 400]]) {
    const response = await fetch('http://127.0.0.1:' + app.address().port + '/api/v1/reader', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ...question, previous: 'x'.repeat(501) }),
    });
    assert.equal(response.status, status);
  }
});
