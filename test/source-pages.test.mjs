import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditPages } from '../scripts/audit-source-pages.mjs';

test('source audits resume after failure without repeating completed pages', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openblog-source-pages-'));
  const calls = [];
  const audit = async ({ page }) => {
    calls.push(page);
    if (page === 2 && calls.length === 2) throw Error('interrupted');
    return { results: [], nextPage: page === 3 ? null : page + 1 };
  };
  try {
    await assert.rejects(auditPages({ origin: 'https://example.org', directory, pages: 3, audit }), /interrupted/);
    assert.deepEqual(await auditPages({ origin: 'https://example.org', directory, pages: 3, audit }), { nextPage: null });
    assert.deepEqual(calls, [1, 2, 2, 3]);
    await assert.rejects(auditPages({ origin: 'https://other.org', directory, audit }), /does not match/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
