package dev.disnans.notifier

/**
 * The native call as work that an update would interrupt (`UpdateRestart` of tauri-plugin-update-restart): registered
 * from the first state of a call to its end, also while no screen exists. Before the update is installed the call is
 * stopped, which also clears the saved wish to be in it. Pure, so that it runs in the JVM tests.
 */
class NativeCallWork(
  private val begin: (interrupt: () -> Unit) -> AutoCloseable,
  private val stop: (session: String) -> Unit,
) {
  private var session: String? = null
  private var handle: AutoCloseable? = null

  /** Every state of the call, in order */
  @Synchronized
  fun note(snapshot: NativeCallSnapshot) {
    val current = snapshot.session
    if (current == null || snapshot.phase == NativeCallPhase.IDLE) {
      handle?.close()
      handle = null
      session = null
      return
    }
    session = current
    // One registration for one call: a confirmation given for it stays good while it reconnects
    if (handle == null) handle = begin { active()?.let(stop) }
  }

  // Not under the lock while stopping: stop waits for the thread that reports the states
  @Synchronized
  private fun active(): String? = session
}
