package dev.disnans.notifier

/** ファイル選択の結果の行き先 */
internal enum class ChooserDelivery {
  /** 求めた `<input>` へ */
  PAGE,
  /** 求めたページが無い。共有されたファイルと同じ経路で、入力欄へ */
  COMPOSER,
  /** 受け取る相手が無い */
  LOST,
  /** 選んだが、ファイルが届かない */
  EMPTY,
  CANCELLED,
}

/** 開いている選択。アクティビティを再作成した後にも残せる内容のみを持つ。[photoPath] はカメラで撮る先（ファイル選択は null） */
internal data class Asked(val photoPath: String?, val multiple: Boolean)

internal data class Answer<P>(val delivery: ChooserDelivery, val asked: Asked, val page: P?)

/**
 * 1 回のファイル選択を、開いてから結果が届くまで追う。[P] は求めたページのコールバック。
 * カメラや選択画面の間に Android がアクティビティやプロセスを再作成すると、ページもコールバックも無くなり、[restored] のみが残る。
 */
internal class FileChooserSession<P : Any>(restored: Asked? = null) {
  var asked: Asked? = restored
    private set
  private var page: P? = null

  /** 応答していないコールバックがあれば返す。WebView は、応答があるまで次の選択を開かない */
  fun ask(callback: P, what: Asked): P? {
    val unanswered = page
    page = callback
    asked = what
    return unanswered
  }

  /** 求めていない結果なら null */
  fun answer(ok: Boolean, files: Int): Answer<P>? {
    val what = asked ?: return null
    val callback = page
    asked = null
    page = null
    val delivery = when {
      !ok -> ChooserDelivery.CANCELLED
      files == 0 -> ChooserDelivery.EMPTY
      callback != null -> ChooserDelivery.PAGE
      // 1 件のみの選択はアバターの画像のように添付ではないので、入力欄には入れない
      what.photoPath != null || what.multiple -> ChooserDelivery.COMPOSER
      else -> ChooserDelivery.LOST
    }
    return Answer(delivery, what, callback)
  }
}
