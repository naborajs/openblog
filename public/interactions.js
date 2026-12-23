const root = document.documentElement;
function fragmentTarget(link) {
  try { return document.getElementById(decodeURIComponent(link.hash.slice(1))); }
  catch { return null; }
}
const publicationTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const publicationZoneFormat = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' });
function localizePublicationTimes(scope) {
  scope.querySelectorAll('time[data-local-time]').forEach((element) => {
    const date = new Date(element.dateTime);
    const label = element.querySelector('[data-local-time-label]');
    if (!label || !Number.isFinite(date.getTime())) return;
    const zone = publicationZoneFormat.formatToParts(date).find((part) => part.type === 'timeZoneName')?.value;
    label.textContent = publicationTimeFormat.format(date) + (zone ? ` ${zone}` : '');
  });
}
localizePublicationTimes(document);

function recoverCoverImage(image) {
  if (!(image instanceof HTMLImageElement) || !image.closest('.cover')) return;
  if (image.hasAttribute('srcset') && !image.dataset.coverFallback) {
    image.dataset.coverFallback = 'original';
    image.removeAttribute('srcset');
    image.removeAttribute('sizes');
    image.src = image.dataset.coverOriginal || image.getAttribute('src');
    return;
  }
  const placeholder = document.createElement('div');
  placeholder.className = 'cover-placeholder';
  const label = document.createElement('span');
  label.textContent = 'Photo unavailable';
  placeholder.append(label);
  image.replaceWith(placeholder);
}
document.addEventListener('error', (event) => recoverCoverImage(event.target), true);
document.querySelectorAll('.cover img').forEach((image) => {
  if (image.complete && image.naturalWidth === 0) recoverCoverImage(image);
});
const exploreSections = document.querySelector('[data-explore-sections]');
if (exploreSections) {
  const compact = matchMedia('(max-width: 68rem)');
  const links = [...exploreSections.querySelectorAll('nav a')];
  const sections = links.map(fragmentTarget);
  let updateScheduled = false;
  function updateSection() {
    updateScheduled = false;
    let current = 0;
    for (const [index, section] of sections.entries()) {
      if (section && section.getBoundingClientRect().top <= Math.min(220, innerHeight * .3)) current = index;
    }
    links.forEach((link, index) => {
      if (index === current) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }
  function scheduleSectionUpdate() {
    if (updateScheduled) return;
    updateScheduled = true;
    requestAnimationFrame(updateSection);
  }
  for (const [index, link] of links.entries()) {
    sections[index]?.setAttribute('tabindex', '-1');
    link.addEventListener('click', () => {
      if (compact.matches) exploreSections.open = false;
    });
  }
  const fitSections = () => { exploreSections.open = !compact.matches; scheduleSectionUpdate(); };
  fitSections();
  compact.addEventListener('change', fitSections);
  addEventListener('scroll', scheduleSectionUpdate, { passive: true });
  addEventListener('resize', scheduleSectionUpdate);
}
const liveNews = document.querySelector('[data-live-news]');
if (liveNews) {
  let checking = false;
  async function checkLatestNews() {
    if (document.hidden || checking) return;
    checking = true;
    try {
      const response = await fetch('/api/v1/articles?section=news&limit=1', { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
      if (!response.ok) return;
      const { articles } = await response.json();
      const latest = articles?.[0];
      if (!latest || typeof latest.slug !== 'string' || typeof latest.title !== 'string') return;
      liveNews.hidden = latest.slug === liveNews.dataset.liveNews;
      liveNews.querySelector('[data-live-headline]').textContent = latest.title;
      liveNews.querySelector('[data-live-story]').href = '/articles/' + encodeURIComponent(latest.slug);
    } catch { /* Readers can keep using the current page. */ }
    finally { checking = false; }
  }
  setInterval(checkLatestNews, 60000);
  document.addEventListener('visibilitychange', checkLatestNews);
}
const readership = document.querySelector('[data-readership]');
if (readership) {
  const like = readership.querySelector('[data-like-article]');
  const status = readership.querySelector('[data-readership-status]');
  const totals = { views: 0, likes: 0 };
  const update = async (action) => {
    const slug = encodeURIComponent(readership.dataset.readership);
    const response = await fetch(`/engagement/${slug}/${action}`, { method: 'POST', credentials: 'same-origin' });
    if (!response.ok) throw new Error('Engagement could not be saved');
    const counts = await response.json();
    for (const [key, selector] of [['views', '[data-view-count]'], ['likes', '[data-like-count]']]) {
      totals[key] = Math.max(totals[key], counts[key]);
      readership.querySelector(selector).textContent = totals[key].toLocaleString('en');
    }
  };
  function recordView() {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', recordView);
    update('view').catch(() => {});
  }
  if (document.visibilityState === 'visible') setTimeout(recordView, 1200);
  document.addEventListener('visibilitychange', recordView);
  like?.addEventListener('click', async () => {
    like.disabled = true;
    try {
      await update('like');
      like.textContent = 'Liked';
      status.textContent = 'Your like is saved.';
    } catch {
      like.disabled = false;
      status.textContent = 'Could not save your like. Try again.';
    }
  });
}
const lens = document.querySelector('[data-lens-backdrop]');
if (lens) import('/lens-backdrop.js').then(({ mountLens }) => mountLens(lens));

const editionFeed = document.querySelector('[data-edition-feed]');
const loadNext = document.querySelector('[data-load-next]');
if (editionFeed && loadNext) {
  const status = loadNext.parentElement.querySelector('.feed-status');
  let pending = false;
  loadNext.addEventListener('click', async (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (pending) return;
    pending = true;
    loadNext.setAttribute('aria-disabled', 'true');
    status.textContent = 'Loading stories…';
    const nextUrl = loadNext.href;
    try {
      const response = await fetch(nextUrl, { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('Could not load the next edition');
      const nextPage = new DOMParser().parseFromString(await response.text(), 'text/html');
      const stories = [...(nextPage.querySelector('[data-edition-feed]')?.querySelectorAll('article') ?? [])];
      const known = new Set([...document.querySelectorAll('main article > a[href]')].map((link) => link.getAttribute('href')));
      const additions = stories.filter((story) => !known.has(story.querySelector('a')?.getAttribute('href')));
      for (const story of additions) {
        story.classList.add('is-visible');
          localizePublicationTimes(story);
          editionFeed.append(story);
      }
      const following = nextPage.querySelector('[data-load-next]');
      if (following) loadNext.href = following.getAttribute('href');
      else loadNext.hidden = true;
      status.textContent = following ? `${additions.length} more stories loaded.` : 'You’ve reached the end of the archive.';
      additions[0]?.querySelector('a')?.focus({ preventScroll: true });
    } catch {
      window.location.assign(nextUrl);
    } finally {
      pending = false;
      loadNext.removeAttribute('aria-disabled');
    }
  });
}
const theme = document.querySelector('[data-theme-toggle]');
const darkPreference = window.matchMedia('(prefers-color-scheme: dark)');
const currentTheme = () => root.dataset.theme || (darkPreference.matches ? 'dark' : 'light');

function describeTheme() {
  theme?.setAttribute('aria-label', currentTheme() === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
}
theme?.addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  const update = () => {
    root.dataset.theme = next;
    try { localStorage.setItem('openblog-theme', next); } catch { /* Temporary theme still works. */ }
    describeTheme();
  };
  if (document.startViewTransition && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const applyIfSkipped = () => { if (currentTheme() !== next) update(); };
    try {
      root.dataset.themeSwap = '';
      const transition = document.startViewTransition(update);
      transition.finished.then(() => delete root.dataset.themeSwap, () => delete root.dataset.themeSwap);
      transition.ready.catch(applyIfSkipped);
      transition.updateCallbackDone.catch(applyIfSkipped);
      transition.finished.catch(applyIfSkipped);
    } catch {
      update();
    }
  } else update();
});
darkPreference.addEventListener('change', describeTheme);
describeTheme();

const reader = document.querySelector('[data-reader]');
if (reader) {
  let previous;
  let lastSlug;
  reader.hidden = false;
  let pending;
  const form = reader.querySelector('form');
  const log = reader.querySelector('.ask-log');
  const field = form.elements.question;
  const submit = form.querySelector('button');
  const add = (parent, tag, text = '') => {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  };
  reader.querySelector('[data-dismiss]').addEventListener('click', () => {
    pending?.abort();
    previous = lastSlug = undefined;
    field.value = '';
    log.replaceChildren();
    field.focus();
  });
  field.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const question = field.value.trim();
    if (!question || submit.disabled) return;
    const mode = form.elements.mode.value;
    const turn = add(log, 'section');
    add(turn, 'strong', question);
    const status = add(turn, 'p', mode === 'map' ? 'Comparing published stories…' : 'Searching OpenBlog…');
    log.scrollTop = log.scrollHeight;
    const controller = new AbortController();
    pending = controller;
    submit.disabled = true;
    field.value = '';
    try {
      const response = await fetch('/api/v1/reader', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, mode, previous, slug: reader.dataset.reader || lastSlug }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(40000)]),
      });
      if (!response.ok) {
        status.textContent = response.status === 429 ? 'Too many requests. Try again shortly.' : 'Reader unavailable. Try search.';
        return;
      }
      const { answer, references, digest } = await response.json();
      if (controller.signal.aborted) return;
      previous = question;
      lastSlug = references[0]?.slug;
      status.textContent = answer || (digest ? 'From the archive · Published summaries\n\n' + digest : references.length ? 'AI summary unavailable. Read the matching articles below.' : 'No matching coverage. Try a topic or name.');
      const entries = references.map((item, index) => ({ ...item, number: index + 1 }));
      if (mode === 'map') entries.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
      for (const item of entries) {
        const step = add(turn, 'details');
        step.open = mode === 'map';
        add(step, 'summary', '[' + item.number + '] ' + item.title);
        add(step, 'small', new Date(item.date).toLocaleDateString(undefined, { dateStyle: 'medium' }));
        if (item.cover) {
          const image = add(step, 'img');
          image.alt = '';
          image.loading = 'lazy';
          image.width = 128;
          image.src = item.cover;
        }
        if (answer || !digest || item.number > 3) add(step, 'p', item.summary);
        add(step, 'a', 'Read article ↗').href = '/articles/' + encodeURIComponent(item.slug);
      }
    } catch {
      if (!controller.signal.aborted) status.textContent = 'Could not reach the reader. Try again.';
    } finally {
      submit.disabled = false;
      pending = undefined;
      if (turn.isConnected) log.scrollTop = turn.offsetTop - log.offsetTop;
    }
  });
}

