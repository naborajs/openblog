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

const bundledArtwork = new Set([
  'editorial-desk.webp',
  'editorial-laptop.webp',
  'editorial-library.webp',
  'editorial-servers.webp',
  'connected.webp',
  'laptop.webp',
  'library.webp',
  'rings.webp',
  'servers.webp',
  'openblog-earth-hero.webp',
]);

function sourceFiles(name, mediaDirectory) {
  if (/^(?:commons-)?[a-f0-9]{64}-cover\.(?:jpg|jpeg|png|webp)$/.test(name)) {
    const root = mediaDirectory || publicMedia;
    return [resolve(root, name), resolve(root, 'covers', name)];
  }
  if (bundledArtwork.has(name)) {
    return [resolve(mediaDirectory || publicMedia, name)];
  }
  const legacy = /^legacy\/([a-z0-9-]{1,120}-cover\.jpg)$/.exec(name);
  return legacy ? [resolve('/srv/openblog/covers', legacy[1])] : [];
}

function pump() {
  while (running < 2 && queue.length) {
    running++;
    const { task, resolveTask, rejectTask } = queue.shift();
    task().then(resolveTask, rejectTask).finally(() => { running--; pump(); });
  }
}

async function render(source, file, { width, height, quality, withoutEnlargement, fit = 'inside' }) {
  const resize = { width, fit, withoutEnlargement };
  if (fit === 'cover') resize.position = sharp.strategy.attention;
  if (height) resize.height = height;
  const image = await sharp(await readFile(source), { limitInputPixels: 40_000_000 })
    .rotate().resize(resize).webp({ quality }).toBuffer();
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

async function renderVariant(name, mediaDirectory, variant, limitConversion) {
  let source, info;
  for (const candidate of sourceFiles(name, mediaDirectory)) {
    const stat = await lstat(candidate).catch(() => null);
    if (stat?.isFile()) { source = candidate; info = stat; break; }
  }
  if (!info?.isFile() || info.size > 16 * 1024 * 1024) return null;
  const key = createHash('sha256').update(source).digest('hex');
  const file = join(cacheRoot, key + (variant.cacheSuffix ? '-' + variant.cacheSuffix : '') + '.webp');
  const thumbnail = await lstat(file).catch(() => null);
  if (thumbnail?.isFile() && thumbnail.mtimeMs >= info.mtimeMs) {
    const cached = await readFile(file).catch(() => null);
    if (cached) return cached;
  }
  const pendingKey = key + ':' + (variant.cacheSuffix || 'tunnel');
  if (pending.has(pendingKey)) return pending.get(pendingKey);
  if (queue.length >= 160) return null;
  limitConversion?.();
  const job = new Promise((resolveTask, rejectTask) => {
    queue.push({ task: () => render(source, file, variant), resolveTask, rejectTask });
  }).catch(() => null).finally(() => pending.delete(pendingKey));
  pending.set(pendingKey, job);
  pump();
  return job;
}

export async function tunnelThumbnail(name, mediaDirectory, limitConversion) {
  return renderVariant(name, mediaDirectory, {
    width: 420, height: 360, quality: 72, withoutEnlargement: true,
  }, limitConversion);
}

const coverWidths = new Set([360, 720, 1200]);

export async function coverVariantImage(name, width, mediaDirectory, limitConversion) {
  if (!coverWidths.has(width)) return null;
  return renderVariant(name, mediaDirectory, {
    width, quality: 76, withoutEnlargement: false, cacheSuffix: `cover-${width}`,
  }, limitConversion);
}

const shareRatios = new Map([['16x9', 675], ['4x3', 900], ['1x1', 1200]]);

export async function coverShareImage(name, ratio, mediaDirectory, limitConversion) {
  const height = shareRatios.get(ratio);
  if (!height) return null;
  return renderVariant(name, mediaDirectory, {
    width: 1200, height, fit: 'cover', quality: 78, withoutEnlargement: false, cacheSuffix: `share-${ratio}`,
  }, limitConversion);
}
