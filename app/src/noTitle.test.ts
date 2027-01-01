import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { nativeTooltips } from '@3pino/ui-kit-web/testing/titleScan';

const SRC = dirname(fileURLToPath(import.meta.url));

// 要素でないもの（プラグインの画面の題名）への代入
const NOT_ELEMENTS = [
  'lib/plugins/background.ts: if (patch.title !== undefined) entry.title = patch.title;',
  'lib/plugins/runtime.ts: if (patch.title !== undefined) hostPatch.title = String(patch.title);',
];

// ツールチップは @3pino/ui-kit-web のもの（`{@attach tooltip(…)}`）を使い、OS のもの（title）は使わない
describe('title 属性を使わない', () => {
  it('src に無い', () => {
    expect(nativeTooltips(SRC, NOT_ELEMENTS)).toEqual([]);
  });
});