const liveClock = document.querySelector('[data-live-clock]');
if (liveClock) {
  const liveDate = document.querySelector('[data-live-date]');
  const hourHand = document.querySelector('[data-clock-hour]');
  const minuteHand = document.querySelector('[data-clock-minute]');
  const shadowHand = document.querySelector('[data-clock-shadow]');
  const clockRoot = liveClock.closest('.home-clock');
  const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
  const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  function updateClock() {
    const now = new Date();
    liveClock.textContent = timeFormat.format(now);
    liveClock.dateTime = now.toISOString();
    if (liveDate) liveDate.textContent = dateFormat.format(now);
    const minutes = now.getMinutes();
    const hours = now.getHours() % 12;
    hourHand?.setAttribute('transform', `rotate(${(hours + minutes / 60) * 30} 100 100)`);
    minuteHand?.setAttribute('transform', `rotate(${minutes * 6} 100 100)`);
    shadowHand?.setAttribute('transform', `rotate(${minutes * 6} 100 100)`);
  }
  updateClock();
  let clockTimer;
  let clockInView = !('IntersectionObserver' in window);
  function scheduleClock() {
    window.clearTimeout(clockTimer);
    if (clockInView && document.visibilityState === 'visible') {
      clockTimer = window.setTimeout(() => {
        updateClock();
        scheduleClock();
      }, 60_000 - Date.now() % 60_000 + 50);
    }
  }
  const clockObserver = 'IntersectionObserver' in window && clockRoot
    ? new IntersectionObserver(([entry]) => {
      clockInView = entry.isIntersecting;
      if (clockInView) updateClock();
      scheduleClock();
    }, { rootMargin: '80px' })
    : null;
  clockObserver?.observe(clockRoot);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') updateClock();
    scheduleClock();
  });
  window.addEventListener('pagehide', () => {
    window.clearTimeout(clockTimer);
    clockObserver?.disconnect();
  }, { once: true });
  scheduleClock();
}

