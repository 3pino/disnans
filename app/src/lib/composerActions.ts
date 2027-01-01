import type { IconRef } from './icons.svelte';
import { SvelteMap } from 'svelte/reactivity';

/** 入力欄の「＋」メニューの項目 */
export type ComposerAction = {
  id: string;
  label: string;
  /** 無ければ Puzzle */
  icon?: IconRef;
  /** 省略なら出す */
  when?: () => boolean;
  run: () => void | Promise<void>;
  /** 出どころ（プラグイン名など）。本体の項目は省略 */
  source?: string;
};

/** 本体の項目にだけ渡す操作 */
export type ComposerContext = {
  pickFiles: () => void;
};

const registered = new SvelteMap<string, ComposerAction>();

/** 登録されている項目（リアクティブ）。登録した順 */
export function composerActions(): ComposerAction[] {
  return [...registered.values()];
}

/** 同じ id は後勝ち。返り値の関数で解除する */
export function registerComposerAction(action: ComposerAction): () => void {
  registered.delete(action.id);
  registered.set(action.id, action);
  return () => {
    if (registered.get(action.id) === action) registered.delete(action.id);
  };
}
