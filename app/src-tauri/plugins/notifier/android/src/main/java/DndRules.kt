package dev.disnans.notifier

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.hypot

/**
 * Pure validation and sanitization helpers for Android cross-app drag and drop.
 * Kept free of Android framework classes so it can be unit-tested on the JVM.
 */
object DndRules {
  const val MAX_NAME_BYTES = 255
  const val MAX_DROP_FILES = 50
  const val MAX_DROP_TOTAL_BYTES = 200L * 1024 * 1024
  const val MAX_DROP_BYTES = 200L * 1024 * 1024
  const val DRAG_MOVE_THRESHOLD_CSS_PX = 10f
  const val MIME_URI_LIST = "text/uri-list"
  private const val DEFAULT_NAME = "shared"
  private val SAFE_EXT = Regex("^[a-zA-Z0-9]{1,16}$")

  private val TEXT_ONLY_MIME_TYPES: Set<String> = setOf(
    "text/plain",
    "text/html",
  )

  class DropLimitException(message: String) : IOException(message)

  enum class DragDecision {
    OWN_DRAG,
    IGNORE_TO_WEBVIEW,
    EXTERNAL_ACCEPT,
  }

  /**
   * Single-shot token attached as DragEvent.localState for Disnans's own outgoing drags.
   * Ensures our own drags never leak to WebView as external HTML5 file drops (which would
   * leave the drop overlay stuck) and plugin own drops can never fire twice.
   */
  class OwnDragToken(val dragId: String, initialRotation: Int? = null) {
    private val claimed = AtomicBoolean(false)
    @Volatile private var hasOrigin = false
    @Volatile private var originX = 0f
    @Volatile private var originY = 0f
    @Volatile private var startRotation: Int? = initialRotation
    @Volatile var rotated = false
      private set
    @Volatile private var rawMoved = false
    val moved: Boolean get() = rawMoved

    fun tryClaim(): Boolean = claimed.compareAndSet(false, true)

    /**
     * Track display rotation changes so rotating while holding a long-press drag
     * resets the origin and moved state instead of misinterpreting the jump as a move.
     */
    fun recordRotation(rotation: Int?) {
      if (rotation == null) return
      val initial = startRotation
      if (initial == null) {
        startRotation = rotation
        return
      }
      if (rotation != initial) {
        startRotation = rotation
        rotated = true
        hasOrigin = false
        rawMoved = false
      }
    }

    /**
     * Track drag positions in CSS px to detect whether the user moved before lifting.
     * Catches drag-away-and-back gestures so lift-without-moving stays distinct from a drop.
     */
    fun recordPosition(x: Float, y: Float, threshold: Float = DRAG_MOVE_THRESHOLD_CSS_PX) {
      if (!x.isFinite() || !y.isFinite()) return
      if (!hasOrigin) {
        originX = x
        originY = y
        hasOrigin = true
        return
      }
      if (!rawMoved && hypot((x - originX).toDouble(), (y - originY).toDouble()) >= threshold) {
        rawMoved = true
      }
    }
  }

  /**
   * Remembers how the current drag was classified at ACTION_DRAG_STARTED.
   * OWN_DRAG and EXTERNAL_ACCEPT are consumed natively until ACTION_DRAG_ENDED.
   * IGNORE_TO_WEBVIEW returns false until ACTION_DRAG_ENDED so WebView keeps internal/text drags.
   */
  class DragEventGate {
    private var decision = DragDecision.IGNORE_TO_WEBVIEW

    fun onStarted(decision: DragDecision): Boolean {
      this.decision = decision
      return decision != DragDecision.IGNORE_TO_WEBVIEW
    }

    fun onStarted(ignored: Boolean): Boolean =
      onStarted(if (ignored) DragDecision.IGNORE_TO_WEBVIEW else DragDecision.EXTERNAL_ACCEPT)

    fun shouldProcess(isEnded: Boolean): Boolean {
      val allow = decision == DragDecision.EXTERNAL_ACCEPT
      if (isEnded) decision = DragDecision.IGNORE_TO_WEBVIEW
      return allow
    }

    fun consume(isEnded: Boolean): DragDecision {
      val d = decision
      if (isEnded) decision = DragDecision.IGNORE_TO_WEBVIEW
      return d
    }
  }

  fun classifyDragStart(isOwnDrag: Boolean, hasLocalState: Boolean, mimeTypes: List<String> = emptyList()): DragDecision {
    if (isOwnDrag) return DragDecision.OWN_DRAG
    if (shouldIgnoreDragStart(hasLocalState, mimeTypes)) return DragDecision.IGNORE_TO_WEBVIEW
    return DragDecision.EXTERNAL_ACCEPT
  }

  /**
   * Ignore drags originating inside this process (including our own outgoing drag)
   * and text-only drags (so WebView handles input drags and JS distinguishes internal vs external text).
   */
  fun shouldIgnoreDragStart(hasLocalState: Boolean, mimeTypes: List<String> = emptyList()): Boolean {
    if (hasLocalState) return true
    val lower = mimeTypes.map { it.trim().lowercase(Locale.ROOT) }.filter { it.isNotEmpty() }
    if (lower.isNotEmpty() && lower.all { it in TEXT_ONLY_MIME_TYPES }) return true
    return false
  }

