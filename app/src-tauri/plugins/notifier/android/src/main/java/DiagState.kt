package dev.disnans.notifier

import android.content.Context
import dev.threepino.pinohub.PinohubLink

/** The `disnans` section of a diagnostic report: the notification route and the call services */
internal object DiagState {
  fun describe(context: Context): String {
    val lines = ArrayList<String>()
    fun add(name: String, value: () -> Any?) {
      val text = runCatching { value() }.getOrElse { "unavailable (${it.javaClass.simpleName})" }
      lines.add("$name: $text")
    }
    add("notify_server") { Prefs(context).serverUrl?.let { DiagLog.safeUrl(it) } ?: "(none)" }
    add("notify_pinohub") {
      val s = PinohubLink.server(context)
      val url = if (s.url.isEmpty()) "(none)" else DiagLog.safeUrl(s.url)
      "installed=${s.installed} denied=${s.denied} state=${s.state} server=$url"
    }
    add("call_service") { "running=${CallService.running}" }
    add("native_call_service") { "running=${NativeCallService.running}" }
    add("native_call_saved") {
      val call = NativeCallPrefs(context).read()
      "wanted=${call.wanted} muted=${call.status?.muted} deafened=${call.status?.deafened}"
    }
    return lines.joinToString("\n")
  }
}
