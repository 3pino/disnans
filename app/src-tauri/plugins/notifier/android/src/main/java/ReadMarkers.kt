package dev.disnans.notifier

/**
 * 既読の位置。サーバーが pinohub 経由で渡す `read` で進め、そこまで読んだ通知を取り下げる。
 * このファイルは Android の部品を使わない（JVM のテストで、テスト用の代わりを使って確認する）。
 */

/** アカウントごとの既読の位置の保存（本物は Prefs） */
internal interface MarkerStore {
  fun lastRead(account: String): String?
  fun setLastRead(account: String, messageId: String)
}

/** 表示中の通知の口（本物は NotificationManager） */
internal interface NoteStore {
  fun active(): List<NotifyPolicy.ActiveNote>
  fun cancel(tag: String?, id: Int)
}

/** 既読の位置を進め（戻さない）、そこまで読んだこのアカウントの通知を取り下げる。取り下げた件数を返す */
internal fun applyReadMarker(account: String, lastRead: String, markers: MarkerStore, notes: NoteStore): Int {
  val prev = markers.lastRead(account)
  val next = NotifyPolicy.maxMarker(prev, lastRead) ?: return 0
  if (next != prev) markers.setLastRead(account, next)
  val targets = NotifyPolicy.cancelTargets(notes.active(), account, next)
  for (t in targets) notes.cancel(t.tag, t.id)
  return targets.size
}
