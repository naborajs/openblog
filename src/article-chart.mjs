const escape = (value) => String(value).replace(/[&<>"']/g, (char) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function label(value, limit) {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= limit &&
    !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : null;
}

// Render only bounded, explicitly sourced data. Invalid blocks remain code.
export function articleChart(text, sources = []) {
  if (typeof text !== 'string' || text.length > 8000) return null;
  let chart, source;
  try {
    chart = JSON.parse(text);
    source = new URL(sources[chart.source - 1]?.url);
  } catch { return null; }
  if (!chart || chart.type !== 'bar' || !Number.isInteger(chart.source) || chart.source < 1 ||
      source.protocol !== 'https:' || source.username || source.password ||
      !Array.isArray(chart.data) || chart.data.length < 2 || chart.data.length > 12) return null;
  const title = label(chart.title, 120), unit = label(chart.unit, 40);
  if (!title || !unit) return null;
  const rows = chart.data.map((item) => ({ label: label(item?.label, 80), value: item?.value }));
  if (rows.some((row) => !row.label || !Number.isFinite(row.value) || row.value < 0 || row.value > 1e15) ||
      new Set(rows.map((row) => row.label.toLowerCase())).size !== rows.length) return null;
  const max = Math.max(1, ...rows.map((row) => row.value));
  return '<figure class="article-chart"><figcaption>' + escape(title) + ' · <a href="' + escape(source.href) +
    '">Source ' + chart.source + '</a></figcaption><table><thead><tr><th scope="col">Category</th><th scope="col">' +
    escape(unit) + '</th></tr></thead><tbody>' + rows.map((row) =>
      '<tr><th scope="row">' + escape(row.label) + '</th><td><meter min="0" max="' + max + '" value="' + row.value +
      '" aria-label="' + escape(row.label + ': ' + row.value + ' ' + unit) + '">' + row.value +
      '</meter><span>' + row.value + '</span></td></tr>').join('') + '</tbody></table></figure>';
}
