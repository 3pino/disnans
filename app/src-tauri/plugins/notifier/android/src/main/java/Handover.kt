package dev.disnans.notifier

/**
 * ページに渡すもの。取りに来るページが無い間は持っておき、取った後に届いたものは、そのページに送る。
 * ページがカメラや選択画面の後ろに見えていると、結果より先に読み込まれて、取りに来ることがある。
 */
internal class Handover<T> {
  private class Page<T>(val first: (List<T>) -> Unit, val later: (List<T>) -> Unit) {
    var answered = false
  }

  private val items = ArrayList<T>()
  private var preparing = 0
  private var page: Page<T>? = null

  fun add(item: T) {
    synchronized(this) {
      items.add(item)
      hand()
    }?.invoke()
  }

  /** 用意を始めた。対になる [deliver] を必ず呼ぶ */
  @Synchronized fun expect() {
    preparing++
  }

  fun deliver(item: T?) {
    synchronized(this) {
      preparing--
      if (item != null) items.add(item)
      hand()
    }?.invoke()
  }

  /** [first] は用意の途中のものが揃ってから 1 回、[later] はその後に届くたびに呼ぶ */
  fun take(first: (List<T>) -> Unit, later: (List<T>) -> Unit) {
    synchronized(this) {
      page = Page(first, later)
      hand()
    }?.invoke()
  }

  /** 取りに来たページは、もう無い */
  @Synchronized fun pageGone() {
    page = null
  }

  /** 渡せるものがあれば、ロックの外で呼ぶ処理を返す */
  private fun hand(): (() -> Unit)? {
    val to = page ?: return null
    if (preparing > 0 || (to.answered && items.isEmpty())) return null
    val send = if (to.answered) to.later else to.first
    to.answered = true
    val ready = ArrayList(items)
    items.clear()
    return { send(ready) }
  }
}
