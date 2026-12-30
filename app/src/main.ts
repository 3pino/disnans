import './lib/platformGlobal';
import { mount } from 'svelte';
import './app.css';
import App from './App.svelte';
import { installDiag } from './lib/diagCapture';
import { isTauri } from './lib/platform';
import { sharedTheme, usesSharedTheme } from './lib/sharedTheme';

// 起動の途中のエラーも残せるよう、画面を作る前に入れる
installDiag();

// 前回のテーマの CSS は、画面を作る前に適用される
if (usesSharedTheme()) void sharedTheme.start();

const target = document.getElementById('app')!;

// ブラウザでは動かさない（チャット・通知・更新が使えず、中途半端に見えるため）。Tauri（Windows・Linux・Android）だけで動く
if (!isTauri()) {
  target.textContent = 'Disnans は Tauri 版（Windows・Linux・Android）でのみ動きます。ブラウザでは開けません。';
}

const app = isTauri() ? mount(App, { target }) : null;

export default app;
