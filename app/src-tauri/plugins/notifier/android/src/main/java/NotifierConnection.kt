package dev.disnans.notifier

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.provider.Settings
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject

/** 接続できないときに画面が使う、デバイスの状態と、直すための設定の画面 */
internal class NotifierConnection(private val bridge: NotifierBridge) {
  private val activity get() = bridge.activity

  /** VPN 以外のネットワークがあるか（`online`）と、日時が自動で設定されるか（`autoTime`） */
  fun facts(invoke: Invoke) {
    val ret = JSObject()
    ret.put("online", hasNetwork(activity))
    ret.put("autoTime", Settings.Global.getInt(activity.contentResolver, Settings.Global.AUTO_TIME, 1) != 0)
    invoke.resolve(ret)
  }

  fun openSettings(invoke: Invoke) {
    val action = when (invoke.parseArgs(OpenSettingsArgs::class.java).target) {
      "time" -> Settings.ACTION_DATE_SETTINGS
      else -> Settings.ACTION_WIRELESS_SETTINGS
    }
    try {
      activity.startActivity(Intent(action))
      invoke.resolve()
    } catch (e: ActivityNotFoundException) {
      invoke.reject("no settings screen")
    }
  }

  private fun hasNetwork(context: Context): Boolean {
    val manager = context.getSystemService(ConnectivityManager::class.java) ?: return true
    @Suppress("DEPRECATION")
    return manager.allNetworks.any { network ->
      val found = manager.getNetworkCapabilities(network)
      found != null &&
        !found.hasTransport(NetworkCapabilities.TRANSPORT_VPN) &&
        found.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }
  }
}
