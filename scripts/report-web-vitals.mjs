import { Pool } from 'pg';
import { percentileUpperBound } from '../src/web-vitals.mjs';

if (!process.env.DATABASE_URL) {
  console.error('Set DATABASE_URL to the OpenBlog runtime database connection.');
  process.exitCode = 1;
} else {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    const { rows } = await pool.query(`select metric, page, device, bucket, sum(samples)::text as samples
      from blog.web_vital_histogram
      where day >= (now() at time zone 'UTC')::date - 27
      group by metric, page, device, bucket order by metric, page, device, bucket`);
    const groups = new Map();
    for (const row of rows) {
      const key = [row.metric, row.page, row.device].join('/');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    for (const [key, values] of groups) {
      const metric = values[0].metric;
      const result = percentileUpperBound(metric, values);
      if (result) console.log(JSON.stringify({ group: key, samples: result.samples,
        p75UpperBound: result.samples >= 20 ? result.upperBound : null,
        unit: metric === 'CLS' ? 'score' : 'ms', insufficientSamples: result.samples < 20 }));
    }
    if (!groups.size) console.log('No measurements in the last 28 days.');
  } catch {
    console.error('Could not read web vital aggregates. Check database access and migrations.');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
