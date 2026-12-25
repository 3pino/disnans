package dev.disnans.notifier

import android.content.Context
import android.util.Log
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 診断ログ。logcat（タグ disnans）に出すのと同時に、アプリの内部の領域のファイルにも残す。
 * リリース版では logcat をユーザーから集められないため、設定の「診断ログ」から書き出して開発者に送ってもらう。
 * 常駐サービスはアプリ（WebView）が止まっていても動くので、通知・通話の記録はここに集める。
 *
 * ファイルは [MAX_BYTES] を超えたら 1 世代だけ残して作り直す（合計でおよそ 2 倍まで）。
 * メッセージの本文は書かない（ID や状態だけにする）。
 */
object DiagLog {
  private const val TAG = "disnans"
  /** filesDir の中の場所（Rust の保存先と同じ `3pino-works/disnans/` の `logs/diag/`） */
  private const val DIR = "3pino-works/disnans/logs/diag"
  /** 以前の版の場所（写したあとも残す） */
  private const val OLD_DIR = "diag"
  private const val CURRENT = "diag.log"
  private const val PREVIOUS = "diag.1.log"
  private const val MAX_BYTES = 512L * 1024
  private const val MAX_LINE_CHARS = 2000

  private val lock = Any()
  @Volatile private var dir: File? = null
  private val time = object : ThreadLocal<SimpleDateFormat>() {
    override fun initialValue() = SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.US)
  }

  /** 書き込み先を決める。アプリ・サービス・受信のどれが先に動いても良いよう、それぞれの開始地点で呼ぶ */
  fun init(context: Context) {
    if (dir != null) return
    synchronized(lock) {
      if (dir == null) dir = prepare(context.applicationContext.filesDir)
    }
  }

  /**
   * ログのフォルダを用意する。初めて作るときだけ、以前の場所のログを写す（消去した行が戻らないように、
   * フォルダがあれば写さない）。写し終えてから名前を変えるので、途中で止まった分は次の起動でやり直す。
   * 用意できないときは、以前の場所に書く。
   */
  internal fun prepare(filesDir: File): File {
    val new = File(filesDir, DIR)
    if (new.isDirectory) return new
    val old = File(filesDir, OLD_DIR)
    try {
      val moving = File(new.parentFile, "diag.moving")
      moving.deleteRecursively()
      check(moving.mkdirs())
      for (name in listOf(PREVIOUS, CURRENT)) {
        val source = File(old, name)
        if (source.isFile) source.copyTo(File(moving, name))
      }
      check(moving.renameTo(new))
      return new
    } catch (ex: Exception) {
      // 別のスレッドが先に作っていれば、それを使う
      return if (new.isDirectory) new else old.apply { mkdirs() }
    }
  }

  fun i(message: String) = write('I', message, null)

  fun w(message: String, error: Throwable? = null) = write('W', message, error)

  fun e(message: String, error: Throwable? = null) = write('E', message, error)

  /** JS から届いた行（レベルは info / warn / error / log） */
  fun js(level: String, message: String) {
    val l = when (level) {
      "error" -> 'E'
      "warn" -> 'W'
      else -> 'I'
    }
    write(l, "[js] $message", null)
  }

  private fun write(level: Char, message: String, error: Throwable?) {
    val text = if (error != null) "$message: ${error.javaClass.simpleName}: ${error.message}" else message
    when (level) {
      'E' -> Log.e(TAG, text, error)
      'W' -> Log.w(TAG, text, error)
      else -> Log.i(TAG, text)
    }
    val d = dir ?: return
    val line = "${time.get()!!.format(Date())} $level ${text.take(MAX_LINE_CHARS).replace('\n', ' ')}\n"
    synchronized(lock) {
      try {
        val file = File(d, CURRENT)
        if (file.length() > MAX_BYTES) {
          val old = File(d, PREVIOUS)
          old.delete()
          file.renameTo(old)
        }
        File(d, CURRENT).appendText(line)
      } catch (ex: Exception) {
        // 書けなくても本体の動作は続ける（logcat には出ている）
      }
    }
  }

  /** 古い順の全文（前の世代 → いまの世代） */
  fun read(): String {
    val d = dir ?: return ""
    synchronized(lock) {
      return try {
        listOf(File(d, PREVIOUS), File(d, CURRENT)).filter { it.exists() }.joinToString("") { it.readText() }
      } catch (ex: Exception) {
        "（ログを読めませんでした: ${ex.message}）\n"
      }
    }
  }

  fun clear() {
    val d = dir ?: return
    synchronized(lock) {
      File(d, PREVIOUS).delete()
      File(d, CURRENT).delete()
    }
  }
}
