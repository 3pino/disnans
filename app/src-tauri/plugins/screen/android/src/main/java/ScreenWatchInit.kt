package dev.disnans.screen

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri

/**
 * プロセスの起動時に、見ているかの合図（[ViewerWatchHost]）を組み込む。画面（Activity）が無いまま通話が再開しても
 * （システムがプロセスを終了した後など）、「見ていない」を送る。データは提供しない。
 */
class ScreenWatchInit : ContentProvider() {
  override fun onCreate(): Boolean {
    context?.let { ViewerWatchHost.install(it) }
    return true
  }

  override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null

  override fun getType(uri: Uri): String? = null

  override fun insert(uri: Uri, values: ContentValues?): Uri? = null

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0
}
