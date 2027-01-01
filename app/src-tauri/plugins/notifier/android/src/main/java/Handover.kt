package dev.disnans.notifier

/** ページが取りに来るまで持つもの。用意の途中のものがある間、[take] は完了を待つ */
internal class Handover<T> {
  private val items = ArrayList<T>()
  private var preparing = 0
  /** 待っているのは、最後に取りに来たページのみ。その前のページは、もう無い */
  private var waiting: ((List<T>) -> Unit)? = null

  @Synchronized fun add(item: T) {
    items.add(item)
  }

  /** 用意を始めた。対になる [deliver] を必ず呼ぶ */
  @Synchronized fun expect() {
    preparing++
  }

  fun deliver(item: T?) {
    var consumer: ((List<T>) -> Unit)? = null
    var ready: List<T> = emptyList()
    synchronized(this) {
      preparing--
      if (item != null) items.add(item)
      if (preparing == 0) {
        consumer = waiting
        waiting = null
        if (consumer != null) ready = drain()
      }
    }
    consumer?.invoke(ready)
  }

  fun take(consumer: (List<T>) -> Unit) {
    val ready: List<T>
    synchronized(this) {
      if (preparing > 0) {
        waiting = consumer
        return
      }
      ready = drain()
    }
    consumer(ready)
  }

  private fun drain(): List<T> = ArrayList(items).also { items.clear() }
}
