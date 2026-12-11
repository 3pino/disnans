package dev.disnans.notifier

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper

/**
 * pinohub が渡してくる、サーバーからのメッセージ（`app: "disnans"` の `data`）の読み取り。
 * 形はサーバー（pino-works-server の pinohub の README「disnans のメッセージ」）と合わせる。
 * Android の部品を使わない（JVM のテストで確かめる）。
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

/**
 * 通知を、pinohub 経由（push）で受け取るか、自分の常駐サービス（NotifyService）で受け取るか。
 * pinohub が入っていて、サーバーにつながっていれば push。そうでなければ、これまでの常駐サービス
 * （pinohub を入れていない・止まっている人のため。しばらく残す）。
 */
internal object PushRoute {
  /** pinohub が、いまサーバーにつながっているか（その間は、常駐サービスは要らない） */
  fun viaPinohub(installed: Boolean, denied: Boolean, url: String, state: String): Boolean =
    installed && !denied && url.isNotEmpty() && state == "connected"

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
