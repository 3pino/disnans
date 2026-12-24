package dev.disnans.notifier

import android.content.ClipData
import android.content.ClipDescription
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Point
import android.graphics.RectF
import android.net.Uri
import android.provider.OpenableColumns
import android.text.TextPaint
import android.text.TextUtils
import android.view.DragEvent
import android.view.View
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.core.content.FileProvider
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.abs

@InvokeArg
internal class StartDragArgs {
  var path: String? = null
  var name: String? = null
  var mime: String? = null
}

/**
 * Android cross-app drag and drop for Disnans.
 * Incoming drops (images, files, text) are staged into disnans-share/ and delivered
 * through NotifierShare so they attach to the Composer without auto-sending.
 * Outgoing drags are restricted strictly to files under cacheDir/dnd-out/.
 */
internal class NotifierDnd(
  private val bridge: NotifierBridge,
  private val share: NotifierShare,
) {
  private val activity get() = bridge.activity
  private val executor = Executors.newFixedThreadPool(2)
  private val dragGate = DndRules.DragEventGate()
  private var lastHoverX = Float.NaN
  private var lastHoverY = Float.NaN

  fun install(webView: WebView) {
    webView.post { installListener(webView) }
    val outRoot = File(activity.cacheDir, DND_OUT_DIR)
    executor.execute { DndRules.cleanupStaleDirs(outRoot, MAX_OUT_CACHE_AGE_MS) }
  }

  private fun installListener(target: WebView) {
    target.setOnDragListener { view, event ->
      val density = view.resources.displayMetrics.density
      when (event.action) {
        DragEvent.ACTION_DRAG_STARTED -> {
          val desc = event.clipDescription
          val mimes = if (desc != null) {
            (0 until desc.mimeTypeCount).mapNotNull { desc.getMimeType(it) }
          } else {
            emptyList()
          }
          val ignored = DndRules.shouldIgnoreDragStart(event.localState != null, mimes)
          dragGate.onStarted(ignored)
        }
        DragEvent.ACTION_DRAG_ENTERED -> {
          if (!dragGate.shouldProcess(isEnded = false)) return@setOnDragListener false
          // ENTERED coordinates are undefined on Android; wait for ACTION_DRAG_LOCATION.
          lastHoverX = Float.NaN
          lastHoverY = Float.NaN
          true
        }
        DragEvent.ACTION_DRAG_LOCATION -> {
          if (!dragGate.shouldProcess(isEnded = false)) return@setOnDragListener false
          if (lastHoverX.isNaN() || abs(event.x - lastHoverX) >= HOVER_MIN_DELTA_PX || abs(event.y - lastHoverY) >= HOVER_MIN_DELTA_PX) {
            lastHoverX = event.x
            lastHoverY = event.y
            emitHover("over", DndRules.toCssPx(event.x, density), DndRules.toCssPx(event.y, density))
          }
          true
        }
        DragEvent.ACTION_DRAG_EXITED -> {
          if (!dragGate.shouldProcess(isEnded = false)) return@setOnDragListener false
          lastHoverX = Float.NaN
          lastHoverY = Float.NaN
          emitHover("leave", null, null)
          true
        }
        DragEvent.ACTION_DRAG_ENDED -> {
          if (!dragGate.shouldProcess(isEnded = true)) return@setOnDragListener false
          lastHoverX = Float.NaN
          lastHoverY = Float.NaN
          emitHover("leave", null, null)
          true
        }
        DragEvent.ACTION_DROP -> {
          if (!dragGate.shouldProcess(isEnded = false)) return@setOnDragListener false
          val cssX = DndRules.toCssPx(event.x, density)
          val cssY = DndRules.toCssPx(event.y, density)
          lastHoverX = Float.NaN
          lastHoverY = Float.NaN
          emitHover("leave", null, null)
          handleDrop(event, cssX, cssY)
        }
        else -> false
      }
    }
  }

  private fun emitHover(type: String, x: Float?, y: Float?) {
    if (!bridge.hasListener("dnd_hover")) return
    val payload = JSObject().put("type", type)
    if (x != null && y != null) {
      payload.put("x", x.toDouble())
      payload.put("y", y.toDouble())
    }
    bridge.trigger("dnd_hover", payload)
  }

  private fun handleDrop(event: DragEvent, cssX: Float, cssY: Float): Boolean {
    val clip = event.clipData ?: return false
    var sawUri = false
    val uris = ArrayList<Uri>()
    var rejectedCount = 0
    for (i in 0 until clip.itemCount) {
      val uri = clip.getItemAt(i).uri ?: continue
      sawUri = true
      if (DndRules.isSafeIncomingUri(uri.scheme, uri.authority, uri.userInfo, activity.packageName)) {
        uris.add(uri)
      } else {
        rejectedCount++
      }
    }
    // Text-only drags are left to WebView so input fields and JS internal-vs-external checks handle them.
    if (!sawUri) return false

    val files = JSArray()
    val errors = JSArray()
    for (i in 0 until rejectedCount) {
      errors.put("非対応の項目")
    }
    if (uris.isEmpty()) {
      share.enqueue(dropPayload(files, errors, cssX, cssY))
      return true
    }

    // L3: Reject when the sender did not grant temporary read permissions.
    val perms = try {
      activity.requestDragAndDropPermissions(event)
    } catch (_: Exception) {
      null
    }
    if (perms == null) {
      errors.put("この項目は受け取れません")
      share.enqueue(dropPayload(files, errors, cssX, cssY))
      return true
    }

    val batch = if (uris.size > DndRules.MAX_DROP_FILES) {
      errors.put("一度に ${DndRules.MAX_DROP_FILES} 件までです")
      uris.subList(0, DndRules.MAX_DROP_FILES).toList()
    } else {
      uris
    }

    val batchId = UUID.randomUUID().toString()
    executor.execute {
      var totalBatchBytes = 0L
      try {
        val shareRoot = File(activity.cacheDir, SHARE_DIR)
        DndRules.cleanupStaleDirs(shareRoot, MAX_OUT_CACHE_AGE_MS)
        val resolver = activity.contentResolver
        for ((index, uri) in batch.withIndex()) {
          val mime = try { resolver.getType(uri) } catch (_: Exception) { null }
            ?.takeIf { it.isNotBlank() && !it.endsWith("/*") }
            ?: "application/octet-stream"
          val fallbackExt = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime)
          var rawName: String? = null
          var declaredSize = -1L
          try {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
              if (c.moveToFirst()) {
                val ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val si = c.getColumnIndex(OpenableColumns.SIZE)
                if (ni >= 0 && !c.isNull(ni)) rawName = c.getString(ni)
                if (si >= 0 && !c.isNull(si)) declaredSize = c.getLong(si)
              }
            }
          } catch (_: Exception) {
            // Fall back to URI segment or MIME extension below.
          }
          val safeName = DndRules.sanitizeFileName(rawName ?: uri.lastPathSegment, fallbackExt)
          val remainingTotal = (DndRules.MAX_DROP_TOTAL_BYTES - totalBatchBytes).coerceAtLeast(0L)
          val allowedBytes = minOf(DndRules.MAX_DROP_BYTES, remainingTotal)
          if (declaredSize > DndRules.MAX_DROP_BYTES) {
            errors.put("$safeName: 大きすぎます（${DndRules.MAX_DROP_BYTES / 1024 / 1024} MB まで）")
            continue
          }
          if (declaredSize > remainingTotal) {
            errors.put("$safeName: 合計 ${DndRules.MAX_DROP_TOTAL_BYTES / 1024 / 1024} MB までです")
            continue
          }
          val itemDir = File(shareRoot, "$batchId-$index").apply { mkdirs() }
          val out = File(itemDir, safeName)
          try {
            val limitMsg = if (remainingTotal < DndRules.MAX_DROP_BYTES) {
              "合計 ${DndRules.MAX_DROP_TOTAL_BYTES / 1024 / 1024} MB までです"
            } else {
              "大きすぎます（${DndRules.MAX_DROP_BYTES / 1024 / 1024} MB まで）"
            }
            val total = resolver.openInputStream(uri)?.use { input ->
              out.outputStream().buffered().use { output ->
                DndRules.copyStreamBounded(input, output, maxBytes = allowedBytes, limitMessage = limitMsg)
              }
            } ?: throw IllegalStateException("開けませんでした")
            totalBatchBytes += total
            files.put(
              JSObject()
                .put("path", out.absolutePath)
                .put("name", safeName)
                .put("mime", mime)
                .put("size", total),
            )
          } catch (ex: Exception) {
            out.delete()
            itemDir.delete()
            errors.put("$safeName: ${ex.message ?: ex.javaClass.simpleName}")
          }
        }
      } finally {
        perms.release()
      }

      share.enqueue(dropPayload(files, errors, cssX, cssY))
    }
    return true
  }

  private fun dropPayload(files: JSArray, errors: JSArray, cssX: Float, cssY: Float): JSObject =
    JSObject()
      .put("source", "drop")
      .put("x", cssX.toDouble())
      .put("y", cssY.toDouble())
      .put("files", files)
      .put("errors", errors)

  /**
   * Start a read-only global cross-app drag for a prepared cache file under cacheDir/dnd-out/.
   */
  fun startDrag(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(StartDragArgs::class.java)
      val rawPath = args.path ?: run {
        invoke.reject("ドラッグするファイルがありません")
        return
      }
      val file = File(rawPath)
      val root = File(activity.cacheDir, DND_OUT_DIR)
      if (!file.exists() || !file.isFile || !DndRules.isSafeOutgoingFile(file.canonicalPath, root.canonicalPath)) {
        invoke.reject("このファイルはドラッグできません")
        return
      }
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
      val mime = args.mime?.takeIf { it.isNotBlank() }
        ?: activity.contentResolver.getType(uri)
        ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase())
        ?: "*/*"
      val label = DndRules.sanitizeFileName(args.name ?: file.name)
      val desc = ClipDescription(label, DndRules.outgoingMimeTypesFor(listOf(mime)))
      val clip = ClipData(desc, ClipData.Item(uri))
      activity.runOnUiThread {
        try {
          val view = bridge.webView ?: activity.window.decorView
          val flags = View.DRAG_FLAG_GLOBAL or View.DRAG_FLAG_GLOBAL_URI_READ
          val started = view.startDragAndDrop(clip, LabelDragShadowBuilder(view, label), DRAG_OUT_MARKER, flags)
          if (started) invoke.resolve()
          else invoke.reject("ドラッグを開始できませんでした")
        } catch (ex: Exception) {
          invoke.reject("ドラッグを開始できませんでした: ${ex.message}")
        }
      }
    } catch (ex: Exception) {
      invoke.reject("ドラッグを開始できませんでした: ${ex.message}")
    }
  }

  fun shutdown() {
    executor.shutdown()
  }

  private class LabelDragShadowBuilder(private val host: View, label: String) : View.DragShadowBuilder(host) {
    private val density = host.resources.displayMetrics.density
    private val textPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.WHITE
      textSize = 14f * density
    }
    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(220, 32, 36, 44)
    }
    private val maxTextWidth = 220f * density
    private val padX = 14f * density
    private val padY = 8f * density
    private val display = TextUtils.ellipsize(label, textPaint, maxTextWidth, TextUtils.TruncateAt.END).toString()
    private val shadowWidth = (textPaint.measureText(display) + padX * 2f).toInt().coerceAtLeast(1)
    private val shadowHeight = (textPaint.fontMetrics.let { it.descent - it.ascent } + padY * 2f).toInt().coerceAtLeast(1)

    override fun onProvideShadowMetrics(outShadowSize: Point, outShadowTouchPoint: Point) {
      outShadowSize.set(shadowWidth, shadowHeight)
      outShadowTouchPoint.set(shadowWidth / 2, shadowHeight / 2)
    }

    override fun onDrawShadow(canvas: Canvas) {
      val radius = shadowHeight / 2f
      canvas.drawRoundRect(RectF(0f, 0f, shadowWidth.toFloat(), shadowHeight.toFloat()), radius, radius, bgPaint)
      val baseline = padY - textPaint.fontMetrics.ascent
      canvas.drawText(display, padX, baseline, textPaint)
    }
  }

  companion object {
    private const val SHARE_DIR = "disnans-share"
    private const val DND_OUT_DIR = "dnd-out"
    private const val MAX_OUT_CACHE_AGE_MS = 24L * 60 * 60 * 1000
    private const val HOVER_MIN_DELTA_PX = 4f
    private val DRAG_OUT_MARKER = Any()
  }
}
