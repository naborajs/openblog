import { readFile } from 'node:fs/promises';

const reportPath = process.argv[2];
if (!reportPath) {
  console.error('Usage: node scripts/check-lighthouse.mjs <lighthouse-report.json>');
  process.exit(2);
}

try {
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  if (report.runtimeError) throw new Error(report.runtimeError.message || 'Lighthouse run failed.');
  const failures = [];
  const score = (category) => {
    const value = report.categories?.[category]?.score;
    return Number.isFinite(value) && value >= 0 && value <= 1 ? value * 100 : NaN;
  };
  const metric = (audit) => {
    const value = report.audits?.[audit]?.numericValue;
    return Number.isFinite(value) && value >= 0 ? value : NaN;
  };
  const checks = [
    ['Performance', score('performance'), 95, 'min'],
    ['Accessibility', score('accessibility'), 95, 'min'],
    ['Best practices', score('best-practices'), 95, 'min'],
    ['SEO', score('seo'), 100, 'min'],
    ['LCP (ms)', metric('largest-contentful-paint'), 2500, 'max'],
    ['CLS', metric('cumulative-layout-shift'), 0.1, 'max'],
  ];
  for (const [name, value, target, direction] of checks) {
    if (!Number.isFinite(value)) {
      failures.push(`${name}: missing measurement`);
      continue;
    }
    console.log(`${name}: ${Number(value.toFixed(2))} (target ${direction === 'min' ? '>=' : '<='} ${target})`);
    if (direction === 'min' ? value < target : value > target) failures.push(`${name}: outside target`);
  }
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`Cannot evaluate Lighthouse report: ${error.message}`);
  process.exitCode = 2;
}
