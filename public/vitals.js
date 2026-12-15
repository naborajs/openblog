// First-party, aggregate-only measurements. Respect browser privacy signals.
if (!navigator.globalPrivacyControl && navigator.doNotTrack !== '1') {
  import('/vendor/web-vitals.js?v=6.2.3').then(({ onLCP, onINP, onCLS }) => {
    const path = location.pathname;
    const page = path === '/' ? 'home' : path === '/news' || path.startsWith('/news/') ? 'news'
      : path === '/blogs' ? 'blogs' : path.startsWith('/articles/') ? 'article' : 'other';
    const device = matchMedia('(max-width: 767px)').matches ? 'mobile' : 'desktop';
    const sent = new Set();
    const report = ({ name: metric, value, id }) => {
      if (sent.has(id) || !Number.isFinite(value)) return;
      sent.add(id);
      const body = JSON.stringify({ metric, page, device, value });
      const blob = new Blob([body], { type: 'application/json' });
      if (!navigator.sendBeacon?.('/vitals', blob)) {
        fetch('/vitals', { method: 'POST', body, headers: { 'Content-Type': 'application/json' },
          credentials: 'omit', keepalive: true }).catch(() => {});
      }
    };
    onLCP(report);
    onINP(report);
    onCLS(report);
  }).catch(() => {});
}
