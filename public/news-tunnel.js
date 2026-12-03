const TAU = Math.PI * 2;
const duration = 4300;
const clamp = (value) => Math.max(0, Math.min(value, 1));
const ease = (value) => clamp(value) ** 2 * (3 - 2 * clamp(value));

export function mountNewsTunnel(readStories) {
  const dialog = document.querySelector('[data-news-tunnel]');
  const replay = document.querySelector('[data-tunnel-replay]');
  const canvas = dialog?.querySelector('canvas');
  const ctx = canvas?.getContext('2d', { alpha: false });
  if (!ctx || !dialog.showModal || !replay) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const clock = dialog.querySelector('[data-tunnel-clock]');
  let unmountClock;
  let activeStories = [];
  const textures = new Map();
  let frame = 0;
  let start = 0;
  let running = false;
  let returnFocus;
  let width;
  let height;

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
    if (!start) start = now;
    const t = clamp((now - start) / duration);
    const stories = activeStories;
    const zoom = ease((t - .58) / .42);
    const turn = ease(t / .28);
    const cx = width * (.5 + .13 * turn * (1 - zoom));
    const cy = height * .5;
    const span = Math.hypot(width, height) * .7;
    const rotation = turn * .65 + t * .26;
    ctx.fillStyle = '#080b13';
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalAlpha = 1 - zoom;
    const rings = 3;
    const panelCount = Math.max(4, Math.ceil(stories.length / rings));
    const shrink = Math.exp(-t * 1.05);
    for (let ring = 0; ring < rings; ring++) {
      const depth = (ring + 1) / rings;
      const outer = span * shrink * (depth ** 2.15 + .12);
      const inner = span * shrink * ((ring / rings) ** 2.15 + .12) + 1;
      for (let i = 0; i < panelCount; i++) {
        const angle = i * TAU / panelCount + rotation + ring * .14;
        const end = angle + TAU / panelCount - .012;
        // Coprime stride spreads distinct stories through the tunnel without reusing a tile.
        const story = stories[((ring * panelCount + i) * 17 + 9) % (rings * panelCount)];
        const img = textures.get(story?.cover);
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, 0, outer, angle, end);
        ctx.arc(0, 0, inner, end, angle, true);
        ctx.closePath();
        ctx.clip();
        ctx.rotate((angle + end) / 2 + Math.PI / 2);
        const w = outer * .58;
        const h = outer - inner;
        ctx.fillStyle = (ring + i) % 3 ? '#1e3254' : '#522032';
        ctx.fillRect(-w / 2, -outer, w, h);
        if (img?.naturalWidth) {
          const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
          const iw = img.naturalWidth * scale;
          const ih = img.naturalHeight * scale;
          ctx.drawImage(img, -iw / 2, -(outer + inner + ih) / 2, iw, ih);
        }
        if (ring >= 1 && story) {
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
    clock.style.translate = `${(cx / width - .5) * canvas.clientWidth}px 0`;
    clock.style.scale = String(.47 + zoom * .53);
    dialog.style.opacity = String(1 - ease((t - .83) / .17));
    if (t < 1) frame = requestAnimationFrame(scene);
    else dialog.close('finished');
  }

  async function play(auto) {
    if (reduced.matches || document.hidden || running) return;
    const seen = new Set();
    activeStories = readStories().map((story) => {
      if (!story.cover || seen.has(story.cover)) return { ...story, cover: '' };
      seen.add(story.cover);
      return story;
    });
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
    returnFocus = auto ? null : replay;
    dialog.style.opacity = '1';
    dialog.showModal();
    fit();
    start = 0;
    frame = requestAnimationFrame(scene);
  }

  dialog.querySelector('[data-tunnel-skip]').addEventListener('click', () => dialog.close('skipped'));
  dialog.addEventListener('close', () => {
    cancelAnimationFrame(frame);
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
    if (reduced.matches && running) dialog.close();
  });
  replay.hidden = reduced.matches;
  replay.addEventListener('click', () => play(false));
  if (reduced.matches || location.hash) return;
  prepare(readStories());
  window.setTimeout(() => play(true), 200);
}
