<script lang="ts">
  // PdfThumb.test.ts 用の代わりの部品（本物は pdf.js を引き込むので、試験では使わない）
  let { url, key }: { url: string; key: string } = $props();
</script>

<span data-fallback data-url={url} data-key={key}></span>
