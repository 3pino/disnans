// touch-check 用の fixture。Tauri の IPC 境界（window.__TAURI_INTERNALS__ と __APP_PLATFORM__）だけを、
// ページの読み込み前に差し込む（CDP の Page.addScriptToEvaluateOnNewDocument）。本体のコードには test mode の分岐を入れない。
// 実サーバーへつながる経路は無い。共有フォルダの一覧だけは、本体どおり fetch で仮のサーバー（touch-check.mjs が立てる）へ向かう。

/**
 * 意図して無視する IPC（コマンド名 → 理由）。ここに無い未対応のコマンドは touch-check が失敗扱いにする。
 * 本体が起動時などに新しい IPC を呼ぶようになったら、handlers に戻り値を足すか、理由を付けてここへ足す。
 */
export const IGNORED_IPC = {};

/** ページへ差し込むスクリプト。未対応のコマンドは window.__ipcUnknown に溜めて null を返す */
/**
 * platform: 'linux'（デスクトップ。既定）か 'android'。同じ実機の状態だけを作る（linux で desktop:false のような、ありえない状態は作らない）。
 * 'android' の IPC は、確認で呼ばれるものを具体的な戻り値で足す（未知の IPC は無視しない）。
 */
export function fixtureScript({ server, ignored = Object.keys(IGNORED_IPC), platform = 'linux', navBarItems = null }) {
  const me = { id: 'u1', name: 'touch-check', login_name: 'touch-check', avatar_url: null };
  return `(() => {
  const IGNORED = ${JSON.stringify(ignored)};
  const SERVER = ${JSON.stringify(server)};
  const ME = ${JSON.stringify(me)};
  const PLATFORM = ${JSON.stringify(platform)};
  window.__APP_PLATFORM__ = PLATFORM === 'android' ? {
    os: 'android', desktop: false, android: true,
    capabilities: { sharedStorage: true, rustApi: true, rustChat: 'default', bodyMode: 'base64', notifyBackend: 'android', updater: 'android', nativeAudioOutput: true, backgroundService: true, nativeScreen: 'android', devFolder: false },
  } : {
    os: 'linux', desktop: true, android: false,
    capabilities: { sharedStorage: true, rustApi: true, rustChat: 'default', bodyMode: 'raw', notifyBackend: 'desktop', updater: 'desktop', nativeAudioOutput: false, backgroundService: false, nativeScreen: null, devFolder: false },
  };
  window.__ipcUnknown = [];
  const NAV = ${JSON.stringify(navBarItems)};
  const PREFS = () => (PLATFORM === 'android' ? { raw: {}, view: { navBarItems: ['app:open-chat', 'app:open-files', 'app:open-settings'] } } : { raw: {}, view: NAV ? { navBarItems: NAV } : {} });
  // 通話は native の IPC だけを模倣。start は受け付けるだけで、勝手に joined にはしない。
  const notifierListeners = new Map();
  let nativeCall = {
    session: null, generation: 0, seq: 0, wanted: false, phase: 'idle', serverUrl: null, peer: null,
    members: [], muted: false, deafened: false, muteByDeafen: false, speaking: {}, localMuted: [],
    settings: { micVolume: 1, outVolume: 1, limiter: true, limitDb: -6, rawInput: false, outputId: null },
    linkUp: false, listed: false, bufferedBytes: 0, error: null,
  };
  const nativeSnapshot = () => JSON.parse(JSON.stringify(nativeCall));
  const publishNative = (patch = {}) => {
    nativeCall = { ...nativeCall, ...patch, seq: nativeCall.seq + 1 };
    const snapshot = nativeSnapshot();
    queueMicrotask(() => { for (const listener of notifierListeners.values()) if (listener.event === 'call_native') listener.handler.onmessage({ kind: 'state', snapshot }); });
    return snapshot;
  };
  const requireSession = (session) => { if (session !== nativeCall.session || session === null) throw { code: 'stale' }; };
  window.__nativeCallSnapshot = nativeSnapshot;
  window.__nativeCallPublish = publishNative;
  const handlers = {
    api_me: () => ME,
    api_users: () => [ME],
    // Android は、ナビバーから共有フォルダを開く（ホットキーのコマンドパレットは Android では使えない）
    api_prefs: () => PREFS(),
    api_messages: () => [],
    api_search_messages: () => [],
    api_read_markers: () => [],
    api_plugins: () => [],
    api_session: () => null,
    client_device_id: () => 'touch-check-device',
    api_device_register: () => null,
    api_device_prefs_read: () => ({ prefs: {}, updatedAt: null, saved: false }),
    api_device_prefs_write: () => ({ prefs: {}, updatedAt: null, saved: false }),
    api_devices_list: () => [],
    // イベント: 購読 ID を返すだけ（このテストはイベントを流さない）
    'plugin:event|listen': () => 0,
    'plugin:event|unlisten': () => null,
    'plugin:event|emit': () => null,
    'plugin:event|emit_to': () => null,
    // クリップボードは空（貼り付けの可否の確認で読まれる）
    'plugin:clipboard-manager|read_text': () => '',
    'plugin:clipboard-manager|read_image': () => { throw 'no image'; },
    'plugin:resources|close': () => null,
    // デスクトップ: 窓が見えているか（画面共有が読む）
    window_shown: () => true,
    // Android の起動時に呼ばれるもの（戻り値は、何も起きていない状態）
    'plugin:system-bars|set_navigation_bar_hidden': () => null,
    'plugin:system-bars|set_style': () => null,
    'plugin:diag|diag_write_batch': () => null,
    'plugin:notifier|list_audio_outputs': () => ({ outputs: [], current: null }),
    // 画面の取得（src/lib/media/nativeScreen.ts の addPluginListener）。イベントの購読だけを受ける（取得の開始・停止は呼ばれない）
    'plugin:screen|register_listener': () => null,
    'plugin:screen|remove_listener': () => null,
    'plugin:notifier|register_listener': ({ event, handler }) => { notifierListeners.set(handler.id, { event, handler }); return null; },
    'plugin:notifier|remove_listener': ({ channelId }) => { notifierListeners.delete(channelId); return null; },
    'plugin:notifier|native_call_snapshot': nativeSnapshot,
    'plugin:notifier|native_call_start': (args) => {
      if (nativeCall.session !== null) throw { code: 'busy' };
      return publishNative({ session: args.session, generation: nativeCall.generation + 1, phase: 'joining',
        wanted: false, serverUrl: args.serverUrl, peer: 'fixture-native-peer', settings: { ...args.settings },
        muted: args.status.muted, deafened: args.status.deafened, localMuted: args.localMuted ?? [] });
    },
    'plugin:notifier|native_call_stop': ({ session }) => {
      if (session === nativeCall.session) publishNative({ session: null, generation: nativeCall.generation + 1,
        wanted: false, phase: 'idle', serverUrl: null, peer: null, members: [], speaking: {}, localMuted: [],
        muted: false, deafened: false, muteByDeafen: false, linkUp: false, listed: false });
      return null;
    },
    'plugin:notifier|native_call_control': ({ session, patch }) => {
      requireSession(session);
      const next = {};
      if ('muted' in patch) next.muted = patch.muted;
      if ('deafened' in patch) {
        next.deafened = patch.deafened;
        next.muteByDeafen = patch.deafened ? !nativeCall.muted : false;
        next.muted = patch.deafened ? true : (nativeCall.muteByDeafen ? false : nativeCall.muted);
      }
      if (patch.settings) next.settings = { ...nativeCall.settings, ...patch.settings };
      if (patch.peerMute) {
        const muted = new Set(nativeCall.localMuted);
        if (patch.peerMute.muted) muted.add(patch.peerMute.peer); else muted.delete(patch.peerMute.peer);
        next.localMuted = [...muted];
      }
      publishNative(next);
      return null;
    },
    'plugin:notifier|native_call_kick': ({ session }) => { requireSession(session); if (!nativeCall.listed) throw { code: 'not_joined' }; return null; },
    'plugin:notifier|native_call_emit': ({ session, name }) => { requireSession(session); if (!nativeCall.listed || name === 'audio') throw { code: 'not_joined' }; return null; },
    'plugin:notifier|take_shared': () => null,
    'plugin:notifier|take_launch_target': () => null,
    'plugin:notifier|set_orientation': () => null,
    'plugin:haptics|set_enabled': () => null, // WebView の振動の設定だけ。偽物なので振動はさせない
    'plugin:notifier|clipboard_peek': () => ({ text: false, image: false }), // Android のクリップボードは空
    'plugin:notifier|clipboard_text': () => null,
    api_set_prefs: () => PREFS(),
    // 接続の成功を、チャットの Channel へ流す（本体の接続の流れをそのまま通す）
    // 本物のサーバーは files.changed を流す。仮のサーバーが溜めた変更を、チャットの Channel の event として流す
    chat_start: ({ args }) => {
      const ch = args.onItem;
      setTimeout(() => ch.onmessage({ kind: 'connected', generation: 1, me: ME, users: [ME] }), 30);
      let since = 0;
      setInterval(async () => {
        try {
          const r = await (await fetch(SERVER + '/__test/events?since=' + since)).json();
          since = r.next;
          for (const path of r.paths) ch.onmessage({ kind: 'event', generation: 1, event: { type: 'files.changed', path } });
        } catch { /* 仮のサーバーが止まったら何もしない */ }
      }, 100);
      return null;
    },
    // Pinohub: 接続済み。アプリは url に /disnans を足して使う（仮のサーバーは /disnans を取って受ける）
    'plugin:pinohub|server': () => ({
      phase: 'connected', installed: true, denied: false, v: 1, url: SERVER, login: 'touch-check', state: 'connected', error: '',
      version: '0.3.17', tailnet: 'running', serverPeer: 'online', problem: '', overridden: false,
    }),
    'plugin:app|version': () => '999.0.0', // 新しい版の通知（トースト）を出さない
    'plugin:updater|check': () => null,
    // 共有の保存: 以前の版が保存した接続先だけ持ち、下書きは無い
    client_storage_read: ({ key }) => (JSON.stringify(key).toLowerCase().includes('draft') ? { state: 'missing' } : { state: 'value', value: SERVER }),
    client_storage_write: () => ({ state: 'missing' }),
    client_storage_import: ({ args }) => (JSON.stringify(args.key).toLowerCase().includes('draft') ? { state: 'missing' } : { state: 'value', value: SERVER }),
  };
  let cbSeq = 0;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
    plugins: {},
    transformCallback: (cb) => { const id = ++cbSeq; window['_' + id] = cb; return id; },
    unregisterCallback: (id) => { delete window['_' + id]; },
    convertFileSrc: (p) => p,
    invoke: async (cmd, args) => {
      (window.__ipcLog ||= []).push(cmd);
      if (cmd in handlers) return handlers[cmd](args);
      if (!IGNORED.includes(cmd)) window.__ipcUnknown.push(cmd);
      return null;
    },
  };
})();`;
}
