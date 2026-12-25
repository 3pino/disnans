package dev.disnans.notifier

import java.io.IOException

/**
 * What the reconnecting loop of the notification service writes about failed attempts. Retries go
 * on for as long as the server cannot be reached and would push the other lines out of the log, so
 * every attempt is written while the delays grow, then only every [LOG_EVERY]th (about 30 minutes).
 */
internal class ConnectFailures {
  companion object {
    const val LOG_ALL = 6
    const val LOG_EVERY = 30
  }

  /** A failed attempt to write: [error] is attached only where its stack helps */
  data class Line(val text: String, val error: Throwable?)

  /** Failed attempts since the last connection or network change */
  var count = 0
    private set
  private var last: String? = null

  /** Whether the lines of the next attempt (connecting, the delay) are written */
  fun logsAttempt(): Boolean = count <= LOG_ALL || count % LOG_EVERY == 0

  /** The line of a failure: null when it says nothing new, unless it is a [LOG_EVERY]th */
  fun record(status: Int?, error: Throwable): Line? {
    count++
    // Network errors name only the server's address and the failure, and their stack says no more.
    // Messages of other errors can quote data
    val network = error is IOException
    val summary = "HTTP ${status ?: "-"} ${error.javaClass.simpleName}${if (network) ": ${error.message}" else ""}"
    if (summary == last && count % LOG_EVERY != 0) return null
    last = summary
    return Line("[notify] could not connect (failure $count): $summary", error.takeUnless { network })
  }

  fun reset() {
    count = 0
    last = null
  }
}