const readHeadlines = document.querySelector('[data-read-headlines]');
const stopHeadlines = document.querySelector('[data-stop-headlines]');
const audioStatus = document.querySelector('[data-audio-status]');
if (readHeadlines && stopHeadlines && audioStatus) {
  let stoppedByReader = false;
  const setAudioState = (playing, message) => {
    readHeadlines.setAttribute('aria-pressed', String(playing));
    stopHeadlines.hidden = !playing;
    audioStatus.textContent = message;
  };
  readHeadlines.addEventListener('click', () => {
    if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
      setAudioState(false, 'Headline audio is not available in this browser.');
      return;
    }
    if (readHeadlines.getAttribute('aria-pressed') === 'true') {
      stoppedByReader = true;
      window.speechSynthesis.cancel();
      setAudioState(false, 'Headline audio stopped.');
      return;
    }
    const text = [
      ...document.querySelectorAll('.home-feature-copy h2, .home-feature-copy > p:not(.eyebrow), .home-latest-rail .news-brief h3, .home-latest-rail .news-brief p'),
    ].map((element) => element.textContent.trim()).filter(Boolean).join('. ');
    if (!text) {
      setAudioState(false, 'There are no headlines to read yet.');
      return;
    }
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = document.documentElement.lang || navigator.language || 'en';
    speech.rate = 1;
    speech.onstart = () => setAudioState(true, 'Reading headlines with your device’s voice.');
    speech.onend = () => setAudioState(false, 'Headlines finished.');
    speech.onerror = (event) => {
      if (!stoppedByReader && !['canceled', 'interrupted'].includes(event.error)) {
        setAudioState(false, 'Headline audio could not be played.');
      }
      stoppedByReader = false;
    };
    stoppedByReader = false;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(speech);
  });
  stopHeadlines.addEventListener('click', () => {
    stoppedByReader = true;
    window.speechSynthesis.cancel();
    setAudioState(false, 'Headline audio stopped.');
  });
  window.addEventListener('pagehide', () => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  });
}

