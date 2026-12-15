import { hasVerifiedTunnelPhoto } from './tunnel-photo-rights.js?v=commons-photo-rights';

const region = document.querySelector('[data-news-globe]');
const stage = region.querySelector('[data-news-orbit]');
const headlines = region.querySelector('[data-news-headlines]');
const pause = region.querySelector('[data-news-pause]');
const dialog = region.querySelector('dialog');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const goldenAngle = Math.PI * (3 - Math.sqrt(5));
let stories = [...headlines.querySelectorAll('a')].map((link) => ({
  slug: link.dataset.slug, title: link.textContent, cover: link.dataset.cover, topic: link.dataset.topic,
  summary: link.dataset.summary, alt: link.dataset.alt, credit: JSON.parse(link.dataset.credit || 'null'),
  locations: safeLocations(link.dataset.locations), published: link.dataset.published || '',
}));
let tiles = [];
let inView = false;
let paused = false;
let frame = 0;
let previous = 0;
let yaw = .26;
let velocity = 0;
let drag;
let suppressClick = false;
let lastRefresh = 0;
let refreshPending = false;
let opener;

function coverUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(value, location.href);
    if (url.hostname === 'localhost' && location.hostname === '127.0.0.1' &&
        url.protocol === location.protocol && url.port === location.port) return location.origin + url.pathname + url.search;
    return url.origin === location.origin || url.protocol === 'https:' ? url.href : '';
  } catch { return ''; }
}

function coverPreviewUrl(value, width) {
  const cover = coverUrl(value);
  if (!cover) return '';
  const url = new URL(cover, location.href);
  if (url.origin !== location.origin) return cover;
  const match = /^\/media\/(?:covers\/)?((?:commons-)?[a-f0-9]{64}-cover\.(?:jpe?g|png|webp))$/i.exec(url.pathname);
  return match ? '/cover-variant/' + width + '/' + match[1] : cover;
}

