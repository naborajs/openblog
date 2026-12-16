import { marked } from 'marked';
import { sections } from './demo.mjs';

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function text(value, max, label, required = false) {
  const result = typeof value === 'string' ? value.trim() : '';
  if ((required && !result) || result.length > max) throw new RequestError(400, `Enter ${label} with no more than ${max} characters.`);
  return result;
}

export function storyLocationsInput(value, sources = []) {
  let locations = value;
  if (typeof locations === 'string') {
    try { locations = JSON.parse(locations || '[]'); } catch { throw new RequestError(400, 'Story locations must be valid JSON.'); }
  }
  if (locations === undefined || locations === null) locations = [];
  if (!Array.isArray(locations) || locations.length > 8) {
    throw new RequestError(400, 'Provide up to eight verified story locations.');
  }
  const sourceUrls = new Set(sources.map((source) => source.url));
  const seen = new Set();
  return locations.map((location) => {
    const requiredKeys = ['country', 'context', 'latitude', 'longitude', 'name', 'source_url', 'verified'];
    const allowedKeys = new Set([...requiredKeys, 'region']);
    if (!location || typeof location !== 'object' || Array.isArray(location) ||
        requiredKeys.some((key) => !Object.hasOwn(location, key)) ||
        Object.keys(location).some((key) => !allowedKeys.has(key))) {
      throw new RequestError(400, 'Each new story location needs name, optional region, country, source-backed location context, coordinates, source_url, and verified.');
    }
    const name = text(location.name, 120, 'a location name', true);
    const region = text(location.region, 100, 'a location region');
    const country = text(location.country, 80, 'a location country', true);
    const context = text(location.context, 320, 'source-backed location context', true);
    const latitude = location.latitude;
    const longitude = location.longitude;
    if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
        location.verified !== true) {
      throw new RequestError(400, 'Story coordinates must be in range and explicitly verified.');
    }
    const sourceUrl = validUrl(location.source_url, 'the location evidence source');
    if (!sourceUrls.has(sourceUrl)) throw new RequestError(400, 'Each location must cite one of this article’s HTTPS sources.');
    const key = `${name.toLowerCase()}|${region.toLowerCase()}|${country.toLowerCase()}|${latitude}|${longitude}|${sourceUrl}`;
    if (seen.has(key)) throw new RequestError(400, 'Remove duplicate story locations.');
    seen.add(key);
    return { name, ...(region ? { region } : {}), country, context, latitude, longitude, source_url: sourceUrl, verified: true };
  });
}

const code = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isSlug = (value) => typeof value === 'string' && value.length <= 120 && code.test(value);
export const isId = (value) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

function validUrl(value, label, local = false) {
  const cleaned = text(value, 1500, label);
  if (!cleaned) return null;
  if (local && /^\/media\/[a-zA-Z0-9_.-]+$/.test(cleaned) && !cleaned.includes('..')) return cleaned;
  try {
    const url = new URL(cleaned);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* report a readable validation error below */ }
  throw new RequestError(400, `Use a secure HTTPS URL for ${label}.`);
}

