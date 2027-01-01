// 画面の構造（GUI と TUI の共通の木）の型と、GUI での出し分け。
// 木の正は crates/client-core/src/view/ui.rs で、ここへは uiTree.generated.ts として届く（説明は development/design/ui-tree.md）。
// 値は木に入っていない（読み書きは lib/settingsBindings.svelte.ts）。

import { SETTINGS_PAGES } from './uiTree.generated';

/** view::ui::Gui */
export type UiGui = 'always' | 'never' | 'android' | 'notAndroid' | 'tauri';
export type UiShow = { gui: UiGui; tui: boolean };

export type UiOpt = { value: string; label: string; icon: string | null };

export type UiControl =
  | { type: 'toggle' }
  | { type: 'segmented'; options: UiOpt[] }
  | { type: 'select'; options: UiOpt[] }
  | { type: 'slider'; min: number; max: number; step: number; scale: number; unit: string };

export type UiField = { type: 'field'; id: string; label: string; icon: string | null; key: string; control: UiControl; show: UiShow };
export type UiLink = { type: 'link'; id: string; label: string; page: string; show: UiShow };
export type UiSlot = { type: 'slot'; id: string; show: UiShow };
export type UiNote = { type: 'note'; id: string; text: string; show: UiShow };
export type UiItem = UiField | UiLink | UiSlot | UiNote;

export type UiSection = { id: string; title: string; items: UiItem[]; show: UiShow };
export type UiPage = { id: string; title: string; sections: UiSection[]; show: UiShow };

export type UiNavItem = { id: string; label: string | null; name: string; tui: boolean };

/** view::ui::SETTINGS_TOP */
export const SETTINGS_TOP = 'top';

export type GuiEnv = { tauri: boolean; android: boolean };

export function shownOnGui(show: UiShow, env: GuiEnv): boolean {
  switch (show.gui) {
    case 'always':
      return true;
    case 'never':
      return false;
    case 'android':
      return env.tauri && env.android;
    case 'notAndroid':
      return !env.android;
    case 'tauri':
      return env.tauri;
  }
}

export function settingsPage(id: string): UiPage | undefined {
  return SETTINGS_PAGES.find((p) => p.id === id);
}

/** 項目が 1 つも残らない節は出さない */
export function guiSections(page: UiPage, env: GuiEnv): UiSection[] {
  return page.sections
    .filter((s) => shownOnGui(s.show, env))
    .map((s) => ({ ...s, items: s.items.filter((i) => shownOnGui(i.show, env)) }))
    .filter((s) => s.items.length > 0);
}
