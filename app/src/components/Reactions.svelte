<script lang="ts">
  import SmilePlus from '@lucide/svelte/icons/smile-plus';
  import type { Message } from '../lib/protocol/Message';
  import { client } from '../lib/stores/client.svelte';
  import { tooltip } from '@3pino/ui-kit-web/tooltip';

  let { message, onaddclick }: { message: Message; onaddclick: (rect: DOMRect) => void } = $props();
  const meId = $derived(client.me?.id);
</script>

{#if message.reactions.length > 0}
  <div class="reactions">
    {#each message.reactions as r (r.emoji)}
      {#if r.user_ids.length > 0}
        <button
          type="button"
          class="reaction-pill"
          class:reaction-pill-mine={meId !== undefined && r.user_ids.includes(meId)}
          {@attach tooltip(r.user_ids.map((id) => client.nameOf(id)).join('、'))}
          onclick={() => client.toggleReaction(message, r.emoji)}
        >
          <span class="reaction-pill-emoji">{r.emoji}</span>
          <span class="reaction-pill-count">{r.user_ids.length}</span>
        </button>
      {/if}
    {/each}
    <button
      type="button"
      class="reaction-pill reaction-add"
      aria-label="リアクションを追加"
      onclick={(e) => onaddclick(e.currentTarget.getBoundingClientRect())}
    >
      <SmilePlus size={15} />
    </button>
  </div>
{/if}

<style>
  .reactions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin-top: var(--space-2);
  }
  .reaction-pill {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    height: 26px;
    padding: 0 var(--space-4);
    border-radius: 13px;
    border: 1px solid var(--border);
    background: var(--surface);
    font-size: var(--fs-sm);
  }
  .reaction-pill:hover {
    border-color: var(--text-muted);
  }
  .reaction-pill.reaction-pill-mine {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .reaction-pill-emoji {
    font-size: var(--fs-body);
    line-height: 1;
  }
  .reaction-pill-count {
    font-weight: var(--fw-semibold);
    font-variant-numeric: tabular-nums;
  }
  .reaction-add {
    color: var(--text-muted);
    opacity: 0;
    transition: opacity 0.12s;
  }
  :global(.message-item:hover) .reaction-add,
  .reaction-add:focus-visible {
    opacity: 1;
  }
  @media (hover: none) {
    .reaction-add {
      opacity: 1;
    }
  }
  /* `disnans dev mobile`: same as (hover: none) above */
  :global(html[data-dev-mobile='true']) .reaction-add {
    opacity: 1;
  }
</style>
