<script lang="ts">
  import { onMount } from 'svelte';
  import Mic from '@lucide/svelte/icons/mic';
  import Headphones from '@lucide/svelte/icons/headphones';
  import Select from '@3pino/ui-kit-web/Select.svelte';
  import SettingRow from '@3pino/ui-kit-web/SettingRow.svelte';
  import { call } from '../lib/call/instance.svelte';
  import { callSettings } from '../lib/call/settings.svelte';
  import { audio } from '../lib/plugins/audio';

  // 機器はこのデバイスだけに保存する
  // Android のネイティブ所有の通話は、マイクをネイティブ（Android の通話用の入力）が選ぶ。Web の機器の一覧は使わず、保存した値も消さない

  const s = $derived(callSettings.value);
  let inputs = $state<Disnans.AudioInput[]>([]);

  onMount(() => {
    // 機器の一覧は、開いたときに取る（使えない環境では行ごと出さない）
    void call.refreshOutputs();
    if (!call.nativeOwned) void audio.listInputs().then((list) => (inputs = list));
  });

  const selectedOutput = $derived(call.outputs.find((o) => o.selected)?.id ?? '');
  const outputOptions = $derived(call.outputs.map((o) => ({ value: o.id, label: o.label })));
  const inputOptions = $derived([{ value: '', label: '既定' }, ...inputs.map((d) => ({ value: d.id, label: d.label }))]);
</script>

{#if call.outputs.length > 0}
  <SettingRow name="音の出力先" icon={Headphones}>
    {#snippet control()}
      <Select
        class="call-select"
        label="音の出力先"
        value={selectedOutput}
        options={outputOptions}
        disabled={call.switchingOutput}
        onchange={(v) => void call.chooseOutput(v)}
      />
    {/snippet}
  </SettingRow>
{/if}

{#if call.nativeOwned}
  <SettingRow name="マイク" icon={Mic}>
    {#snippet control()}
      <span class="call-device-value">Android の通話用マイク</span>
    {/snippet}
  </SettingRow>
{:else if inputs.length > 0}
  <SettingRow name="マイク" icon={Mic}>
    {#snippet control()}
      <Select
        class="call-select"
        label="マイク"
        value={inputs.some((d) => d.id === s.inputId) ? s.inputId : ''}
        options={inputOptions}
        onchange={(v) => callSettings.patch({ inputId: v })}
      />
    {/snippet}
  </SettingRow>
{/if}

<style>
  :global(.setting-row-control .call-select) {
    max-width: 260px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .call-device-value {
    color: var(--text-muted);
  }
</style>
