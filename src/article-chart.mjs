const escape = (value) => String(value).replace(/[&<>"']/g, (char) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function label(value, limit) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= limit &&
    !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : null;
}

function chartPlot(type, rows, max) {
  if (type === 'line') {
    const points = rows.map((row, index) => [
      24 + index * 272 / (rows.length - 1), 144 - row.value / max * 120,
    ]);
    return '<svg class="chart-plot" viewBox="0 0 320 168" aria-hidden="true">' +
      '<path class="chart-axis" d="M24 24 V144 H296"/>' +
      '<polyline class="chart-line" points="' + points.map(([x, y]) => x.toFixed(2) + ',' + y.toFixed(2)).join(' ') + '"/>' +
      points.map(([x, y]) => '<circle class="chart-point" cx="' + x.toFixed(2) + '" cy="' + y.toFixed(2) + '" r="3"/>').join('') + '</svg>';
  }
  if (type !== 'pie') return '';
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  let angle = -Math.PI / 2;
  const slices = rows.map((row, index) => {
    const next = angle + row.value / total * Math.PI * 2;
    const start = [80 + 68 * Math.cos(angle), 80 + 68 * Math.sin(angle)];
    const end = [80 + 68 * Math.cos(next), 80 + 68 * Math.sin(next)];
    const path = 'M80 80 L' + start.map((n) => n.toFixed(3)).join(' ') +
      ' A68 68 0 ' + (next - angle > Math.PI ? 1 : 0) + ' 1 ' + end.map((n) => n.toFixed(3)).join(' ') + ' Z';
    angle = next;
    return '<path class="chart-slice chart-slice-' + index + '" d="' + path + '"/>';
  }).join('');
  return '<svg class="chart-plot chart-pie" viewBox="0 0 160 160" aria-hidden="true">' + slices + '</svg>';
}

// Render only bounded, explicitly sourced data. Invalid blocks remain code.
export function articleChart(text, sources = []) {
  if (typeof text !== 'string' || text.length > 8000) return null;
  let chart, source;
  try {
    chart = JSON.parse(text);
    source = new URL(sources[chart.source - 1]?.url);
  } catch { return null; }
  if (!chart || !['bar', 'line', 'pie'].includes(chart.type) || !Number.isInteger(chart.source) || chart.source < 1 ||
      source.protocol !== 'https:' || source.username || source.password ||
      !Array.isArray(chart.data) || chart.data.length < 2 || chart.data.length > 12) return null;
  const title = label(chart.title, 120), unit = label(chart.unit, 40);
  if (!title || !unit) return null;
  const rows = chart.data.map((item) => ({ label: label(item?.label, 80), value: item?.value }));
  if (rows.some((row) => !row.label || !Number.isFinite(row.value) || row.value < 0 || row.value > 1e15) ||
      new Set(rows.map((row) => row.label.toLowerCase())).size !== rows.length) return null;
  if (chart.type === 'pie' && (rows.length > 6 || rows.some((row) => row.value <= 0))) return null;
  const max = Math.max(1, ...rows.map((row) => row.value));
  return '<figure class="article-chart' + (chart.type === 'pie' ? ' chart-type-pie' : '') + '"><figcaption>' + escape(title) + ' · <a href="' + escape(source.href) +
    '">Source ' + chart.source + '</a></figcaption>' + chartPlot(chart.type, rows, max) +
    '<table><thead><tr><th scope="col">Category</th><th scope="col">' +
    escape(unit) + '</th></tr></thead><tbody>' + rows.map((row) =>
      '<tr><th scope="row">' + escape(row.label) + '</th><td>' + (chart.type === 'bar' ? '<meter min="0" max="' + max + '" value="' + row.value +
      '" aria-label="' + escape(row.label + ': ' + row.value + ' ' + unit) + '">' + row.value +
      '</meter>' : '') + '<span>' + row.value + '</span></td></tr>').join('') + '</tbody></table></figure>';
}
