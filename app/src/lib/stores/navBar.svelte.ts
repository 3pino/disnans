import { prefs } from './prefs.svelte';
import { DEFAULT_NAV_ITEMS, setNavLabel } from '../navBar';
import { migrateLegacyNavItems, migrateLegacyNavLabels } from '../legacyNavIds';

// ナビゲーションバーの項目と表示名（ユーザーごと。prefs に入れ、同じアカウントのデバイスで共有する）

class NavBarStore {
  /** 出さないものも含む */
  get items(): string[] {
    return migrateLegacyNavItems(prefs.navBarItems);
  }

  /** 設定したものだけ */
  get labels(): Record<string, string> {
    return migrateLegacyNavLabels(prefs.navBarLabels);
  }

  set(items: string[]): void {
    prefs.setNavBarItems(items);
  }

  /** 空欄なら「設定済みで空欄」として残す */
  setLabel(id: string, text: string): void {
    prefs.setNavBarLabels(setNavLabel(prefs.navBarLabels, id, text));
  }

  /** 未設定に戻す */
  resetLabels(): void {
    prefs.setNavBarLabels({});
  }

  reset(): void {
    prefs.setNavBarItems([...DEFAULT_NAV_ITEMS]);
  }
}

export const navBar = new NavBarStore();
