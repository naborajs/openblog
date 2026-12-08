import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const publicMedia = fileURLToPath(new URL('../public/media/', import.meta.url));
const cacheRoot = join(tmpdir(), 'openblog-tunnel-v1');
const pending = new Map();
const queue = [];
let running = 0;

function sourceFile(name, mediaDirectory) {
  if (/^(?:commons-)?[a-f0-9]{64}-cover\.(?:jpg|jpeg|png|webp)$/.test(name)) {
    return resolve(mediaDirectory || publicMedia, name);
  }
  const legacy = /^legacy\/([a-z0-9-]{1,120}-cover\.jpg)$/.exec(name);
  return legacy ? resolve('/srv/openblog/covers', legacy[1]) : null;
}

function pump() {
  while (running < 2 && queue.length) {
    running++;
    const { task, resolveTask, rejectTask } = queue.shift();
    task().then(resolveTask, rejectTask).finally(() => { running--; pump(); });
  }
}

async function render(source, file) {
  const image = await sharp(await readFile(source), { limitInputPixels: 40_000_000 })
    .rotate().resize({ width: 420, height: 360, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 72 }).toBuffer();
  const temporary = file + '.' + randomUUID();
  try {
    await mkdir(cacheRoot, { recursive: true, mode: 0o700 });
    await writeFile(temporary, image, { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
  return image;
}

export async function tunnelThumbnail(name, mediaDirectory, limitConversion) {
  const source = sourceFile(name, mediaDirectory);
  if (!source) return null;
  const info = await lstat(source).catch(() => null);
  if (!info?.isFile() || info.size > 16 * 1024 * 1024) return null;
  const key = createHash('sha256').update(source).digest('hex');
  const file = join(cacheRoot, key + '.webp');
  const thumbnail = await lstat(file).catch(() => null);
  if (thumbnail?.isFile() && thumbnail.mtimeMs >= info.mtimeMs) {
    const cached = await readFile(file).catch(() => null);
    if (cached) return cached;
  }
  if (pending.has(key)) return pending.get(key);
  if (queue.length >= 160) return null;
  limitConversion?.();
  const job = new Promise((resolveTask, rejectTask) => {
    queue.push({ task: () => render(source, file), resolveTask, rejectTask });
  }).catch(() => null).finally(() => pending.delete(key));
  pending.set(key, job);
  pump();
  return job;
}
