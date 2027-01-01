<script lang="ts">
  import Plus from '@lucide/svelte/icons/plus';
  import Puzzle from '@lucide/svelte/icons/puzzle';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import Button from '@3pino/ui-kit-web/Button.svelte';
  import Menu from '@3pino/ui-kit-web/Menu.svelte';
  import MenuItem from '@3pino/ui-kit-web/MenuItem.svelte';
  import SettingRow from '@3pino/ui-kit-web/SettingRow.svelte';
  import SortableList from '@3pino/ui-kit-web/SortableList.svelte';
  import Toggle from '@3pino/ui-kit-web/Toggle.svelte';
  import {
    addComposerMenuCommand,
    composerMenuAvailable,
    composerMenuItems,
    composerMenuRemovable,
    removeComposerMenuEntry,
    reorderComposerMenuEntry,
    setComposerMenuHidden,
  } from '../lib/composerMenu';
  import { prefs } from '../lib/stores/prefs.svelte';

  // 保存はサーバー（prefs）で、同じユーザーのデバイスで共有する。削除したプラグインの項目は、出ないだけで設定には残る

  let pickerOpen = $state(false);
  const available = $derived(composerMenuAvailable(() => {}));
  const items = $derived(composerMenuItems(available, prefs.composerMenu, { includeHidden: true }));
  const addable = $derived(available.filter((a) => a.kind === 'command' && !items.some((x) => x.entry.id === a.id)));

  function reorder(id: string, toIndex: number) {
    prefs.setComposerMenu(reorderComposerMenuEntry(prefs.composerMenu, available, id, toIndex));
  }

  function setShown(id: string, shown: boolean) {
    prefs.setComposerMenu(setComposerMenuHidden(prefs.composerMenu, id, !shown));
  }

  function remove(id: string) {
    prefs.setComposerMenu(removeComposerMenuEntry(prefs.composerMenu, id));
  }

  function add(id: string) {
    pickerOpen = false;
    prefs.setComposerMenu(addComposerMenuCommand(prefs.composerMenu, available, id));
  }

  /** 追加したコマンドは外れる */
  function resetMenu() {
    prefs.setComposerMenu({ order: [], hidden: [] });
  }
</script>

<SortableList
  items={items}
  getId={(x) => x.entry.id}
  getLabel={(x) => x.entry.label}
  onmove={reorder}
  removable={(x) => composerMenuRemovable(x.entry)}
  onremove={remove}
  class="composer-menu-settings-list"
>
  {#snippet row(x, s)}
    <SettingRow
      name={x.entry.label}
      description={x.entry.source ?? (x.entry.kind === 'command' ? 'コマンド' : undefined)}
      icon={x.entry.icon ?? Puzzle}
      deleting={s.deleting}
      ondelete={s.canRemove ? s.remove : undefined}
      deleteLabel="{x.entry.label} をメニューから外す"
    >
      {#snippet control()}
        <Toggle checked={!x.hidden} label="{x.entry.label} を「＋」メニューに表示" onchange={(on) => setShown(x.entry.id, on)} />
      {/snippet}
    </SettingRow>
  {/snippet}
</SortableList>

<div class="setting-list-actions">
  <span class="setting-list-add">
    <Button icon={Plus} aria-haspopup="menu" aria-expanded={pickerOpen} onclick={() => (pickerOpen = !pickerOpen)}>コマンドを追加</Button>
    {#if pickerOpen}
      <Menu class="setting-list-picker scroll" label="追加するコマンド" onclose={() => (pickerOpen = false)}>
        {#each addable as c (c.id)}
          <MenuItem class="composer-menu-settings-pick" icon={c.icon ?? Puzzle} onclick={() => add(c.id)}>
            {c.label}{#if c.source}<span class="muted setting-list-source"> · {c.source}</span>{/if}
          </MenuItem>
        {:else}
          <p class="muted setting-list-none">追加できるコマンドはありません</p>
        {/each}
      </Menu>
    {/if}
  </span>
  <Button icon={RotateCcw} onclick={resetMenu}>項目を既定に戻す</Button>
</div>
