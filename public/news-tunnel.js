import { aperture, createTunnel3D } from './news-tunnel-3d.js?v=throat-20261219';

const TAU = Math.PI * 2;
const panelCount = 14;
const firstFlightPhotos = panelCount * 2;
const introDeckLimit = () => matchMedia('(max-width: 48rem), (prefers-reduced-data: reduce)').matches ? 120 : 160;
const introSoftTarget = (deckLimit) => Math.max(96, deckLimit - 16);
const depthWindow = 8;
const textureWindow = 68;
const archivePageSize = 30;
const introTime = 5700;
const introDataWait = 3800;
const revealTime = 1200;
const clamp = (value) => Math.max(0, Math.min(value, 1));
const ease = (value) => clamp(value) ** 2 * (3 - 2 * clamp(value));

function imageSource(src) {
  const url = new URL(src, location.href);
  if (url.origin !== location.origin) return src;
  const original = /^\/media\/(?:covers\/)?((?:commons-)?[a-f0-9]{64}-cover\.(?:jpg|jpeg|png|webp))$/.exec(url.pathname);
  if (original) return '/tunnel-cover/' + original[1];
  const legacy = /^\/media\/covers\/([a-z0-9-]{1,120}-cover\.jpg)$/.exec(url.pathname);
  return legacy ? '/tunnel-cover/legacy/' + legacy[1] : src;
}

