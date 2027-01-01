import type { Block } from '../markdown';
import { isTauri } from '../platform';
import type { Invoke } from './types';
import { tauriInvoke } from './tauri';

/**
 * 本文の構文木を Rust（core）に作らせる。
 * Tauri の外（想定外の環境）では呼ばず null。呼び出し・形の失敗も null。
 */
export async function markdownTreeOf(body: string, deps: { tauri?: boolean; invoke?: Invoke } = {}): Promise<Block[] | null> {
  const tauri = deps.tauri ?? isTauri();
  if (!tauri) return null;
  try {
    const tree = await (deps.invoke ?? tauriInvoke)<unknown>('api_markdown_tree', { body });
    return Array.isArray(tree) ? (tree as Block[]) : null;
  } catch {
    return null;
  }
}