const search = document.querySelector('.search-dialog');
const searchBox = document.querySelector('#global-search');
const suggestions = search?.querySelector('.quick-results');
let lookup, debounce;
function clearResults() {
  clearTimeout(debounce);
  lookup?.abort();
  suggestions?.replaceChildren();
}
search?.addEventListener('close', clearResults);
searchBox?.addEventListener('input', () => {
  clearResults();
  const q = searchBox.value.trim();
  if (q.length < 2 || !suggestions) return;
  debounce = setTimeout(async () => {
    lookup = new AbortController();
    const { signal } = lookup;
    try {
      const response = await fetch('/api/v1/articles?' + new URLSearchParams({ q, view: 'suggest', limit: 5 }), { signal });
      if (!response.ok) return;
      const { articles } = await response.json();
      if (signal.aborted) return;
      for (const item of articles) {
        const link = document.createElement('a');
        link.href = '/articles/' + encodeURIComponent(item.slug);
        link.textContent = item.title;
        suggestions.append(link);
      }
      if (!articles.length) suggestions.textContent = 'No matches yet. Try a shorter phrase or a topic.';
    } catch { /* The ordinary search form still works without suggestions. */ }
  }, 320);
});
function openSearch() {
  if (!search?.open) {
    search?.showModal();
    searchBox?.focus();
  }
}
document.querySelector('[data-search-open]')?.addEventListener('click', openSearch);
if (search && !('closedBy' in HTMLDialogElement.prototype)) {
  function isBackdrop(event) {
    if (event.target !== search) return false;
    const { left, right, top, bottom } = search.getBoundingClientRect();
    return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
  }
  let pressedBackdrop = false;
  search.addEventListener('pointerdown', (event) => { pressedBackdrop = isBackdrop(event); });
  search.addEventListener('click', (event) => {
    if (pressedBackdrop && isBackdrop(event)) search.close();
    pressedBackdrop = false;
  });
}
document.addEventListener('keydown', (event) => {
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey &&
      !event.target.closest('input, textarea, select, [contenteditable="true"]')) {
    event.preventDefault();
    openSearch();
  }
});

