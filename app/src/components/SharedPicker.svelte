<script lang="ts">
  import Modal from '@3pino/ui-kit-web/Modal.svelte';
  import { sharedApi, sharedUrl } from '../lib/transport/shared';
  import type { SharedEntry } from '../lib/protocol/SharedEntry';
  import { parentOf } from '../lib/sharedPath';
  import { isAndroid, isTauri } from '../lib/platform';
  import { vibrate } from '../lib/haptics';
  import {
    canStartAndroidDeferredDrag,
    listenAndroidDragEnd,
    listenAndroidHover,
    listenAndroidOwnDrop,
    markDraggingElement,
    readyAndroidDrag,
    startAndroidDeferredDrag,
    startAndroidDrag,
  } from '../lib/androidDnd';
  import { DragAnimator, measureElementDragMetrics } from '../lib/dragAnim';
  import { ui } from '../lib/stores/ui.svelte';

  // プラグインの ui.pickSharedFiles の画面（共有フォルダの一覧から選ぶ）。選んだら ondone に項目を、取り消しは null を渡す。
  // 一覧は共有フォルダの API（sharedApi.list）をそのまま使う。見た目は既存の部品と design のクラス
  let {
    multiple = false,
    folderOnly = false,
    ondone,
  }: { multiple?: boolean; folderOnly?: boolean; ondone: (picked: SharedEntry[] | null) => void } = $props();

  let path = $state('');
  let entries = $state<SharedEntry[]>([]);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let picked = $state<SharedEntry[]>([]);
  let seq = 0;

  async function load(p: string): Promise<void> {
    const my = ++seq;
    loading = true;
    error = null;
    try {
      const list = await sharedApi.list(p);
      if (my !== seq) return;
      entries = [...list].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'ja') : a.kind === 'dir' ? -1 : 1));
      path = p;
    } catch (e) {
      if (my !== seq) return;
      error = e instanceof Error ? e.message : String(e);
    } finally {
      if (my === seq) loading = false;
    }
  }

  // 初めの一覧
  void load('');

  function isPicked(e: SharedEntry): boolean {
    return picked.some((x) => x.path === e.path);
  }

  // 選ぶのを足していく（複数・フォルダだけ）か、1 件で決める（単一のファイル）
  const toggling = $derived(multiple || folderOnly);

  function choose(e: SharedEntry): void {
    if (toggling) {
      picked = isPicked(e) ? picked.filter((x) => x.path !== e.path) : [...picked, e];
    } else {
      ondone([e]);
    }
  }

  function confirmPicked(): void {
    ondone(picked);
  }

  function up(): void {
    if (path !== '') void load(parentOf(path));
  }

  function cancel(): void {
    ondone(null);
  }

  const pickerDragAnim = new DragAnimator();
  let dragTimer: ReturnType<typeof setTimeout> | null = null;
  let dragCandidate: { url: string; name: string; mime: string | null; size: number; el: HTMLElement; x: number; y: number } | null = null;
  let pickerDragActive = false;
  let pickerDragSeq = 0;
  let pickerDragOsStarted = false;
  let pickerSelfDropped = false;
  let pickerLastPos = { x: 0, y: 0 };
  let pickerTouchSeq = 0;
  let pressTouchId: number | null = null;
  let suppressClick = false;
  let pickerListenersReady = false;
  let pickerDestroyed = false;
  let unlistenPickerHover: (() => void) | null = null;
  let unlistenPickerOwnDrop: (() => void) | null = null;
  let unlistenPickerDragEnd: (() => void) | null = null;

  const esc = (s: string): string =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function pickerCardLabel(name: string): string {
    const dot = name.lastIndexOf('.');
    if (dot > 0 && dot < name.length - 1) {
      return `<span class="file-explorer-name-stem">${esc(name.slice(0, dot))}</span><span class="file-explorer-name-ext">${esc(name.slice(dot))}</span>`;
    }
    return `<span class="file-explorer-name-stem">${esc(name)}</span>`;
  }
  const PICKER_FILE_ICON =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/></svg>';

  function findTouch(list: TouchList | undefined, id: number | null): Touch | null {
    if (!list || id === null) return null;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item && item.identifier === id) return item;
    }
    return null;
  }

  function clearPickerDragState(): void {
    pickerDragActive = false;
    pickerDragOsStarted = false;
  }

  function finishPickerDragBack(pos: { x: number; y: number }, seq: number): void {
    void pickerDragAnim.dropBack(pos).finally(() => {
      if (pickerDragSeq === seq) markDraggingElement(null);
    });
  }

  function ensurePickerDragListeners(): void {
    if (pickerListenersReady || !isAndroid() || !isTauri()) return;
    pickerListenersReady = true;
    void listenAndroidHover((ev) => {
      if (!pickerDragActive || !ev.own || ev.dragId) return;
      pickerDragOsStarted = true;
      if (ev.position) {
        pickerLastPos = ev.position;
        pickerDragAnim.move(ev.position.x, ev.position.y);
      }
    }).then((u) => {
      if (pickerDestroyed) u();
      else unlistenPickerHover = u;
    }).catch(() => {});
    void listenAndroidOwnDrop((ev) => {
      if (!pickerDragActive || ev.dragId !== '') return;
      const seq = pickerDragSeq;
      const pos = ev.position ?? pickerLastPos;
      pickerSelfDropped = true;
      clearPickerDragState();
      finishPickerDragBack(pos, seq);
    }).then((u) => {
      if (pickerDestroyed) u();
      else unlistenPickerOwnDrop = u;
    }).catch(() => {});
    void listenAndroidDragEnd((ev) => {
      if (ev.dragId !== '') return;
      if (pickerSelfDropped) {
        pickerSelfDropped = false;
        clearPickerDragState();
        return;
      }
      if (!pickerDragActive) return;
      const seq = pickerDragSeq;
      const pos = pickerLastPos;
      clearPickerDragState();
      if (!ev.accepted && document.visibilityState === 'visible' && document.hasFocus()) {
        finishPickerDragBack(pos, seq);
      } else {
        pickerDragAnim.reset();
        markDraggingElement(null);
      }
    }).then((u) => {
      if (pickerDestroyed) u();
      else unlistenPickerDragEnd = u;
    }).catch(() => {});
  }

  function startPickerDrag(
    picked: { url: string; name: string; mime: string | null; size: number; el: HTMLElement; x: number; y: number },
    expectedTouchSeq: number,
  ): void {
    const ready = readyAndroidDrag(picked.url);
    if (!ready && !canStartAndroidDeferredDrag(picked.url, picked.size, false)) return;
    suppressClick = true;
    vibrate(10);
    ensurePickerDragListeners();
    const mySeq = ++pickerDragSeq;
    pickerDragActive = true;
    pickerDragOsStarted = false;
    pickerSelfDropped = false;
    pickerLastPos = { x: picked.x, y: picked.y };
    markDraggingElement(picked.el);
    const cardMetrics = measureElementDragMetrics(picked.el, null);
    pickerDragAnim.grab({
      x: picked.x,
      y: picked.y,
      mode: 'touch',
      sources: [picked.el],
      draggingClass: 'is-dragging',
      iconHtml: PICKER_FILE_ICON,
      labelHtml: pickerCardLabel(picked.name),
      many: false,
      metrics: cardMetrics,
      nativeCard: true,
    });
    const onStartFail = (err: string) => {
      if (pickerDragSeq !== mySeq || pickerTouchSeq !== expectedTouchSeq || !pickerDragActive) return;
      clearPickerDragState();
      pickerDragAnim.reset();
      markDraggingElement(null);
      ui.toast(`ドラッグを開始できませんでした: ${err}`, 'error');
    };
    if (ready) {
      void startAndroidDrag(ready, picked.url, undefined, cardMetrics).then((res) => {
        if (!res.ok) onStartFail(res.error);
      });
      return;
    }
    let toastId: number | null = null;
    const dismissToast = () => {
      if (toastId !== null) {
        const id = toastId;
        toastId = null;
        ui.dismiss(id);
      }
    };
    void startAndroidDeferredDrag(
      [{ url: picked.url, name: picked.name, mime: picked.mime, size: picked.size }],
      {
        begin: () => pickerDragActive && pickerDragSeq === mySeq && pickerTouchSeq === expectedTouchSeq,
        ...(cardMetrics ? { cardMetrics } : {}),
        onDownloadStart: (name, cancel) => {
          dismissToast();
          toastId = ui.toast(
            `ダウンロード中: ${name}`,
            'info',
            {
              label: '取り消す',
              run: () => {
                dismissToast();
                cancel();
              },
            },
            null,
          );
        },
        onDownloadEnd: dismissToast,
        onDownloadError: (_name, err) => {
          dismissToast();
          ui.toast(`ドラッグできませんでした: ${err}`, 'error');
        },
      },
    ).then((res) => {
      if (!res.ok) onStartFail(res.error);
    });
  }

  function clearPressTimer(): void {
    if (dragTimer) clearTimeout(dragTimer);
    dragTimer = null;
  }

  function onRowTouchStart(ev: TouchEvent, e: SharedEntry): void {
    if (!isAndroid() || !isTauri()) return;
    if ((ev.touches?.length ?? 0) === 1 && (pickerDragActive || pickerDragAnim.isActive)) {
      // Recover cleanly if a previous OS drag ended without emitting dnd_own_drop / dnd_drag_ended.
      pickerDragSeq++;
      clearPickerDragState();
      pickerSelfDropped = false;
      pickerDragAnim.reset();
      markDraggingElement(null);
    }
    if (ev.touches.length > 1) {
      clearPressTimer();
      dragCandidate = null;
      pickerTouchSeq++;
      if (pickerDragActive && !pickerDragOsStarted) {
        const seq = pickerDragSeq;
        const pos = pickerLastPos;
        clearPickerDragState();
        finishPickerDragBack(pos, seq);
      }
      return;
    }
    if (ev.touches.length !== 1) return;
    const t = ev.touches[0];
    const el = ev.currentTarget;
    if (!t || !(el instanceof HTMLElement)) return;
    suppressClick = false;
    pressTouchId = typeof t.identifier === 'number' ? t.identifier : null;
    const expectedTouchSeq = ++pickerTouchSeq;
    const url = sharedUrl(e.path);
    const size = typeof e.size === 'number' && Number.isFinite(e.size) && e.size >= 0 ? e.size : -1;
    dragCandidate = { url, name: e.name, mime: e.mime ?? null, size, el, x: t.clientX, y: t.clientY };
    ensurePickerDragListeners();
    clearPressTimer();
    dragTimer = setTimeout(() => {
      dragTimer = null;
      const picked = dragCandidate;
      dragCandidate = null;
      if (!picked) return;
      startPickerDrag(picked, expectedTouchSeq);
    }, 450);
  }

  function onRowTouchMove(ev: TouchEvent): void {
    const t = pressTouchId !== null ? findTouch(ev.touches, pressTouchId) : ev.touches[0];
    if (pressTouchId !== null && !t) return;
    if (pickerDragActive) {
      if (ev.cancelable) ev.preventDefault();
      if (t) {
        pickerLastPos = { x: t.clientX, y: t.clientY };
        pickerDragAnim.move(t.clientX, t.clientY);
      }
      return;
    }
    if (!dragCandidate || !t) return;
    if (Math.hypot(t.clientX - dragCandidate.x, t.clientY - dragCandidate.y) > 8) {
      clearPressTimer();
      dragCandidate = null;
    }
  }

  function onRowTouchEnd(ev: TouchEvent): void {
    if (pressTouchId !== null && ev.changedTouches?.length) {
      if (!findTouch(ev.changedTouches, pressTouchId)) return;
    } else if (ev.touches.length > 0) {
      return;
    }
    pressTouchId = null;
    clearPressTimer();
    dragCandidate = null;
    if (pickerDragActive && !pickerDragOsStarted) {
      pickerTouchSeq++;
      const seq = pickerDragSeq;
      const pos = pickerLastPos;
      clearPickerDragState();
      finishPickerDragBack(pos, seq);
      if (ev.cancelable) ev.preventDefault();
    }
  }

  function onRowTouchCancel(ev: TouchEvent): void {
    if (pressTouchId !== null && ev.changedTouches?.length) {
      if (!findTouch(ev.changedTouches, pressTouchId)) return;
    }
    pressTouchId = null;
    clearPressTimer();
    dragCandidate = null;
  }

  function onRowClick(e: SharedEntry): void {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    choose(e);
  }

  $effect(() => {
    pickerDestroyed = false;
    const onReset = () => {
      if (pickerDragActive || pickerDragAnim.isActive) {
        pickerDragSeq++;
        clearPickerDragState();
        pickerSelfDropped = false;
        pickerDragAnim.reset();
        markDraggingElement(null);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onReset();
    };
    window.addEventListener('resize', onReset);
    window.addEventListener('orientationchange', onReset);
    window.addEventListener('blur', onReset);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      pickerDestroyed = true;
      clearPressTimer();
      dragCandidate = null;
      window.removeEventListener('resize', onReset);
      window.removeEventListener('orientationchange', onReset);
      window.removeEventListener('blur', onReset);
      document.removeEventListener('visibilitychange', onVisibility);
      if (pickerDragActive) markDraggingElement(null);
      clearPickerDragState();
      pickerDragAnim.destroy();
      unlistenPickerHover?.();
      unlistenPickerOwnDrop?.();
      unlistenPickerDragEnd?.();
      unlistenPickerHover = null;
      unlistenPickerOwnDrop = null;
      unlistenPickerDragEnd = null;
      pickerListenersReady = false;
    };
  });

  // D3: Svelte binds ontouchmove as passive, so register non-passive touchmove to block scroll during drag.
  function nonPassiveTouchMove(node: HTMLElement) {
    node.addEventListener('touchmove', onRowTouchMove, { passive: false });
    return {
      destroy() {
        node.removeEventListener('touchmove', onRowTouchMove);
      },
    };
  }
