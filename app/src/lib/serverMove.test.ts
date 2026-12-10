import { describe, expect, it, vi } from 'vitest';
import { moveLegacyServer, movedServerUrl, type MoveDeps } from './serverMove';

describe('movedServerUrl', () => {
  it('moves the old address to the unified server', () => {
    expect(movedServerUrl('http://100.83.29.24:8080')).toBe('http://100.83.29.24:8100/disnans');
    expect(movedServerUrl('http://homeserver:8080/')).toBe('http://homeserver:8100/disnans');
    expect(movedServerUrl('https://host.ts.net:8080')).toBe('https://host.ts.net:8100/disnans');
  });

  it('leaves everything else alone', () => {
    expect(movedServerUrl('http://100.83.29.24:8100/disnans')).toBeNull();
    expect(movedServerUrl('http://host:8080/base')).toBeNull();
    expect(movedServerUrl('http://host:9000')).toBeNull();
    expect(movedServerUrl('http://host')).toBeNull();
    expect(movedServerUrl('')).toBeNull();
    expect(movedServerUrl('not a url')).toBeNull();
  });
});

function deps(over: Partial<MoveDeps> = {}): MoveDeps & { saved: string[]; failed: (number | null)[] } {
  const saved: string[] = [];
  const failed: (number | null)[] = [];
  return {
    current: () => 'http://h:8080',
    probe: async () => ({}),
    save: async (u) => {
      saved.push(u);
      return true;
    },
    now: () => 1_000_000_000,
    failedAt: () => null,
    setFailedAt: (ms) => failed.push(ms),
    saved,
    failed,
    ...over,
  };
}

describe('moveLegacyServer', () => {
  it('saves the new address when it answers', async () => {
    const d = deps();
    expect(await moveLegacyServer(d)).toBe('http://h:8100/disnans');
    expect(d.saved).toEqual(['http://h:8100/disnans']);
    expect(d.failed).toEqual([null]);
  });

  it('keeps the old address when the new one does not answer, and waits before retrying', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deps({ probe: async () => Promise.reject(new Error('timeout')) });
    expect(await moveLegacyServer(d)).toBeNull();
    expect(d.saved).toEqual([]);
    expect(d.failed).toEqual([1_000_000_000]);

    const probe = vi.fn(async () => ({}));
    const soon = deps({ probe, failedAt: () => 1_000_000_000 - 60_000 });
    expect(await moveLegacyServer(soon)).toBeNull();
    expect(probe).not.toHaveBeenCalled();

    const later = deps({ failedAt: () => 1_000_000_000 - 7 * 60 * 60 * 1000 });
    expect(await moveLegacyServer(later)).toBe('http://h:8100/disnans');
  });

  it('does nothing for an address that is already new', async () => {
    const probe = vi.fn(async () => ({}));
    const d = deps({ current: () => 'http://h:8100/disnans', probe });
    expect(await moveLegacyServer(d)).toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });

  it('treats a failed save as a failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = deps({ save: async () => false });
    expect(await moveLegacyServer(d)).toBeNull();
    expect(d.failed).toEqual([1_000_000_000]);
  });
});
