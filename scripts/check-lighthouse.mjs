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
  const checks = [
    ['Performance', report.categories?.performance?.score * 100, 95, 'min'],
    ['Accessibility', report.categories?.accessibility?.score * 100, 95, 'min'],
    ['Best practices', report.categories?.['best-practices']?.score * 100, 95, 'min'],
    ['SEO', report.categories?.seo?.score * 100, 100, 'min'],
    ['LCP (ms)', report.audits?.['largest-contentful-paint']?.numericValue, 2500, 'max'],
    ['CLS', report.audits?.['cumulative-layout-shift']?.numericValue, 0.1, 'max'],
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
