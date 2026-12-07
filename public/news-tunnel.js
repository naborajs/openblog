const TAU = Math.PI * 2;
const panelCount = 14;
const firstFlightPhotos = panelCount * 2;
const depthWindow = 8;
const textureWindow = 68;
const archivePageSize = 30;
const introTime = 5700;
const revealTime = 900;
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
  let introPhotos = [];

  function appendStories(stories) {
    for (const story of stories) {
      if (!story?.slug || !story.title || storyKeys.has(story.slug)) continue;
      storyKeys.add(story.slug);
      if (!story.cover || coverKeys.has(story.cover)) continue;
      coverKeys.add(story.cover);
      activeStories.push(story);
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

  function warmFrame(targetCount) {
    const leading = [...textures.values()];
    const target = Math.min(targetCount, leading.length);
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
      const end = Math.max(0, ringTotal - (archiveMore ? 1.15 : 1.4));
      distance = fullFlight ? Math.min(end, distance + Math.min(delta, 75) / 1320)
        : 0;
      if (!archiveMore && !archiveRequest && elapsed >= (fullFlight ? 2200 : introTime) && (!fullFlight || distance >= end)) closing = elapsed;
    }
    const front = Math.floor(distance);
    if (archiveMore && (front + depthWindow + 1) * panelCount >= activeStories.length) loadArchivePage();
    if (fullFlight && front !== preparedRing) {
      const start = Math.max(0, front - 1) * panelCount;
      prepare(activeStories.slice(start, start + textureWindow));
      preparedRing = front;
    }
    const finish = closing ? clamp((elapsed - closing) / revealTime) : 0;
    const zoom = ease(finish);
    const edgeRadius = Math.hypot(width, height) * .51;
    const centerRadius = Math.min(width, height) * .024;
    const rotation = .13 * (1 - Math.exp(-elapsed / 2400));
    const photos = fullFlight ? archivePhotos(front, ringTotal) : introPhotos;
    // Project fixed depth planes from an advancing camera. Near bands pass
    // beyond the screen while the far bands still converge at the clock.
    const bandCount = Math.min(7, Math.max(1, Math.floor(photos.length / 3)));
    const progress = clamp(elapsed / introTime);
    const flight = fullFlight ? 1 - Math.exp(-distance) : progress ** 1.22;
    const camera = flight * 4.5 + finish * (.87 + .73 * finish);
    const farDepth = edgeRadius / centerRadius;
    const radiusAt = (index) => {
      const depth = farDepth ** (index / bandCount);
      return edgeRadius / Math.max(.45, depth - camera);
    };
    ctx.fillStyle = '#0a0b10';
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width * .5, height * .5);
    for (let ring = 0; ring < bandCount && photos.length; ring++) {
      const inner = radiusAt(ring + 1);
      if (inner >= edgeRadius) continue;
      const outer = radiusAt(ring);
      const band = photos.slice(Math.floor(ring * photos.length / bandCount), Math.floor((ring + 1) * photos.length / bandCount));
      ctx.save();
      ctx.rotate(rotation + (front + ring) * .14);
      for (const [i, { img }] of band.entries()) {
        const panelAngle = TAU / band.length;
        const angle = i * panelAngle;
        const end = angle + panelAngle - .003;
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, outer, angle, end);
        ctx.arc(0, 0, inner, end, angle, true);
        ctx.closePath();
        ctx.clip();
        ctx.rotate((angle + end) / 2 + Math.PI / 2);
        const w = outer * 2 * Math.sin(Math.min(Math.PI / 2, panelAngle / 2)) + 4;
        const top = -outer - 2;
        const h = (band.length === 1 ? outer : -inner * Math.cos(panelAngle / 2)) - top + 2;
        const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
        const iw = img.naturalWidth * scale;
        const ih = img.naturalHeight * scale;
        ctx.drawImage(img, -iw / 2, top + (h - ih) / 2, iw, ih);
        ctx.restore();
      }
      const shade = ctx.createRadialGradient(0, 0, inner, 0, 0, outer);
      shade.addColorStop(0, '#090d1980');
      shade.addColorStop(.24, '#090d191a');
      shade.addColorStop(1, '#090d1900');
      ctx.fillStyle = shade;
      ctx.beginPath();
      ctx.arc(0, 0, outer, 0, TAU);
      ctx.arc(0, 0, inner, 0, TAU, true);
      ctx.fill();
      ctx.restore();
    }
    const radius = centerRadius + edgeRadius * zoom * 1.9;
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    glow.addColorStop(0, '#fffdf3');
    glow.addColorStop(.5, '#fff5d6');
    glow.addColorStop(1, '#fff5d600');
    ctx.globalAlpha = .65 + .35 * zoom;
    ctx.fillStyle = glow;
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
    ctx.restore();
    const approach = fullFlight ? zoom : ease((progress - .62 + finish * .38) / .76);
    clock.style.scale = String(.055 + approach * .65);
    clock.style.opacity = String(1 - ease((finish - .25) / .55));
    dialog.style.opacity = String(1 - ease((finish - .68) / .32));
    if (finish < 1) frame = requestAnimationFrame(scene);
    else dialog.close('finished');
  }

  function archivePhotos(front, ringTotal) {
    const end = Math.min(front + depthWindow, ringTotal) * panelCount;
    const ready = (stories) => stories.map(({ cover }) => textures.get(cover))
      .filter((texture) => texture?.img.naturalWidth && Number.isFinite(texture.readyAt));
    const photos = ready(activeStories.slice(front * panelCount, end));
    return photos.length || front === 0 ? photos : ready(activeStories.slice((front - 1) * panelCount, front * panelCount));
  }

  async function play(auto, fullArchive = false) {
    if (reduced.matches || document.hidden || running) return;
    if (auto && (scrollY > 40 || document.activeElement !== document.body || document.querySelector('dialog[open]'))) return;
    storyKeys = new Set();
    coverKeys = new Set();
    activeStories = [];
    appendStories(fullArchive ? readStories() : readIntro());
    if (!activeStories.length) return;
    prepare(activeStories.slice(0, fullArchive ? firstFlightPhotos : 42));
    running = true;
    const clockModule = import('./tunnel-clock.js').catch(() => null);
    let readyClock;
    await Promise.all([
      warmFrame(fullArchive ? 24 : 32),
      Promise.race([clockModule.then((module) => { readyClock = module; }),
        new Promise((resolve) => setTimeout(resolve, 1200))]),
    ]);
    // Freeze the intro deck before playback so a late decode cannot move a tile.
    const decoded = [...textures.values()].filter((texture) => Number.isFinite(texture.readyAt));
    if (!decoded.length || reduced.matches || document.hidden || (auto && (decoded.length < Math.min(10, textures.size)
        || scrollY > 40 || document.activeElement !== document.body || document.querySelector('dialog[open]')))) {
      running = false;
      textures.clear();
      return;
    }
    unmountClock = readyClock?.mountClock(clock);
    introPhotos = fullArchive ? [] : decoded;
    clock.style.scale = '.055';
    clock.style.opacity = '1';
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
    introPhotos = [];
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