if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('is-visible');
      observer.unobserve(entry.target);
    }
  }, { threshold: .1 });
  root.classList.add('motion');
  document.querySelectorAll('.reveal').forEach((item) => observer.observe(item));
} else {
  document.querySelectorAll('.reveal').forEach((item) => item.classList.add('is-visible'));
}

const readingProgress = document.querySelector('[data-reading-progress]');
const article = document.querySelector('.article');
if (readingProgress && article) {
  const topbar = readingProgress.closest('.topbar');
  const outlineLinks = new Map();
  for (const link of document.querySelectorAll('[data-reading-outline] a')) {
    const heading = fragmentTarget(link);
    if (!heading) continue;
    if (!outlineLinks.has(heading)) outlineLinks.set(heading, []);
    outlineLinks.get(heading).push(link);
  }

  let activeHeading;
  let readingFrame;
  function updateReadingPosition() {
    readingFrame = undefined;
    const articleBounds = article.getBoundingClientRect();
    const headerBottom = topbar.getBoundingClientRect().bottom;
    const readingLine = headerBottom + Math.min(120, window.innerHeight * .12);
    const readingDistance = articleBounds.height - (window.innerHeight - headerBottom);
    const progress = readingDistance > 0 ? (headerBottom - articleBounds.top) / readingDistance : 0;
    let nextHeading;
    for (const heading of outlineLinks.keys()) {
      if (!heading.getClientRects().length) continue;
      if (heading.getBoundingClientRect().top > readingLine) break;
      nextHeading = heading;
    }

    readingProgress.style.setProperty('--reading-progress', Math.min(1, Math.max(0, progress)));
    if (nextHeading === activeHeading) return;
    for (const link of outlineLinks.get(activeHeading) ?? []) link.removeAttribute('aria-current');
    for (const link of outlineLinks.get(nextHeading) ?? []) link.setAttribute('aria-current', 'location');
    activeHeading = nextHeading;
  }
  function scheduleReadingUpdate() {
    readingFrame ??= requestAnimationFrame(updateReadingPosition);
  }
  window.addEventListener('scroll', scheduleReadingUpdate, { passive: true });
  window.addEventListener('resize', scheduleReadingUpdate);
  window.addEventListener('pageshow', scheduleReadingUpdate);
  const readingObserver = new ResizeObserver(scheduleReadingUpdate);
  readingObserver.observe(article);
  readingObserver.observe(topbar);
  scheduleReadingUpdate();
}

