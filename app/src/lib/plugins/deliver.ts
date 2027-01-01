import { pluginHost, type PluginEntry } from './host.svelte';
import { visibilityLabel } from './update';
import { ui } from '../stores/ui.svelte';

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 計算できないものは null */
export function localHashes(entries: PluginEntry[]): Promise<Record<string, string | null>> {
  return Promise.all(entries.map(async (e) => [e.id, e.dev ? await pluginHost.devHash(e.dev) : null] as const)).then(
    Object.fromEntries,
  );
}

/** 配布済みと同じ範囲（自分だけなら自分だけ、みんななら みんな）へ、手元のアップデートを配布する。結果はトーストで表示する */
export async function updatePlugin(e: PluginEntry): Promise<void> {
  if (!e.dev || !e.server) return;
  const visibility = e.server.visibility;
  try {
    const info = await pluginHost.publishDev(e.dev, visibility);
    ui.toast(`「${info.name}」を v${info.version} にアップデートしました（${visibilityLabel(visibility)}に配布）`);
  } catch (err) {
    ui.toast(`アップデートできませんでした: ${message(err)}`, 'error');
  }
}
