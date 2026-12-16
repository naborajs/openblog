// Local, read-only homepage preview using a bounded snapshot of public media.
import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.mjs';
import { createStore } from '../src/store.mjs';

const publicOrigin = 'https://blog.naborajs.me';
const port = Number(process.env.PREVIEW_PORT || 43117);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid preview port.');
const mediaPattern = /^\/media\/(?:covers\/)?((?:commons-)?[a-f0-9]{64}-cover\.(?:jpe?g|png|webp))$/i;
const bundled = /^(?:editorial-(?:desk|laptop|library|servers)|connected|laptop|library|rings|servers|openblog-earth-hero)\.webp$/;

async function readBounded(url, maxBytes) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok || Number(response.headers.get('content-length')) > maxBytes || !response.body) {
    throw new Error('Response unavailable or too large.');
  }
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('Response exceeded limit.');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}

const directory = await mkdtemp(join(tmpdir(), 'openblog-preview-'));
async function removePreview() {
  if (dirname(resolve(directory)) !== resolve(tmpdir()) || !/^openblog-preview-[a-zA-Z0-9]+$/.test(basename(directory))) {
    throw new Error('Refusing to remove an unexpected preview directory.');
  }
  await rm(directory, { recursive: true, force: true });
}
const store = createStore();
let server;
try {
  const media = fileURLToPath(new URL('../public/media/', import.meta.url));
  for (const name of await readdir(media)) {
    if (bundled.test(name) || name === 'world-land.svg') await copyFile(join(media, name), join(directory, name));
  }
  const sections = new Map();
  for (const [section, limit] of [['news', 100], ['teaching', 12], ['find-out', 12]]) {
    const data = JSON.parse((await readBounded(publicOrigin + '/api/v1/articles?section=' + section + '&limit=' + limit, 2_000_000)).toString());
    if (!Array.isArray(data.articles) || data.articles.length > limit) throw new Error('Invalid public listing.');
    sections.set(section, data.articles);
  }
  const articles = [...sections.values()].flat();
  const files = new Map();
  for (const article of articles) {
    let url;
    try { url = new URL(article.cover_url, publicOrigin); } catch { article.cover_url = null; continue; }
    const match = mediaPattern.exec(url.pathname);
    if (url.origin !== publicOrigin || !match || url.search || url.hash) { article.cover_url = null; continue; }
    files.set(match[1], url.href);
    article.cover_url = '/media/' + match[1];
  }
  const pending = [...files.entries()];
  const failed = new Set();
  let cursor = 0;
  async function worker() {
    while (cursor < pending.length) {
      const [name, url] = pending[cursor++];
      try { await writeFile(join(directory, name), await readBounded(url, 4_000_000), { flag: 'wx' }); }
      catch { failed.add(name); }
    }
  }
  await Promise.all(Array.from({ length: 3 }, worker));
  for (const article of articles) {
    if (article.cover_url && failed.has(article.cover_url.slice('/media/'.length))) article.cover_url = null;
  }
  store.articles = async ({ section = '', limit = 24, offset = 0, blogOnly = false } = {}) =>
    articles.filter((item) => (!section || item.section === section) && (!blogOnly || item.section !== 'news')).slice(offset, offset + limit);
  store.article = async (slug) => articles.find((item) => item.slug === slug);
  store.related = async () => [];
  store.popularArticles = async () => [];
  const origin = 'http://127.0.0.1:' + port;
  server = createApp({ store, auth: null, origin, mediaDirectory: directory });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  console.log('Local preview: ' + origin + '/ (' + articles.length + ' public articles, ' + (files.size - failed.size) + ' covers; no engagement data)');
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    await removePreview();
    process.exit();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  // Type a line to stop cleanly on Windows, where terminal interrupts may
  // terminate the process before signal handlers run.
  process.stdin.once('data', stop);
} catch (error) {
  server?.close();
  await store.close();
  await removePreview();
  throw error;
}