const preview = document.getElementById('reading-preview');
if (preview) {
  const layout = preview.closest('.article-layout');
  const title = preview.querySelector('strong');
  const excerpt = preview.querySelector('p');
  let trigger;
  let showTimer;
  let hideTimer;
  let pending;
  const previews = new Map();

  async function articlePreview(slug, signal) {
    const cached = previews.get(slug);
    if (cached && Date.now() - cached.time < 60_000) return cached.data;
    const response = await fetch('/api/v1/articles/' + slug + '?view=preview', {
      signal, credentials: 'omit', redirect: 'error',
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (data.slug !== slug || typeof data.title !== 'string' || typeof data.summary !== 'string') return null;
    previews.delete(slug);
    previews.set(slug, { data: { title: data.title, summary: data.summary }, time: Date.now() });
    if (previews.size > 64) previews.delete(previews.keys().next().value);
    return data;
  }

  function hidePreview() {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    pending?.abort();
    trigger?.removeAttribute('aria-describedby');
    trigger = undefined;
    preview.hidden = true;
  }

  function positionPreview(link) {
    const anchor = link.getBoundingClientRect();
    const { width, height } = preview.getBoundingClientRect();
    const edge = 12;
    const x = Math.max(edge, Math.min(anchor.left, innerWidth - width - edge));
    const below = anchor.bottom + 6;
    const y = below + height <= innerHeight - edge ? below : Math.max(edge, anchor.top - height - 6);
    preview.style.left = x + 'px';
    preview.style.top = y + 'px';
  }

  function openPreview(link) {
    clearTimeout(hideTimer);
    if (link === trigger) return;
    hidePreview();
    const sectionSummary = link.dataset.sectionPreview;
    const slug = /^\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:[?#].*)?$/.exec(link.getAttribute('href'))?.[1];
    if (!sectionSummary && (!slug || slug.length > 120)) return;
    trigger = link;
    showTimer = setTimeout(async () => {
      let heading = link.textContent.trim();
      let summary = sectionSummary;
      if (!summary) {
        pending = new AbortController();
        try {
          const data = await articlePreview(slug, pending.signal);
          if (!data) return;
          heading = data.title;
          summary = data.summary;
        } catch {
          return;
        }
      }
      if (trigger !== link || typeof heading !== 'string' || typeof summary !== 'string' || !summary.trim()) return;
      title.textContent = heading.slice(0, 150);
      excerpt.textContent = summary.slice(0, 320);
      preview.hidden = false;
      positionPreview(link);
      link.setAttribute('aria-describedby', preview.id);
    }, 220);
  }

  function scheduleHide(event) {
    if (preview.contains(event.relatedTarget) || trigger?.contains(event.relatedTarget)) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hidePreview, 180);
  }

  layout.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch') return;
    const link = event.target.closest('a');
    if (link) openPreview(link);
  });
  layout.addEventListener('pointerout', (event) => {
    if (trigger?.contains(event.target) || preview.contains(event.target)) scheduleHide(event);
  });
  preview.addEventListener('pointerenter', () => clearTimeout(hideTimer));
  layout.addEventListener('focusin', (event) => {
    if (event.target.matches('a:focus-visible')) openPreview(event.target);
  });
  layout.addEventListener('focusout', (event) => {
    if (event.target === trigger) scheduleHide(event);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hidePreview();
  });
  window.addEventListener('scroll', hidePreview, { passive: true, capture: true });
  window.addEventListener('resize', hidePreview);
}

for (const button of document.querySelectorAll('[data-copy-link], [data-copy-key]')) {
  button.addEventListener('click', async () => {
    const value = button.hasAttribute('data-copy-key')
      ? document.querySelector('#new-agent-key')?.textContent
      : document.querySelector('link[rel=canonical]')?.href || location.href;
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Select and copy';
      const key = document.querySelector('#new-agent-key');
      if (key) {
        const range = document.createRange();
        range.selectNodeContents(key);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      }
    }
  });
}

const confirmation = document.querySelector('[data-auth-confirm]');
if (confirmation && location.hash) {
  const tokens = new URLSearchParams(location.hash.slice(1));
  const access = tokens.get('access_token');
  const refresh = tokens.get('refresh_token');
  if (access && refresh) {
    confirmation.elements.access_token.value = access;
    confirmation.elements.refresh_token.value = refresh;
    history.replaceState(null, '', location.pathname);
  }
  if (tokens.get('error')) confirmation.querySelector('[data-auth-message]').textContent = 'This confirmation link is invalid or expired.';
}
