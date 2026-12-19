import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const url = process.env.PREVIEW_URL || 'http://127.0.0.1:3100';
const screenshots = process.env.SCREENSHOT_DIR;
if (screenshots) await mkdir(screenshots, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN });
const desktopStops = new Set(['home', 'api', 'blogs', 'teaching', 'find-out', 'news', 'search-dialog', 'search-results', 'article-top', 'article-section', 'article-nested', 'article-feedback', 'article-dark', 'about', 'policy', 'privacy']);
const compactStops = new Set(['home', 'api', 'blogs', 'teaching', 'find-out', 'news', 'search-results', 'article-top', 'article-nested', 'article-feedback', 'article-dark']);

async function loadImage(image) {
  await image.scrollIntoViewIfNeeded({ timeout: 10000 });
  await image.evaluate((element) => Promise.race([
    element.decode(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Image decoding timed out: ' + element.currentSrc)), 10000)),
  ]));
  assert(await image.evaluate((element) => element.naturalWidth > 0), 'image should load');
}

async function assertBannerCopy(page) {
  const descriptions = page.locator('.section-banner-description');
  for (const description of await descriptions.all()) {
    assert.equal(await description.evaluate((element) => getComputedStyle(element).color), 'rgb(255, 255, 255)',
      'banner descriptions stay white over dark photographs in both themes');
  }
}

try {
  for (const [name, width, height] of [['desktop', 1440, 1000], ['tablet', 820, 1180], ['mobile', 390, 844]]) {
      const context = await browser.newContext({
        viewport: { width, height }, colorScheme: name === 'tablet' ? 'dark' : 'light',
        timezoneId: { desktop: 'UTC', tablet: 'Asia/Kolkata', mobile: 'America/Los_Angeles' }[name],
        hasTouch: name === 'mobile', isMobile: name === 'mobile',
      });
    const page = await context.newPage();
    await page.addInitScript(() => {
      class MockSpeechSynthesisUtterance {
        constructor(text) { this.text = text; }
      }
      const synth = {
        lastUtterance: null,
        cancelCount: 0,
        speak(utterance) { this.lastUtterance = utterance; utterance.onstart?.(); },
        cancel() { this.cancelCount += 1; },
      };
      Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: MockSpeechSynthesisUtterance });
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synth });
    });
    await page.route((target) => new URL(target).pathname === '/', async (route) => {
      const response = await route.fetch();
      const html = await response.text();
      const deckEnd = html.indexOf('</template>', html.indexOf('<template data-tunnel-covers>'));
      if (deckEnd < 0) return route.fulfill({ response, body: html });
      const fixtureCovers = '<span data-slug="browser-fixture-news" data-cover="/media/editorial-servers.webp" data-section="news">Browser fixture news</span>'
        + '<span data-slug="browser-fixture-guide" data-cover="/media/editorial-laptop.webp" data-section="teaching">Browser fixture guide</span>';
      return route.fulfill({ response, body: html.slice(0, deckEnd) + fixtureCovers + html.slice(deckEnd) });
    });
    let measuredFlight = false;
    const navigate = async (target) => {
      const response = await page.goto(target, { waitUntil: 'domcontentloaded' });
      if (new URL(target).pathname === '/' && !new URL(target).hash) {
        const intro = page.getByRole('button', { name: 'Skip intro' });
        assert.equal((await intro.textContent()).trim(), 'Skip', 'the tunnel control uses a discreet visible label');
        const targetBox = await intro.boundingBox();
        assert(targetBox && targetBox.width >= 44 && targetBox.height >= 44, 'the tunnel Skip control keeps a touch-sized target');
        if (!measuredFlight) {
          const dial = page.locator('[data-tunnel-clock]');
          const initial = await dial.boundingBox();
          assert(initial.width > 0 && initial.width < 10);
          for (const phase of ['start', 'middle', 'reveal']) {
            if (phase === 'middle') await page.waitForTimeout(2500);
            if (phase === 'reveal') await page.waitForFunction(() =>
              Number(document.querySelector('[data-news-tunnel]').style.opacity) < .9);
            const box = await dial.boundingBox();
            assert.deepEqual(box, initial, 'the distant clock must stay fixed through ' + phase);
            assert(Math.abs(box.x + box.width / 2 - width / 2) < 1);
            assert(Math.abs(box.y + box.height / 2 - height / 2) < 1);
          }
          measuredFlight = true;
        }
        await intro.click({ timeout: 6000 });
      }
      return response;
    };
    const requestedPaths = new Set();
    page.on('request', (request) => {
      const pathname = new URL(request.url()).pathname;
      if (pathname === '/media/openblog-earth-hero.webp') requestedPaths.add(pathname);
    });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const capture = async (stop, fullPage = false) => {
      if (!screenshots) return;
      if (name === 'mobile' && !compactStops.has(stop)) return;
      if (name === 'tablet' && !compactStops.has(stop)) return;
      if (name === 'desktop' && !desktopStops.has(stop)) return;
        if (stop === 'home') {
          for (const image of await page.locator('.home-hero-art img, .home-feature-card .cover img').all()) await loadImage(image);
        }
        if (stop === 'teaching' || stop === 'find-out') {
          for (const image of await page.locator('.editorial-banner-cover img').all()) await loadImage(image);
        }
        if (fullPage) await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        const activeTheme = await page.evaluate(() => document.documentElement.dataset.theme ||
          (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
        const captureFullPage = fullPage && !(name === 'mobile' && stop === 'api');
        await page.screenshot({ path: join(screenshots, `${name}-${stop}-${activeTheme}.png`), fullPage: captureFullPage, animations: 'disabled' });
    };

    assert.equal((await navigate(url)).status(), 200);
    await page.locator('h1').waitFor();
    assert.equal(await page.locator('h1').textContent(), 'Latest news');
    assert.equal(requestedPaths.has('/media/openblog-earth-hero.webp'), false, 'offscreen About artwork should not load in the initial viewport');
    assert(await page.locator('#newsroom').evaluate((section) =>
      Boolean(section.compareDocumentPosition(document.querySelector('.home-hero')) & Node.DOCUMENT_POSITION_FOLLOWING)));
    const header = page.getByRole('banner');
    assert.deepEqual(await header.locator('.top-links a').allTextContents(), ['Explore', 'News', 'Blog', 'Connective AI agent']);
    assert.equal(await page.locator('.sidebar, #explore-menu').count(), 0);
    assert.equal(await header.locator('.top-links a[aria-current="page"]').textContent(), 'Explore');
    const sectionPaths = page.getByRole('navigation', { name: 'Explore article sections and agent access' });
    assert.equal(await sectionPaths.getByRole('link').count(), 4);
    assert.deepEqual(await sectionPaths.locator('a').evaluateAll((links) => links.map((link) => link.getAttribute('href'))),
      ['/news', '/teaching', '/find-out', '/api']);
    const pathImages = sectionPaths.locator('.path-card-art img');
    assert.equal(await pathImages.count(), 4, 'each Explore path should have category artwork');
    assert.deepEqual(
      await pathImages.evaluateAll((images) => images.map((image) => image.getAttribute('src'))),
      [
        '/images/sections/path-news-v2-640.webp',
        '/images/sections/path-teaching-v2-640.webp',
        '/images/sections/path-find-out-v2-640.webp',
        '/images/sections/path-agents-v2-640.webp',
      ],
    );
    for (const image of await pathImages.all()) {
      await image.scrollIntoViewIfNeeded();
      await image.evaluate((element) => element.decode());
      assert(await image.evaluate((element) => element.naturalWidth > 0), 'Explore category artwork should load');
      assert.match(await image.getAttribute('alt'), /^Illustrative /);
      assert.match(await image.getAttribute('srcset'), /640w, .*1200w/);
    }
    const agent = header.getByRole('link', { name: 'Connective AI agent', exact: true });
    assert(await agent.isVisible());
    assert(await agent.evaluate((link) => {
      const bar = link.closest('.topbar-inner').getBoundingClientRect();
      return link.getBoundingClientRect().right > bar.left + bar.width * .6;
    }));
    const earthArt = page.locator('.home-hero-art img');
    assert.equal(await earthArt.getAttribute('alt'), '');
    assert.equal(await earthArt.getAttribute('loading'), 'lazy');
    assert.equal(await earthArt.getAttribute('fetchpriority'), null);
    assert.equal(await page.locator('.home-news-layout .home-feature-cover img').getAttribute('fetchpriority'), 'high');
    await earthArt.scrollIntoViewIfNeeded();
    await earthArt.evaluate((img) => img.decode());
    assert(requestedPaths.has('/media/openblog-earth-hero.webp'), 'About artwork should load when scrolled near');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    assert(await earthArt.evaluate((img) => img.naturalWidth === 1600));
    assert.equal(await page.locator('.home-news-layout > .home-feature-card').count(), 1);
    assert.equal(await page.getByRole('group', { name: 'Current local time' }).count(), 1);
    assert.match(await page.locator('[data-live-clock]').getAttribute('datetime'), /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(await page.locator('.home-map-pin').count(), 0);
    assert.equal(await page.locator('.home-map-art').count(), 1);
    assert.match(await page.locator('.home-map-copy').innerText(), /No verified places in this feed yet/);
    assert.equal(await page.locator('.home-newsroom').count(), 1);
    assert.equal(await page.locator('.home-connected').count(), 1);
    const listenButton = page.getByRole('button', { name: 'Listen to headlines' });
    assert(await listenButton.isVisible());
    assert.match(await page.locator('#home-audio-note').textContent(), /device’s speech voice/);
    const latestNewsSlugs = await page.locator('.home-latest-rail .news-brief-link').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    const connectedSlugs = await page.locator('.home-connected .connection-card > a').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    assert.equal(connectedSlugs.some((slug) => latestNewsSlugs.includes(slug)), false);
    assert.equal(connectedSlugs.length, 0, 'the demo news lead has no additional related news');
    assert.match(await page.locator('.home-connected').innerText(), /No related news reports yet/);
    assert.equal(await page.locator('.home-media video track').getAttribute('kind'), 'captions');
    assert(await page.locator('.home-news-button').getAttribute('href') === '/news');
    assert(await page.locator('.home-blog-button').getAttribute('href') === '/blogs');
    assert(await page.locator('.home-agent-link').getAttribute('href') === '/api');
    assert.match(await page.locator('.home-freshness').textContent(), /Latest story|latest news will appear|latest story will appear/i);
    for (const image of await page.locator('.home-feature-card .cover img').all()) {
      await loadImage(image);
      assert(await image.evaluate((element) => element.naturalWidth > 0));
      assert((await image.getAttribute('alt'))?.length > 0);
    }
    assert.equal(await page.locator('.explore-shelf .editorial-banner').count(), 2);
    for (const banner of await page.locator('.explore-shelf .editorial-banner').all()) {
      const separated = await banner.evaluate((element) => {
        const cover = element.querySelector('.editorial-banner-cover').getBoundingClientRect();
        const copy = element.querySelector('.editorial-banner-copy').getBoundingClientRect();
        return cover.right <= copy.left + 1 || cover.bottom <= copy.top + 1;
      });
      assert(separated, `${name}: editorial cover must not overlap its text`);
    }
    for (const image of await page.locator('.explore-shelf .editorial-banner-cover img').all()) {
      await loadImage(image);
      assert(await image.evaluate((element) => element.naturalWidth > 0));
      assert((await image.getAttribute('alt'))?.length > 0);
    }
    assert.match(await page.locator('.home-art-note').innerText(), /not a live satellite image/);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(await listenButton.getAttribute('aria-pressed'), 'false');
    await capture('home', true);
    await listenButton.click();
    assert.equal(await listenButton.getAttribute('aria-pressed'), 'true');
    assert.match(await page.locator('[data-audio-status]').textContent(), /Reading headlines/);
    const spokenHeadlines = await page.evaluate(() => window.speechSynthesis.lastUtterance.text);
    assert(spokenHeadlines.includes(await page.locator('.home-feature-copy h2').innerText()), 'audio should include the lead headline');
    await page.getByRole('button', { name: 'Listen to headlines' }).click();
    assert.equal(await listenButton.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('[data-audio-status]').textContent(), 'Headline audio stopped.');
    await page.evaluate(() => {
      delete window.speechSynthesis;
      delete window.SpeechSynthesisUtterance;
    });
    await listenButton.click();
    assert.equal(await page.locator('[data-audio-status]').textContent(), 'Headline audio is not available in this browser.');
    const expectedHeader = name === 'tablet' ? 'rgb(8, 9, 11)' : 'rgb(255, 255, 255)';
    assert.equal(await page.locator('.topbar').evaluate((element) => getComputedStyle(element).backgroundColor), expectedHeader);
    await agent.click();
    await page.waitForURL('**/api');
    assert.equal(await agent.getAttribute('aria-current'), 'page');
    assert.equal(await page.locator('.agent-guide-section').count(), 5);
    await page.getByRole('heading', { name: 'Discover connected reading' }).waitFor();
    await page.getByRole('heading', { name: 'Check, illustrate, and improve published work' }).waitFor();
    const chapterImages = page.locator('.agent-chapter-visual img');
    assert.equal(await chapterImages.count(), 5, 'each agent guide chapter should have its own illustration');
    for (const image of await chapterImages.all()) {
      await image.scrollIntoViewIfNeeded();
      await image.evaluate((element) => element.decode());
      assert(await image.evaluate((element) => element.naturalWidth > 0), 'chapter artwork should load');
      assert((await image.getAttribute('alt'))?.length > 0, 'chapter artwork should have useful alternative text');
      assert.match(await image.getAttribute('srcset'), /640w, .*1200w/, 'chapter artwork should offer responsive sizes');
    }
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    assert.equal(await page.locator('.agent-guide-nav a[href="#agent-maintain"]').count(), 1);
    assert.match(await page.locator('#agent-maintain').innerText(), /POST \/api\/v1\/media/);
    assert.match(await page.locator('#agent-maintain').innerText(), /GET \/api\/v1\/stats\/tokens/);
    await capture('api', true);
    await header.getByRole('link', { name: 'Blog', exact: true }).click();
    await page.waitForURL('**/blogs');
    await page.locator('.blog-archive').waitFor();
    assert.equal(await page.locator('h1').textContent(), 'Blogs');
    assert.equal(await page.locator('.editorial-banner').count(), 1, 'the blog archive should show a credited feature banner');
    assert.equal(await page.locator('.editorial-banner .image-credit').count(), 1, 'the feature photo must show its attribution');
    for (const image of (await page.locator('.blog-archive img').all()).slice(0, 3)) {
      await image.scrollIntoViewIfNeeded();
      await image.evaluate((element) => element.decode());
      assert(await image.evaluate((element) => element.naturalWidth > 0));
    }
    const sectionDisclosure = page.locator('.browse-dropdown');
    const sectionSummary = sectionDisclosure.locator('summary');
    await sectionSummary.focus();
    await page.keyboard.press('Enter');
    assert.equal(await sectionDisclosure.evaluate((details) => details.open), true, 'dropdown should open from the keyboard');
    assert.deepEqual(await sectionDisclosure.locator('nav a').evaluateAll((links) => links.map((link) => link.getAttribute('href'))),
      ['/teaching', '/find-out', '/news']);
    await page.keyboard.press('Enter');
    assert.equal(await sectionDisclosure.evaluate((details) => details.open), false, 'dropdown should close from the keyboard');
    if (name === 'desktop') {
      await sectionSummary.click();
      assert.equal(await sectionDisclosure.evaluate((details) => details.open), true, 'dropdown should open by mouse');
      await sectionSummary.click();
      assert.equal(await sectionDisclosure.evaluate((details) => details.open), false, 'dropdown should close by mouse');
    }
    if (name === 'mobile') {
      await sectionSummary.tap();
      assert.equal(await sectionDisclosure.evaluate((details) => details.open), true, 'dropdown should open by touch');
      await sectionSummary.tap();
      assert.equal(await sectionDisclosure.evaluate((details) => details.open), false, 'dropdown should close by touch');
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await assertBannerCopy(page);
    await capture('blogs');
    assert.equal((await navigate(url + '/teaching')).status(), 200);
    assert.equal(await page.locator('h1').textContent(), 'Teaching');
    assert.equal(await page.locator('.editorial-banner').count(), 1);
    await assertBannerCopy(page);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await capture('teaching');
    assert.equal((await navigate(url + '/find-out')).status(), 200);
    assert.equal(await page.locator('h1').textContent(), 'Find out');
    assert.equal(await page.locator('.editorial-banner').count(), 1);
    await assertBannerCopy(page);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await capture('find-out');
    await page.locator('.top-links').getByRole('link', { name: 'News', exact: true }).click();
    await page.waitForURL('**/news');
    await assertBannerCopy(page);
    await page.locator('.news-feature').waitFor();
    assert.equal(await page.locator('.news-headlines .news-brief').count(), 2);
    assert.equal(await page.locator('.news-topic-nav a').first().getAttribute('href'), '#latest-stories');
    assert.equal((await page.locator('.news-topic-nav a').allTextContents()).includes('News Analysis'), false);
    const featureBox = await page.locator('.news-feature').boundingBox();
    const headlinesBox = await page.locator('.news-headlines').boundingBox();
    if (width <= 1088) assert(headlinesBox.y > featureBox.y, `${name}: latest headlines should follow the feature`);
    else assert(Math.abs(headlinesBox.y - featureBox.y) < 16, `${name}: desktop headlines should align beside the feature`);
    const brief = page.locator('.news-brief').first();
    const briefMedia = await brief.locator('.news-brief-cover').boundingBox();
    const briefCopy = await brief.locator('.news-brief-copy').boundingBox();
    assert(briefMedia.x + briefMedia.width <= briefCopy.x + 1 || briefMedia.y + briefMedia.height <= briefCopy.y + 1,
      `${name}: brief media must appear before its copy in reading order`);
    for (const image of await page.locator('.news-front .cover img, .news-card .cover img').all()) {
      await image.scrollIntoViewIfNeeded();
      await image.evaluate((element) => element.decode());
      assert(await image.evaluate((element) => element.naturalWidth > 0));
    }
    assert.equal(
      await page.locator('.news-front .image-credit, .news-card .image-credit').count(),
      await page.locator('.news-front .cover img:is([src*="/media/covers/commons-"], [src*="/media/editorial-"], [data-cover-original*="/media/covers/commons-"], [data-cover-original*="/media/editorial-"]), .news-card .cover img:is([src*="/media/covers/commons-"], [src*="/media/editorial-"], [data-cover-original*="/media/covers/commons-"], [data-cover-original*="/media/editorial-"])').count(),
      `${name}: every Commons newsroom photo must show its attribution`,
    );
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const publicationTime = await page.locator('time[data-local-time]').first().evaluate((element) => {
      const date = new Date(element.dateTime);
      const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
      const zone = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(date)
        .find((part) => part.type === 'timeZoneName')?.value;
      return { actual: element.querySelector('[data-local-time-label]')?.textContent,
        expected: format.format(date) + (zone ? ` ${zone}` : '') };
    });
    assert.equal(publicationTime.actual, publicationTime.expected, `${name}: publication time uses the reader's time zone`);
    await capture('news');
    const currentNewsArticle = await page.locator('.news-feature-link').getAttribute('href');

    await page.keyboard.press('/');
    await page.getByRole('dialog').waitFor();
    await capture('search-dialog');
    await page.locator('#global-search').fill('website');
    await page.getByRole('dialog').getByRole('button', { name: 'Search', exact: true }).click();
    await page.waitForURL('**/search?q=website');
    await capture('search-results');
    const fixtureArticle = page.getByRole('link', { name: /What happens when you open a website/ });
    if (await fixtureArticle.count()) {
      await fixtureArticle.click();
      await page.waitForURL('**/articles/what-happens-when-you-open-a-website');
      await page.locator('video').waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(await page.locator('track').getAttribute('kind'), 'captions');
      assert.equal(await page.locator('.section-disclosure, .section-actions').count(), 0);
      assert(await page.locator('.reading-section').count() > 1);
      await capture('article-top');
      const section = '1. Look up the domain';
      let sectionLink;
      if (name === 'desktop') {
        sectionLink = page.locator('.article-aside').getByRole('link', { name: section });
      } else {
        await page.getByText('On this page', { exact: true }).filter({ visible: true }).click();
        sectionLink = page.locator('.mobile-toc').getByRole('link', { name: section });
      }
      await sectionLink.click();
      await page.waitForURL(/#heading-1-look-up-the-domain$/);
      await page.waitForFunction(() => document.querySelectorAll('[data-reading-outline] a[aria-current="location"][href="#heading-1-look-up-the-domain"]').length === 2);
      await page.waitForFunction(() => Number(document.querySelector('[data-reading-progress]').style.getPropertyValue('--reading-progress')) > 0);
      await capture('article-section');
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.waitForFunction(() => !document.querySelector('[data-reading-outline] a[aria-current]'));
      const nestedName = 'When a cached address is enough';
      const outline = page.locator(name === 'desktop' ? '.article-aside' : '.mobile-toc');
      const nestedLink = outline.getByRole('link', { name: nestedName });
      if (name === 'desktop') {
        await nestedLink.hover();
        await page.getByRole('tooltip').getByText(/reuse a DNS answer/).waitFor();
        await page.keyboard.press('Escape');
        await page.getByRole('tooltip').waitFor({ state: 'hidden' });
        const relatedLink = page.locator('.knowledge-map').getByRole('link').first();
        for (const image of await page.locator('.knowledge-map .connection-cover img').all()) {
          await image.scrollIntoViewIfNeeded();
          await image.evaluate((element) => element.decode());
          assert(await image.evaluate((element) => element.naturalWidth > 0));
          assert((await image.getAttribute('alt'))?.length > 0);
        }
        await relatedLink.scrollIntoViewIfNeeded();
        await relatedLink.hover();
        await page.getByRole('tooltip').getByText(/start of a trail/).waitFor();
      }
      await nestedLink.click();
      await page.waitForURL(/#heading-when-a-cached-address-is-enough$/);
      await page.locator('.prose').getByText(/The browser can reuse a DNS answer/).waitFor();
      assert.equal(await page.locator('.section-disclosure').count(), 0);
      await capture('article-nested');
      await page.locator('#reader-feedback').scrollIntoViewIfNeeded();
      await page.locator('#feedback-title').waitFor();
      assert.match(await page.locator('#reader-feedback').textContent(), /available when OpenBlog is connected to its database/);
      await capture('article-feedback');
    } else {
      const articleResponse = await navigate(new URL(currentNewsArticle, url).href);
      assert.equal(articleResponse.status(), 200);
      await page.locator('.prose').waitFor();
      assert((await page.locator('h1').innerText()).trim().length > 0);
      assert((await page.locator('.prose').innerText()).trim().length > 100);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await capture('article-top');
    }

    const nextTheme = name === 'tablet' ? 'light' : 'dark';
    await page.getByRole('button', { name: 'Switch to ' + nextTheme + ' theme' }).click();
    await page.waitForFunction((value) => document.documentElement.dataset.theme === value, nextTheme);
    const nextHeaderColor = nextTheme === 'dark' ? 'rgb(8, 9, 11)' : 'rgb(255, 255, 255)';
    assert.equal(await page.locator('.topbar').evaluate((element) => getComputedStyle(element).backgroundColor), nextHeaderColor);
    await page.reload();
    assert.equal(await page.locator('html').getAttribute('data-theme'), nextTheme);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await capture('article-dark', name === 'desktop');
    if (name !== 'tablet') {
      await navigate(url);
      await page.locator('.home-hero').waitFor();
      await capture('home', true);
      await navigate(url + '/blogs');
      await page.locator('.editorial-banner').waitFor();
      await capture('blogs');
      await navigate(url + '/teaching');
      await page.locator('.editorial-banner').waitFor();
      await capture('teaching');
      await navigate(url + '/find-out');
      await page.locator('.editorial-banner').waitFor();
      await capture('find-out');
      await navigate(url + '/api');
      await page.locator('.agent-guide').waitFor();
      await capture('api', true);
    }
    for (const route of ['about', 'policy', 'privacy', 'disclaimer', 'contact']) {
      assert.equal((await navigate(url + '/' + route)).status(), 200, route);
      await page.locator('h1').waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route + ' overflowed');
      if (['about', 'policy', 'privacy'].includes(route)) await capture(route);
    }
    if (name === 'desktop') {
      const recovery = await context.newPage();
      await recovery.goto(url + '/blogs');
      await recovery.evaluate(() => {
        for (const [id, src] of [['recover-cover', '/media/laptop.webp'], ['missing-cover', '/missing-original.jpg']]) {
          const box = document.createElement('div');
          box.className = 'cover';
          box.id = id;
          const image = document.createElement('img');
          image.src = src;
          image.srcset = '/missing-variant.webp 360w';
          box.append(image);
          document.body.append(box);
        }
      });
      await recovery.waitForFunction(() => document.querySelector('#recover-cover img')?.naturalWidth > 0 &&
        document.querySelector('#missing-cover .cover-placeholder'));
      assert.equal(await recovery.locator('#recover-cover img').getAttribute('srcset'), null);
      assert.equal(await recovery.locator('#missing-cover').innerText(), 'Photo unavailable');
      await recovery.close();
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(name + ' browser checks passed');
  }

  const context = await browser.newContext({ viewport: { width: 320, height: 720 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const navigate = (target) => page.goto(target, { waitUntil: 'domcontentloaded' });
  await navigate(url);
  assert.equal(await page.locator('html').evaluate((element) => element.classList.contains('motion')), false);
  assert.equal(await page.locator('.home-hero-copy').evaluate((element) => getComputedStyle(element).animationName), 'none');
  assert.equal(await page.locator('.home-hero-art img').evaluate((element) => getComputedStyle(element).animationName), 'none');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await navigate(url + '/blogs');
  const reducedDisclosure = page.locator('.browse-dropdown');
  await reducedDisclosure.locator('summary').click();
  assert.equal(await reducedDisclosure.locator('.browse-dropdown-panel').evaluate((element) => getComputedStyle(element).animationName), 'none');
  await context.close();
  console.log('Reduced-motion checks passed');

  const flightContext = await browser.newContext({ reducedMotion: 'no-preference' });
  const flightPage = await flightContext.newPage();
  let activeImages = 0, peakImages = 0, requestedImages = 0;
  await flightPage.route('**/test-tunnel-photo/**', async (route) => {
    activeImages++;
    requestedImages++;
    peakImages = Math.max(peakImages, activeImages);
    try {
      await new Promise((resolve) => setTimeout(resolve, 80));
      await route.fulfill({ path: 'public/media/editorial-servers.webp', contentType: 'image/webp' });
    } finally { activeImages--; }
  });
  await flightPage.goto(url + '/blogs#flight-test');
  await flightPage.evaluate(async () => {
    const { mountNewsTunnel } = await import('/news-tunnel.js?test=bounded-loads');
    const dialog = document.createElement('dialog');
    dialog.dataset.newsTunnel = '';
    dialog.innerHTML = '<canvas></canvas><button data-tunnel-skip>Skip</button>';
    const replay = document.createElement('button');
    replay.dataset.tunnelReplay = '';
    replay.textContent = 'Replay test flight';
    document.body.append(dialog, replay);
    const stories = () => Array.from({ length: 40 }, (_, i) => ({
      slug: 'flight-' + i, title: 'Story ' + i, cover: '/test-tunnel-photo/' + i,
    }));
    mountNewsTunnel(stories, (value) => value);
  });
  await flightPage.getByRole('button', { name: 'Replay test flight' }).click();
  await flightPage.locator('[data-news-tunnel][open]').waitFor({ timeout: 15000 });
  assert(requestedImages >= 10, 'flight loads a meaningful image deck');
  assert(peakImages <= 8, 'flight limits concurrent image requests');
  await flightPage.locator('[data-tunnel-skip]').click();
  await flightContext.close();
  console.log('Bounded tunnel image loading checks passed');
} finally { await browser.close(); }
