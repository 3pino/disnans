import { capabilities } from '../platform';
import { commandErrorForLog, errorForLog } from '../logSafe';

/**
 * 画面を切っても動き続けるための常駐（API v3 の holdBackground）。
 * Android ではフォアグラウンドサービス（notifier プラグインの call サービス。microphone 型）を動かす。
 * 他の環境（デスクトップ・ブラウザ）ではウィンドウが裏に回っても動くので、何もしない。
 * 複数のプラグインが同時に頼んでもよいように、数えておき、最後の1つが外れたら止める。
 */
type Held = Disnans.BackgroundOptions;

/** 通知のボタンが押されたときのイベント名（notifier プラグインの trigger("call_action")） */
const ACTION_EVENT = 'call_action';
let listening: Promise<void> | null = null;
/** 前景サービスを始められなかったときのイベント名（notifier プラグインの trigger("call_service_failed")） */
const SERVICE_FAILED_EVENT = 'call_service_failed';
const failedListeners = new Set<() => void>();
let failedListening: Promise<void> | null = null;

const held = new Set<Held>();
/** サービスの開始・停止を順番に行う */
let queue: Promise<void> = Promise.resolve();

async function invokeNotifier(cmd: string, args?: Record<string, unknown>): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke(`plugin:notifier|${cmd}`, args);
}

/** 通知のボタンは、いま通知に出ている（最後に頼んだ）プラグインの onAction に届ける */
function dispatchAction(id: string): void {
  const target = [...held].pop();
  if (!target?.onAction) return;
  if (!target.actions?.some((a) => a.id === id)) return;
  try {
    target.onAction(id);
  } catch (e) {
    console.error('a notification button handler failed', errorForLog(e));
  }
}

/**
 * 通知のボタンを受け取る準備。リスナーを付けたあと、WebView が止まっていて届かなかった分も受け取る。
 * 失敗したら次の holdBackground でやり直す
 */
function ensureListener(): Promise<void> {
  if (!listening) {
    listening = (async () => {
      const { addPluginListener } = await import('@tauri-apps/api/core');
      await addPluginListener<{ id: string }>('notifier', ACTION_EVENT, (e) => dispatchAction(e.id));
      const { invoke } = await import('@tauri-apps/api/core');
      const res = await invoke<{ ids?: string[] }>('plugin:notifier|take_call_actions');
      for (const id of res?.ids ?? []) dispatchAction(id);
    })().catch((e) => {
      listening = null;
      console.warn('could not listen for the call notification buttons', commandErrorForLog(e));
    });
  }
  return listening;
}

/**
 * 前景サービスを始められなかった（Android）ことを通知する。戻り値の関数で外す。
 * 外れていなければ、サービスの失敗のたびに cb が呼ばれる（JS が準備できる前に起きた分は届かない）
 */
export function onBackgroundServiceFailed(cb: () => void): () => void {
  if (!capabilities().backgroundService) return () => {};
  failedListeners.add(cb);
  if (!failedListening) {
    failedListening = (async () => {
      const { addPluginListener } = await import('@tauri-apps/api/core');
      await addPluginListener(
        'notifier',
        SERVICE_FAILED_EVENT,
        () => failedListeners.forEach((f) => {
          try {
            f();
          } catch (e) {
            console.error('a foreground service failure callback failed', errorForLog(e));
          }
        }),
      );
    })().catch((e) => {
      failedListening = null;
      console.warn('could not listen for foreground service failures', commandErrorForLog(e));
    });
  }
  return () => {
    failedListeners.delete(cb);
  };
}

function sync(): Promise<void> {
  const run = async () => {
    const last = [...held].pop();
    if (last) {
      await invokeNotifier('start_call', {
        title: last.title ?? '',
        text: last.text ?? '',
        microphone: [...held].some((h) => h.microphone),
        actions: (last.actions ?? []).slice(0, 3).map((a) => ({ id: a.id, title: a.title, dismiss: a.dismiss ?? false })),
      });
    } else {
      await invokeNotifier('stop_call');
    }
  };
  queue = queue.then(run, run);
  return queue;
}

export async function holdBackground(opts: Disnans.BackgroundOptions): Promise<Disnans.BackgroundHandle> {
  if (!capabilities().backgroundService) return Object.assign(() => {}, { update: () => {} });
  const entry: Held = { ...opts };
  held.add(entry);
  try {
    if (entry.actions?.length) await ensureListener();
    await sync();
  } catch (e) {
    held.delete(entry);
    throw e;
  }
  const release = () => {
    if (!held.delete(entry)) return;
    void sync().catch((e) => console.warn('could not stop the background hold', commandErrorForLog(e)));
  };
  const update = (patch: Disnans.BackgroundUpdate) => {
    if (!held.has(entry)) return;
    if (patch.title !== undefined) entry.title = patch.title;
    if (patch.text !== undefined) entry.text = patch.text;
    if (patch.actions !== undefined) entry.actions = patch.actions;
    void (entry.actions?.length ? ensureListener() : Promise.resolve())
      .then(() => sync())
      .catch((e) => console.warn('could not update the notification', commandErrorForLog(e)));
  };
  return Object.assign(release, { update });
}