export function articleInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RequestError(400, 'Provide an article object.');
  const section = text(input.section, 12, 'a section', true);
  if (!Object.hasOwn(sections, section)) throw new RequestError(400, 'Choose News, Teaching, or Find out.');

  const related = Array.isArray(input.related_slugs) ? input.related_slugs
    : text(input.related, 800, 'related articles').split(',').map((item) => item.trim()).filter(Boolean);
  if (related.length > 8 || related.some((item) => !isSlug(item))) throw new RequestError(400, 'Provide up to eight valid related article slugs.');
  const sources = Array.isArray(input.sources) ? input.sources
    : text(input.source_urls, 12000, 'source URLs').split(/\r?\n/).map((url) => url.trim()).filter(Boolean).map((url) => ({ url }));
  if (sources.length > 12) throw new RequestError(400, 'Provide up to twelve sources.');
  const cleanSources = sources.map((source) => {
    const url = validUrl(source?.url, 'each source');
    if (!url) throw new RequestError(400, 'Each source needs a URL.');
    return { url, title: text(source?.title, 180, 'the source title') || new URL(url).hostname };
  });
  const locations = storyLocationsInput(input.locations, cleanSources);

  const cover = validUrl(input.cover_url, 'the cover image', true);
  const coverAlt = text(input.cover_alt, 180, 'the cover image description', Boolean(cover));
  const video = validUrl(input.video_url, 'the video', true);
  const captions = validUrl(input.video_captions, 'the captions', true);
  const transcript = text(input.transcript, 15000, 'the video transcript', Boolean(video));
  const body = text(input.body, 50000, 'the Markdown article', true);
  const linkedArticles = new Set(related);
  marked.walkTokens(marked.lexer(body), (token) => {
    if (token.type !== 'link' || linkedArticles.size >= 8) return;
    const slug = /^\/articles\/([^/#?]+)(?:#.*)?$/.exec(token.href)?.[1];
    if (isSlug(slug)) linkedArticles.add(slug);
  });
  return {
    section,
    title: text(input.title, 150, 'a title', true),
    topic: text(input.topic, 60, 'a topic'),
    summary: text(input.summary, 320, 'a short summary', true),
    body,
    cover_url: cover,
    cover_alt: coverAlt || null,
    video_url: video,
    video_captions: captions,
    transcript: transcript || null,
    sources: cleanSources,
    locations,
    related_slugs: [...linkedArticles],
  };
}

const coverCreditFields = [
  'provider', 'creator', 'license', 'source_url', 'license_url', 'sha256',
  'media_type', 'visual_review', 'relevance',
];

function coverCreditInput(source, digest) {
  if (!source || typeof source !== 'object' || Array.isArray(source) ||
      Object.keys(source).sort().join(',') !== [...coverCreditFields].sort().join(',')) {
    throw new RequestError(400, 'Provide the complete Wikimedia photo-rights record.');
  }
  const clean = {
    provider: text(source.provider, 40, 'the image provider', true),
    creator: text(source.creator, 240, 'the photographer or creator', true),
    license: text(source.license, 120, 'the image license', true),
    source_url: text(source.source_url, 1200, 'the Commons file page', true),
    license_url: text(source.license_url, 300, 'the license page', true),
    sha256: text(source.sha256, 64, 'the image checksum', true).toLowerCase(),
    media_type: text(source.media_type, 24, 'the image type', true),
    visual_review: text(source.visual_review, 500, 'the visual review', true),
    relevance: text(source.relevance, 500, 'the image relevance note', true),
  };
  if (clean.provider !== 'Wikimedia Commons' || clean.media_type !== 'photograph' || clean.sha256 !== digest ||
      !/^[a-f0-9]{64}$/.test(clean.sha256) || /[<>]/.test(clean.creator + clean.license + clean.visual_review + clean.relevance)) {
    throw new RequestError(400, 'The photo-rights record does not match the Commons photograph.');
  }
  const normalizedLicense = clean.license.toLowerCase().replaceAll('-', ' ');
  const isBy = /^cc by (?:2\.0|2\.5|3\.0|4\.0)$/.test(normalizedLicense);
  const isPublicDomain = /^(?:cc0(?: 1\.0)?|public domain)$/.test(normalizedLicense);
  if (!isBy && !isPublicDomain) throw new RequestError(400, 'Use CC BY, CC0, or public-domain photographs only.');

  let sourceUrl;
  let licenseUrl;
  try {
    sourceUrl = new URL(clean.source_url);
    licenseUrl = new URL(clean.license_url);
  } catch { throw new RequestError(400, 'Use valid HTTPS Commons and license links.'); }
  const licensePath = licenseUrl.pathname.replace(/\/$/, '');
  const allowedLicensePath = isBy
    ? licensePath === `/licenses/by/${normalizedLicense.split(' ').at(-1)}`
    : (normalizedLicense === 'public domain'
      ? /^\/publicdomain\/mark\/1\.0(?:\/deed\.[a-z]{2}(?:-[A-Z]{2})?)?$/
      : /^\/publicdomain\/zero\/1\.0(?:\/deed\.[a-z]{2}(?:-[A-Z]{2})?)?$/).test(licensePath);
  if (sourceUrl.protocol !== 'https:' || sourceUrl.hostname !== 'commons.wikimedia.org' || sourceUrl.port || sourceUrl.username || sourceUrl.password ||
      sourceUrl.search || sourceUrl.hash || !/^\/wiki\/File:[^/]+$/.test(sourceUrl.pathname) ||
      licenseUrl.protocol !== 'https:' || licenseUrl.hostname !== 'creativecommons.org' || licenseUrl.port || licenseUrl.username || licenseUrl.password ||
      licenseUrl.search || licenseUrl.hash || !allowedLicensePath) {
    throw new RequestError(400, 'Use a matching Wikimedia Commons file page and supported license link.');
  }
  return clean;
}

function firstPartyCoverUrl(value, coverOrigin, allowUploaded) {
  const expectedOrigin = new URL(coverOrigin);
  if (expectedOrigin.protocol !== 'https:') throw new RequestError(503, 'Cover updates require the public HTTPS site.');
  const image = text(value, 220, 'a first-party cover URL', true);
  let imageUrl;
  try { imageUrl = new URL(image); } catch { throw new RequestError(400, 'Use the verified first-party cover path.'); }
  const digest = /^\/media\/covers\/commons-([0-9a-f]{64})-cover\.jpg$/.exec(imageUrl.pathname)?.[1]
    ?? (allowUploaded ? /^\/media\/([0-9a-f]{64})-cover\.(?:jpe?g|png|webp)$/.exec(imageUrl.pathname)?.[1] : null);
  if (!digest || imageUrl.origin !== expectedOrigin.origin || imageUrl.search || imageUrl.hash || imageUrl.username || imageUrl.password) {
    throw new RequestError(400, 'Use the verified first-party cover path.');
  }
  return { href: imageUrl.href, digest };
}

export function agentCoverInput(input, coverOrigin) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).sort().join(',') !== 'cover_alt,cover_credit,cover_url') {
    throw new RequestError(400, 'Send only the verified cover URL, alt text, and image-rights record.');
  }
  const image = firstPartyCoverUrl(input.cover_url, coverOrigin, false);
  return {
    cover_url: image.href,
    cover_alt: text(input.cover_alt, 180, 'an image description', true),
    cover_credit: coverCreditInput(input.cover_credit, image.digest),
  };
}

