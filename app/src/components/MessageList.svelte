<script lang="ts">
  import { tick, untrack, type Snippet } from 'svelte';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import MessageItem from './MessageItem.svelte';
  import Button from '@3pino/ui-kit-web/Button.svelte';
  import type { Message } from '../lib/protocol/Message';
  import type { Timeline } from '../lib/stores/timeline.svelte';
  import { dayLabel, sameDay } from '../lib/format';
  import { CONNECTION_HINT } from '../lib/connection';
  import { isContinuation } from '../lib/messageRows';
  import { JUMP_EVENT } from '../lib/jump';
  import { ui } from '../lib/stores/ui.svelte';
  import { client } from '../lib/stores/client.svelte';
  import { firstUnread, page, registerUnreadView, takePendingJump, unread } from '../lib/stores/unread.svelte';

  let {
    timeline,
    header,
    empty,
    active = false,
  }: {
    timeline: Timeline;
    header?: Snippet;
    empty?: Snippet;
    /** 画面に見えている（見えていて一番下までスクロールしていれば既読にする） */
    active?: boolean;
  } = $props();

  const STICK_PX = 80;
  /** 最初の未読へ移動したときに、区切り線の上に空ける幅 */
  const UNREAD_TOP_PX = 48;

  let scroller: HTMLDivElement | undefined = $state();
  let content: HTMLDivElement | undefined = $state();
  let atBottom = $state(true);
  /** 「ここから未読」の区切り線を出すメッセージ。表示したときに決め、読んでいる間は動かさない */
  let separatorId = $state<string | null>(null);

  const all = $derived<Message[]>([...timeline.messages, ...timeline.pending]);
  /** 返信を受けているメッセージの ID（その返信が一覧にあるもの） */
  const repliedIds = $derived(new Set(all.map((m) => m.reply_to).filter((id): id is string => id !== null)));

  type Row = { msg: Message; grouped: boolean; day: string | null; replied: boolean };
  const rows = $derived.by<Row[]>(() => {
    const out: Row[] = [];
    let prev: Message | null = null;
    for (const m of all) {
      const newDay = !prev || !sameDay(prev.created_at, m.created_at);
      // 区切り線のあとは、投稿者の名前から出し直す
      const grouped = isContinuation(prev, m, newDay) && m.id !== separatorId;
      out.push({ msg: m, grouped, day: newDay ? dayLabel(m.created_at, ui.now) : null, replied: repliedIds.has(m.id) });
      prev = m;
    }
    return out;
  });

  function scrollToBottom(smooth = false) {
    if (!scroller) return;
    anchor = null;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? 'smooth' : 'instant' });
  }

  function updateAtBottom() {
    if (!scroller) return;
    atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < STICK_PX;
    if (atBottom) anchor = null;
  }

  /**
   * 隠れている間（display: none や高さ 0）の記録。隠れたスクロール箱は scrollTop が 0 と読める。
   * その 0 を「上まで来た」と取って過去を読み込んでしまい（戻ると、さらに過去が出ていた）、隠れている間の動きは無視する。
   */
  let hidden = false;
  /** 見えていたときの最後の scrollTop（下に張り付いていなかったときだけ使う） */
  let savedTop = 0;

  /** 前に見たスクロール箱の高さと、中身の高さ。箱や中身の高さが変わったときにも scroll が出るので、利用者の操作と区別する */
  let lastHeight = 0;
  let lastContent = 0;

  /** 区切り線の位置を保つ（上の画像が後から大きくなっても、読んでいた場所が動かないように）。利用者が動かしたら外す */
  let anchor: { el: HTMLElement; offset: number } | null = null;
  /** 自分が書いた scrollTop（その scroll の事件は利用者の操作ではない） */
  let ownTop: number | null = null;

  function onscroll() {
    if (!scroller || hidden || scroller.clientHeight === 0) return;
    if (ownTop !== null && scroller.scrollTop === ownTop) {
      ownTop = null;
      return;
    }
    const changed = (lastHeight !== 0 && scroller.clientHeight !== lastHeight) || (lastContent !== 0 && scroller.scrollHeight !== lastContent);
    lastHeight = scroller.clientHeight;
    lastContent = scroller.scrollHeight;
    // 高さが変わったことによる scroll は、下からの距離が変わっただけ（画像の読み込み・キーボード）。下に張り付いていたなら、そのまま下へ
    if (changed) {
      if (atBottom) scrollToBottom();
      return;
    }
    anchor = null;
    savedTop = scroller.scrollTop;
    updateAtBottom();
    if (scroller.scrollTop < 400) void loadOlder();
  }

  async function loadOlder() {
    if (!scroller || timeline.loadingOlder || !timeline.hasMore || !timeline.loaded) return;
    anchor = null;
    const h = scroller.scrollHeight;
    await timeline.loadOlder();
    await tick();
    // 上に足した分だけずらして、見ている位置を保つ
    if (scroller) scroller.scrollTop += scroller.scrollHeight - h;
  }

  // 別のメッセージへ移動する（検索の結果・返信の引用）。下に張り付いたままだと、移動の途中で下へ戻されてしまう
  $effect(() => {
    const el = scroller;
    if (!el) return;
    const release = () => {
      atBottom = false;
      anchor = null;
    };
    el.addEventListener(JUMP_EVENT, release);
    return () => el.removeEventListener(JUMP_EVENT, release);
  });

  // 自分が送ったときは必ず下へ
  let lastPending = 0;
  $effect(() => {
    const n = timeline.pending.length;
    if (n > lastPending) {
      untrack(() => (atBottom = true));
      void tick().then(() => scrollToBottom());
    }
    lastPending = n;
  });

  // 下に張り付いているときは、内容が増えても（画像の読み込みを含む）下を保つ
  $effect(() => {
    if (!content || !scroller) return;
    const ro = new ResizeObserver(() => {
      if (!scroller) return;
      if (scroller.clientHeight === 0) {
        lastHeight = 0;
        lastContent = 0;
        hidden = true; // 隠れた。見えている間の位置（savedTop）は、そのまま残す
        return;
      }
      if (hidden) {
        // 戻ってきた。下に張り付いていたなら下へ、そうでなければ隠れる前の位置へ。ここでは過去を読み込まない
        hidden = false;
        if (atBottom) scrollToBottom();
        else if (scroller.scrollTop === 0) scroller.scrollTop = savedTop; // 位置が失われた環境でだけ戻す（Chromium は保つ）
        return;
      }
      if (!atBottom && anchor) {
        if (!anchor.el.isConnected) anchor = null;
        else {
          const d = anchor.el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
          if (d !== 0) {
            scroller.scrollTop += d;
            ownTop = scroller.scrollTop;
          }
        }
      }
      lastHeight = scroller.clientHeight;
      lastContent = scroller.scrollHeight;
      if (atBottom) scrollToBottom();
      else if (scroller.scrollTop < 400) void loadOlder();
    });
    ro.observe(content);
    ro.observe(scroller);
    return () => ro.disconnect();
  });

  // キーボードを出し入れして見えている高さが変わったときも、一番下にいたら下に張り付いたままにする
  // （描画のあとと、キーボードの動きが終わるころの2回）
  $effect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const keep = () => {
      if (atBottom) scrollToBottom();
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onResize = () => {
      requestAnimationFrame(keep);
      timer = setTimeout(keep, 250);
    };
    vv.addEventListener('resize', onResize);
    return () => {
      vv.removeEventListener('resize', onResize);
      clearTimeout(timer);
    };
  });

  // タイムラインが切り替わったら一番下から
  $effect(() => {
    void timeline;
    atBottom = true;
    anchor = null;
    untrack(() => {
      separatorId = null;
      wasShowing = false;
    });
    void tick().then(() => scrollToBottom());
  });

  // ---- 未読 ----

  /** 見えていて、未読の位置を比べられる（区切り線の位置を決められる） */
  const showing = $derived(active && page.visible && timeline.loaded && unread.loaded);
  let wasShowing = false;

  function findFirstUnread(): string | null {
    return firstUnread(timeline.messages, unread.cursor, client.me?.id ?? null)?.id ?? null;
  }

  /** 区切り線が上から少し下に来るようにスクロールする。区切り線がなければ false */
  function scrollToSeparator(): boolean {
    const el = scroller?.querySelector<HTMLElement>('.message-list-unread-divider');
    if (!scroller || !el) return false;
    const before = scroller.scrollTop;
    scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - UNREAD_TOP_PX;
    updateAtBottom();
    if (!atBottom) {
      anchor = { el, offset: el.getBoundingClientRect().top - scroller.getBoundingClientRect().top };
      if (scroller.scrollTop !== before) ownTop = scroller.scrollTop;
    }
    return true;
  }

  /** 区切り線（なければ一番下）へ移動する。描画を待ってからスクロールする */
  function jumpToSeparator(smooth = false) {
    // スクロールし終わるまでは既読にしない（一番下にいるとみなさない）
    anchor = null;
    if (separatorId !== null) atBottom = false;
    void tick().then(() => {
      if (separatorId !== null && scrollToSeparator()) return;
      atBottom = true;
      scrollToBottom(smooth);
    });
  }

  // 表示したときに区切り線の位置を決める。一番下が見えていて、画面にフォーカスがあれば既読にする
  $effect(() => {
    const isShowing = showing;
    const count = unread.count;
    const latest = timeline.messages.at(-1)?.id;
    const canMark = isShowing && page.active && atBottom;
    untrack(() => {
      if (isShowing && !wasShowing) {
        separatorId = findFirstUnread();
        // 開いたとき（と、移動を頼まれたとき）は最初の未読へ
        const requested = takePendingJump();
        if (separatorId !== null || requested) jumpToSeparator();
      } else if (isShowing && !canMark && separatorId === null && count > 0) {
        // 見えているが読んでいない（スクロールで上にいる、フォーカスがない）間に届いた
        separatorId = findFirstUnread();
      }
      wasShowing = isShowing;
      if (canMark && atBottom && latest) unread.markRead(latest);
    });
  });

  // 見えている間は、コマンドから「最初の未読へ」を受け付ける
  $effect(() => {
    if (!showing) return;
    return untrack(() =>
      registerUnreadView({
        scrollToFirstUnread: () => {
          const id = findFirstUnread();
          if (id !== null) separatorId = id;
          jumpToSeparator(true);
          return true;
        },
      }),
    );
  });
