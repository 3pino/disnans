<script lang="ts">
  import MessagesSquare from '@lucide/svelte/icons/messages-square';
  import Reply from '@lucide/svelte/icons/reply';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import X from '@lucide/svelte/icons/x';
  import { SEND_TEXT } from '../lib/sendOutcome';
  import AuthorAvatar from './AuthorAvatar.svelte';
  import ReplyQuote from './ReplyQuote.svelte';
  import Markdown from './Markdown.svelte';
  import Attachments from './Attachments.svelte';
  import Reactions from './Reactions.svelte';
  import EmojiPicker from './EmojiPicker.svelte';
  import MessageInput from './MessageInput.svelte';
  import FormatBar from './FormatBar.svelte';
  import ActionSheet from './ActionSheet.svelte';
  import MessageCard from './MessageCard.svelte';
  import Button from '@3pino/ui-kit-web/Button.svelte';
  import IconButton from '@3pino/ui-kit-web/IconButton.svelte';
  import Icon from '@3pino/ui-kit-web/Icon.svelte';
  import type { Message } from '../lib/protocol/Message';
  import type { PendingMessage } from '../lib/stores/timeline.svelte';
  import { client } from '../lib/stores/client.svelte';
  import { authorOf } from '../lib/author';
  import { ui } from '../lib/stores/ui.svelte';
  import { reply } from '../lib/stores/reply.svelte';
  import { prefs } from '../lib/stores/prefs.svelte';
  import { enterComboLabel, sendCombos } from '../lib/enterKeys';
  import { formatFull, formatStamp, formatTime } from '../lib/format';
  import { QUICK_REACTIONS } from '../lib/emoji';
  import { mentionIds, treeOfMessage } from '../lib/markdown';
  import { resolveMessageActions, type MessageActionContext } from '../lib/messageActions.svelte';
  import { registerCoreMessageActions, removeMessage } from '../lib/messageActionsCore';
  import { timelinePanels } from '../lib/stores/timelinePanel.svelte';
  import { editHandoff } from '../lib/updateRestart/handoff.svelte';
  import { atScrollEnd, swipeAxis, swipeOffset, swipeProgress, swipeTriggered, type SwipeAxis } from '@3pino/app-kit-web/core/swipe';
  import { vibrate } from '../lib/haptics';
  import { isAndroid, isTauri } from '../lib/platform';
  import {
    canStartAndroidDeferredDrag,
    listenAndroidDragEnd,
    listenAndroidHover,
    listenAndroidOwnDrop,
    markDraggingElement,
    startAndroidDeferredDrag,
  } from '../lib/androidDnd';
  import { DragAnimator, measureElementDragMetrics } from '../lib/dragAnim';
  import { attachTouchDragCard } from '../lib/dragCardImage';
  import { isImage } from '../lib/fileLink';

  let {
    message,
    grouped = false,
    replied = false,
  }: {
    message: Message | PendingMessage;
    grouped?: boolean;
    /** このメッセージへの返信が一覧にあるか（一覧の中でまとめて判定して渡す） */
    replied?: boolean;
  } = $props();

  /** アイコンの大きさ（px） */
  const AVATAR_LIST_PX = 28;

  /** 表示の仕方（一覧のみ。吹き出しは撤去） */
  const pending = $derived('client_id' in message ? (message as PendingMessage) : null);
  /** 投稿者の表示（ボットなら名前とプラグインのアイコン） */
  const author = $derived(authorOf(message, client.users));
  const mentionsMe = $derived(!!client.me && mentionIds(treeOfMessage(message)).includes(client.me.id));
  const editing = $derived(ui.editing === message.id && !pending && !message.card);
  /** 返信できるか（同じ場所のメッセージに返信する） */
  const canReply = $derived(!pending);
  /** 左へのスワイプで返信できるか（メニューの「返信」と同じ） */
  const canSwipe = $derived(canReply && !editing);

  // メッセージの操作（長押しのメニュー・ホバーのツールバー）。本体の項目もプラグインの項目も、同じ登録簿から並べる
  registerCoreMessageActions();
  const actionCtx = $derived<MessageActionContext>({ message: message as Message });
  const menuActions = $derived(pending ? [] : resolveMessageActions(actionCtx, 'menu'));
  const toolbarActions = $derived(pending ? [] : resolveMessageActions(actionCtx, 'toolbar'));
  /** 本文の末尾（インライン）に「返信あり」のアイコンを出す。本文がなければ（カード・添付だけ）下に単独で出す */
  const repliedShown = $derived(replied && !pending);
  const repliedInline = $derived(repliedShown && !message.card && message.body.length > 0);

  /** 一覧のとき、名前と時刻（ヘッダー）を出しているか。アイコンを押すと出し入れする（既定は隠す）。画面全体で1つだけ（ui.headerMessage） */
  const headerShown = $derived(ui.headerMessage === message.id);
  /** アイコンで名前と時刻を出し入れできるか（一覧のグループ先頭の発言だけ） */
  const headerToggle = $derived(!grouped);

  let picker = $state<DOMRect | null>(null);
  let sheet = $state(false);
  let editor: MessageInput | undefined = $state();
  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  let pressFired = false;
  let pressTouchId: number | null = null;
  let dragCandidate: { url: string; name: string; mime: string | null; size: number; el: HTMLElement; x: number; y: number } | null = null;
  let rowEl: HTMLElement | undefined = $state();
  const ANDROID_DRAG_DISTANCE = 10;
  const chatDragAnim = new DragAnimator();
  let chatDragActive = false;
  let chatDragSeq = 0;
  let chatDragOsStarted = false;
  let chatDragMoved = false;
  let chatDragStartPos: { x: number; y: number } | null = null;
  let chatSelfDropped = false;
  let chatLastPos = { x: 0, y: 0 };
  let chatTouchSeq = 0;
  let chatListenersReady = false;
  let chatDestroyed = false;
  let unlistenChatHover: (() => void) | null = null;
  let unlistenChatOwnDrop: (() => void) | null = null;
  let unlistenChatDragEnd: (() => void) | null = null;

  const esc = (s: string): string =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function chatCardLabel(name: string): string {
    const dot = name.lastIndexOf('.');
    if (dot > 0 && dot < name.length - 1) {
      return `<span class="file-explorer-name-stem">${esc(name.slice(0, dot))}</span><span class="file-explorer-name-ext">${esc(name.slice(dot))}</span>`;
    }
    return `<span class="file-explorer-name-stem">${esc(name)}</span>`;
  }
  function chatCardIcon(name: string, mime: string | null): string {
    if (isImage(name, mime)) {
      return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>';
    }
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/></svg>';
  }
  function clearChatDragState(): void {
    chatDragActive = false;
    chatDragOsStarted = false;
    chatDragMoved = false;
    chatDragStartPos = null;
  }
  function finishChatDragBack(pos: { x: number; y: number }): void {
    // 戻る動きは要素そのものを動かすので、薄い表示は先にやめる（動きの後に外すと、最後に濃さが変わる）
    markDraggingElement(null);
    void chatDragAnim.dropBack(pos);
  }
  function ensureChatDragListeners(): void {
    if (chatListenersReady || !isAndroid() || !isTauri()) return;
    chatListenersReady = true;
    void listenAndroidHover((ev) => {
      if (!chatDragActive || !ev.own || ev.dragId) return;
      chatDragOsStarted = true;
      if (ev.position) {
        chatLastPos = ev.position;
        if (
          chatDragStartPos &&
          Math.hypot(ev.position.x - chatDragStartPos.x, ev.position.y - chatDragStartPos.y) >= ANDROID_DRAG_DISTANCE
        ) {
          chatDragMoved = true;
        }
        chatDragAnim.move(ev.position.x, ev.position.y);
      }
    }).then((u) => {
      if (chatDestroyed) u();
      else unlistenChatHover = u;
    }).catch(() => {});
    void listenAndroidOwnDrop((ev) => {
      if (!chatDragActive || ev.dragId !== '') return;
      const pos = ev.position ?? chatLastPos;
      const rotated = ev.rotated === true;
      const moved =
        !rotated &&
        (ev.moved === true ||
          chatDragMoved ||
          (chatDragStartPos !== null &&
            Math.hypot(pos.x - chatDragStartPos.x, pos.y - chatDragStartPos.y) >= ANDROID_DRAG_DISTANCE));
      chatSelfDropped = true;
      clearChatDragState();
      finishChatDragBack(pos);
      // Lifting without moving opens the action sheet (same as previous long-press).
      // Rotating while holding returns the card without opening the sheet or moving.
      if (!moved && !rotated) sheet = true;
    }).then((u) => {
      if (chatDestroyed) u();
      else unlistenChatOwnDrop = u;
    }).catch(() => {});
    void listenAndroidDragEnd((ev) => {
      if (ev.dragId !== '') return;
      if (chatSelfDropped) {
        chatSelfDropped = false;
        clearChatDragState();
        return;
      }
      if (!chatDragActive) return;
      const pos = chatLastPos;
      clearChatDragState();
      if (!ev.accepted && document.visibilityState === 'visible' && document.hasFocus()) {
        finishChatDragBack(pos);
      } else {
        chatDragAnim.reset();
        markDraggingElement(null);
      }
    }).then((u) => {
      if (chatDestroyed) u();
      else unlistenChatDragEnd = u;
    }).catch(() => {});
  }

  function startChatDrag(
    picked: { url: string; name: string; mime: string | null; size: number; el: HTMLElement; x: number; y: number },
    expectedTouchSeq: number,
  ): void {
    // Do not show a card for undraggable items (e.g. >100 MiB attachments or unsupported URLs).
    if (!canStartAndroidDeferredDrag(picked.url, picked.size, false)) {
      sheet = true;
      return;
    }
    resetSwipe();
    ensureChatDragListeners();
    const mySeq = ++chatDragSeq;
    chatDragActive = true;
    chatDragOsStarted = false;
    chatDragMoved = false;
    chatSelfDropped = false;
    chatDragStartPos = { x: picked.x, y: picked.y };
    chatLastPos = { x: picked.x, y: picked.y };
    markDraggingElement(picked.el);
    const metricTextEl =
      picked.el.querySelector('.attachment-file-name, .file-link-card-name') ??
      (picked.el.matches('.attachment-file, .file-link-card') ? picked.el : null) ??
      rowEl?.querySelector('.attachment-file-name, .file-link-card-name') ??
      null;
    const metricIconEl =
      picked.el.querySelector('svg') ??
      rowEl?.querySelector('.attachment-file svg, .file-link-card svg') ??
      null;
    const iconHtml = chatCardIcon(picked.name, picked.mime);
    const cardMetrics = attachTouchDragCard(measureElementDragMetrics(metricTextEl, metricIconEl), {
      iconHtml,
      label: picked.name,
      many: false,
      x: picked.x,
    });
    chatDragAnim.grab({
      x: picked.x,
      y: picked.y,
      mode: 'touch',
      sources: [picked.el],
      draggingClass: 'is-dragging',
      iconHtml,
      labelHtml: chatCardLabel(picked.name),
      many: false,
      metrics: cardMetrics,
      nativeCard: true,
    });
    const onStartFail = (err: string) => {
      // Skip toast and keep dropBack intact if the user already lifted or started another gesture.
      if (chatDragSeq !== mySeq || chatTouchSeq !== expectedTouchSeq || !chatDragActive) return;
      clearChatDragState();
      chatDragAnim.reset();
      markDraggingElement(null);
      ui.toast(`ドラッグを開始できませんでした: ${err}`, 'error');
    };
    // Start immediately with an opaque DndContentProvider URI so the drag card appears
    // on long-press without waiting for download; bytes only transfer if another app drops.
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
        begin: () => chatDragActive && chatDragSeq === mySeq && chatTouchSeq === expectedTouchSeq,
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

  // ---- スワイプ（左へ動かして返信）。指の追跡は非リアクティブに持ち、描画に要る値だけ state にする ----
  let swipeFrom: { x: number; y: number } | null = null;
  let swipeAxisNow: SwipeAxis | null = null;
  /** 指を置いたのが、横スクロールする画像の行の上なら、その行 */
  let swipeRow: HTMLElement | null = null;
  /** 行の前回の scrollLeft（動いているあいだは、まだ行のスクロール） */
  let swipeRowLeft = 0;
  /** 指が開始点から横へ動いた量（左が負） */
  let dragDx = $state(0);
  let swiping = $state(false);
  const swipeX = $derived(swipeOffset(dragDx));
  const armed = $derived(swipeTriggered(dragDx));

  function toggleHeader() {
    // 出していたものを消して、このメッセージのヘッダーだけを出す（同じものなら消す）
    ui.headerMessage = headerShown ? null : message.id;
  }

  function onGutterKeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    toggleHeader();
  }

  /** このメッセージへの返信を始める（入力欄の上に返信先を出す） */
  function startReply() {
    if (canReply) reply.set(message as Message);
  }

  function saveEdit() {
    if (!editor) return;
    const body = editor.getBody();
    if (body === message.body) {
      ui.editing = null;
      return;
    }
    // 添付は本文のリンクなので、本文が空になれば（リンクも消えれば）メッセージを消す
    if (!body) {
      ui.editing = null;
      void removeMessage(message as Message);
      return;
    }
    client.editMessage(message, body);
    ui.editing = null;
  }

  /** 項目を実行する。例外は握りつぶさずトーストで表示する */
  async function runAction(a: { label: string; run: (anchor: DOMRect, openPicker: (anchor: DOMRect) => void) => void | Promise<void> }, anchor: DOMRect) {
    try {
      await a.run(anchor, (r) => (picker = r));
    } catch (e) {
      ui.toast(`「${a.label}」に失敗しました: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  }

  /** このメッセージを起点にした返信のツリーを、パネルに開く */
  function openReplyTree() {
    timelinePanels.openReplyTree(message);
  }

  function startPress(e: TouchEvent) {
    if (e.touches.length > 1) {
      cancelPress();
      dragCandidate = null;
      chatTouchSeq++;
      if (chatDragActive && !chatDragOsStarted) {
        const pos = chatLastPos;
        clearChatDragState();
        finishChatDragBack(pos);
      }
      return;
    }
    if (pending || editing || e.touches.length !== 1) return;
    pressFired = false;
    dragCandidate = null;
    const expectedTouchSeq = ++chatTouchSeq;
    const t = e.touches[0];
    if (isAndroid() && isTauri() && t && e.target instanceof Element) {
      const target = e.target.closest<HTMLElement>('[data-drag-url]');
      const url = target?.dataset.dragUrl;
      const name = target?.dataset.dragName;
      if (target && url && name) {
        const rawSize = Number(target.dataset.dragSize);
        const mime = target.dataset.dragMime?.trim() || null;
        const size = Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : -1;
        dragCandidate = { url, name, mime, size, el: target, x: t.clientX, y: t.clientY };
        ensureChatDragListeners();
      }
    }
    pressTimer = setTimeout(() => {
      pressTimer = null;
      pressFired = true;
      vibrate(10);
      // On Android draggable attachments, start the OS drag card immediately on long-press.
      if (dragCandidate) {
        const picked = dragCandidate;
        dragCandidate = null;
        startChatDrag(picked, expectedTouchSeq);
        return;
      }
      sheet = true;
    }, 450);
  }
  function cancelPress() {
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = null;
  }
  function endPress(e: TouchEvent) {
    cancelPress();
    if (chatDragActive && !chatDragOsStarted) {
      // Finger lifted before OS drag took over (Android sends touchcancel on takeover).
      chatTouchSeq++;
      const pos = chatLastPos;
      const openSheet = !chatDragMoved;
      clearChatDragState();
      finishChatDragBack(pos);
      pressFired = false;
      if (e.cancelable) e.preventDefault();
      if (openSheet) sheet = true;
      return;
    }
    dragCandidate = null;
    // 長押しで開いたシートを、指を離したときのクリックで閉じないようにする
    if (pressFired && e.cancelable) e.preventDefault();
    pressFired = false;
  }

  function resetSwipe() {
    swipeFrom = null;
    swipeAxisNow = null;
    swipeRow = null;
    swiping = false;
    dragDx = 0;
  }

  function findTouch(list: TouchList | undefined, id: number | null): Touch | null {
    if (!list || id === null) return null;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item && item.identifier === id) return item;
    }
    return null;
  }

  function onTouchStart(e: TouchEvent) {
    if ((e.touches?.length ?? 0) === 1 && (chatDragActive || chatDragAnim.isActive)) {
      // Recover cleanly if a previous OS drag ended without emitting dnd_own_drop / dnd_drag_ended.
      chatDragSeq++;
      clearChatDragState();
      chatSelfDropped = false;
      chatDragAnim.reset();
      markDraggingElement(null);
    }
    startPress(e);
    const t = e.touches[0];
    if (e.touches.length === 1 && t) {
      pressTouchId = typeof t.identifier === 'number' ? t.identifier : null;
    }
    // 画像の行の上では、行が右の端まで動くまでは、横の動きを行の横スクロールに譲る（onTouchMove）
    swipeRow = e.target instanceof Element ? e.target.closest<HTMLElement>('.attachment-images, .embed-row') : null;
    swipeRowLeft = swipeRow?.scrollLeft ?? 0;
    swipeFrom = e.touches.length === 1 && t && canSwipe ? { x: t.clientX, y: t.clientY } : null;
    swipeAxisNow = null;
    dragDx = 0;
    swiping = false;
  }

  function onTouchMove(e: TouchEvent) {
    const t = pressTouchId !== null ? findTouch(e.touches, pressTouchId) : e.touches[0];
    if (pressTouchId !== null && !t) return;
    if (chatDragActive) {
      if (e.cancelable) e.preventDefault();
      if (t) {
        chatLastPos = { x: t.clientX, y: t.clientY };
        if (
          chatDragStartPos &&
          Math.hypot(t.clientX - chatDragStartPos.x, t.clientY - chatDragStartPos.y) >= ANDROID_DRAG_DISTANCE
        ) {
          chatDragMoved = true;
        }
        chatDragAnim.move(t.clientX, t.clientY);
      }
      return;
    }
    cancelPress();
    dragCandidate = null;
    if (!swipeFrom || e.touches.length !== 1 || !t) return;
    // 行がまだ右の端に着いていない（または今も動いている）あいだは、動きは行のスクロール。起点を今の位置に取り直し、端に着いてからさらに左へ動いたときだけ返信にする
    if (swipeRow && (!atScrollEnd(swipeRow) || swipeRow.scrollLeft !== swipeRowLeft)) {
      swipeRowLeft = swipeRow.scrollLeft;
      swipeFrom = { x: t.clientX, y: t.clientY };
      swipeAxisNow = null;
      swiping = false;
      dragDx = 0;
      return;
    }
    const dx = t.clientX - swipeFrom.x;
    const dy = t.clientY - swipeFrom.y;
    if (swipeAxisNow === null) {
      swipeAxisNow = swipeAxis(dx, dy);
      if (swipeAxisNow === null) return;
    }
    // 縦に動いたら（スクロール）スワイプにはしない
    if (swipeAxisNow !== 'x') return;
    swiping = true;
    dragDx = dx;
  }

  function onTouchEnd(e: TouchEvent) {
    if (pressTouchId !== null && e.changedTouches?.length) {
      if (!findTouch(e.changedTouches, pressTouchId)) return;
    } else if (e.touches.length > 0) {
      return;
    }
    pressTouchId = null;
    endPress(e);
    if (swipeAxisNow === 'x' && swipeTriggered(dragDx)) {
      vibrate(10);
      startReply();
    }
    resetSwipe();
  }

  function onTouchCancel(e: TouchEvent) {
    if (pressTouchId !== null && e.changedTouches?.length) {
      if (!findTouch(e.changedTouches, pressTouchId)) return;
    }
    pressTouchId = null;
    cancelPress();
    dragCandidate = null;
    resetSwipe();
  }

  // D3: Svelte binds ontouchmove as passive, so register non-passive touchmove to block scroll during drag.
  $effect(() => {
    const el = rowEl;
    if (!el) return;
    chatDestroyed = false;
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    const onReset = () => {
      if (chatDragActive || chatDragAnim.isActive) {
        chatDragSeq++;
        clearChatDragState();
        chatSelfDropped = false;
        chatDragAnim.reset();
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
      chatDestroyed = true;
      el.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('resize', onReset);
      window.removeEventListener('orientationchange', onReset);
      window.removeEventListener('blur', onReset);
      document.removeEventListener('visibilitychange', onVisibility);
      if (chatDragActive) markDraggingElement(null);
      clearChatDragState();
      chatDragAnim.destroy();
      unlistenChatHover?.();
      unlistenChatOwnDrop?.();
      unlistenChatDragEnd?.();
      unlistenChatHover = null;
      unlistenChatOwnDrop = null;
      unlistenChatDragEnd = null;
      chatListenersReady = false;
    };
  });

  $effect(() => {
    if (editing) queueMicrotask(() => editor?.focus());
  });

  // An update keeps the text being edited
  const messageId = $derived(message.id);
  let editSource: ReturnType<typeof editHandoff.connect> | undefined;
  $effect(() => {
    const input = editor;
    if (!editing || !input) return;
    const source = editHandoff.connect(messageId, () => input.getRawBody());
    editSource = source;
    return source.remove;
  });
</script>

{#snippet edited()}
  <span class="message-edited" title={message.edited_at ? formatFull(message.edited_at) : undefined}>（編集済み）</span>
{/snippet}

<!-- 返信を受けたメッセージの目印。押すと、そのメッセージを起点にした返信のツリーを開く -->
{#snippet repliedButton()}
  <button type="button" class="message-replied" aria-label="返信のツリーを開く" title="返信のツリーを開く" onclick={openReplyTree}
    ><MessagesSquare size={13} /></button
  >
{/snippet}

<!-- 本文の末尾に添えるもの（編集済み・返信あり）。本文の最後の行の右に続けて出る -->
{#snippet bodySuffix()}
  {#if message.edited_at}{@render edited()}{/if}
  {#if repliedInline}{@render repliedButton()}{/if}
{/snippet}

{#snippet timeTag(cls: string, text: string)}
  <time class={cls} datetime={new Date(message.created_at).toISOString()} title={formatFull(message.created_at)}>{text}</time>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={rowEl}
  class="message-item"
  class:message-item-grouped={grouped}
  class:message-item-pending={!!pending}
  class:message-item-failed={pending?.failed}
  class:message-item-mentioned={mentionsMe}
  class:message-item-editing={editing}
  class:message-item-swiping={swiping}
  class:message-item-armed={armed}
  data-id={message.id}
  ontouchstart={onTouchStart}
  ontouchend={onTouchEnd}
  ontouchcancel={onTouchCancel}
  oncontextmenu={(e) => {
    if (ui.isMobile && !pending) {
      e.preventDefault();
      if (chatDragActive) return;
      // L5: WebView contextmenu (~400ms) can beat our 450ms timer; start drag card immediately instead of opening sheet.
      if (dragCandidate) {
        cancelPress();
        pressFired = true;
        vibrate(10);
        const picked = dragCandidate;
        dragCandidate = null;
        startChatDrag(picked, chatTouchSeq);
        return;
      }
      sheet = true;
    }
  }}
>
  <!-- 一覧の先頭の発言のアイコンは、押すと名前と時刻を出し入れする（長押しとスワイプは上のタッチ処理で扱う） -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      class="message-gutter"
      class:message-gutter-toggle={headerToggle}
      role={headerToggle ? 'button' : undefined}
      tabindex={headerToggle ? 0 : undefined}
      aria-pressed={headerToggle ? headerShown : undefined}
      aria-label={headerToggle ? '名前と時刻を表示' : undefined}
      onclick={headerToggle ? toggleHeader : undefined}
      onkeydown={headerToggle ? onGutterKeydown : undefined}
    >
      {#if grouped}
        <!-- 一覧の続きの発言は、ホバーしたときだけ左に時刻を出す -->
        {@render timeTag('message-hover-time', formatTime(message.created_at))}
      {:else}
        <AuthorAvatar {author} user={client.user(message.author_id)} id={message.author_id} size={AVATAR_LIST_PX} />
      {/if}
    </div>

  <div class="message-column">
    {#if !grouped && headerShown}
      <div class="message-header">
        <span class="message-author">{author.name}</span>
        {#if author.isBot}<span class="message-bot-badge">BOT</span>{/if}
        {@render timeTag('message-time', formatStamp(message.created_at, ui.now))}
      </div>
    {/if}

    <div class="message-line">
      <!-- 本文と、その下の付属物（リアクション・カードなど）。スワイプではまとめて動く -->
      <div class="message-stack" style:transform="translateX({swipeX}px)">
        {#if editing}
          <div class="message-editor">
            <MessageInput
              bind:this={editor}
              initial={editHandoff.restored?.id === message.id ? editHandoff.restored.body : message.body}
              oninput={() => editSource?.typed()}
              onsubmit={saveEdit}
              oncancel={() => (ui.editing = null)}
            />
            {#if isAndroid() && prefs.formatButtons}
              <FormatBar active={editor?.activeFormat()} onformat={(kind) => editor?.format(kind)} />
            {/if}
          </div>
          <div class="message-edit-hint">
            {#if ui.isMobile}
              <Button onclick={() => (ui.editing = null)}>キャンセル</Button>
              <Button variant="primary" onclick={saveEdit}>保存</Button>
            {:else}
              {@const saveKey = sendCombos(prefs.enterKeys)[0]}
              <!-- 保存のキーは設定（入力欄のキー）の「送信」。なければボタンだけ -->
              Esc で<button type="button" class="message-link-button" onclick={() => (ui.editing = null)}>キャンセル</button>・{saveKey
                ? `${enterComboLabel(saveKey)} で`
                : ''}<button type="button" class="message-link-button" onclick={saveEdit}>保存</button>
            {/if}
          </div>
        {:else}
          {#if message.reply_to}
            <ReplyQuote {message} />
          {/if}
          {#if message.card}
            <!-- プラグインのセッションのカード -->
            <MessageCard card={message.card} />
          {:else if message.body}
            <div class="message-text selectable">
              <div class="message-body">
                <Markdown body={message.body} markdown={'markdown' in message ? message.markdown : undefined} suffix={message.edited_at || repliedInline ? bodySuffix : undefined} />
              </div>
            </div>
          {/if}
          {#if message.attachments.length > 0}
            <Attachments attachments={message.attachments} body={message.body} />
          {/if}
        {/if}

        {#if pending?.unknown}
          <div class="message-send-failed">
            {SEND_TEXT.unknown}
            <button
              type="button"
              class="message-link-button"
              onclick={() => client.timeline().discardPending(pending.client_id)}><X size={13} />{SEND_TEXT.dismissUnknown}</button
            >
          </div>
        {:else if pending?.failed}
          <div class="message-send-failed">
            {SEND_TEXT.failed}
            <button
              type="button"
              class="message-link-button"
              disabled={pending.cancelling}
              onclick={() => client.retry(pending.client_id)}><RefreshCw size={13} />{SEND_TEXT.retry}</button
            >
            <button
              type="button"
              class="message-link-button"
              disabled={pending.cancelling}
              onclick={() => client.discard(pending.client_id)}><X size={13} />{SEND_TEXT.discard}</button
            >
          </div>
        {/if}

        <Reactions {message} onaddclick={(r) => (picker = r)} />
      </div>

      {#if repliedShown && !repliedInline}
        <!-- 本文がないメッセージ（カード・添付だけ）は、本文の横には置けないので横に単独で出す -->
        <span class="message-replied-alone">{@render repliedButton()}</span>
      {/if}

    </div>
  </div>

  {#if canSwipe && !pending}
    <!-- スワイプで返信するときに、左の端に出る返信アイコン -->
    <span class="message-swipe-hint" aria-hidden="true" style:opacity={swipeProgress(dragDx)}><Reply size={16} /></span>
  {/if}

  {#if !pending && !editing}
    <div class="message-toolbar" role="toolbar" aria-label="メッセージの操作">
      {#each QUICK_REACTIONS.slice(0, 3) as e (e)}
        <IconButton class="message-toolbar-emoji" label="{e} でリアクション" onclick={() => client.toggleReaction(message as Message, e)}>{e}</IconButton>
      {/each}
      {#each toolbarActions as a (a.id)}
        <IconButton
          class={a.danger ? 'message-toolbar-delete' : ''}
          label={a.label}
          title={a.label}
          onclick={(e) => runAction(a, e.currentTarget.getBoundingClientRect())}
        >
          <Icon icon={a.icon ?? 'puzzle'} size={17} />
        </IconButton>
      {/each}
    </div>
  {/if}
</div>

{#if picker}
  <EmojiPicker
    anchor={picker}
    onpick={(e) => {
      client.toggleReaction(message, e);
      picker = null;
    }}
    onclose={() => (picker = null)}
  />
{/if}

{#if sheet}
  <ActionSheet
    onclose={() => (sheet = false)}
    reactions={QUICK_REACTIONS}
    onreact={(e) => client.toggleReaction(message, e)}
    onmorereactions={() => (picker = new DOMRect(window.innerWidth / 2 + 140, window.innerHeight / 3, 0, 0))}
    items={menuActions.map((a) => ({
      id: a.id,
      label: a.label,
      icon: a.icon ?? 'puzzle',
      danger: a.danger,
      run: () => runAction(a, new DOMRect(window.innerWidth / 2 + 140, window.innerHeight / 3, 0, 0)),
    }))}
  />
{/if}

<style>
  .message-item {
    position: relative;
    display: flex;
    gap: var(--space-6);
    padding: var(--space-3) var(--space-7) var(--space-2);
    margin-top: var(--space-3);
    /* 横方向の操作（スワイプで返信）は自分で受け、縦のスクロールはそのまま */
    touch-action: pan-y;
  }
  .message-item.message-item-grouped {
    margin-top: 0;
    padding-top: 1px;
  }
  .message-item:hover {
    background: color-mix(in oklch, var(--surface) 55%, transparent);
  }
  .message-item.message-item-mentioned {
    background: var(--mention-soft);
    box-shadow: inset 2px 0 0 var(--mention);
  }
  /* 返信の引用から飛んできたとき、少しのあいだ強調する */
  .message-item:global(.message-item-flash) {
    animation: message-flash 1.8s ease-out;
  }
  @keyframes message-flash {
    0%,
    40% {
      background: var(--accent-soft);
    }
  }
  .message-item.message-item-editing {
    background: var(--accent-soft);
  }
  .message-item.message-item-pending .message-stack {
    opacity: 0.6;
  }
  .message-item.message-item-failed .message-stack {
    opacity: 1;
  }
  .message-gutter {
    width: 28px;
    flex: none;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: 0;
  }
  /* 一覧の先頭の発言のアイコンは、押して名前と時刻を出し入れできる */
  .message-gutter-toggle {
    cursor: pointer;
    border-radius: 50%;
    -webkit-tap-highlight-color: transparent;
  }
  .message-gutter-toggle:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .message-column {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  /* 時刻は選べないように（長押しで文字を選ばないように） */
  .message-item time {
    flex: none;
    -webkit-user-select: none;
    user-select: none;
    color: var(--text-muted);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .message-hover-time {
    visibility: hidden;
    font-size: var(--fs-xs);
    line-height: 23px;
  }
  .message-item:hover .message-hover-time {
    visibility: visible;
  }
  /* 一覧: 名前と時刻を上に並べる（Slack 風）。続きの発言は名前を省く */
  .message-header {
    display: flex;
    align-items: baseline;
    gap: var(--space-4);
    line-height: var(--lh-tight);
    margin-bottom: var(--space-1);
  }
  .message-header .message-time {
    font-size: var(--fs-sm);
  }
  .message-author {
    font-weight: var(--fw-semibold);
    line-height: var(--lh-tight);
    -webkit-user-select: none;
    user-select: none;
  }
  /* 返信を受けたメッセージの目印（押すと返信のツリー）。本文の末尾に続けて出す */
  .message-replied {
    display: inline-grid;
    place-items: center;
    margin-left: var(--space-2);
    padding: var(--space-1);
    border: none;
    border-radius: var(--radius-xs);
    background: none;
    color: var(--text-muted);
    opacity: 0.8;
    line-height: 0;
    vertical-align: -2px;
    cursor: pointer;
    -webkit-user-select: none;
    user-select: none;
  }
  .message-replied:hover {
    opacity: 1;
    color: var(--text);
    background: var(--surface-2);
  }
  /* 本文がないメッセージの返信の目印は右下 */
  .message-replied-alone {
    flex: none;
    display: flex;
    justify-content: flex-end;
    align-self: auto;
    width: 100%;
  }
  /* ボットの発言の印。目立たせず、灰色の小さな札にする */
  .message-bot-badge {
    display: inline-block;
    margin-left: var(--space-3);
    padding: 0 5px;
    border-radius: var(--radius-xs);
    background: var(--surface-2);
    color: var(--text-muted);
    font-size: var(--fs-xs);
    font-weight: var(--fw-semibold);
    line-height: 15px;
    letter-spacing: 0.04em;
    vertical-align: 1px;
  }
  .message-line {
    display: block;
    min-width: 0;
  }
  .message-stack {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    min-width: 0;
    width: 100%;
    max-width: none;
    transition: transform 0.2s ease-out;
  }
  .message-item.message-item-swiping .message-stack {
    transition: none;
  }
  .message-text {
    max-width: 100%;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .message-body {
    min-width: 0;
  }
  .message-edited {
    font-size: var(--fs-xs);
    color: var(--text-muted);
    -webkit-user-select: none;
    user-select: none;
  }
  .message-editor {
    display: flex;
    /* 書式ボタンは、入力欄の下の行。本文からの間隔は FormatBar が取る */
    flex-direction: column;
    width: 100%;
    margin-top: var(--space-1);
    padding: var(--space-1) var(--space-4);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-hover);
    background: var(--bg);
  }
  .message-edit-hint {
    display: flex;
    gap: var(--space-1);
    align-items: center;
    flex-wrap: wrap;
    margin-top: var(--space-2);
    font-size: var(--fs-sm);
    color: var(--text-muted);
  }
  .message-edit-hint > :global(.btn) {
    height: 32px;
    margin-right: var(--space-3);
  }
  .message-link-button {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 0 3px;
    border: none;
    background: none;
    color: var(--accent);
    font-size: inherit;
  }
  .message-link-button:hover {
    text-decoration: underline;
  }
  .message-link-button:disabled {
    opacity: 0.5;
    text-decoration: none;
  }
  .message-send-failed {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    margin-top: var(--space-1);
    color: var(--danger);
    font-size: var(--fs-sm);
  }
  .message-swipe-hint {
    position: absolute;
    right: 16px;
    top: 50%;
    z-index: 1;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    margin-top: -15px;
    border-radius: 50%;
    background: var(--surface-2);
    color: var(--accent);
    pointer-events: none;
    transition:
      background 0.15s,
      color 0.15s,
      transform 0.15s;
  }
  .message-item.message-item-armed .message-swipe-hint {
    background: var(--accent);
    color: var(--on-accent);
    transform: scale(1.12);
  }
  .message-toolbar {
    position: absolute;
    top: -14px;
    right: 16px;
    display: none;
    gap: 1px;
    padding: var(--space-1);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    box-shadow: var(--shadow);
    z-index: 5;
  }
  .message-toolbar > :global(.icon-btn) {
    width: 30px;
    height: 30px;
  }
  .message-toolbar > :global(.message-toolbar-emoji) {
    font-size: var(--fs-lg);
  }
  .message-toolbar > :global(.message-toolbar-delete:hover) {
    color: var(--danger);
    background: var(--danger-soft);
  }
  .message-item:hover .message-toolbar,
  .message-item:focus-within .message-toolbar {
    display: flex;
  }
  @media (hover: none) {
    .message-item:hover .message-toolbar,
    .message-item:focus-within .message-toolbar {
      display: none;
    }
    .message-item:hover {
      background: none;
    }
    .message-item {
      -webkit-touch-callout: none;
    }
  }
  /* `disnans dev mobile`: same as (hover: none) above */
  :global(html[data-dev-mobile='true']) .message-item:hover .message-toolbar,
  :global(html[data-dev-mobile='true']) .message-item:focus-within .message-toolbar {
    display: none;
  }
  :global(html[data-dev-mobile='true']) .message-item:hover {
    background: none;
  }
  :global(html[data-dev-mobile='true']) .message-item {
    -webkit-touch-callout: none;
  }
  :global(:where(html.is-mobile)) .message-item {
    padding-left: var(--space-5);
    padding-right: var(--space-5);
    gap: var(--space-5);
  }
</style>
