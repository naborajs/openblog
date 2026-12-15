import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../scripts/check-lighthouse.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [checker, ...args], { encoding: 'utf8' });

test('Lighthouse checker validates targets and missing measurements', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'openblog-lighthouse-'));
  const file = join(directory, 'report.json');
  t.after(async () => { await unlink(file); await rmdir(directory); });
  const report = {
    categories: { performance: { score: .95 }, accessibility: { score: .95 }, 'best-practices': { score: .95 }, seo: { score: 1 } },
    audits: { 'largest-contentful-paint': { numericValue: 2500 }, 'cumulative-layout-shift': { numericValue: .1 } },
  };
  await writeFile(file, JSON.stringify(report));
  assert.equal(run(file).status, 0);
  report.categories.performance.score = .94;
  report.categories.seo.score = null;
  report.audits['cumulative-layout-shift'].numericValue = -1;
  await writeFile(file, JSON.stringify(report));
  const failed = run(file);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Performance: outside target/);
  assert.match(failed.stderr, /SEO: missing measurement/);
  assert.match(failed.stderr, /CLS: missing measurement/);
  await writeFile(file, '{invalid');
  assert.equal(run(file).status, 2);
  assert.equal(run().status, 2);
});
