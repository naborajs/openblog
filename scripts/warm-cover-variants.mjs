import { lstat, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { coverShareImage, coverVariantImage, tunnelThumbnail } from '../src/tunnel-thumbnails.mjs';

const coverName = /^(?:commons-)?[a-f0-9]{64}-cover\.(?:jpe?g|png|webp)$/;

export async function listCoverNames(directory) {
  if (!isAbsolute(directory)) throw new Error('The media directory must be an absolute path.');
  const root = await realpath(directory);
  const names = new Set();
  for (const folder of [root, join(root, 'covers')]) {
    const info = await lstat(folder).catch(() => null);
    if (!info?.isDirectory()) continue;
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (entry.isFile() && coverName.test(entry.name)) names.add(entry.name);
    }
  }
  return { root, names: [...names].sort() };
}

export async function warmCoverVariants({ directory, after = '', limit = 25, execute = false, includeShare = false }) {
  if ((after && !coverName.test(after)) || !Number.isInteger(limit) || limit < 1 || limit > 5000) {
    throw new Error('Use a valid cover filename for --after and a limit from 1 to 5000.');
  }
  const { root, names } = await listCoverNames(directory);
  const remaining = after ? names.filter((name) => name > after) : names;
  const batch = remaining.slice(0, limit);
  const failures = [];
  let variants = 0;
  if (execute) {
    // Sequential conversion keeps the maintenance job within one worker.
    for (const name of batch) {
      for (const width of [360, 720, 1200, 'tunnel']) {
        const image = width === 'tunnel' ? await tunnelThumbnail(name, root) : await coverVariantImage(name, width, root);
        if (image) variants++;
        else failures.push({ name, variant: width });
      }
      if (includeShare) {
        for (const ratio of ['16x9', '4x3', '1x1']) {
          const image = await coverShareImage(name, ratio, root);
          if (image) variants++;
          else failures.push({ name, variant: ratio });
        }
      }
    }
  }
  return { mode: execute ? 'execute' : 'inventory', total: names.length, selected: batch.length,
    variants, failures, nextAfter: remaining.length > batch.length ? batch.at(-1) : null };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const options = {};
    for (let i = 2; i < process.argv.length; i++) {
      const flag = process.argv[i];
      if (flag === '--execute') options.execute = true;
      else if (flag === '--include-share') options.includeShare = true;
      else if (['--media-dir', '--after', '--limit'].includes(flag) && process.argv[i + 1]) {
        const value = process.argv[++i];
        if (flag === '--media-dir') options.directory = value;
        if (flag === '--after') options.after = value;
        if (flag === '--limit') options.limit = Number(value);
      } else throw new Error('Usage: node scripts/warm-cover-variants.mjs --media-dir ABSOLUTE_PATH [--limit 1-5000] [--after FILENAME] [--execute] [--include-share]');
    }
    if (!options.directory) throw new Error('Provide --media-dir with the app media directory.');
    const result = await warmCoverVariants(options);
    console.log(JSON.stringify(result, null, 2));
    if (result.failures.length) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
