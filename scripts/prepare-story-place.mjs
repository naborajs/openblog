#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isSlug, storyLocationsInput } from '../src/content.mjs';

// Prepare a reviewable payload only. This tool never calls a write endpoint.
export function prepareStoryPlacePatch(article, proposed) {
  if (!article || article.section !== 'news' || !isSlug(article.slug) || !Array.isArray(article.sources)) {
    throw new Error('Provide a published news article with its source list.');
  }
  if (!Array.isArray(proposed) || !proposed.length) throw new Error('Provide researched locations.');
  const existing = article.locations ?? [];
  if (!Array.isArray(existing)) throw new Error('Existing locations must be reviewed first.');
  // Validate existing records too, so the replacement cannot silently discard them.
  const locations = storyLocationsInput([...existing, ...proposed], article.sources);
  return { slug: article.slug, patch: { locations } };
}

async function readJson(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > 2_000_000) throw new Error('Input must be a JSON file under 2 MB.');
  return JSON.parse(await readFile(path, 'utf8'));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node scripts/prepare-story-place.mjs article.json locations.json');
    const [article, locations] = await Promise.all(process.argv.slice(2).map(readJson));
    console.log(JSON.stringify(prepareStoryPlacePatch(article, locations), null, 2));
  } catch (error) {
    console.error(`Place preparation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
