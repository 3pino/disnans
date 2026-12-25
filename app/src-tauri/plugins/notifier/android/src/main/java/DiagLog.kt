package dev.disnans.notifier

import android.content.Context
import dev.threepino.diag.CrashHandler
import dev.threepino.diag.DeviceState
import dev.threepino.diag.DiagSections
import dev.threepino.diag.NativeLog
import java.net.URI
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * Notification, call and screen-share lines of the diagnostic log. They go to `native.log` of the
 * shared `tauri-plugin-diag` (and logcat, tag `disnans`), also when only a service or a receiver
 * runs. Reports can be sent to the server: never write message text, attachment names, other
 * people's names or what is said in a call.
 *
 * One background thread writes, so that call threads never wait for the log file.
 */
object DiagLog {
  private const val APP_ID = "disnans"
  private val TAG_PREFIX = Regex("^\\[([a-z-]+)] ")

  private val serial = AtomicLong()
  private val writer = Executors.newSingleThreadExecutor { r -> Thread(r, "disnans-diag").apply { isDaemon = true } }
  @Volatile private var ready = false

  /** Call from every entry point (the app, services, receivers): the app may not be running */
  fun init(context: Context) {
    if (ready) return
    synchronized(this) {
      if (ready) return
      val app = context.applicationContext
      runCatching { NativeLog.init(app, APP_ID) }
      runCatching { CrashHandler.install(app.filesDir, APP_ID, DeviceState.appVersion(app)) }
      DiagSections.register(APP_ID) { ctx ->
        drain()
        DiagState.describe(ctx)
      }
      ready = true
    }
  }

  fun i(message: String) = submit {
    val (scope, text) = splitTag(message)
    NativeLog.i(scope, text)
  }

  /**
   * [error] adds its type and stack frames. Set [includeErrorMessage] only for messages that cannot
   * quote user data (Android system and network errors): parsers quote the text they read.
   */
  fun w(message: String, error: Throwable? = null, includeErrorMessage: Boolean = false) = submit {
    val (scope, text) = splitTag(message)
    NativeLog.w(scope, text, error, includeErrorMessage)
  }

  /**
   * Numbers a line about a change of state (connection, foreground, call). The log writes a repeated
   * line only once in a while, so without a number the times of the repeats would be lost.
   */
  fun numbered(message: String): String = "$message #${serial.incrementAndGet()}"

  /** `[notify] text` is written as scope `notify` and `text` */
  internal fun splitTag(message: String): Pair<String, String> {
    val tag = TAG_PREFIX.find(message) ?: return APP_ID to message
    return tag.groupValues[1] to message.substring(tag.range.last + 1)
  }

  /** A server address without user, password and query */
  internal fun safeUrl(url: String): String = try {
    val u = URI(url)
    if (u.host == null) "(url)" else URI(u.scheme, null, u.host, u.port, u.path, null, null).toString()
  } catch (_: Exception) {
    "(url)"
  }

  private fun submit(block: () -> Unit) {
    writer.execute { runCatching(block) }
  }

  /** Waits for queued lines, so that a report built now holds them */
  internal fun drain() {
    runCatching { writer.submit(Runnable {}).get(1, TimeUnit.SECONDS) }
  }
}
