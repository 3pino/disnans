<script lang="ts">
  import SettingsFieldRow from '@3pino/app-kit-web/settings/SettingsField.svelte';
  import { fieldBinding, fieldLabel } from '../lib/settingsBindings.svelte';
  import type { UiField } from '../lib/uiTree';

  let { field }: { field: UiField } = $props();

  /** CSS の当て先。新しい項目には足さない */
  const ROW_CLASS: Record<string, string> = {
    orientation: 'settings-orientation-row',
    hideNavigationBar: 'settings-hide-nav-bar-row',
  };

  const rowClass = $derived(
    `settings-field settings-field-${field.control.type} ${ROW_CLASS[field.id] ?? ''} ${field.key.startsWith('enterKeys.') ? 'enter-key-settings-row' : ''}`,
  );
</script>

<SettingsFieldRow label={fieldLabel(field)} icon={field.icon ?? undefined} {rowClass} binding={fieldBinding(field.key)} spec={field.control} />
