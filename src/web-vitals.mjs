// Coarse histograms keep measurements useful without retaining URLs or identifiers.
export const vitalBounds = Object.freeze({
  LCP: [500, 1000, 1500, 2000, 2500, 3000, 4000, 6000, 10000, 30000, 600000],
  INP: [50, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 2000, 5000, 10000, 600000],
  CLS: [0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.25, 0.5, 1, 10],
});

export function parseVital(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).sort().join(',') !== 'device,metric,page,value') return null;
  const { metric, page, device, value } = input;
  if (typeof metric !== 'string' || !Object.hasOwn(vitalBounds, metric) || !['home', 'news', 'blogs', 'article', 'other'].includes(page) ||
      !['mobile', 'desktop'].includes(device) || typeof value !== 'number' || !Number.isFinite(value) ||
      value < 0 || value > vitalBounds[metric].at(-1)) return null;
  return { metric, page, device, bucket: vitalBounds[metric].findIndex((bound) => value <= bound) };
}

export function percentileUpperBound(metric, rows, percentile = 0.75) {
  const bounds = vitalBounds[metric];
  if (!bounds || percentile <= 0 || percentile > 1) return null;
  const counts = Array(bounds.length).fill(0);
  for (const row of rows) {
    const bucket = Number(row.bucket), samples = Number(row.samples);
    if (Number.isInteger(bucket) && bucket >= 0 && bucket < counts.length && Number.isSafeInteger(samples) && samples > 0) counts[bucket] += samples;
  }
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (!total) return null;
  const rank = Math.ceil(total * percentile);
  let cumulative = 0;
  for (let i = 0; i < counts.length; i++) if ((cumulative += counts[i]) >= rank) return { samples: total, upperBound: bounds[i] };
  return null;
}
