import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const manifestPath = join(here, 'drag-mirror.sha256');

const FIXPLOR_SOURCES: Record<string, string> = {
  'drag.css': 'packages/explorer-kit/src/drag.css',
  'dragAnim.ts': 'packages/explorer-kit/src/dragAnim.ts',
  'dragShadowStyle.ts': 'src/lib/dragShadowStyle.ts',
  'dragCardImage.ts': 'packages/explorer-kit/src/dragCardImage.ts',
};

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

describe('drag mirror parity', () => {
  it('matches recorded SHA-256 hashes in drag-mirror.sha256', () => {
    const lines = readFileSync(manifestPath, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const line of lines) {
      const m = line.match(/^([0-9a-f]{64})\s+(.+)$/);
      expect(m, `invalid manifest line: ${line}`).not.toBeNull();
      const [, expected, name] = m!;
      expect(sha256(join(here, name)), `${name} drifted from drag-mirror.sha256`).toBe(expected);
    }
  });

  it('matches Fixplor source files when FIXPLOR_DIR is provided', () => {
    const fixplorDir = process.env.FIXPLOR_DIR ? resolve(process.env.FIXPLOR_DIR) : '';
    if (!fixplorDir || !existsSync(fixplorDir)) return;
    for (const [localName, rel] of Object.entries(FIXPLOR_SOURCES)) {
      const remote = join(fixplorDir, rel);
      expect(existsSync(remote), `missing Fixplor source: ${remote}`).toBe(true);
      expect(sha256(join(here, localName)), `${localName} differs from ${rel}`).toBe(sha256(remote));
    }
  });
});
