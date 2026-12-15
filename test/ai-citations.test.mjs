import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditAiCitations } from '../scripts/audit-ai-citations.mjs';

const site = 'https://blog.naborajs.me/';
const observation = { engine: 'ChatGPT', query: 'How does publishing work?', observedAt: '2026-12-15T10:00:00Z',
  captureRef: 'private/capture-1.json', citedUrls: [site + 'articles/one?utm_source=ai', site + 'articles/one#section', 'https://other.example/'] };

test('citation audit counts distinct answers and pages within the property', () => {
  const result = auditAiCitations([observation, { ...observation, engine: 'chatgpt', observedAt: '2026-12-16T10:00:00Z', citedUrls: [] },
    { ...observation, engine: 'Other', citedUrls: ['https://blog.naborajs.me.evil.example/articles/one'] }], site);
  const first = result.engines[0];
  assert.equal(first.observedAnswers, 2);
  assert.equal(first.citedAnswers, 1);
  assert.equal(first.citationRate, .5);
  assert.deepEqual(first.pages, [{ url: site + 'articles/one', answers: 1 }]);
  assert.equal(first.queries[0].observedAnswers, 2);
  assert.equal(result.engines[1].citedAnswers, 0);
});

test('citation audit rejects duplicates and missing evidence', () => {
  assert.throws(() => auditAiCitations([observation, observation], site), /Duplicate/);
  assert.throws(() => auditAiCitations([{ ...observation, captureRef: '' }], site), /Invalid citation/);
  assert.throws(() => auditAiCitations([{ ...observation, citedUrls: ['javascript:alert(1)'] }], site), /Invalid cited URL/);
});
