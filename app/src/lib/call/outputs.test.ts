// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { CallOutputs } from './outputs';
import type { CallHost } from './types';

function makeHost(overrides: Partial<CallHost> = {}) {
  const toast = vi.fn();
  const listOutputs = vi.fn(async () => [
    { id: 'speaker', label: 'スピーカー', kind: 'speaker' as const, selected: true },
    { id: 'headset', label: 'イヤホン', kind: 'headset' as const, selected: false },
  ]);
  const setOutput = vi.fn(async () => true);
  const patch = vi.fn();
  const host = {
    joined: true,
    switchingOutput: false,
    outputs: [
      { id: 'speaker', label: 'スピーカー', kind: 'speaker' as const, selected: true },
      { id: 'headset', label: 'イヤホン', kind: 'headset' as const, selected: false },
    ],
    deps: {
      toast,
      audio: { listOutputs, setOutput, listInputs: async () => [], attach: () => () => {} },
      settings: { patch },
    },
    ...overrides,
  } as unknown as CallHost;
  return { host, toast, listOutputs, setOutput, patch };
}

describe('CallOutputs.cycle', () => {
  it('switchingOutput の間は再取得も通知も行わず戻る', async () => {
    const { host, toast, listOutputs, setOutput } = makeHost({ switchingOutput: true });
    const outputs = new CallOutputs(host);

    await outputs.cycle();

    expect(listOutputs).not.toHaveBeenCalled();
    expect(setOutput).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it('通常時は次の出力先に切り替えて通知する', async () => {
    const { host, toast, setOutput, patch } = makeHost();
    const outputs = new CallOutputs(host);

    await outputs.cycle();

    expect(setOutput).toHaveBeenCalledWith('headset');
    expect(patch).toHaveBeenCalledWith({ output: { id: 'headset', kind: 'headset', label: 'イヤホン' } });
    expect(toast).toHaveBeenCalledWith('出力先: イヤホン', 'info');
  });
});
