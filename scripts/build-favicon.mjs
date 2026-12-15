import { readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';

const source = new URL('../public/mark.svg', import.meta.url);
const destination = new URL('../public/favicon.ico', import.meta.url);
const logoDestination = new URL('../public/openblog-logo.png', import.meta.url);
const sizes = [16, 32, 48, 64];

const svg = await readFile(source);
const images = await Promise.all(sizes.map((size) =>
  sharp(svg, { density: 192 }).resize(size, size).png().toBuffer()));
const directory = Buffer.alloc(6 + sizes.length * 16);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
for (let index = 0; index < sizes.length; index++) {
  const entry = 6 + index * 16;
  directory[entry] = sizes[index];
  directory[entry + 1] = sizes[index];
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(images[index].length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += images[index].length;
}
const icon = Buffer.concat([directory, ...images]);
const logo = await sharp(svg, { density: 768 }).resize(512, 512).png().toBuffer();
if (process.argv.includes('--check')) {
  for (const [file, expected] of [[destination, icon], [logoDestination, logo]]) {
    let actual;
    try { actual = await readFile(file); } catch { actual = Buffer.alloc(0); }
    if (!actual.equals(expected)) {
      console.error(file.pathname + ' differs from mark.svg; run node scripts/build-favicon.mjs');
      process.exitCode = 1;
    }
  }
} else {
  await writeFile(destination, icon);
  await writeFile(logoDestination, logo);
}
