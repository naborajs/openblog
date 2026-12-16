import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleChart } from '../src/article-chart.mjs';
import { markdown } from '../src/views.mjs';

const sources = [{ url: 'https://example.org/data' }];
const chart = { type: 'bar', title: 'Requests by region', unit: 'requests', source: 1,
  data: [{ label: 'North', value: 12 }, { label: 'South', value: 6 }] };
const fence = String.fromCharCode(96).repeat(3);
const block = (value) => fence + 'chart\n' + JSON.stringify(value) + '\n' + fence;

test('sourced charts render accessible values and link to their evidence', () => {
  const html = markdown(block(chart), [], 'example', sources).bodyHtml;
  assert.match(html, /<figure class="article-chart">/);
  assert.match(html, /href="https:\/\/example.org\/data"/);
  assert.match(html, /<th scope="row">North<\/th>/);
  assert.match(html, /<meter min="0" max="12" value="6" aria-label="South: 6 requests"/);
  assert.match(html, /<span>6<\/span>/);
});

test('invalid or unsourced chart blocks remain code and unsafe labels are escaped', () => {
  for (const invalid of [{ ...chart, source: 0 }, { ...chart, source: 2 }, { ...chart, type: 'script' },
    { ...chart, data: [{ label: 'A', value: -1 }, { label: 'B', value: 2 }] },
    { ...chart, data: [{ label: 'A', value: 1 }, { label: 'a', value: 2 }] }]) {
    assert.equal(articleChart(JSON.stringify(invalid), sources), null);
    assert.match(markdown(block(invalid), [], 'example', sources).bodyHtml, /<pre><code/);
  }
  assert.equal(articleChart(JSON.stringify(chart), [{ url: 'javascript:alert(1)' }]), null);
  const html = markdown(block({ ...chart, title: '<script>alert(1)</script>',
    data: [{ label: '<img onerror=alert(1)>', value: 1 }, { label: 'B', value: 2 }] }), [], 'example', sources).bodyHtml;
  assert.doesNotMatch(html, /<script|<img/);
  assert.match(html, /&lt;script&gt;/);
});

test('line and pie charts retain accessible data and restricted graphics', () => {
  for (const type of ['line', 'pie']) {
    const html = markdown(block({ ...chart, type }), [], 'example', sources).bodyHtml;
    assert.match(html, /<svg class="chart-plot(?: chart-pie)?" viewBox="0 0 (?:320 168|160 160)" aria-hidden="true">/);
    assert.match(html, /<th scope="row">North<\/th>/);
    assert.match(html, /<span>6<\/span>/);
    assert.match(html, type === 'line' ? /<polyline class="chart-line"/ : /<path class="chart-slice chart-slice-0"/);
    if (type === 'pie') assert.match(html, /<figure class="article-chart chart-type-pie">/);
  }
  assert.equal(articleChart(JSON.stringify({ ...chart, type: 'pie', data: [
    { label: 'A', value: 0 }, { label: 'B', value: 1 },
  ] }), sources), null);
  const unsafe = markdown('<svg onload="alert(1)"><path href="javascript:alert(1)" d="M0 0"/></svg>', [], 'example').bodyHtml;
  assert.doesNotMatch(unsafe, /onload|javascript:|href=/i);
  const untrusted = markdown('<svg class="untrusted"><path class="untrusted" d="M0 0"/></svg>', [], 'example').bodyHtml;
  assert.doesNotMatch(untrusted, /class="untrusted"/);
});
