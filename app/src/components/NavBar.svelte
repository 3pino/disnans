<script lang="ts">
  import '../lib/icons.svelte';
  import Settings from '@lucide/svelte/icons/settings';
  import Puzzle from '@lucide/svelte/icons/puzzle';
  import UiNavBar, { type NavBarItem } from '@3pino/ui-kit-web/NavBar.svelte';
  import { commandList, findCommand } from '../lib/commands.svelte';
  import { commandHost } from '../lib/commandHost.svelte';
  import { NAV_BUILTIN_IDS, NAV_CALL_ID, NAV_CHAT_ID, NAV_SETTINGS_ID, navActiveId, navItemLabel, visibleNavItems } from '../lib/navBar';
  import { viewCommandOf } from '../lib/plugins/navItemCommand';
  import { navBar } from '../lib/stores/navBar.svelte';
  import { unread } from '../lib/stores/unread.svelte';
  import { ui } from '../lib/stores/ui.svelte';
  import type { Updater } from '@3pino/app-kit-web/updater';
  import { showUpdateBadge, UPDATE_BADGE_LABEL } from '../lib/updateCheck';

  let { updater }: { updater: Updater } = $props();

  const current = $derived(navActiveId({ tab: ui.tab, viewCommand: ui.panel?.kind === 'plugin' ? viewCommandOf(ui.panel.view) : null }));

  const available = $derived(new Set(commandList().map((c) => c.id)));
  const ids = $derived(visibleNavItems(navBar.items, available));

  function toItem(id: string): NavBarItem | null {
    const c = findCommand(id);
    if (!c && !NAV_BUILTIN_IDS.includes(id)) return null;
    const label = navItemLabel(id, c?.name, navBar.labels);
    if (id === NAV_CHAT_ID) {
      return { id, label, icon: 'disnans-logo', badge: unread.count };
    }
    if (id === NAV_SETTINGS_ID) return { id, label, icon: Settings, alert: showUpdateBadge(updater.state) ? UPDATE_BADGE_LABEL : null };
    return { id, label, icon: c?.icon ?? Puzzle };
  }

  const items = $derived(ids.map(toItem).filter((x): x is NavBarItem => x !== null));

  function select(id: string) {
    if (id === NAV_CHAT_ID) {
      ui.selectTab('chat', true);
    } else if (id === NAV_SETTINGS_ID) {
      ui.openSettings();
    } else if (id === NAV_CALL_ID) {
      ui.openCall('reset');
    } else {
      const c = findCommand(id);
      if (c) void commandHost.run(c, 'palette');
    }
  }
</script>

<UiNavBar
  id="nav-bar"
  class="app-nav-bar {ui.isMobile ? '' : 'nav-bar-side'}"
  label="ナビゲーション"
  {items}
  selected={current}
  onselect={select}
/>