export function mountNewsTunnel(readStories, coverUrl, readIntro = readStories, readFallbackIntro = readIntro, isVerifiedPhoto = () => false) {
  const dialog = document.querySelector('[data-news-tunnel]');
  const replay = document.querySelector('[data-tunnel-replay]');
  const archive = document.querySelector('[data-tunnel-archive]');
  let canvas = dialog?.querySelector('canvas');
  if (!canvas || !dialog?.showModal || !replay) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const clock = dialog.querySelector('[data-tunnel-clock]');
  // A sparse foreground layer shares the vanishing point with both renderers.
  const dust = document.createElement('canvas');
  dust.setAttribute('aria-hidden', 'true');
  dust.style.cssText = 'position:absolute;inset:0;pointer-events:none';
  const stars = dust.getContext('2d');
  if (stars) canvas.after(dust);
  function starlight(progress, zoom) {
    if (!stars) return;
    const x = dust.width / 2, y = dust.height / 2;
    const radius = Math.hypot(x, y);
    stars.clearRect(0, 0, x * 2, y * 2);
    stars.lineWidth = 1.2;
    stars.strokeStyle = '#d5edff';
    for (let i = 0; i < 136; i++) {
      const a = i * 2.399963;
      const depth = (i * .618034 + elapsed * .00024 + progress * .34 + zoom * .54) % 1;
      const r = radius * (.014 + depth ** 3);
      const tail = r * (.012 + progress * .038 + zoom * .18);
      const dx = Math.cos(a), dy = Math.sin(a);
      stars.globalAlpha = depth * .69 * (1 - zoom);
      stars.beginPath();
      stars.moveTo(x + dx * r, y + dy * r);
      stars.lineTo(x + dx * (r + tail), y + dy * (r + tail));
      stars.stroke();
    }
  }

  let unmountClock;
  let renderer = null;
  let ctx = null;
  let webglDisabled = false;
  let activeStories = [];
  const textures = new Map();
  const loadQueue = [];
  let activeLoads = 0;
  const maxImageLoads = 8;
  let frame = 0;
  let last = 0;
  let elapsed = 0;
  let distance = 0;
  let closing = 0;
  let preparedRing = -1;
  let archivePage = 0;
  let archiveMore = false;
  let finalLegStart = 0;
  let archiveRequest;
  let storyKeys = new Set();
  let coverKeys = new Set();
  let running = false;
  let flightVersion = 0;
  let returnFocus;
  let width = 1;
  let height = 1;
  let fullFlight = false;
  let introPhotos = [];

  // Keep the tunnel from competing with the page's lead image and controls.
  // A decoded image is retained only while its texture still belongs to this flight.
  function pumpImageLoads() {
    while (activeLoads < maxImageLoads && loadQueue.length) {
      const { src, texture, resolved, priority, done } = loadQueue.shift();
      if (textures.get(src) !== texture) { done(); continue; }
      activeLoads++;
      const { img } = texture;
      img.fetchPriority = priority;
      img.src = resolved;
      let timeout;
      const deadline = new Promise((resolve) => {
        timeout = setTimeout(() => { img.removeAttribute('src'); resolve(false); }, 8000);
      });
      Promise.race([img.decode().then(() => true, () => false), deadline]).then((ready) => {
        if (ready && textures.get(src) === texture && img.naturalWidth > 0) texture.readyAt = performance.now();
      }).finally(() => {
        clearTimeout(timeout);
        activeLoads--;
        done();
        pumpImageLoads();
      });
    }
  }

  function releaseTexture(src) {
    const texture = textures.get(src);
    if (!texture) return;
    textures.delete(src);
    texture.img.removeAttribute('src');
  }

  function clearTextures() {
    for (const src of textures.keys()) releaseTexture(src);
  }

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
      const response = await fetch(`/api/v1/articles?section=news&view=tunnel&limit=${archivePageSize}&page=${archivePage + 1}`, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
      });
      if (!response.ok) throw new Error('Archive unavailable');
      const data = await response.json();
      if (archiveRequest !== request) return;
      if (!Array.isArray(data.articles)) throw new Error('Archive unavailable');
      archivePage++;
      appendStories(data.articles.filter((item) => item.section === 'news' && isVerifiedPhoto(item)).map((item) => ({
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

  function prepare(stories, forWebGL = false, retain = false, highPriority = true) {
    const covers = new Set(stories.map((story) => story.cover).filter(Boolean));
    if (!retain) for (const key of textures.keys()) if (!covers.has(key)) releaseTexture(key);
    for (const [index, src] of [...covers].entries()) {
      if (textures.has(src)) continue;
      const img = new Image();
      const resolved = imageSource(src);
      if (forWebGL && new URL(resolved, location.href).origin !== location.origin) {
        img.crossOrigin = 'anonymous';
      }
      img.decoding = 'async';
      const texture = { img, readyAt: Infinity, decoded: null };
      textures.set(src, texture);
      texture.decoded = new Promise((done) => {
        loadQueue.push({ src, texture, resolved, priority: highPriority && index < 2 ? 'auto' : 'low', done });
      });
      pumpImageLoads();
    }
  }

  async function prepareFlight(stories, forWebGL) {
    clearTextures();
    // Yield between batches so image setup leaves scrolling and input responsive.
    for (let start = 0; start < stories.length; start += 8) {
      prepare(stories.slice(start, start + 8), forWebGL, true, start === 0);
      if (start + 8 < stories.length) await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  function warmFrame(softTarget, hardTarget = textures.size) {
    const leading = [...textures.values()];
    const hard = Math.min(hardTarget, leading.length);
    const soft = Math.min(softTarget, hard);
    if (!hard) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      let grace = 0;
      const finishWait = () => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        clearTimeout(grace);
        resolve();
      };
      const deadline = setTimeout(finishWait, 3800);
      let ready = 0;
      let completed = 0;
      for (const texture of leading) {
        texture.decoded.then(() => {
          if (settled) return;
          completed++;
          if (Number.isFinite(texture.readyAt)) {
            ready++;
            if (ready >= hard) {
              finishWait();
              return;
            }
            if (ready >= soft && !grace) {
              grace = setTimeout(finishWait, 600);
            }
          }
          if (completed >= leading.length) finishWait();
        });
      }
    });
  }

  function fit() {
    const dpr = Math.min(devicePixelRatio || 1, 1.35);
    width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    height = Math.max(1, Math.round(canvas.clientHeight * dpr));
    canvas.width = width;
    canvas.height = height;
    dust.width = canvas.clientWidth;
    dust.height = canvas.clientHeight;
    renderer?.resize(width, height);
  }

  function replaceCanvas() {
    const fresh = document.createElement('canvas');
    fresh.setAttribute('aria-hidden', 'true');
    canvas.replaceWith(fresh);
    canvas = fresh;
  }

  function swapTo2DCanvas() {
    if (renderer) {
      renderer.destroy();
      renderer = null;
    }
    if (!ctx) {
      replaceCanvas();
      ctx = canvas.getContext('2d', { alpha: false });
    }
    if (ctx) fit();
    return Boolean(ctx);
  }

  function handleContextLost() {
    webglDisabled = true;
    if (!swapTo2DCanvas() && running) {
      dialog.close('fallback-unavailable');
    }
  }

  function archivePhotos(front, ringTotal) {
    const end = Math.min(front + depthWindow, ringTotal) * panelCount;
    const ready = (stories) => stories.map(({ cover }) => textures.get(cover))
      .filter((texture) => texture?.img.naturalWidth && Number.isFinite(texture.readyAt));
    const photos = ready(activeStories.slice(front * panelCount, end));
    return photos.length || front === 0 ? photos : ready(activeStories.slice((front - 1) * panelCount, front * panelCount));
  }

  function render2D(front, ringTotal, progress, finish, zoom) {
    const edgeRadius = Math.hypot(width, height) * .51;
    const opening = aperture(fullFlight ? distance / Math.max(1, ringTotal - 1.4) : progress);
    const centerRadius = Math.min(width, height) * .061 * opening;
    const rotation = .13 * (1 - Math.exp(-elapsed / 2400));
    const photos = fullFlight ? archivePhotos(front, ringTotal) : introPhotos;
    // Project fixed depth planes from an advancing camera. Near bands pass
    // beyond the screen while the far bands still converge at the clock.
    const bandCount = Math.min(24, Math.max(1, Math.floor(photos.length / 10)));
    const flight = fullFlight ? 1 - Math.exp(-distance) : progress * progress * (3 - 2 * progress);
    const camera = flight * Math.min(16, bandCount * .72) + zoom * 1.6;
    const farDepth = edgeRadius / centerRadius;
    const radiusAt = (index) => {
      const depth = farDepth ** (index / bandCount);
      const wall = aperture(index / bandCount) / 1.24;
      return edgeRadius * wall / Math.max(.45, depth - camera);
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
        const endAngle = angle + panelAngle - .003;
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, outer, angle, endAngle);
        ctx.arc(0, 0, inner, endAngle, angle, true);
        ctx.closePath();
        ctx.clip();
        ctx.rotate((angle + endAngle) / 2 + Math.PI / 2);
        const w = outer * 2 * Math.sin(Math.min(Math.PI / 2, panelAngle / 2)) + 4;
        const top = -outer - 2;
        const h = (band.length === 1 ? outer : -inner * Math.cos(panelAngle / 2)) - top + 2;
        const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
        const iw = img.naturalWidth * scale;
        const ih = img.naturalHeight * scale;
        const imageTop = top + (h - ih) / 2;
        ctx.drawImage(img, -iw / 2, imageTop, iw, ih);
        ctx.fillStyle = 'rgba(5, 8, 15, .16)';
        ctx.fillRect(-iw / 2, imageTop, iw, ih);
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
  }

  function scene(now) {
    const delta = last ? now - last : 0;
    last = now;
    elapsed += delta;
    const ringTotal = Math.ceil(activeStories.length / panelCount);
    // The archive length is unknown until its last page arrives.
    // Reserve a continuous final approach even on a slow connection.
    if (fullFlight && archiveMore) finalLegStart = elapsed;
    const approach = clamp((elapsed - finalLegStart) / introTime);
    if (!closing) {
      const end = Math.max(0, ringTotal - (archiveMore ? 1.15 : 1.4));
      distance = fullFlight ? Math.min(end, distance + Math.min(delta, 75) / 1320)
        : 0;
      if (!archiveMore && !archiveRequest && approach >= 1 && (!fullFlight || distance >= end)) closing = elapsed;
    }
    const front = Math.floor(distance);
    if (fullFlight && archiveMore && (front + depthWindow + 1) * panelCount >= activeStories.length) loadArchivePage();
    if (fullFlight && front !== preparedRing) {
      const start = Math.max(0, front - 1) * panelCount;
      prepare(activeStories.slice(start, start + textureWindow));
      preparedRing = front;
    }
    const finish = closing ? clamp((elapsed - closing) / revealTime) : 0;
    const zoom = ease(finish);
    const progress = clamp(elapsed / introTime);
    if (renderer && !fullFlight) {
      renderer.render({ progress, zoom });
    } else if (ctx) {
      render2D(front, ringTotal, progress, finish, zoom);
    }
    starlight(approach, zoom);
    if (clock) {
      // Only apparent size changes. The optical axis never moves.
      const arrival = Math.min(1, Math.min(canvas.clientWidth, canvas.clientHeight) / 410);
      const scale = .012 + (arrival - .012) * approach ** 2.7;
      clock.style.scale = String(scale * (1 + 7 * zoom ** 2));
      clock.style.opacity = String(1 - ease((finish - .32) / .46));
    }
    dialog.style.opacity = String(1 - ease((finish - .68) / .32));
    if (finish < 1) frame = requestAnimationFrame(scene);
    else dialog.close('finished');
  }

  async function setupRenderer(fullArchive, decoded, isCurrent) {
    if (fullArchive || webglDisabled) {
      return swapTo2DCanvas();
    }
    if (ctx) {
      ctx = null;
      replaceCanvas();
      fit();
    }
    if (!renderer) {
      renderer = createTunnel3D(canvas, handleContextLost);
    }
    if (renderer) {
      renderer.resize(width, height);
      const currentRenderer = renderer;
      try {
        if (await currentRenderer.beginIntro(decoded, isCurrent)) return isCurrent() && renderer === currentRenderer;
      } catch { /* Fall back to the 2D renderer if a GPU upload fails. */ }
      if (!isCurrent()) return false;
    }
    webglDisabled = true;
    return swapTo2DCanvas();
  }

  async function play(auto, fullArchive = false) {
    if (reduced.matches || document.hidden || running) return;
    if (auto && navigator.connection?.saveData) return;
    if (auto && (scrollY > 40 || document.activeElement !== document.body || document.querySelector('dialog[open]'))) return;
    running = true;
    const clockModule = import('./tunnel-clock.js?v=steady-dial-20261219').catch(() => null);
    const version = ++flightVersion;
    storyKeys = new Set();
    coverKeys = new Set();
    activeStories = [];
    const deckLimit = fullArchive ? firstFlightPhotos : introDeckLimit();
    appendStories(fullArchive ? readStories() : readFallbackIntro());
    if (!fullArchive && readIntro !== readFallbackIntro) {
      const request = new AbortController();
      let timer;
      const freshStories = await Promise.race([
        Promise.resolve().then(() => readIntro(request.signal)).catch(() => null),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), introDataWait); }),
      ]);
      clearTimeout(timer);
      request.abort();
      if (Array.isArray(freshStories) && freshStories.length) {
        storyKeys.clear();
        coverKeys.clear();
        activeStories = [];
        appendStories(freshStories);
      }
    }
    if (!activeStories.length) { running = false; return; }
    await prepareFlight(activeStories.slice(0, deckLimit), !fullArchive && !webglDisabled);
    await warmFrame(fullArchive ? 24 : introSoftTarget(deckLimit), deckLimit);
    // Freeze the intro deck before playback so a late decode cannot move or repeat a tile.
    const decoded = [...textures.values()]
      .filter((texture) => texture.img.naturalWidth > 0 && Number.isFinite(texture.readyAt))
      .slice(0, deckLimit);
    if (!decoded.length || reduced.matches || document.hidden || (auto && (decoded.length < Math.min(10, textures.size)
        || scrollY > 40 || document.activeElement !== document.body || document.querySelector('dialog[open]')))) {
      running = false;
      clearTextures();
      return;
    }
    const clockRenderer = await clockModule;
    if (version !== flightVersion || !running) return;
    introPhotos = fullArchive ? [] : decoded;
    if (clock) {
      clock.style.scale = '.012';
      clock.style.opacity = '1';
    }
    returnFocus = auto ? null : fullArchive ? archive : replay;
    dialog.style.opacity = '1';
    // Mount before the first tunnel paint, including replays.
    if (clock && clockRenderer) {
      try { unmountClock = clockRenderer.mountClock(clock); }
      catch { clock.replaceChildren(); }
    }
    dialog.showModal();
    fit();
    last = elapsed = distance = closing = finalLegStart = 0;
    preparedRing = -1;
    archivePage = 0;
    archiveMore = fullArchive;
    fullFlight = fullArchive;
    const isCurrent = () => running && flightVersion === version && dialog.open;
    if (!await setupRenderer(fullFlight, decoded, isCurrent)) {
      if (isCurrent()) dialog.close('unavailable');
      return;
    }
    if (!isCurrent()) return;
    frame = requestAnimationFrame(scene);
  }

  // The entire flight is dismissible, even when WebGL swaps the canvas.
  dialog.addEventListener('click', () => dialog.close('dismissed'));
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      dialog.close('dismissed');
    }
  });
  dialog.addEventListener('close', () => {
    flightVersion++;
    cancelAnimationFrame(frame);
    archiveRequest?.abort();
    archiveRequest = null;
    running = false;
    unmountClock?.();
    unmountClock = undefined;
    renderer?.dispose();
    clearTextures();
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
  const startIntro = () => {
    // Let the lead story paint before starting the image-heavy flight.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if ('requestIdleCallback' in window) window.requestIdleCallback(() => play(true), { timeout: 800 });
      else window.setTimeout(() => play(true), 100);
    }));
  };
  if (document.readyState === 'complete') startIntro();
  else window.addEventListener('load', startIntro, { once: true });
}
