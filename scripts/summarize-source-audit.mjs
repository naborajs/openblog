import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sourceUrl } from './audit-source-links.mjs';

const states = ['ok', 'redirect', 'restricted', 'network-error', 'http-error', 'blocked', 'missing-sources'];

// Read local checkpoints only. This never requests or modifies article data.
export async function summarizeSourceAudit(directory) {
  const root = resolve(directory);
  const files = (await readdir(root)).filter((name) => /^page-[1-9]\d*\.json$/.test(name));
  if (!files.length || files.length > 10000) throw new Error('No valid bounded page checkpoints found.');
  const counts = Object.fromEntries(states.map((state) => [state, 0]));
  const queue = new Map(), slugs = new Set();
  let origin, page = 1, complete = false;
  for (const file of files.sort((a, b) => Number(a.slice(5, -5)) - Number(b.slice(5, -5)))) {
    const record = JSON.parse(await readFile(join(root, file), 'utf8'));
    if (complete || file !== `page-${page}.json` || record.page !== page || record.limit !== 20 ||
        typeof record.origin !== 'string' || (origin && record.origin !== origin) ||
        !Array.isArray(record.result?.results) || !Number.isInteger(record.result.articles) ||
        (record.result.nextPage !== null && record.result.nextPage !== page + 1)) {
      throw new Error('Invalid or inconsistent source checkpoint.');
    }
    origin = record.origin;
    for (const entry of record.result.results) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry?.slug) || !states.includes(entry.state)) {
        throw new Error('Invalid source observation.');
      }
      slugs.add(entry.slug);
      counts[entry.state]++;
      if (entry.state === 'ok') continue;
      const url = entry.source ? sourceUrl(entry.source) : null;
      const items = queue.get(entry.slug) ?? [];
      items.push({ state: entry.state, ...(Number.isInteger(entry.status) ? { status: entry.status } : {}),
        ...(url ? { source: url.origin + url.pathname } : {}) });
      queue.set(entry.slug, items);
    }
    complete = record.result.nextPage === null;
    page++;
  }
  return { origin, pages: files.length, complete, distinctSlugs: slugs.size, counts,
    reviewQueue: [...queue].map(([slug, observations]) => ({ slug, observations })) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: summarize-source-audit.mjs CHECKPOINT_DIRECTORY');
    console.log(JSON.stringify(await summarizeSourceAudit(process.argv[2]), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
