// Image storage on the server's own disk (development and early testing).
// Same interface the Cloudflare R2 version will have (ADR-006), so swapping
// it later does not touch the rest of the code.

import fs from 'node:fs/promises';
import path from 'node:path';

export function createLocalStorage(dir) {
  const safe = (key) => {
    if (!/^[A-Za-z0-9_-]{16,64}\.(webp|jpg)$/.test(key)) throw new Error('bad key');
    return path.join(dir, key);
  };
  return {
    dir,
    async put(key, buffer) {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(safe(key), buffer);
    },
    async exists(key) {
      try {
        await fs.access(safe(key));
        return true;
      } catch {
        return false;
      }
    },
    async remove(key) {
      await fs.rm(safe(key), { force: true });
    },
    /** Public path the browser loads the image from. */
    url(key) {
      return `/images/${key}`;
    },
  };
}
