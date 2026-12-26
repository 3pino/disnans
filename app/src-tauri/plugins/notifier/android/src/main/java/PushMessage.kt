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
  OTHER_SERVER("other_server"),
  STOPPED("stopped"),
  CONNECTING("connecting"),
}

/** 通知は pinohub が渡す（push）。このアプリは、通知のための接続を持たない */
internal object PushRoute {
  private val mapper = ObjectMapper()

  /** `/api/me` の返事 */
  data class Reply(val status: Int, val body: String)

  /** [otherServer] は通信することがあるので、pinohub が接続済みのときにのみ呼ぶ */
  fun delivery(installed: Boolean, denied: Boolean, url: String, state: String, otherServer: () -> Boolean): Delivery = when {
    !installed -> Delivery.ABSENT
    denied -> Delivery.DENIED
    url.isEmpty() -> Delivery.NO_SERVER
    state == "connecting" -> Delivery.CONNECTING
    state != "connected" -> Delivery.STOPPED
    otherServer() -> Delivery.OTHER_SERVER
    else -> Delivery.OK
  }

  /**
   * pinohub のサーバーが、Disnans の接続先と別のサーバーか。アドレスの書き方が違っても同じサーバーのことがある
   * （IP アドレスと名前など）ので、書き方が違うときは、両方の `/api/me` の利用者の ID（サーバーごとの ULID）を比べる。
   * 確認できないときは false（誤った表示をしない）。[get] は、つながらなければ null。
   */
  fun isOtherServer(appServer: String?, pinohubUrl: String, get: (String) -> Reply?): Boolean {
    if (appServer.isNullOrEmpty()) return false
    val mine = appServer.trimEnd('/')
    val theirs = pinohubUrl.trimEnd('/') + "/disnans"
    if (mine.equals(theirs, ignoreCase = true)) return false
    val reply = get("$theirs/api/me") ?: return false
    // pinohub のサーバーに disnans が無い
    if (reply.status == 404) return true
    val their = userId(reply) ?: return false
    val own = get("$mine/api/me")?.let(::userId) ?: return false
    return own != their
  }

  private fun userId(reply: Reply): String? {
    if (reply.status != 200) return null
    val id = runCatching { mapper.readTree(reply.body)?.get("id")?.takeIf { it.isTextual }?.asText() }.getOrNull()
    return id?.takeIf { it.isNotEmpty() }
  }

  /**
   * push の通知の、アカウントの接続先。保存済みの接続先（これまでの経路と同じ値にして、既読の位置を共有する）が
   * あればそれ、無ければ pinohub のサーバーの disnans。末尾の / は付けない
   */
  fun base(savedServerUrl: String?, pinohubUrl: String): String? {
    if (!savedServerUrl.isNullOrEmpty()) return savedServerUrl.trimEnd('/')
    if (pinohubUrl.isEmpty()) return null
    return pinohubUrl.trimEnd('/') + "/disnans"
  }
}
