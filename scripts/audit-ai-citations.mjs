import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { sitePrefix } from './monitor-search-visibility.mjs';

function cleanText(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
}

// Analyze recorded answers from a supported provider export or a manual capture.
// This never queries an assistant or treats an unobserved answer as an uncited one.
export function auditAiCitations(observations, site) {
  const property = new URL(sitePrefix(site));
  if (!Array.isArray(observations) || observations.length > 10000) throw new Error('Expected up to 10,000 observations.');
  const seen = new Set();
  const engines = new Map();
  for (const item of observations) {
    if (!cleanText(item?.engine, 80) || !cleanText(item.query, 1000) || !cleanText(item.captureRef, 500) ||
        typeof item.observedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$/.test(item.observedAt) ||
        !Number.isFinite(Date.parse(item.observedAt)) || !Array.isArray(item.citedUrls) || item.citedUrls.length > 500) {
      throw new Error('Invalid citation observation or missing capture reference.');
    }
    const engine = item.engine.trim();
    const time = new Date(item.observedAt).toISOString();
    const key = JSON.stringify([engine.toLowerCase(), item.query.trim(), time]);
    if (seen.has(key)) throw new Error('Duplicate citation observation.');
    seen.add(key);
    const cited = new Set();
    for (const value of item.citedUrls) {
      let url;
      try { url = new URL(value); } catch { throw new Error('Invalid cited URL.'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid cited URL.');
      if (url.origin === property.origin && url.pathname.startsWith(property.pathname)) cited.add(url.origin + url.pathname);
    }
    const engineKey = engine.toLowerCase();
    const record = engines.get(engineKey) ?? { engine, observedAnswers: 0, citedAnswers: 0, days: new Map(), pages: new Map(), queries: new Map() };
    record.observedAnswers++;
    if (cited.size) record.citedAnswers++;
    const day = time.slice(0, 10);
    const daily = record.days.get(day) ?? { date: day, observedAnswers: 0, citedAnswers: 0 };
    daily.observedAnswers++;
    if (cited.size) daily.citedAnswers++;
    record.days.set(day, daily);
    const query = item.query.trim();
    const queryStats = record.queries.get(query) ?? { query, observedAnswers: 0, citedAnswers: 0 };
    queryStats.observedAnswers++;
    if (cited.size) queryStats.citedAnswers++;
    record.queries.set(query, queryStats);
    for (const page of cited) record.pages.set(page, (record.pages.get(page) ?? 0) + 1);
    engines.set(engineKey, record);
  }
  return { site: property.href, note: 'Rates describe only the supplied captured answers. Capture references require independent review.',
    engines: [...engines.values()].map(({ engine, observedAnswers, citedAnswers, days, pages, queries }) => ({ engine, observedAnswers, citedAnswers,
      citationRate: citedAnswers / observedAnswers, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
      queries: [...queries.values()].sort((a, b) => b.observedAnswers - a.observedAnswers || a.query.localeCompare(b.query)),
      pages: [...pages].map(([url, answers]) => ({ url, answers })).sort((a, b) => b.answers - a.answers || a.url.localeCompare(b.url)) })) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    let input;
    let site = 'https://blog.naborajs.me/';
    for (let i = 2; i < process.argv.length; i += 2) {
      if (process.argv[i] === '--input') input = process.argv[i + 1];
      else if (process.argv[i] === '--site') site = process.argv[i + 1];
      else throw new Error('Use --input FILE and optionally --site HTTPS_PREFIX.');
    }
    if (!input) throw new Error('Provide --input FILE.');
    const data = await readFile(input, 'utf8');
    if (data.length > 20_000_000) throw new Error('Observation file exceeds 20 MB.');
    console.log(JSON.stringify(auditAiCitations(JSON.parse(data), site), null, 2));
  } catch (error) {
    console.error(`Citation audit failed: ${error.message}`);
    process.exitCode = 1;
  }
}