export function agentUploadedCoverInput(fields, coverUrl, coverOrigin, digest) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new RequestError(400, 'Provide the target article slug, alt text, and image-rights record.');
  }
  const names = Object.keys(fields).sort().join(',');
  if (!['alt_text,cover_credit,slug', 'cover_alt,cover_credit,slug'].includes(names)) {
    throw new RequestError(400, 'Send slug, alt_text, and the complete image-rights record.');
  }
  const slug = text(fields.slug, 120, 'an article slug', true);
  if (!isSlug(slug)) throw new RequestError(400, 'Provide a valid article slug.');
  const alt = text(fields.alt_text ?? fields.cover_alt, 180, 'an image description', true);
  const image = firstPartyCoverUrl(coverUrl, coverOrigin, true);
  if (image.digest !== digest) throw new RequestError(400, 'The uploaded image checksum does not match its URL.');
  let rights = fields.cover_credit;
  if (typeof rights === 'string') {
    try { rights = JSON.parse(rights); } catch { throw new RequestError(400, 'The image-rights record must be valid JSON.'); }
  }
  return { slug, cover_url: image.href, cover_alt: alt, cover_credit: coverCreditInput(rights, digest) };
}

export function agentArticlePatchInput(input, coverOrigin, existingSources = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RequestError(400, 'Provide an article update object.');
  }
  const allowed = new Set(['body', 'summary', 'related_slugs', 'cover_url', 'cover_alt', 'cover_credit', 'locations']);
  if (Object.keys(input).some((key) => !allowed.has(key)) || Object.keys(input).length === 0) {
    throw new RequestError(400, 'Update only the cover, article text, related links, or verified story locations.');
  }
  const patch = {};
  if (Object.hasOwn(input, 'body')) patch.body = text(input.body, 50000, 'the Markdown article', true);
  if (Object.hasOwn(input, 'summary')) patch.summary = text(input.summary, 320, 'a short summary', true);
  if (Object.hasOwn(input, 'locations')) patch.locations = storyLocationsInput(input.locations, existingSources);
  if (Object.hasOwn(input, 'related_slugs')) {
    if (!Array.isArray(input.related_slugs) || input.related_slugs.length > 8 ||
        input.related_slugs.some((slug) => !isSlug(slug)) || new Set(input.related_slugs).size !== input.related_slugs.length) {
      throw new RequestError(400, 'Provide up to eight unique, valid related article slugs.');
    }
    patch.related_slugs = input.related_slugs;
  }
  const coverFields = ['cover_url', 'cover_alt', 'cover_credit'];
  const hasCover = coverFields.some((key) => Object.hasOwn(input, key));
  if (hasCover) {
    if (!coverFields.every((key) => Object.hasOwn(input, key))) {
      throw new RequestError(400, 'A cover update needs its URL, alt text, and image-rights record together.');
    }
    const image = firstPartyCoverUrl(input.cover_url, coverOrigin, true);
    patch.cover_url = image.href;
    patch.cover_alt = text(input.cover_alt, 180, 'an image description', true);
    patch.cover_credit = coverCreditInput(input.cover_credit, image.digest);
  }
  return patch;
}
