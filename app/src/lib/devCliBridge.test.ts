// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEV_CLI_DOM_EVENT, DEV_CLI_MOBILE_EVENT, startDevCliBridge } from './devCliBridge';
import { registerSlashCommand } from './slashCommands.svelte';

const tauri = vi.hoisted(() => ({ listen: vi.fn(), invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: tauri.listen }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauri.invoke }));
vi.mock('./platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./platform')>()),
  isDesktopWindowsOrLinuxTauri: () => true,
}));

const ids = { requestId: 'request', nonce: 'nonce' };
const payload = { ...ids, selector: 'p', mode: { kind: 'text' }, limit: 1, maxBytes: 100, all: false };

beforeEach(() => {
  vi.resetAllMocks();
  tauri.listen.mockResolvedValue(() => {});
  document.body.innerHTML = '<p>example</p>';
});

async function receive(claimed: boolean, selector = payload.selector) {
  tauri.invoke.mockImplementation(async (command) => {
    if (command === 'dev_cli_claim_request') return claimed;
    return undefined;
  });
  const stop = await startDevCliBridge();
  const handler = tauri.listen.mock.calls.find(([event]) => event === DEV_CLI_DOM_EVENT)?.[1];
  await handler({ payload: { ...payload, selector } });
  stop();
}

describe('developer CLI renderer admission', () => {
  it('forces the mobile layout and reports it', async () => {
    tauri.invoke.mockImplementation(async (command) => command === 'dev_cli_claim_request' || undefined);
    const stop = await startDevCliBridge();
    const handler = tauri.listen.mock.calls.find(([event]) => event === DEV_CLI_MOBILE_EVENT)?.[1];
    for (const [action, forced] of [['on', true], ['status', true], ['off', false]] as const) {
      await handler({ payload: { ...ids, action } });
      expect(tauri.invoke).toHaveBeenLastCalledWith('dev_cli_submit_result', {
        ...ids, payload: { forced, is_mobile: forced },
      });
    }
    stop();
  });

  it('lets eval run a slash command', async () => {
    const run = vi.fn();
    const off = registerSlashCommand({ name: 'hello', description: '', run });
    const stop = await startDevCliBridge();
    const devRun = (window as unknown as { __DISNANS_DEV_RUN__: (name: string, args?: string) => Promise<void> }).__DISNANS_DEV_RUN__;
    await devRun('hello', 'a b');
    expect(run).toHaveBeenCalledWith({ args: 'a b' });
    await expect(devRun('nope')).rejects.toThrow('/nope');
    off();
    stop();
  });

  it('does not touch the DOM or return a result when a queued request is no longer admitted', async () => {
    const query = vi.spyOn(document, 'querySelectorAll');
    try {
      await receive(false);
      expect(query).not.toHaveBeenCalled();
      expect(tauri.invoke).toHaveBeenCalledWith('dev_cli_claim_request', ids);
      expect(tauri.invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('dev_cli_submit_result');
    } finally {
      query.mockRestore();
    }
  });

  it('returns a fixed error without copying the invalid selector when admitted', async () => {
    await receive(true, '.dummy-secret, [');
    expect(tauri.invoke).toHaveBeenLastCalledWith('dev_cli_submit_result', {
      ...ids, payload: { ok: false, code: 'invalid_selector' },
    });
  });
});
