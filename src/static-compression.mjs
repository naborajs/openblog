import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const cache = new Map();

export function staticEncoding(header = '') {
  const qualities = new Map();
  for (const part of String(header).toLowerCase().split(',')) {
    const [name, ...parameters] = part.trim().split(';');
    const q = parameters.find((value) => value.trim().startsWith('q='));
    const quality = q === undefined ? 1 : Number(q.trim().slice(2));
    if (name && Number.isFinite(quality) && quality >= 0 && quality <= 1) qualities.set(name.trim(), quality);
  }
  const quality = (name) => qualities.get(name) ?? qualities.get('*') ?? 0;
  const br = quality('br');
  const gz = quality('gzip');
  if ((qualities.get('identity') ?? 0) > Math.max(br, gz)) return null;
  return br > 0 && br >= gz ? 'br' : gz > 0 ? 'gzip' : null;
}

// Only public, bounded static assets use this cache. A changed file gets a new entry.
export function compressedStaticFile(file, stat, encoding) {
  const key = `${file}|${stat.size}|${stat.mtimeMs}|${encoding}`;
  if (!cache.has(key)) {
    const task = readFile(file).then((data) => encoding === 'br'
      ? brotli(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
      : gzipAsync(data)).catch((error) => { cache.delete(key); throw error; });
    cache.set(key, task);
    if (cache.size > 32) cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
}
