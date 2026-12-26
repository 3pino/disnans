<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import MessageItem from './MessageItem.svelte';
  import Button from '@3pino/ui-kit-web/Button.svelte';
  import Loader from '@3pino/ui-kit-web/Loader.svelte';
  import type { Message } from '../lib/protocol/Message';
  import { dayLabel, sameDay } from '../lib/format';
  import { jumpToMessage } from '../lib/jump';
  import { matchRanges } from '../lib/search';
  import { client } from '../lib/stores/client.svelte';
  import { messageSearch as search } from '../lib/stores/search.svelte';
  import { ui } from '../lib/stores/ui.svelte';

  // 検索中のメインのタイムライン。当たったメッセージだけを、チャットと同じ並び（古いものが上、下端から積み上がる）で出す。
  // 上へスクロールするとさらに古い結果を読み込む。押すと検索を抜けて、そのメッセージへ移る
  const HIGHLIGHT = 'search-hit';

  let scroller: HTMLDivElement | undefined = $state();
  let content: HTMLDivElement | undefined = $state();
  let atBottom = true;

  type Row = { msg: Message; day: string | null };
  const rows = $derived.by<Row[]>(() => {
    const out: Row[] = [];
    let prev: Message | null = null;
    for (const m of search.hits) {
      out.push({ msg: m, day: !prev || !sameDay(prev.created_at, m.created_at) ? dayLabel(m.created_at, ui.now) : null });
      prev = m;
    }
    return out;
  });

  function scrollToBottom() {
    scroller?.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' });
  }

  function onscroll() {
    if (!scroller) return;
    atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    if (scroller.scrollTop < 400) void loadOlder();
  }

  async function loadOlder() {
    if (!scroller || !search.hasMore || search.loadingOlder) return;
    const h = scroller.scrollHeight;
    await search.loadOlder();
    await tick();
    // 上に足した分だけずらして、見ている位置を保つ
    if (scroller) scroller.scrollTop += scroller.scrollHeight - h;
  }

  /** 失敗した分をやり直す（ボタンと、接続が戻ったとき） */
  function again() {
    if (!search.olderFailed) {
      search.retry();
      return;
    }
    search.resume();
    void loadOlder();
  }

  onMount(() =>
    client.subscribeLink((up) => {
      if (up && search.error) again();
    }),
  );

  // 新しい検索の結果が来たら一番下（新しい側）から見せる
  $effect(() => {
    void search.shown;
    untrack(() => (atBottom = true));
    void tick().then(scrollToBottom);
  });

  // 下に張り付いているときは、内容が増えても（画像の読み込みを含む）下を保つ。短くて上が空いているときは続きを読む
  $effect(() => {
    if (!content || !scroller) return;
    const ro = new ResizeObserver(() => {
      if (atBottom) scrollToBottom();
      else if (scroller && scroller.scrollTop < 400) void loadOlder();
    });
    ro.observe(content);
    ro.observe(scroller);
    return () => ro.disconnect();
  });

  // ---- ヒット箇所の強調（CSS Custom Highlight API。本文の描画には手を入れず、描画後の文字に重ねる） ----

  function paint() {
    if (!content || typeof CSS === 'undefined' || !CSS.highlights) return;
    const ranges: Range[] = [];
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.nodeValue ?? '';
      for (const [from, to] of matchRanges(text, search.shown)) {
        const r = new Range();
        r.setStart(n, from);
        r.setEnd(n, to);
        ranges.push(r);
      }
    }
    CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));
  }

  $effect(() => {
    if (!content) return;
    void rows;
    void search.shown;
    let raf = 0;
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(paint);
    };
    schedule();
    // 本文の描画（画像・引用の読み込みなど）で文字が入れ替わるので、変わるたびに付け直す
    const mo = new MutationObserver(schedule);
    mo.observe(content, { childList: true, subtree: true, characterData: true });
    return () => {
      mo.disconnect();
      cancelAnimationFrame(raf);
    };
  });

  // 検索モードを抜けるとき（×・Esc・戻る・結果を選んだとき）に後片付けする
  onMount(() => () => {
    if (typeof CSS !== 'undefined' && CSS.highlights) CSS.highlights.delete(HIGHLIGHT);
    search.reset();
  });

  // ---- 移動 ----

  /** 表示の切り替えのあと、要素やデータが出そろうまで少し待つ（3秒まで） */
  async function until<T>(get: () => T | null | undefined): Promise<T | null> {
    const end = Date.now() + 3000;
    for (;;) {
      const v = get();
      if (v) return v;
      if (Date.now() > end) return null;
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  /** 選んだメッセージへ移動する */
  async function pick(hit: Message): Promise<void> {
    ui.closeSearch();
    ui.showMain();
    const target = await until(() => document.querySelector<HTMLElement>('#main-chat .message-list-scroller'));
    if (!target) {
      ui.toast('メッセージを表示できませんでした', 'error');
      return;
    }
    const timeline = client.timeline();
    await until(() => timeline.loaded || !!timeline.error);
    // 再表示した一覧の最初の描画（下へのスクロール・大きさの測り直し）が終わってから動かす。先に動かすと、下へ戻される
    await tick();
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    await jumpToMessage(target, timeline, hit.id);
  }

  function onkeydown(e: KeyboardEvent, hit: Message) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      void pick(hit);
    }
  }
