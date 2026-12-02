const region = document.querySelector('[data-news-globe]');
const stage = region.querySelector('[data-news-orbit]');
const headlines = region.querySelector('[data-news-headlines]');
const pause = region.querySelector('[data-news-pause]');
const dialog = region.querySelector('dialog');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const goldenAngle = Math.PI * (3 - Math.sqrt(5));
let stories = [...headlines.querySelectorAll('a')].map((link) => ({
  slug: link.dataset.slug, title: link.textContent, cover: link.dataset.cover, topic: link.dataset.topic,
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

function openStory(story, trigger) {
  if (dialog.open) return;
  opener = trigger;
  dialog.querySelector('h3').textContent = story.title;
  dialog.querySelector('[data-news-topic]').textContent = story.topic || 'News';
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
    let cover;
    try { cover = new URL(story.cover || 'invalid:', location.href); } catch { /* Use a text tile. */ }
    if (cover?.hostname === 'localhost' && location.hostname === '127.0.0.1' &&
        cover.protocol === location.protocol && cover.port === location.port) {
      cover = new URL(cover.pathname + cover.search, location.origin);
    }
    if (cover && (cover.origin === location.origin || cover.protocol === 'https:')) {
      const img = document.createElement('img');
      img.src = cover.href;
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
    const response = await fetch('/api/v1/articles?section=news&limit=10', { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
    if (!response.ok) return;
    const payload = await response.json();
    if (!Array.isArray(payload.articles) || dialog.open || drag || region.contains(document.activeElement)) return;
    const next = payload.articles.filter((item) => item.section === 'news' && typeof item.slug === 'string' && typeof item.title === 'string')
      .map((item) => ({ slug: item.slug, title: item.title, cover: item.cover_url || '', topic: item.topic || 'News' }));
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
    buildOrbit();
  } catch { /* Keep the latest available headlines during a feed outage. */ }
  finally { refreshPending = false; }
}

new IntersectionObserver(([entry]) => {
  inView = entry.isIntersecting;
  sync();
  refresh();
}).observe(region);
new ResizeObserver(() => { if (!stage.hidden) paint(); }).observe(stage);
reduce.addEventListener('change', sync);
document.addEventListener('visibilitychange', () => { sync(); refresh(); });
setInterval(refresh, 60000);
buildOrbit();
