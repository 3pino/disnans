// The app's state shown at the top of a diagnostic report. No message text and no other people's names.
import { getServerUrl } from './config';
import { urlForLog } from './logSafe';
import { capabilities, userAgentForLog } from './platform';
import { client } from './stores/client.svelte';
import { notifications } from './stores/notifications.svelte';

export function diagContext(): [string, string][] {
  const server = getServerUrl();
  const { android } = notifications;
  return [
    ['ユーザー', client.me?.login_name ?? '未ログイン'],
    ['サーバー', server ? urlForLog(server) : '未設定'],
    ['チャットの接続', `${client.status}${client.linkReason ? ` (${client.linkReason})` : ''}`],
    ['通知', `${notifications.backend} 許可=${notifications.permission}${android ? ` Android=${JSON.stringify(android)}` : ''}`],
    ['方針', JSON.stringify(capabilities())],
    ['UA', userAgentForLog()],
    ['画面', `${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio}`],
  ];
}
