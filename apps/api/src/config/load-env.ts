import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { config } from 'dotenv';

/**
 * The monorepo keeps a single .env at the workspace root, but scripts run with
 * cwd set to apps/api. Walk up until we find one; the first hit wins, and
 * already-set process.env values are never overridden.
 */
export function loadEnvFile(startDir = process.cwd()): string | null {
  let dir = resolve(startDir);

  for (;;) {
    const candidate = join(dir, '.env');
    if (existsSync(candidate)) {
      config({ path: candidate });
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

loadEnvFile();
