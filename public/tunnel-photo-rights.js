export function hasVerifiedTunnelPhoto(story) {
  const cover = story?.cover_url || story?.cover;
  const credit = story?.cover_credit || story?.credit;
  const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
  if (!cover || credit?.provider !== 'Wikimedia Commons' || credit.media_type !== 'photograph' ||
      !hasText(credit.creator) || !hasText(credit.visual_review) || !hasText(credit.relevance) ||
      !/^[a-f0-9]{64}$/.test(credit.sha256 || '') || !hasText(credit.license)) return false;

  const licenseName = credit.license.toLowerCase().replace(/-/g, ' ');
  const isBy = /^cc by (?:2\.0|2\.5|3\.0|4\.0)$/.test(licenseName);
  const isPublicDomain = /^(?:cc0(?: 1\.0)?|public domain)$/.test(licenseName);
  try {
    const source = new URL(credit.source_url);
    const license = new URL(credit.license_url);
    const licensePath = license.pathname.replace(/\/$/, '');
    const validLicensePath = isBy
      ? licensePath === `/licenses/by/${licenseName.split(' ').at(-1)}`
      : isPublicDomain && (licenseName === 'public domain'
        ? /^\/publicdomain\/mark\/1\.0(?:\/deed\.[a-z]{2}(?:-[A-Z]{2})?)?$/
        : /^\/publicdomain\/zero\/1\.0(?:\/deed\.[a-z]{2}(?:-[A-Z]{2})?)?$/).test(licensePath);
    return source.protocol === 'https:' && source.hostname === 'commons.wikimedia.org' &&
      !source.port && !source.username && !source.password && !source.search && !source.hash &&
      /^\/wiki\/File:[^/]+$/.test(source.pathname) && license.protocol === 'https:' &&
      license.hostname === 'creativecommons.org' && !license.port && !license.username && !license.password &&
      !license.search && !license.hash && validLicensePath;
  } catch { return false; }
}

// Count unique covers with news taking precedence over a repeated blog cover.
export function tunnelDeckNeeds(news, blogs, deckSize) {
  const newsCovers = new Set(news.map((story) => story.cover).filter(Boolean));
  const allCovers = new Set([...newsCovers, ...blogs.map((story) => story.cover).filter(Boolean)]);
  const blogCount = allCovers.size - newsCovers.size;
  return {
    news: newsCovers.size < Math.max(Math.ceil(deckSize * .75), deckSize - blogCount),
    blogs: blogCount < Math.max(Math.ceil(deckSize * .25), deckSize - newsCovers.size),
  };
}
