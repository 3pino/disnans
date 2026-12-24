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
  private val executor = Executors.newSingleThreadExecutor()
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
        DragEvent.ACTION_DRAG_STARTED -> !DndRules.shouldIgnoreDragStart(event.localState != null)
        DragEvent.ACTION_DRAG_ENTERED -> {
          lastHoverX = event.x
          lastHoverY = event.y
          emitHover("enter", DndRules.toCssPx(event.x, density), DndRules.toCssPx(event.y, density))
          true
        }
        DragEvent.ACTION_DRAG_LOCATION -> {
          if (lastHoverX.isNaN() || abs(event.x - lastHoverX) >= HOVER_MIN_DELTA_PX || abs(event.y - lastHoverY) >= HOVER_MIN_DELTA_PX) {
            lastHoverX = event.x
            lastHoverY = event.y
            emitHover("over", DndRules.toCssPx(event.x, density), DndRules.toCssPx(event.y, density))
          }
          true
        }
        DragEvent.ACTION_DRAG_EXITED, DragEvent.ACTION_DRAG_ENDED -> {
          lastHoverX = Float.NaN
          lastHoverY = Float.NaN
          emitHover("leave", null, null)
          true
        }
        DragEvent.ACTION_DROP -> {
          lastHoverX = Float.NaN
          lastHoverY = Float.NaN
          emitHover("leave", null, null)
          handleDrop(event)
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

  private fun handleDrop(event: DragEvent): Boolean {
    val clip = event.clipData ?: return false
    var sawContent = false
    val uris = ArrayList<Uri>()
    val texts = ArrayList<String>()
    var rejectedCount = 0
    for (i in 0 until clip.itemCount) {
      val item = clip.getItemAt(i)
      val uri = item.uri
      if (uri != null) {
        sawContent = true
        if (DndRules.isSafeIncomingUri(uri.scheme, uri.authority, uri.userInfo, activity.packageName)) {
          uris.add(uri)
        } else {
          rejectedCount++
        }
      } else {
        val text = item.text?.toString()
        if (!text.isNullOrEmpty()) {
          sawContent = true
          texts.add(text)
        }
      }
    }
    if (!sawContent) return false

    val perms = if (uris.isNotEmpty()) {
      try {
        activity.requestDragAndDropPermissions(event)
      } catch (_: Exception) {
        null
      }
    } else {
      null
    }

    val batchId = UUID.randomUUID().toString()
    executor.execute {
      val files = JSArray()
      val errors = JSArray()
      for (i in 0 until rejectedCount) {
        errors.put("非対応の項目")
      }
      try {
        val shareRoot = File(activity.cacheDir, SHARE_DIR)
        DndRules.cleanupStaleDirs(shareRoot, MAX_OUT_CACHE_AGE_MS)
        val resolver = activity.contentResolver
        for ((index, uri) in uris.withIndex()) {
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
          if (declaredSize > DndRules.MAX_DROP_BYTES) {
            errors.put("$safeName: 大きすぎます（${DndRules.MAX_DROP_BYTES / 1024 / 1024} MB まで）")
            continue
          }
          val itemDir = File(shareRoot, "$batchId-$index").apply { mkdirs() }
          val out = File(itemDir, safeName)
          try {
            val total = resolver.openInputStream(uri)?.use { input ->
              out.outputStream().buffered().use { output ->
                DndRules.copyStreamBounded(input, output)
              }
            } ?: throw IllegalStateException("開けませんでした")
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
        perms?.release()
      }

      val payload = JSObject()
        .put("files", files)
        .put("errors", errors)
      if (texts.isNotEmpty()) {
        payload.put("text", texts.joinToString("\n"))
      }
      share.enqueue(payload)
    }
    return true
  }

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
      val desc = ClipDescription(label, DndRules.mimeTypesFor(listOf(mime)))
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
