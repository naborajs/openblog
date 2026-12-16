import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { auditSources } from './audit-source-links.mjs';

export async function auditPages({ origin, directory, pages = 1, audit = auditSources }) {
  if (!directory || !origin || !Number.isInteger(pages) || pages < 1 || pages > 500) {
    throw new Error('Provide an origin, output directory and 1–500 pages.');
  }
  const root = resolve(directory);
  await mkdir(root, { recursive: true });
  let page = 1;
  for (let count = 0; count < pages && page && page <= 10000;) {
    const file = join(root, 'page-' + page + '.json');
    let record;
    try { record = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (record) {
      if (record.origin !== origin || record.page !== page || record.limit !== 20 ||
          !Array.isArray(record.result?.results) ||
          (record.result.nextPage !== null && record.result.nextPage !== page + 1)) {
        throw new Error('Checkpoint does not match this audit.');
      }
    } else {
      const result = await audit({ origin, limit: 20, page });
      if (result.nextPage !== null && result.nextPage !== page + 1) throw new Error('Invalid next page.');
      record = { origin, page, limit: 20, checkedAt: new Date().toISOString(), result };
      const temporary = file + '.' + randomUUID() + '.tmp';
      await writeFile(temporary, JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 });
      await rename(temporary, file);
      count++;
    }
    page = record.result.nextPage;
  }
  return { nextPage: page };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const options = {};
    for (let i = 2; i < process.argv.length; i += 2) {
      const flag = process.argv[i], value = process.argv[i + 1];
      if (!value || !['--origin', '--directory', '--pages'].includes(flag)) {
        throw new Error('Usage: audit-source-pages.mjs --origin URL --directory PATH [--pages N]');
      }
      options[flag.slice(2)] = flag === '--pages' ? Number(value) : value;
    }
    console.log(JSON.stringify(await auditPages(options)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
