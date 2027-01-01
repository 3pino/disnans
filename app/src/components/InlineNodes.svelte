<script lang="ts">
  import type { Inline } from '../lib/markdown';
  import { client } from '../lib/stores/client.svelte';
  import { tooltip } from '@3pino/ui-kit-web/tooltip';
  import InlineNodes from './InlineNodes.svelte';
  import FileLink from './FileLink.svelte';

  let { nodes }: { nodes: Inline[] } = $props();
</script>

{#each nodes as n, i (i)}
  {#if n.type === 'text'}{n.text}{:else if n.type === 'bold'}<strong><InlineNodes nodes={n.children} /></strong
    >{:else if n.type === 'italic'}<em><InlineNodes nodes={n.children} /></em
    >{:else if n.type === 'underline'}<u><InlineNodes nodes={n.children} /></u
    >{:else if n.type === 'strike'}<s><InlineNodes nodes={n.children} /></s
    >{:else if n.type === 'highlight'}<mark class="inline-highlight"><InlineNodes nodes={n.children} /></mark
    >{:else if n.type === 'sub'}<sub><InlineNodes nodes={n.children} /></sub
    >{:else if n.type === 'sup'}<sup><InlineNodes nodes={n.children} /></sup
    >{:else if n.type === 'code'}<code class="inline-code">{n.text}</code
    >{:else if n.type === 'link'}<a
      class="inline-link"
      href={n.href}
      target="_blank"
      rel="noopener noreferrer">{n.text}</a
    >{:else if n.type === 'fileLink'}<FileLink path={n.path} alias={n.alias} embed={n.embed} />{:else if n.type === 'mention'}<span
      class="inline-mention"
      class:inline-mention-me={client.me?.id === n.userId}
      {@attach tooltip(client.user(n.userId)?.login_name)}>@{client.nameOf(n.userId)}</span
    >{/if}
{/each}

<style>
  .inline-mention {
    padding: 0 3px;
    border-radius: var(--radius-xs);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: var(--fw-semibold);
  }
  .inline-mention.inline-mention-me {
    background: var(--mention-soft);
    color: var(--mention);
  }
  .inline-link {
    word-break: break-all;
  }
  .inline-highlight {
    padding: 0 var(--space-1);
    border-radius: 3px;
    background: var(--mark);
    color: inherit;
  }
  .inline-code {
    padding: 0 var(--space-2);
    border-radius: var(--radius-xs);
    border: 1px solid var(--border);
    background: var(--surface-2);
    font-family: var(--mono);
    font-size: 0.92em;
    white-space: pre-wrap;
  }
</style>
