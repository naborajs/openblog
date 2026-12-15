// Public byline archives group articles by their displayed credit, without exposing account IDs.
export function validByline(value) {
  return typeof value === 'string' && value.isWellFormed() && value.length > 0 && value.length <= 120 &&
    value === value.trim() && !/[\u0000-\u001f\u007f/\\]/u.test(value) && value !== '.' && value !== '..';
}

export function bylinePath(value) {
  return validByline(value) ? '/authors/' + encodeURIComponent(value) : null;
}

export function readBylinePath(path) {
  const match = /^\/authors\/([^/]+)$/.exec(path);
  if (!match) return null;
  try {
    const name = decodeURIComponent(match[1]);
    return validByline(name) ? name : null;
  } catch { return null; }
}

export function bylineEntity(name, origin) {
  const path = bylinePath(name);
  if (typeof name !== 'string' || !name.trim() || name.length > 120 || !name.isWellFormed()) return null;
  return { '@type': name === 'OpenBlog Editorial' ? 'Organization' : 'Person', name,
    ...(path ? { url: new URL(path, origin).href } : {}) };
}
