package dev.disnans.notifier

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper

/**
 * pinohub が渡してくる、サーバーからのメッセージ（`app: "disnans"` の `data`）の読み取り。
 * 形はサーバー（pino-works-server の pinohub の README「disnans のメッセージ」）と合わせる。
 * Android の部品を使わない（JVM のテストで確認する）。
 */
internal sealed class DisnansPush {
  /** 通知。`messageId` は、サンプルなら null */
  data class Notify(
    val userId: String,
    val title: String,
    val body: String,
    val messageId: String?,
    val sample: Boolean,
  ) : DisnansPush()

  /** 既読の位置が進んだ（表示中の通知を消す） */
  data class Read(val userId: String, val lastReadId: String) : DisnansPush()

  /** 知らない種類・壊れたもの（新しいサーバーが送った型など）。何もしない */
  object Unknown : DisnansPush()

  companion object {
    private val mapper = ObjectMapper()

    fun parse(json: String): DisnansPush {
      val node: JsonNode = try {
        mapper.readTree(json) ?: return Unknown
      } catch (ex: Exception) {
        return Unknown
      }
      fun text(key: String): String? = node.get(key)?.takeIf { it.isTextual }?.asText()
      return when (text("type")) {
        "notify" -> Notify(
          userId = text("user_id").orEmpty(),
          title = text("title").orEmpty(),
          body = text("body").orEmpty(),
          messageId = text("message_id")?.takeIf { it.isNotEmpty() },
          sample = node.get("sample")?.asBoolean(false) ?: false,
        )
        "read" -> {
          val last = text("last_read_id")
          if (last.isNullOrEmpty()) Unknown else Read(text("user_id").orEmpty(), last)
        }
        else -> Unknown
      }
    }
  }
}

/** 通知が届くかどうか。画面に出す状態で、[code] は JS の `AndroidStatus.delivery` の値 */
internal enum class Delivery(val code: String) {
  OK("ok"),
  ABSENT("absent"),
  DENIED("denied"),
  NO_SERVER("no_server"),
  STOPPED("stopped"),
  CONNECTING("connecting"),
  /** pinohub がサーバーへの接続に失敗して、再試行している */
  UNREACHABLE("unreachable"),
}

/** 通知は pinohub が渡す（push）。このアプリは、通知のための接続を持たない */
internal object PushRoute {
  /** pinohub は、失敗して再試行する間も `connecting`。その場合は [error] に理由がある */
  fun delivery(installed: Boolean, denied: Boolean, url: String, state: String, error: String): Delivery = when {
    !installed -> Delivery.ABSENT
    denied -> Delivery.DENIED
    url.isEmpty() -> Delivery.NO_SERVER
    state == "connecting" -> if (error.isEmpty()) Delivery.CONNECTING else Delivery.UNREACHABLE
    state != "connected" -> Delivery.STOPPED
    else -> Delivery.OK
  }

  /** push の通知のアカウントの接続先: pinohub のサーバーの disnans（末尾の / は付けない）。分からなければ null */
  fun base(pinohubUrl: String): String? = if (pinohubUrl.isEmpty()) null else pinohubUrl.trimEnd('/') + "/disnans"
}
