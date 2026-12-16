import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditSources, checkSource, publicAddress, sourceUrl } from '../scripts/audit-source-links.mjs';

test('source checks reject private, special, credentialed and non-HTTPS destinations', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '100.64.0.1', '192.0.2.1',
    '::1', '::ffff:127.0.0.1', 'fc00::1', '2001:db8::1', '2002:7f00:1::']) {
    assert.equal(publicAddress(address), false, address);
  }
  assert.equal(publicAddress('8.8.8.8'), true);
  assert.equal(publicAddress('2606:4700:4700::1111'), true);
  for (const url of ['http://example.org', 'https://user:pass@example.org', 'https://127.0.0.1',
    'https://[::1]', 'https://example.org:8443', 'https://localhost', 'https://host.local']) {
    assert.equal(sourceUrl(url), null, url);
  }
  let sent = false;
  const result = await checkSource('https://example.org', {
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }],
    send: async () => { sent = true; return 200; },
  });
  assert.equal(result.state, 'blocked');
  assert.equal(sent, false);
});

test('pins validated addresses, limits fallbacks and reports redirects without following', async () => {
  const calls = [];
  const result = await checkSource('https://example.org/doc#section', {
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
    send: async (url, address, method) => {
      calls.push([url.href, address.address, method]);
      return method === 'HEAD' ? 405 : 302;
    },
  });
  assert.deepEqual(result, { state: 'redirect', status: 302 });
  assert.deepEqual(calls, [['https://example.org/doc', '8.8.8.8', 'HEAD'], ['https://example.org/doc', '8.8.8.8', 'GET']]);
  assert.equal((await checkSource('https://example.org', { resolveHost: async () => { throw Error(); } })).state, 'network-error');
});

test('reviews bounded pages, deduplicates checks and redacts query strings', async () => {
  let checked = 0;
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (url.includes('/articles?')) {
      assert.match(url, /page=2/);
      return Response.json({ articles: [{ slug: 'one' }, { slug: 'two' }], has_more: true });
    }
    return Response.json({ slug: url.endsWith('/one') ? 'one' : 'two',
      sources: url.endsWith('/one') ? [{ url: 'https://example.org/doc?token=secret' },
        { url: 'https://example.org/doc?token=secret#section' }] : [] });
  };
  const result = await auditSources({ origin: 'https://blog.example', page: 2, limit: 2, paceMs: 0, fetcher,
    check: async () => { checked++; return { state: 'ok', status: 200 }; } });
  assert.equal(checked, 1);
  assert.equal(result.nextPage, 3);
  assert.equal(result.results[0].source, 'https://example.org/doc');
  assert.equal(result.results[2].state, 'missing-sources');
  assert.doesNotMatch(JSON.stringify(result), /secret/);
  await assert.rejects(auditSources({ page: 0 }), /page/);
  await assert.rejects(auditSources({ origin: 'http://example.org' }), /origin/);
});

test('checks unique sources with at most four outstanding requests', async () => {
  let active = 0, peak = 0;
  const sources = Array.from({ length: 10 }, (_, index) => ({ url: `https://example.org/${index}` }));
  const result = await auditSources({ origin: 'https://blog.example', paceMs: 0,
    fetcher: async (url) => Response.json(url.includes('/articles?')
      ? { articles: [{ slug: 'one' }], has_more: false } : { slug: 'one', sources }),
    check: async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
      return { state: 'ok', status: 200 };
    },
  });
  assert.equal(peak, 4);
  assert.equal(result.results.length, 10);
  assert(result.results.every((entry) => entry.state === 'ok'));
});