function safeLocations(value) {
  try {
    const items = typeof value === 'string' ? JSON.parse(value || '[]') : value;
    if (!Array.isArray(items)) return [];
    return items.filter((item) => item?.verified === true && typeof item.name === 'string' &&
      item.name.trim().length > 0 && item.name.trim().length <= 120 &&
      Number.isFinite(item.latitude) && item.latitude >= -90 && item.latitude <= 90 &&
      Number.isFinite(item.longitude) && item.longitude >= -180 && item.longitude <= 180 &&
      typeof item.source_url === 'string' && /^https:\/\//i.test(item.source_url))
      .map(({ name, source_url }) => ({ name: name.trim(), source_url }));
  } catch { return []; }
}

function showCredit(caption, credit) {
  caption.replaceChildren();
  if (!credit?.creator) return;
  function addLabel(label, destination, hostname) {
    try {
      const url = new URL(destination);
      if (url.protocol === 'https:' && url.hostname === hostname) {
        const link = document.createElement('a');
        link.href = url.href;
        link.textContent = label;
        caption.append(link);
        return;
      }
    } catch { /* A credit without a link still names the photographer. */ }
    caption.append(label);
  }
  caption.append('Photo by ');
  addLabel(credit.creator, credit.source_url, 'commons.wikimedia.org');
  if (credit.license) {
    caption.append(' · ');
    addLabel(credit.license, credit.license_url, 'creativecommons.org');
  }
}

function openStory(story, trigger) {
  if (dialog.open) return;
  opener = trigger;
  dialog.querySelector('h3').textContent = story.title;
  dialog.querySelector('[data-news-topic]').textContent = story.topic || 'News';
  dialog.querySelector('[data-news-summary]').textContent = story.summary || '';
  const published = dialog.querySelector('[data-news-published]');
  const publishedAt = Date.parse(story.published || '');
  published.textContent = Number.isFinite(publishedAt)
    ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(publishedAt)
    : '';
  const placeLine = dialog.querySelector('[data-news-place]');
  placeLine.replaceChildren();
  const locations = safeLocations(story.locations);
  placeLine.hidden = locations.length === 0;
  if (locations.length) {
    placeLine.append('Reported in ');
    locations.forEach((place, index) => {
      if (index) placeLine.append(', ');
      const link = document.createElement('a');
      link.href = '/news?place=' + encodeURIComponent(place.name);
      link.textContent = place.name;
      placeLine.append(link);
    });
  }
  dialog.querySelector('[data-news-story]').href = '/articles/' + encodeURIComponent(story.slug);
  const photo = dialog.querySelector('figure');
  const img = photo.querySelector('img');
  const cover = coverPreviewUrl(story.cover, 720);
  photo.hidden = !cover;
  showCredit(photo.querySelector('figcaption'), story.credit);
  img.alt = story.alt || '';
  img.onerror = () => { photo.hidden = true; };
  if (cover) img.src = cover;
  else img.removeAttribute('src');
  dialog.showModal();
  sync();
}

dialog.addEventListener('close', () => {
  opener?.focus({ preventScroll: true });
  sync();
});

headlines.addEventListener('click', (event) => {
  const link = event.target.closest('a[data-slug]');
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const story = stories.find(({ slug }) => slug === link.dataset.slug);
  if (story) {
    event.preventDefault();
    openStory(story, link);
  }
});

function buildOrbit() {
  stage.replaceChildren();
  tiles = stories.map((story, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.tabIndex = -1;
    button.setAttribute('aria-label', story.title);
    const cover = coverPreviewUrl(story.cover, 360);
    if (cover) {
      const img = document.createElement('img');
      img.src = cover;
      img.alt = '';
      img.draggable = false;
      img.loading = 'lazy';
      img.addEventListener('error', () => img.remove(), { once: true });
      button.append(img);
    }
    const label = document.createElement('span');
    label.textContent = story.topic || 'News';
    button.append(label);
    button.addEventListener('click', () => {
      if (suppressClick) return;
      openStory(story, headlines.querySelectorAll('a')[index]);
    });
    stage.append(button);
    return button;
  });
  sync();
}

function paint() {
  const radius = stage.clientWidth * .38;
  const tilt = .26;
  tiles.forEach((tile, index) => {
    const y = 1 - 2 * (index + .5) / tiles.length;
    const ring = Math.sqrt(1 - y * y);
    const angle = index * goldenAngle + yaw;
    const x = ring * Math.cos(angle);
    const z = ring * Math.sin(angle);
    const depth = z * Math.cos(tilt) + y * Math.sin(tilt);
    const vertical = y * Math.cos(tilt) - z * Math.sin(tilt);
    tile.style.transform = `translate3d(${x * radius}px,${vertical * radius}px,0) scale(${.76 + .26 * depth})`;
    tile.style.opacity = String(Math.max(0, Math.min(1, (depth + .12) * 4)));
    tile.style.zIndex = String(Math.round((depth + 1) * 100));
    tile.style.pointerEvents = depth > .02 ? 'auto' : 'none';
  });
}

function animate(now) {
  frame = 0;
  const elapsed = previous ? Math.min(35, now - previous) : 0;
  previous = now;
  if (!drag) {
    yaw += elapsed * (.00033 + velocity);
    velocity *= Math.pow(.92, elapsed / 16.7);
  }
  paint();
  sync();
}

function sync() {
  stage.hidden = reduce.matches || !tiles.length;
  pause.hidden = stage.hidden;
  if (inView && !document.hidden && !stage.hidden && !paused && !dialog.open) {
    if (!frame) frame = requestAnimationFrame(animate);
  } else {
    cancelAnimationFrame(frame);
    frame = previous = 0;
    velocity = 0;
    if (!stage.hidden) paint();
  }
}

stage.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !event.isPrimary) return;
  suppressClick = false;
  if (paused) return;
  velocity = 0;
  drag = { x: event.clientX, start: event.clientX, id: event.pointerId, moved: false, time: event.timeStamp };
});
stage.addEventListener('pointermove', (event) => {
  if (!drag || drag.id !== event.pointerId) return;
  if (!drag.moved && Math.abs(event.clientX - drag.start) < 6) return;
  if (!drag.moved) {
    drag.moved = true;
    stage.setPointerCapture(event.pointerId);
  }
  const delta = event.clientX - drag.x;
  yaw += delta * .009;
  velocity = Math.max(-.004, Math.min(.004, delta * .004 / Math.max(8, event.timeStamp - drag.time)));
  drag.time = event.timeStamp;
  drag.x = event.clientX;
});
for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
  stage.addEventListener(type, (event) => {
    if (drag?.id !== event.pointerId) return;
    if (type !== 'pointerup' || event.timeStamp - drag.time > 100) velocity = 0;
    suppressClick = drag.moved;
    drag = null;
  });
}