  /**
   * Only accept content:// URIs from other apps. Reject file:// and any authority
   * belonging to our own package so a drop can never read private app files.
   */
  fun isSafeIncomingUri(
    scheme: String?,
    authority: String?,
    userInfo: String?,
    ownPackageName: String,
  ): Boolean {
    if (scheme == null || !scheme.equals("content", ignoreCase = true)) return false
    if (authority.isNullOrBlank()) return false
    if (!userInfo.isNullOrEmpty()) return false
    if (ownPackageName.isNotEmpty()) {
      if (authority.equals(ownPackageName, ignoreCase = true)) return false
      if (authority.startsWith("$ownPackageName.", ignoreCase = true)) return false
    }
    return true
  }

  /**
   * Only allow dragging out files located strictly inside the app's dnd-out cache root.
   */
  fun isSafeOutgoingFile(fileCanonicalPath: String, allowedRootCanonicalPath: String): Boolean {
    val root = allowedRootCanonicalPath.trimEnd('/')
    if (root.isEmpty()) return false
    return fileCanonicalPath.startsWith("$root/")
  }

  /**
   * Turn an untrusted display name into a single safe basename (no separators,
   * no control characters, never "." or "..", capped to 255 UTF-8 bytes).
   */
  fun sanitizeFileName(raw: String?, fallbackExt: String? = null): String {
    val base = (raw ?: "")
      .substringAfterLast('/')
      .substringAfterLast('\\')
      .filterNot { it == '\u0000' || it.code < 0x20 || it.code == 0x7f }
      .map { if (it in ":*?\"<>|") '_' else it }
      .joinToString("")
      .trim()

    val valid = if (base.isEmpty() || base == "." || base == "..") {
      val ext = fallbackExt?.trim()?.trimStart('.')
      if (ext != null && SAFE_EXT.matches(ext)) "$DEFAULT_NAME.$ext" else DEFAULT_NAME
    } else {
      base
    }

    return truncateUtf8PreservingExt(valid, MAX_NAME_BYTES)
  }

  private fun truncateUtf8PreservingExt(name: String, maxBytes: Int): String {
    if (name.toByteArray(Charsets.UTF_8).size <= maxBytes) return name
    val dot = name.lastIndexOf('.')
    val ext = if (dot > 0 && dot < name.length - 1) name.substring(dot) else ""
    val extBytes = ext.toByteArray(Charsets.UTF_8).size
    val useExt = if (extBytes < maxBytes - 1) ext else ""
    val stemLimit = maxBytes - useExt.toByteArray(Charsets.UTF_8).size
    val stemSource = if (useExt.isNotEmpty()) name.substring(0, dot) else name
    val sb = StringBuilder()
    var used = 0
    var i = 0
    while (i < stemSource.length) {
      val cp = stemSource.codePointAt(i)
      val charCount = Character.charCount(cp)
      val chunk = stemSource.substring(i, i + charCount)
      val len = chunk.toByteArray(Charsets.UTF_8).size
      if (used + len > stemLimit) break
      sb.append(chunk)
      used += len
      i += charCount
    }
    val result = sb.toString() + useExt
    return if (result.isEmpty() || result == "." || result == "..") DEFAULT_NAME else result
  }

  fun mimeTypesFor(mimes: List<String>): Array<String> {
    val clean = LinkedHashSet<String>()
    for (m in mimes) {
      val trimmed = m.trim()
      if (trimmed.isNotEmpty()) clean.add(trimmed)
    }
    return if (clean.isEmpty()) arrayOf("*/*") else clean.toTypedArray()
  }

  /**
   * MIME types for outgoing cross-app drags. Always includes `text/uri-list`
   * so receivers that ignore text-only drags still accept `.txt` / `.md` / `.log` files.
   */
  fun outgoingMimeTypesFor(mimes: List<String>): Array<String> {
    val list = mimeTypesFor(mimes).toMutableList()
    if (list.none { it.equals(MIME_URI_LIST, ignoreCase = true) }) {
      list.add(MIME_URI_LIST)
    }
    return list.toTypedArray()
  }

  fun toCssPx(px: Float, density: Float): Float =
    if (density > 0f && density.isFinite()) px / density else px

  /**
   * Stream bytes with a hard upper bound so large drops never exhaust memory or cache.
   */
  fun copyStreamBounded(
    input: InputStream,
    output: OutputStream,
    maxBytes: Long = MAX_DROP_BYTES,
    limitMessage: String = "大きすぎます（${maxBytes / 1024 / 1024} MB まで）",
    bufferSize: Int = 64 * 1024,
  ): Long {
    val buf = ByteArray(bufferSize)
    var total = 0L
    while (true) {
      val n = input.read(buf)
      if (n < 0) break
      total += n
      if (total > maxBytes) {
        throw DropLimitException(limitMessage)
      }
      output.write(buf, 0, n)
    }
    return total
  }

  fun cleanupStaleDirs(root: File, maxAgeMs: Long, nowMs: Long = System.currentTimeMillis()) {
    val children = root.listFiles() ?: return
    for (child in children) {
      if (maxAgeMs <= 0L || nowMs - child.lastModified() >= maxAgeMs) {
        child.deleteRecursively()
      }
    }
  }
}
