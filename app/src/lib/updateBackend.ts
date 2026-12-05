// アプリのアップデートの「仕組み」（Tauri のアップデーター・APK の取得・GitHub のリリース）を、土台の UpdateBackend へつなぐ。
// 仕組みは土台（@3pino/app-kit-web/updater の createGithubUpdateBackend）が持つ。ここで決めるのは、リポジトリ名と、仕組みの選び方だけ。
// Android の APK の取得は、共通のプラグイン（3pino/tauri-kit の apk-updater。取ってよい場所は tauri.conf.json の plugins.apk-updater.repo）。
import { createGithubUpdateBackend, releasesUrl, type UpdateBackend } from '@3pino/app-kit-web/updater';
import { capabilities } from './platform';

const REPO = '3pino/disnans';
export const RELEASES_URL = releasesUrl(REPO);

export const tauriUpdateBackend = (): UpdateBackend =>
  createGithubUpdateBackend({ repo: REPO, kind: () => (capabilities().updater === 'android' ? 'android' : 'desktop') });
