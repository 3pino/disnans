<!-- Android DnD test stub for Composer inside ChatView. -->
<script lang="ts">
  const { onappend }: { onappend?: (text: string) => void } = $props();
  export function appendText(text: string): void {
    onappend?.(text);
    (globalThis as { __testAppended?: string[] }).__testAppended?.push(text);
  }
  export function addFiles(_files: File[]): void {}
</script>
<div class="chat-composer-stub"></div>
