import { sections } from './demo.mjs';
import { validByline } from './bylines.mjs';

export const minimumIndexedTopicArticles = 3;

export function validTopic(section, topic) {
  return typeof section === 'string' && Object.hasOwn(sections, section) &&
    validByline(topic) && topic.length <= 60 &&
    !/^(?:news|general news|news analysis|teaching|find out|blog|blogs)$/i.test(topic);
}

export function topicPath(section, topic) {
  return validTopic(section, topic) ? '/topics/' + section + '/' + encodeURIComponent(topic) : null;
}

export function readTopicPath(path) {
  const match = /^\/topics\/([^/]+)\/([^/]+)$/.exec(path);
  if (!match) return null;
  try {
    const section = decodeURIComponent(match[1]), topic = decodeURIComponent(match[2]);
    return validTopic(section, topic) ? { section, topic } : null;
  } catch { return null; }
}