</script>

<div class="search-results">
  <div class="search-results-scroller scroll" bind:this={scroller} {onscroll}>
    <div class="search-results-content" bind:this={content}>
      {#if search.error}
        <div class="search-results-note search-results-error">
          検索できませんでした
          <Button onclick={again}>再試行</Button>
        </div>
      {/if}
      {#if search.loadingOlder}
        <div class="search-results-note"><Loader /></div>
      {:else if search.hits.length > 0 && !search.hasMore}
        <div class="search-results-note">これより古い結果はありません</div>
      {/if}

      {#each rows as r (r.msg.id)}
        {#if r.day}
          <div class="search-results-day"><span>{r.day}</span></div>
        {/if}
        <div
          class="search-hit"
          role="button"
          tabindex="0"
          aria-label="このメッセージへ移動"
          onclick={() => void pick(r.msg)}
          onkeydown={(e) => onkeydown(e, r.msg)}
        >
          <!-- 中の操作（リンク・ボタン・スワイプ）は効かせず、押したら移動する -->
          <div class="search-hit-body" inert>
            <MessageItem message={r.msg} />
          </div>
        </div>
      {/each}

      <!-- 状態の表示は一番下（入力欄のすぐ上）に出す -->
      {#if !search.active}
        <!-- 入力が空のときは何も出さない -->
      {:else if search.hits.length === 0 && !search.error}
        {#if search.loading || search.shown !== search.query.trim()}
          <div class="search-results-note"><Loader label="検索中" /></div>
        {:else}
          <div class="search-results-note">「{search.shown}」に一致するメッセージはありません</div>
        {/if}
      {:else if search.loading}
        <div class="search-results-note"><Loader label="検索中" /></div>
      {/if}
    </div>
  </div>
</div>

<style>
  .search-results {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .search-results-scroller {
    flex: 1;
    min-height: 0;
    overflow-anchor: none;
    overscroll-behavior: contain;
  }
  .search-results-content {
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    min-height: 100%;
    padding: var(--space-7) 0 var(--space-6);
  }
  .search-results-note {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-5);
    padding: var(--space-7);
    color: var(--text-muted);
    font-size: var(--fs-sm);
    text-align: center;
  }
  .search-results-error {
    color: var(--danger);
    font-size: var(--fs-base);
  }
  .search-results-day {
    display: flex;
    align-items: center;
    gap: var(--space-6);
    margin: var(--space-7) var(--space-7) var(--space-2);
    color: var(--text-muted);
    font-size: var(--fs-sm);
    font-weight: var(--fw-semibold);
  }
  .search-results-day::before,
  .search-results-day::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--border);
    opacity: 0.6;
  }
  .search-hit {
    cursor: pointer;
    outline: none;
  }
  .search-hit:hover,
  .search-hit:focus-visible {
    background: var(--surface);
  }
</style>