pause.addEventListener('click', () => {
  paused = !paused;
  pause.textContent = paused ? 'Resume rotation' : 'Pause rotation';
  sync();
});

async function refresh() {
  if (!inView || document.hidden || dialog.open || drag || refreshPending ||
      Date.now() - lastRefresh < 60000 || region.contains(document.activeElement)) return;
  refreshPending = true;
  lastRefresh = Date.now();
  try {
    const response = await fetch('/api/v1/articles?section=news&limit=30', { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
    if (!response.ok) return;
    const payload = await response.json();
    if (!Array.isArray(payload.articles) || dialog.open || drag || region.contains(document.activeElement)) return;
    const seen = new Set();
    const next = payload.articles.filter((item) => {
      if (item?.section !== 'news' || typeof item.slug !== 'string' || typeof item.title !== 'string' || seen.has(item.slug)) return false;
      seen.add(item.slug);
      return true;
    }).slice(0, 30).map((item) => ({ slug: item.slug, title: item.title, cover: item.cover_url || '', topic: item.topic || 'News',
      summary: item.summary || '', alt: item.cover_alt || '', credit: item.cover_credit || null,
      locations: safeLocations(item.locations), published: item.published_at || '' }));
    if (JSON.stringify(stories) === JSON.stringify(next)) return;
    stories = next;
    headlines.replaceChildren(...stories.map((story) => {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = '/news';
      link.dataset.slug = story.slug;
      link.textContent = story.title;
      item.append(link);
      return item;
    }));
    region.querySelector('[data-news-empty]').hidden = Boolean(stories.length);
    if (!reduce.matches) buildOrbit();
    else { stage.replaceChildren(); tiles = []; sync(); }
  } catch { /* Keep the latest available headlines during a feed outage. */ }
  finally { refreshPending = false; }
}

new IntersectionObserver(([entry]) => {
  inView = entry.isIntersecting;
  if (inView && !reduce.matches && !tiles.length) buildOrbit();
  else sync();
  refresh();
}).observe(region);
new ResizeObserver(() => { if (!stage.hidden) paint(); }).observe(stage);
reduce.addEventListener('change', () => {
  if (inView && !reduce.matches && !tiles.length) buildOrbit();
  else sync();
});
document.addEventListener('visibilitychange', () => { sync(); refresh(); });
setInterval(refresh, 60000);
const catalog = [...(document.querySelector('[data-tunnel-covers]')?.content.children ?? [])].map((item) => ({
  slug: item.dataset.slug, cover: coverUrl(item.dataset.cover), section: item.dataset.section, title: item.textContent,
}));
const readNews = () => stories.map((story) => ({ ...story, cover: coverUrl(story.cover) }));
const readTunnelNews = () => readNews().filter(hasVerifiedTunnelPhoto);
function readFallbackIntro() {
  const latest = readTunnelNews();
  const guides = catalog.filter((story) => story.section !== 'news');
  const reports = [...latest, ...catalog.filter((story) => story.section === 'news' && !latest.some((item) => item.slug === story.slug))];
  return reports.flatMap((story, index) => index % 4 === 0 && guides.length ? [story, guides.shift()] : [story])
    .concat(guides);
}

async function articlesForTunnel(section, page) {
  const response = await fetch(`/api/v1/articles?section=${encodeURIComponent(section)}&view=tunnel&limit=100&page=${page}`, {
    cache: 'no-store', signal: AbortSignal.timeout(1800),
  });
  if (!response.ok) throw new Error('The current story archive is unavailable.');
  const payload = await response.json();
  if (!Array.isArray(payload.articles)) throw new Error('The current story archive is unavailable.');
  const articles = payload.articles.filter((article) => article?.section === section && hasVerifiedTunnelPhoto(article)).map((article) => ({
    slug: article.slug, title: article.title, cover: coverUrl(article.cover_url),
    section: article.section, published: article.published_at || '',
  })).filter((article) => article.slug && article.cover);
  return { articles, more: payload.has_more === true };
}

async function readIntro() {
  try {
    const sections = ['news', 'teaching', 'find-out'].map((name) => ({ name, page: 1, more: true, articles: [] }));
    // Match the flight's deck size. Fetch older pages only when the current
    // pages cannot supply enough distinct photos for the 3:1 news/blog mix.
    const deckSize = matchMedia('(max-width: 48rem), (prefers-reduced-data: reduce)').matches ? 120 : 160;
    const countDistinct = (items, excluded = new Set()) => {
      const covers = new Set(excluded);
      for (const item of items) covers.add(item.cover);
      return covers;
    };
    for (let round = 0; round < 5; round++) {
      const newsCovers = countDistinct(sections[0].articles);
      const allCovers = countDistinct([...sections[1].articles, ...sections[2].articles], newsCovers);
      const blogCount = allCovers.size - newsCovers.size;
      const needNews = newsCovers.size < Math.max(Math.ceil(deckSize * .75), deckSize - blogCount);
      const needBlogs = blogCount < Math.max(Math.ceil(deckSize * .25), deckSize - newsCovers.size);
      const pending = sections.filter((section, index) => section.more && (index === 0 ? needNews : needBlogs));
      if (!pending.length) break;
      await Promise.all(pending.map(async (section) => {
        try {
          const result = await articlesForTunnel(section.name, section.page++);
          section.articles.push(...result.articles);
          section.more = result.more;
        } catch (error) {
          if (section.page === 2) throw error;
          section.more = false;
        }
      }));
    }
    const [newsArchive, teaching, findOut] = sections.map((section) => section.articles);
    const newsBySlug = new Map(newsArchive.map((story) => [story.slug, story]));
    for (const story of readTunnelNews()) {
      if (!newsBySlug.has(story.slug) && story.cover) newsBySlug.set(story.slug, { ...story, section: 'news' });
    }
    const newsArchiveStories = [...newsBySlug.values()]
      .sort((a, b) => (Date.parse(b.published || '') || 0) - (Date.parse(a.published || '') || 0));
    const blogArchiveStories = [...teaching, ...findOut]
      .sort((a, b) => (Date.parse(b.published || '') || 0) - (Date.parse(a.published || '') || 0));
    const mixed = [];
    let newsIndex = 0;
    let blogIndex = 0;
    while (newsIndex < newsArchiveStories.length || blogIndex < blogArchiveStories.length) {
      for (let count = 0; count < 3 && newsIndex < newsArchiveStories.length; count++) {
        mixed.push(newsArchiveStories[newsIndex++]);
      }
      if (blogIndex < blogArchiveStories.length) mixed.push(blogArchiveStories[blogIndex++]);
    }
    return mixed.concat(readFallbackIntro());
  } catch {
    return readFallbackIntro();
  }
}

// The lead story can paint before the tunnel renderer and off-screen orbit load.
requestAnimationFrame(() => requestAnimationFrame(() => {
  import('./news-tunnel.js?v=compact-archive-20261215').then(({ mountNewsTunnel }) => {
    mountNewsTunnel(readTunnelNews, coverUrl, readIntro, readFallbackIntro, hasVerifiedTunnelPhoto);
  }).catch(() => { /* The news links remain available if animation cannot load. */ });
}));
