package dev.disnans.notifier

import app.tauri.plugin.CHANNEL_PREFIX
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

/**
 * The event listeners of the page. Tauri keeps a plugin for the life of the process, with the listeners of pages
 * which are gone: `hasListener` stays true for them, and what is sent to them is lost.
 */
class PageListeners(private val plugin: Plugin) {
  private val added = ArrayList<Pair<String, Long>>()

  /** Call from `registerListener` */
  fun note(invoke: Invoke) {
    val args = invoke.getArgs()
    added.add(args.getString("event") to args.getString("handler").removePrefix(CHANNEL_PREFIX).toLong())
  }

  /** Call when the page is gone. Tauri has no call which removes all of them */
  fun forget() {
    for ((event, channel) in added) {
      val args = JSObject().put("event", event).put("channelId", channel)
      plugin.removeListener(Invoke(0, "removeListener", 0, 0, { _, _ -> }, args.toString(), plugin.jsonMapper()))
    }
    added.clear()
  }
}
