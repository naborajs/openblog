import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const normalize = (value) => String(value ?? '').normalize('NFKC').toLocaleLowerCase('en').replace(/\s+/gu, ' ').trim();
const words = (value) => normalize(value).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const countries = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const safeUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
};

// Only names present in both the article and a supplied, listed source are
// candidates. Matching a name does not establish that an event happened there.
export function placeEvidence(article, evidence) {
  if (!article || article.section !== 'news' || !Array.isArray(article.sources) || !Array.isArray(evidence)) {
    throw new Error('Provide a news article and source evidence records.');
  }
  const listed = new Set(article.sources.map((source) => safeUrl(source?.url)).filter(Boolean));
  const body = normalize([article.title, article.summary, article.body].filter((part) => typeof part === 'string').join(' ').slice(0, 60000));
  const sources = evidence.slice(0, 12).flatMap((item) => {
    const url = safeUrl(item?.url);
    const text = typeof item?.text === 'string' ? normalize(item.text.slice(0, 100000)) : '';
    return url && listed.has(url) && text ? [{ url, text }] : [];
  });
  const phrases = new Set();
  const tokens = words(body);
  for (let i = 0; i < tokens.length; i++) {
    for (let length = 1; length <= 5 && i + length <= tokens.length; length++) {
      phrases.add(tokens.slice(i, i + length).join(' '));
    }
  }
  const sourceWords = sources.map((source) => ({ ...source, tokens: words(source.text) }));
  return { phrases, sources: sourceWords };
}

function snippet(tokens, phrase) {
  const parts = phrase.split(' ');
  for (let i = 0; i <= tokens.length - parts.length; i++) {
    if (parts.every((part, j) => tokens[i + j] === part)) return tokens.slice(Math.max(0, i - 12), i + parts.length + 12).join(' ');
  }
  return null;
}

export function parseGeoNamesLine(line) {
  const fields = line.split('\t');
  const administrative = fields[6] === 'A' && ['PCLI', 'PCLD', 'PCLF', 'PCLS', 'ADM1', 'ADM2'].includes(fields[7]);
  if (fields.length < 19 || !/^\d+$/.test(fields[0]) || (fields[6] !== 'P' && !administrative) ||
      !/^[A-Z]{2}$/.test(fields[8])) return null;
  const latitude = Number(fields[4]), longitude = Number(fields[5]);
  if (!fields[4] || !fields[5] || !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { id: fields[0], name: fields[1], asciiName: fields[2], latitude, longitude, countryCode: fields[8],
    adminCode: fields[10], featureCode: fields[7] };
}

export async function suggestStoryPlaces(article, evidence, lines) {
  const { phrases, sources } = placeEvidence(article, evidence);
  const matches = new Map();
  for await (const line of lines) {
    const place = parseGeoNamesLine(line);
    if (!place) continue;
    for (const name of new Set([place.name, place.asciiName].map(normalize))) {
      const phrase = words(name).join(' ');
      if (phrase.length < 3 || !phrases.has(phrase)) continue;
      const supporting = sources.flatMap((source) => {
        const excerpt = snippet(source.tokens, phrase);
        return excerpt ? [{ url: source.url, excerpt }] : [];
      });
      if (!supporting.length) continue;
      const key = phrase;
      const group = matches.get(key) ?? { name: place.name, candidateCount: 0, candidates: [] };
      if (!group.candidates.some((item) => item.geonamesId === place.id)) {
        group.candidateCount++;
        if (group.candidates.length < 10) group.candidates.push({ geonamesId: place.id, name: place.name, country: countries.of(place.countryCode) ?? place.countryCode,
          countryCode: place.countryCode, adminCode: place.adminCode, featureCode: place.featureCode,
          latitude: place.latitude, longitude: place.longitude,
          gazetteerUrl: `https://www.geonames.org/${place.id}`, evidence: supporting });
      }
      matches.set(key, group);
    }
  }
  return { slug: article.slug ?? null, status: 'editorial-review-required',
    attribution: 'GeoNames, CC BY 4.0 — https://www.geonames.org/ ; https://creativecommons.org/licenses/by/4.0/',
    matches: [...matches.values()].map((group) => ({ ...group, ambiguous: group.candidateCount > 1, truncated: group.candidateCount > 10 })) };
}

async function readJson(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > 2_000_000) throw new Error('JSON inputs must be files under 2 MB.');
  return JSON.parse(await readFile(path, 'utf8'));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const options = {};
    for (let i = 2; i < process.argv.length; i += 2) {
      const flag = process.argv[i];
      if (!['--article', '--evidence', '--gazetteer'].includes(flag) || !process.argv[i + 1] || options[flag]) {
        throw new Error('Usage: node scripts/suggest-story-places.mjs --article article.json --evidence evidence.json --gazetteer cities15000.txt');
      }
      options[flag] = process.argv[i + 1];
    }
    if (Object.keys(options).length !== 3) throw new Error('Provide --article, --evidence and --gazetteer.');
    const [article, evidence] = await Promise.all([readJson(options['--article']), readJson(options['--evidence'])]);
    const input = createReadStream(options['--gazetteer'], { encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    try { console.log(JSON.stringify(await suggestStoryPlaces(article, evidence, lines), null, 2)); }
    finally { lines.close(); input.destroy(); }
  } catch (error) {
    console.error(`Place suggestions failed: ${error.message}`);
    process.exitCode = 1;
  }
}
