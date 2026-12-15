import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Keep the first-paint theme initializer identical to the public script.
export const themeInitScript = readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n').trim();
if (/<\/script/i.test(themeInitScript)) throw new Error('Invalid theme initializer.');
export const themeInitHash = createHash('sha256').update(themeInitScript).digest('base64');
