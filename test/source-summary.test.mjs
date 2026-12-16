import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { summarizeSourceAudit } from '../scripts/summarize-source-audit.mjs';

test('summarizes complete and partial checkpoints without exposing URL queries', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openblog-source-summary-'));
  const writePage = (page, nextPage, results, origin = 'https://example.org') =>
    writeFile(join(directory, `page-${page}.json`), JSON.stringify({ origin, page, limit: 20,
      result: { articles: 1, nextPage, results } }));
  try {
    await writePage(1, 2, [{ slug: 'one', state: 'http-error', status: 404, source: 'https://example.org/doc?token=secret' }]);
    const partial = await summarizeSourceAudit(directory);
    assert.equal(partial.complete, false);
    assert.equal(partial.reviewQueue[0].observations[0].source, 'https://example.org/doc');
    assert.doesNotMatch(JSON.stringify(partial), /secret/);
    await writePage(2, null, [{ slug: 'two', state: 'missing-sources' }]);
    const complete = await summarizeSourceAudit(directory);
    assert.equal(complete.complete, true);
    assert.equal(complete.distinctSlugs, 2);
    assert.equal(complete.counts['missing-sources'], 1);
    await writePage(2, null, [], 'https://other.example');
    await assert.rejects(summarizeSourceAudit(directory), /inconsistent/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
