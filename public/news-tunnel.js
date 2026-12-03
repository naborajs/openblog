const TAU = Math.PI * 2;
const panelCount = 14;
const firstFlightPhotos = panelCount * 2;
const depthWindow = 8;
const textureWindow = 68;
const archivePageSize = 30;
const introTime = 3550;
const revealTime = 820;
const paper = ['#f8f6ee', '#e3e8ea', '#11263b', '#ddd1b6', '#fffdf6', '#1c4f66', '#eeeadc'];
const clamp = (value) => Math.max(0, Math.min(value, 1));
const ease = (value) => clamp(value) ** 2 * (3 - 2 * clamp(value));

function imageSource(src) {
  const url = new URL(src, location.href);
  if (url.origin !== location.origin) return src;
  const original = /^\/media\/((?:commons-)?[a-f0-9]{64}-cover\.(?:jpg|jpeg|png|webp))$/.exec(url.pathname);
  if (original) return '/tunnel-cover/' + original[1];
  const legacy = /^\/media\/covers\/([a-z0-9-]{1,120}-cover\.jpg)$/.exec(url.pathname);
  return legacy ? '/tunnel-cover/legacy/' + legacy[1] : src;
}

export function mountNewsTunnel(readStories, coverUrl, readIntro = readStories) {
  const dialog = document.querySelector('[data-news-tunnel]');
  const replay = document.querySelector('[data-tunnel-replay]');
  const archive = document.querySelector('[data-tunnel-archive]');
  const canvas = dialog?.querySelector('canvas');
  const ctx = canvas?.getContext('2d', { alpha: false });
  if (!ctx || !dialog.showModal || !replay) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const clock = dialog.querySelector('[data-tunnel-clock]');
  let unmountClock;
  let activeStories = [];
  const textures = new Map();
  let frame = 0;
  let last = 0;
  let elapsed = 0;
  let distance = 0;
  let closing = 0;
  let preparedRing = -1;
  let archivePage = 0;
  let archiveMore = false;
  let archiveRequest;
  let storyKeys = new Set();
  let coverKeys = new Set();
  let running = false;
  let returnFocus;
  let width;
  let height;
  let fullFlight = false;

  function appendStories(stories) {
    for (const story of stories) {
      if (!story?.slug || !story.title || storyKeys.has(story.slug)) continue;
      storyKeys.add(story.slug);
      const cover = story.cover && !coverKeys.has(story.cover) ? story.cover : '';
      if (cover) coverKeys.add(cover);
      activeStories.push({ ...story, cover });
    }
  }

  async function loadArchivePage() {
    if (!archiveMore || archiveRequest) return;
    const request = new AbortController();
    archiveRequest = request;
    try {
      const response = await fetch(`/api/v1/articles?section=news&limit=${archivePageSize}&page=${archivePage + 1}`, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
      });
      if (!response.ok) throw new Error('Archive unavailable');
      const data = await response.json();
      if (archiveRequest !== request) return;
      if (!Array.isArray(data.articles)) throw new Error('Archive unavailable');
      archivePage++;
      appendStories(data.articles.filter((item) => item.section === 'news').map((item) => ({
        slug: item.slug, title: item.title, cover: coverUrl(item.cover_url),
      })));
      archiveMore = data.has_more === true;
      preparedRing = -1;
    } catch {
      if (archiveRequest === request) archiveMore = false;
    } finally {
      if (archiveRequest === request) archiveRequest = null;
    }
  }

  function prepare(stories) {
    const covers = new Set(stories.map((story) => story.cover).filter(Boolean));
    for (const key of textures.keys()) if (!covers.has(key)) textures.delete(key);
    for (const [index, src] of [...covers].entries()) {
      if (textures.has(src)) continue;
      const img = new Image();
      img.decoding = 'async';
      img.fetchPriority = index < firstFlightPhotos ? 'high' : 'auto';
      img.src = imageSource(src);
      const texture = { img, readyAt: Infinity, decoded: null };
      texture.decoded = img.decode().then(() => { texture.readyAt = performance.now(); }, () => {});
      textures.set(src, texture);
    }
  }

  function warmFrame() {
    const leading = [...textures.values()];
    const target = Math.min(firstFlightPhotos - 4, leading.length);
    if (!target) return Promise.resolve();
    return new Promise((resolve) => {
      const deadline = setTimeout(resolve, 3200);
      let ready = 0;
      for (const texture of leading) {
        texture.decoded.then(() => {
          if (Number.isFinite(texture.readyAt) && ++ready === target) {
            clearTimeout(deadline);
            resolve();
          }
        });
      }
    });
  }

  function fit() {
    const dpr = Math.min(devicePixelRatio || 1, 1.35);
    width = Math.round(canvas.clientWidth * dpr);
    height = Math.round(canvas.clientHeight * dpr);
    canvas.width = width;
    canvas.height = height;
  }

  function scene(now) {
    const delta = last ? now - last : 0;
    last = now;
    elapsed += delta;
    const ringTotal = Math.ceil(activeStories.length / panelCount);
    if (!closing) {
      const end = archiveMore ? Math.max(0, ringTotal - 1.15) : Math.max(0, ringTotal - .85);
      distance = fullFlight ? Math.min(end, distance + Math.min(delta, 75) / 1320)
        : Math.max(0, ringTotal - 1.9) * ease(elapsed / introTime);
      if (!archiveMore && !archiveRequest && elapsed >= (fullFlight ? 2200 : introTime) && (!fullFlight || distance >= end)) closing = elapsed;
    }
    const front = Math.floor(distance);
    if (archiveMore && (front + depthWindow + 1) * panelCount >= activeStories.length) loadArchivePage();
    if (front !== preparedRing) {
      prepare(activeStories.slice(front * panelCount, front * panelCount + textureWindow));
      preparedRing = front;
    }
    const finish = closing ? clamp((elapsed - closing) / revealTime) : 0;
    const zoom = ease(finish);
    const span = Math.hypot(width, height) * .53;
    const rotation = (elapsed * .00044 + zoom * .25) % TAU;
    ctx.fillStyle = '#fff8e7';
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width * .5, height * .5);
    ctx.globalAlpha = 1 - zoom * .75;
    for (let ring = front + depthWindow - 1; ring >= front; ring--) {
      const depth = .7 + (ring - distance) * .34;
      const focal = span * .65 * (1 + zoom * 1.3);
      const outer = focal / depth;
      const inner = focal / (depth + .34);
      if (inner > span * 1.05) continue;
      for (let i = 0; i < panelCount; i++) {
        const angle = i * TAU / panelCount + rotation + ring * .14;
        const end = angle + TAU / panelCount - .009;
        const story = activeStories[ring * panelCount + i];
        const texture = textures.get(story?.cover);
        const img = texture?.img;
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, outer, angle, end);
        ctx.arc(0, 0, inner, end, angle, true);
        ctx.closePath();
        ctx.clip();
        ctx.rotate((angle + end) / 2 + Math.PI / 2);
        const w = outer * 2 * Math.sin(Math.PI / panelCount) + 4;
        const top = -outer - 2;
        const h = -inner * Math.cos(Math.PI / panelCount) - top + 2;
        ctx.fillStyle = paper[(ring * 3 + i * 5) % paper.length];
        ctx.fillRect(-w / 2, top, w, h);
        if (img?.naturalWidth && Number.isFinite(texture.readyAt)) {
          ctx.globalAlpha *= ease((now - texture.readyAt) / 140);
          const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
          const iw = img.naturalWidth * scale;
          const ih = img.naturalHeight * scale;
          ctx.drawImage(img, -iw / 2, top + (h - ih) / 2, iw, ih);
        } else if (story && h > 15) {
          ctx.fillStyle = i % 3 ? '#17678070' : '#e7a63188';
          ctx.fillRect(-w * .37, top + h * .19, w * .74, h * .34);
          ctx.fillStyle = '#687a864d';
          ctx.fillRect(-w * .37, top + h * .63, w * .66, Math.max(1, h * .055));
        }
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    const radius = Math.min(width, height) * (.17 + zoom * .38);
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    glow.addColorStop(0, '#fff5b8');
    glow.addColorStop(.38, '#ffdd70ba');
    glow.addColorStop(.74, '#ffe9aa48');
    glow.addColorStop(1, '#fff8e700');
    ctx.fillStyle = glow;
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
    ctx.restore();
    clock.style.scale = String(.25 + zoom * .75);
    dialog.style.opacity = String(1 - ease((finish - .3) / .7));
    if (finish < 1) frame = requestAnimationFrame(scene);
    else dialog.close('finished');
  }

  async function play(auto, fullArchive = false) {
    if (reduced.matches || document.hidden || running) return;
    if (auto && (scrollY > 40 || document.activeElement !== document.body || document.querySelector('dialog[open]'))) return;
    storyKeys = new Set();
    coverKeys = new Set();
    activeStories = [];
    appendStories(fullArchive ? readStories() : readIntro());
    if (!activeStories.length) return;
    // Paint the first two rings before queuing images deeper in the scene.
    prepare(activeStories.slice(0, firstFlightPhotos));
    running = true;
    const clockModule = import('./tunnel-clock.js').catch(() => null);
    let readyClock;
    await Promise.all([
      warmFrame(),
      Promise.race([clockModule.then((module) => { readyClock = module; }),
        new Promise((resolve) => setTimeout(resolve, 1200))]),
    ]);
    const readyCovers = [...textures.values()].filter((texture) => Number.isFinite(texture.readyAt)).length;
    if (reduced.matches || document.hidden || (auto && (readyCovers < Math.min(6, textures.size)
        || scrollY > 40 || document.activeElement !== document.body || document.querySelector('dialog[open]')))) {
      running = false;
      textures.clear();
      return;
    }
    unmountClock = readyClock?.mountClock(clock);
    returnFocus = auto ? null : fullArchive ? archive : replay;
    dialog.style.opacity = '1';
    dialog.showModal();
    if (!readyClock) {
      const playback = activeStories;
      clockModule.then((module) => {
        if (dialog.open && playback === activeStories) unmountClock = module?.mountClock(clock);
      });
    }
    fit();
    last = elapsed = distance = closing = 0;
    preparedRing = -1;
    archivePage = 0;
    archiveMore = fullArchive;
    fullFlight = fullArchive;
    frame = requestAnimationFrame(scene);
  }

  dialog.querySelector('[data-tunnel-skip]').addEventListener('click', () => dialog.close('skipped'));
  dialog.addEventListener('close', () => {
    cancelAnimationFrame(frame);
    archiveRequest?.abort();
    archiveRequest = null;
    running = false;
    unmountClock?.();
    unmountClock = undefined;
    textures.clear();
    dialog.style.opacity = '1';
    returnFocus?.focus({ preventScroll: true });
  });
  window.addEventListener('resize', () => { if (running) fit(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && running) dialog.close(); });
  reduced.addEventListener('change', () => {
    replay.hidden = reduced.matches;
    if (archive) archive.hidden = reduced.matches;
    if (reduced.matches && running) dialog.close();
  });
  replay.hidden = reduced.matches;
  if (archive) archive.hidden = reduced.matches;
  archive?.addEventListener('click', () => play(false, true));
  replay.addEventListener('click', () => play(false));
  if (reduced.matches || location.hash) return;
  window.setTimeout(() => play(true), 100);
}
