const TAU = Math.PI * 2;
const panelCount = 6;
const depthWindow = 8;
const archivePageSize = 30;
const clamp = (value) => Math.max(0, Math.min(value, 1));
const ease = (value) => clamp(value) ** 2 * (3 - 2 * clamp(value));

export function mountNewsTunnel(readStories, coverUrl) {
  const dialog = document.querySelector('[data-news-tunnel]');
  const replay = document.querySelector('[data-tunnel-replay]');
  const archive = document.querySelector('[data-tunnel-archive]');
  const canvas = dialog?.querySelector('canvas');
  const ctx = canvas?.getContext('2d', { alpha: false });
  if (!ctx || !dialog.showModal || !replay) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const clock = dialog.querySelector('[data-tunnel-clock]');
  const headline = dialog.querySelector('[data-tunnel-headline]');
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
    for (const src of covers) {
      if (textures.has(src)) continue;
      const img = new Image();
      img.decoding = 'async';
      img.src = src;
      textures.set(src, img);
    }
  }

  function fit() {
    const dpr = Math.min(devicePixelRatio || 1, 1.35);
    width = Math.round(canvas.clientWidth * dpr);
    height = Math.round(canvas.clientHeight * dpr);
    canvas.width = width;
    canvas.height = height;
  }

  function scene(now) {
    const delta = last ? Math.min(55, now - last) : 0;
    last = now;
    elapsed += delta;
    const ringTotal = Math.ceil(activeStories.length / panelCount);
    if (!closing) {
      const end = archiveMore ? Math.max(0, ringTotal - 1.15) : Math.max(0, ringTotal - .85);
      distance = Math.min(end, distance + delta / 1050);
      if (!archiveMore && !archiveRequest && elapsed >= 3500 && distance >= end) closing = elapsed;
    }
    const front = Math.floor(distance);
    if (archiveMore && (front + depthWindow + 1) * panelCount >= activeStories.length) loadArchivePage();
    if (front !== preparedRing) {
      prepare(activeStories.slice(front * panelCount, (front + depthWindow) * panelCount));
      if (headline) headline.textContent = activeStories[front * panelCount]?.title || '';
      preparedRing = front;
    }
    const finish = closing ? clamp((elapsed - closing) / 1900) : 0;
    const zoom = ease(finish);
    const span = Math.hypot(width, height) * .53;
    const rotation = (elapsed * .00043) % TAU;
    ctx.fillStyle = '#080b13';
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width * .5, height * .5);
    ctx.globalAlpha = 1 - zoom;
    for (let ring = front + depthWindow - 1; ring >= front; ring--) {
      const depth = .7 + (ring - distance) * .48;
      const focal = span * .7 * (1 + zoom * 1.8);
      const outer = focal / depth;
      const inner = focal / (depth + .48);
      if (inner > span * 1.05) continue;
      for (let i = 0; i < panelCount; i++) {
        const angle = i * TAU / panelCount + rotation + ring * .14;
        const end = angle + TAU / panelCount - .009;
        const story = activeStories[ring * panelCount + i];
        const img = textures.get(story?.cover);
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, outer, angle, end);
        ctx.arc(0, 0, inner, end, angle, true);
        ctx.closePath();
        ctx.clip();
        ctx.rotate((angle + end) / 2 + Math.PI / 2);
        const w = outer * 2 * Math.sin(Math.PI / panelCount) + 2;
        const h = outer - inner * Math.cos(Math.PI / panelCount);
        ctx.fillStyle = story ? ((ring + i) % 3 ? '#1e3254' : '#522032') : ((ring + i) % 2 ? '#101a2b' : '#142039');
        ctx.fillRect(-w / 2, -outer, w, h);
        if (img?.naturalWidth) {
          const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
          const iw = img.naturalWidth * scale;
          const ih = img.naturalHeight * scale;
          ctx.drawImage(img, -iw / 2, -(outer + inner + ih) / 2, iw, ih);
        }
        if (story && h > 38) {
          ctx.fillStyle = '#080b13e6';
          ctx.fillRect(-w / 2, -inner - h * .28, w, h * .28);
          ctx.fillStyle = '#fff';
          ctx.font = `700 ${Math.max(9, h * .14)}px system-ui`;
          const titleWidth = w * .86;
          let title = story.title;
          if (ctx.measureText(title).width > titleWidth) {
            const count = Math.floor(title.length * titleWidth / ctx.measureText(title).width) - 2;
            title = title.slice(0, Math.max(4, count)).trimEnd() + '…';
          }
          ctx.fillText(title, -w * .43, -inner - h * .09);
        }
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    ctx.restore();
    clock.style.scale = String(.4 + zoom * .6);
    dialog.style.opacity = String(1 - ease((finish - .64) / .36));
    if (finish < 1) frame = requestAnimationFrame(scene);
    else dialog.close('finished');
  }

  async function play(auto, fullArchive = false) {
    if (reduced.matches || document.hidden || running) return;
    storyKeys = new Set();
    coverKeys = new Set();
    activeStories = [];
    appendStories(readStories());
    if (!activeStories.length) return;
    prepare(activeStories);
    if (auto && (scrollY > 40 || document.activeElement !== document.body || document.querySelector('dialog[open]'))) return;
    running = true;
    let mountClock;
    try { ({ mountClock } = await import('./tunnel-clock.js')); }
    catch { running = false; return; }
    if (reduced.matches || document.hidden || (auto && (scrollY > 40 || document.activeElement !== document.body))) {
      running = false;
      return;
    }
    unmountClock = mountClock(clock);
    returnFocus = auto ? null : fullArchive ? archive : replay;
    dialog.style.opacity = '1';
    dialog.showModal();
    fit();
    last = elapsed = distance = closing = 0;
    preparedRing = -1;
    archivePage = 0;
    archiveMore = fullArchive;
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
  prepare(readStories());
  window.setTimeout(() => play(true), 200);
}
