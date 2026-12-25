// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

// PC の版: 行はファイル（src-tauri の diag_file）に残す
const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('./platform', () => ({ isTauri: () => true, isAndroid: () => false, userAgentForLog: () => 'test' }));
vi.mock('./transport/tauri', () => ({ tauriInvoke: h.invoke }));

/** ファイルの代わり。usable が false なら、以前の場所を使っている間 */
function backend(usable = true) {
  const file: string[] = [];
  h.invoke.mockImplementation(async (command: string, args?: { lines: string[] }) => {
    if (command === 'diag_log_append') {
      if (usable) file.push(...args!.lines);
      return usable;
    }
    if (command === 'diag_log_read') return usable ? file.map((l) => `${l}\n`).join('') : null;
    if (command === 'diag_log_clear') file.length = 0;
    return usable;
  });
  return file;
}

async function load() {
  vi.resetModules();
  const mod = await import('./diagLog');
  mod.installDiagLog();
  return mod;
}

const count = (text: string, part: string) => text.split(part).length - 1;

beforeEach(() => {
  localStorage.clear();
  h.invoke.mockReset();
});

describe('診断ログのファイル', () => {
  it('以前の版の行を一度だけ移して localStorage を空にし、新しい行を後ろに足す', async () => {
    localStorage.setItem('disnans.diagLog', '10-01 00:00:00.000 I old line');
    const file = backend();
    const diag = await load();
    diag.diagLog('info', 'new line');
    diag.flushDiagLog();
    const report = await diag.buildDiagReport([]);
    expect(file[0]).toContain('old line');
    expect(count(report, 'old line')).toBe(1);
    expect(report.indexOf('old line')).toBeLessThan(report.indexOf('new line'));
    expect(localStorage.getItem('disnans.diagLog')).toBe('');

    await diag.clearDiagLog();
    expect(file).toEqual([]);
  });

  it('ファイルを使えない間は、以前の行を残して localStorage に足す', async () => {
    localStorage.setItem('disnans.diagLog', '10-01 00:00:00.000 I old line');
    backend(false);
    const diag = await load();
    diag.diagLog('info', 'new line');
    const report = await diag.buildDiagReport([]);
    expect(count(report, 'old line')).toBe(1);
    expect(count(report, 'new line')).toBe(1);
    const stored = localStorage.getItem('disnans.diagLog') ?? '';
    expect(stored).toContain('old line');
    expect(stored).toContain('new line');
  });
});
