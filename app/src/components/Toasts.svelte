<script lang="ts">
  // 通知の並び。並びと閉じ方は土台（@3pino/app-kit-web/shell/Toasts.svelte）。ここは disnans の送信者のアイコンと ui の通知を渡すだけ
  import Toasts from '@3pino/app-kit-web/shell/Toasts.svelte';
  import AuthorAvatar from './AuthorAvatar.svelte';
  import { ui, type ToastAvatar } from '../lib/stores/ui.svelte';
</script>

<Toasts toasts={ui.toasts} dismiss={(id) => ui.dismiss(id)}>
  {#snippet avatar(a: ToastAvatar)}
    {#if 'connection' in a}
      <span class="toast-connection" hidden></span>
    {:else}
      <AuthorAvatar author={a.author} user={a.user} id={a.id} size={28} />
    {/if}
  {/snippet}
</Toasts>

<style>
  /* 接続の通知は、何が起きて誰が直すかを文のみで伝えるので、3 行で切らない */
  :global(.toast-avatar:has(.toast-connection)) {
    display: none;
  }
  :global(.toast:has(.toast-connection) .toast-text) {
    display: block;
    overflow: visible;
    /* 1 字のみの行を作らない */
    text-wrap: balance;
    line-clamp: none;
    -webkit-line-clamp: none;
  }
</style>