</script>

<div class="message-list">
<div class="message-list-scroller scroll" bind:this={scroller} {onscroll}>
  <div class="message-list-content" bind:this={content}>
    {#if header}{@render header()}{/if}
    {#if timeline.loadingOlder || (timeline.loading && !timeline.loaded)}
      <div class="message-list-loading"><LoaderCircle size={18} class="spin" /></div>
    {:else if timeline.loaded && !timeline.hasMore && !header}
      <div class="message-list-start">ここが始まりです</div>
    {/if}
    {#if timeline.error && !timeline.loaded}
      <div class="message-list-error" role="alert">
        {#if timeline.errorIsConnection}
          <p>{CONNECTION_HINT}</p>
          <p class="message-list-error-reason selectable">原因: {timeline.error}</p>
        {:else}
          <p>読み込めませんでした（{timeline.error}）</p>
        {/if}
        <div class="message-list-error-actions">
          <Button onclick={() => timeline.load()}>再試行</Button>
          <Button onclick={() => ui.openSettings()}>接続設定</Button>
        </div>
      </div>
    {/if}
    {#if timeline.loaded && all.length === 0 && empty}
      {@render empty()}
    {/if}
    {#each rows as r (r.msg.id)}
      {#if r.day}
        <div class="message-list-day-divider"><span>{r.day}</span></div>
      {/if}
      {#if r.msg.id === separatorId}
        <div class="message-list-unread-divider" role="separator"><span>ここから未読</span></div>
      {/if}
      <MessageItem message={r.msg} grouped={r.grouped} replied={r.replied} />
    {/each}
  </div>
</div>

{#if !atBottom}
  <button type="button" class="message-list-jump-latest" onclick={() => scrollToBottom(true)} aria-label="最新へ移動">
    <ArrowDown size={18} />
  </button>
{/if}
</div>

<style>
  .message-list {
    position: relative;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .message-list-scroller {
    flex: 1;
    min-height: 0;
    overflow-anchor: none;
    overscroll-behavior: contain;
  }
  .message-list-content {
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    min-height: 100%;
    padding: var(--space-7) 0 var(--space-6);
  }
  .message-list-loading,
  .message-list-start {
    display: grid;
    place-items: center;
    padding: var(--space-7);
    color: var(--text-muted);
    font-size: var(--fs-sm);
  }
  .message-list-error {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    align-items: center;
    justify-content: center;
    padding: var(--space-7);
    color: var(--danger);
    font-size: var(--fs-base);
    text-align: center;
  }
  .message-list-error p {
    margin: 0;
  }
  .message-list-error-reason {
    color: var(--text-muted);
    font-size: var(--fs-sm);
    overflow-wrap: anywhere;
  }
  .message-list-error-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-5);
    justify-content: center;
  }
  .message-list-day-divider {
    display: flex;
    align-items: center;
    gap: var(--space-6);
    margin: var(--space-7) var(--space-7) var(--space-2);
    color: var(--text-muted);
    font-size: var(--fs-sm);
    font-weight: var(--fw-semibold);
  }
  .message-list-day-divider::before,
  .message-list-day-divider::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--border);
    opacity: 0.6;
  }
  .message-list-unread-divider {
    display: flex;
    align-items: center;
    gap: var(--space-5);
    margin: var(--space-4) var(--space-7) var(--space-2);
    color: var(--danger);
    font-size: var(--fs-sm);
    font-weight: var(--fw-semibold);
  }
  .message-list-unread-divider::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--danger);
    opacity: 0.6;
  }
  .message-list-jump-latest {
    position: absolute;
    right: 20px;
    bottom: 12px;
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 50%;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow);
    z-index: 6;
  }
</style>