</script>

<Modal title="共有フォルダから選択" width={520} onclose={cancel}>
  <div class="shared-picker">
    <div class="shared-picker-bar">
      <button type="button" class="btn" disabled={path === ''} onclick={up}>上へ</button>
      <span class="shared-picker-path muted">{path === '' ? '共有フォルダ' : path}</span>
    </div>

    {#if error}
      <p class="shared-picker-status muted" role="alert">一覧を読めませんでした: {error}</p>
    {:else if loading}
      <p class="shared-picker-status muted">読み込み中…</p>
    {:else if entries.length === 0}
      <p class="shared-picker-status muted">ここにはまだ何もありません</p>
    {:else}
      <ul class="shared-picker-list scroll">
        {#each entries as e (e.path)}
          <li>
            {#if e.kind === 'dir'}
              <button type="button" class="btn ghost shared-picker-row" onclick={() => void load(e.path)}>{e.name}/</button>
              {#if folderOnly}
                <button type="button" class="btn" aria-pressed={isPicked(e)} onclick={() => choose(e)}>{isPicked(e) ? '選択中' : '選択'}</button>
              {/if}
            {:else if !folderOnly}
              <button
                type="button"
                class="btn ghost shared-picker-row"
                aria-pressed={toggling ? isPicked(e) : undefined}
                onclick={() => onRowClick(e)}
                ontouchstart={(ev) => onRowTouchStart(ev, e)}
                use:nonPassiveTouchMove
                ontouchend={onRowTouchEnd}
                ontouchcancel={onRowTouchCancel}
              >{e.name}</button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    <div class="shared-picker-actions">
      <button type="button" class="btn" onclick={cancel}>取り消す</button>
      {#if toggling}
        <button type="button" class="btn primary" disabled={picked.length === 0} onclick={confirmPicked}>選択（{picked.length}）</button>
      {/if}
    </div>
  </div>
</Modal>

<style>
  .shared-picker {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .shared-picker-bar {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-width: 0;
  }
  .shared-picker-path {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .shared-picker-list {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 320px;
  }
  .shared-picker-list li {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .shared-picker-row {
    flex: 1;
    justify-content: flex-start;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .shared-picker-status {
    margin: 0;
  }
  .shared-picker-actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-3);
  }
</style>
