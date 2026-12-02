const TAU = Math.PI * 2;
const duration = 3400;
const clamp = (value) => Math.max(0, Math.min(value, 1));
const ease = (value) => clamp(value) ** 2 * (3 - 2 * clamp(value));

export function mountNewsTunnel(readStories) {
  const dialog = document.querySelector('[data-news-tunnel]');
  const replay = document.querySelector('[data-tunnel-replay]');
  const canvas = dialog?.querySelector('canvas');
  const ctx = canvas?.getContext('2d', { alpha: false });
  if (!ctx || !dialog.showModal || !replay) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const seenKey = 'openblog-news-tunnel-v1';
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
    const stories = readStories();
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
    const panelCount = 12;
    for (let ring = 0; ring < 6; ring++) {
      const depth = (ring + 1) / 6;
      const shrink = Math.exp(-t * 1.25);
      const outer = span * shrink * (depth ** 2.15 + .12);
      const inner = span * shrink * ((ring / 6) ** 2.15 + .12) + 1;
      for (let i = 0; i < panelCount; i++) {
        const angle = i * TAU / panelCount + rotation + ring * .14;
        const end = angle + TAU / panelCount - .012;
        const story = stories[(ring * 11 + i) % stories.length];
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
        if (ring >= 3 && story) {
          ctx.fillStyle = '#080b13e6';
          ctx.fillRect(-w / 2, -inner - h * .28, w, h * .28);
          ctx.fillStyle = '#fff';
          ctx.font = `700 ${Math.max(9, h * .14)}px system-ui`;
          ctx.fillText(story.title, -w * .43, -inner - h * .09, w * .86);
        }
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    drawClock(ctx, Math.min(width, height) * (.069 + zoom * .43), new Date());
    ctx.restore();
    dialog.style.opacity = String(1 - ease((t - .83) / .17));
    if (t < 1) frame = requestAnimationFrame(scene);
    else dialog.close('finished');
  }

  function play(auto) {
    if (reduced.matches || document.hidden || running) return;
    const stories = readStories();
    if (!stories.length) return;
    prepare(stories);
    if (auto && (scrollY > 40 || document.activeElement !== document.body || document.querySelector('dialog[open]'))) return;
    running = true;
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
  try {
    if (sessionStorage.getItem(seenKey)) return;
    sessionStorage.setItem(seenKey, '1');
  } catch { return; }
  prepare(readStories());
  window.setTimeout(() => play(true), 480);
}

function drawClock(ctx, r, time) {
  const face = ctx.createRadialGradient(-r * .26, -r * .4, r * .08, 0, 0, r);
  face.addColorStop(0, '#344970');
  face.addColorStop(1, '#080b13');
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fillStyle = face;
  ctx.fill();
  ctx.lineWidth = Math.max(1, r * .02);
  ctx.strokeStyle = '#b7cefa';
  ctx.stroke();
  ctx.fillStyle = '#edf2ff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${r * .14}px Georgia`;
  for (let i = 1; i <= 12; i++) {
    const a = i * TAU / 12;
    ctx.fillText(i, Math.sin(a) * r * .75, -Math.cos(a) * r * .75);
  }
  const minutes = time.getMinutes();
  const hands = [[(time.getHours() + minutes / 60) / 12, .45, .045], [minutes / 60, .64, .024]];
  ctx.lineCap = 'round';
  for (const [fraction, length, weight] of hands) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.sin(fraction * TAU) * r * length, -Math.cos(fraction * TAU) * r * length);
    ctx.lineWidth = r * weight;
    ctx.stroke();
  }
}
