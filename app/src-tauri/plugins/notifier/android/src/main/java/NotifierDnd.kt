package dev.disnans.notifier

import android.content.ClipData
import android.content.ClipDescription
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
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
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs

@InvokeArg
internal class StartDragItem {
  var path: String? = null
  var name: String? = null
  var mime: String? = null
}

@InvokeArg
internal class DragShadowStyleArg {
  var bg: String? = null
  var surface2: String? = null
  var border: String? = null
  var text: String? = null
  var textMuted: String? = null
  var accent: String? = null
  var accentSoft: String? = null
  var shadow: String? = null
  var widthDp: Float? = null
  var heightDp: Float? = null
  var offsetYDp: Float? = null
  var radiusDp: Float? = null
  var padXDp: Float? = null
  var gapDp: Float? = null
  var textSizeDp: Float? = null
  var borderWidthDp: Float? = null
  var stackOffsetDp: Float? = null
  var iconTileSizeDp: Float? = null
  var iconTileRadiusDp: Float? = null
  var iconSizeDp: Float? = null
  var shadowPadDp: Float? = null
  var shadowSpreadDp: Float? = null
  var shadowOffsetYDp: Float? = null
  var grabMs: Long? = null
  var animStartScale: Float? = null
  var animPopScale: Float? = null
  var animTotalRatio: Float? = null
  var animStartStop: Float? = null
  var animPopStop: Float? = null
  var cardPng: String? = null
  var cardScale: Float? = null
  var viewportWidthCss: Float? = null
  var cardHotXCss: Float? = null
  var cardHotYCss: Float? = null
  var cardGrabXDp: Float? = null
  var cardWidthCss: Float? = null
  var cardHeightCss: Float? = null
  var rowTextSizeCss: Float? = null
  var rowTextRatio: Float? = null
  var rowIconSizeCss: Float? = null
  var textZoom: Float? = null
  var devicePixelRatio: Float? = null
}

@InvokeArg
internal class StartDragArgs {
  var path: String? = null
  var name: String? = null
  var mime: String? = null
  var dragId: String? = null
  var items: List<StartDragItem>? = null
  var shadowStyle: DragShadowStyleArg? = null
}

@InvokeArg
internal class DeferredDragItemArg {
  var key: String? = null
  var name: String? = null
  var mime: String? = null
  var size: Long = -1L
}

@InvokeArg
internal class StartDeferredDragArgs {
  var items: List<DeferredDragItemArg>? = null
  var dragId: String? = null
  var shadowStyle: DragShadowStyleArg? = null
}

@InvokeArg
internal class ProvideDndFileArgs {
  var token: String? = null
  var path: String? = null
  var error: String? = null
}

/**
 * Android cross-app drag and drop for Disnans.
 * Incoming drops (images, files, text) are staged into disnans-share/ and delivered
 * through NotifierShare without sending anything automatically.
 * Outgoing drags are restricted strictly to files under cacheDir/dnd-out/.
 */
internal class NotifierDnd(
  private val bridge: NotifierBridge,
  private val share: NotifierShare,
) {
  private val activity get() = bridge.activity
  private var executor = Executors.newFixedThreadPool(2)
  private val dragGate = DndRules.DragEventGate()
  private val nextDropId = AtomicLong(1L)
  private var activeOwnDrag: DndRules.OwnDragToken? = null
  private var activeShadowCancel: (() -> Unit)? = null
  private var lastHoverX = Float.NaN
  private var lastHoverY = Float.NaN

  fun install(webView: WebView) {
    DndContentProvider.onOpenRequested = { token, key ->
      bridge.trigger("dnd_open_request", JSObject().put("token", token).put("key", key))
    }
    DndContentProvider.onOpenTimeout = { token, key ->
      bridge.trigger("dnd_open_cancel", JSObject().put("token", token).put("key", key).put("reason", "timeout"))
    }
    webView.post { installListener(webView) }
    val outRoot = File(activity.cacheDir, DND_OUT_DIR)
    executor.execute { DndRules.cleanupStaleDirs(outRoot, MAX_OUT_CACHE_AGE_MS) }
  }

  private fun installListener(target: WebView) {
    target.setOnDragListener { view, event ->
      val density = view.resources.displayMetrics.density
      when (event.action) {
        DragEvent.ACTION_DRAG_STARTED -> {
          val own = event.localState as? DndRules.OwnDragToken
          val desc = event.clipDescription
          val mimes = if (desc != null) {
            (0 until desc.mimeTypeCount).mapNotNull { desc.getMimeType(it) }
          } else {
            emptyList()
          }
          val decision = DndRules.classifyDragStart(own != null, event.localState != null, mimes)
          activeOwnDrag = if (decision == DndRules.DragDecision.OWN_DRAG) own else null
          lastHoverX = Float.NaN
          lastHoverY = Float.NaN
          dragGate.onStarted(decision)
        }
        DragEvent.ACTION_DRAG_ENTERED -> {
          val decision = dragGate.consume(isEnded = false)
          if (decision == DndRules.DragDecision.IGNORE_TO_WEBVIEW) return@setOnDragListener false
          // ENTERED coordinates are undefined on Android; wait for ACTION_DRAG_LOCATION.
          lastHoverX = Float.NaN
          lastHoverY = Float.NaN
          true
        }
        DragEvent.ACTION_DRAG_LOCATION -> {
          val decision = dragGate.consume(isEnded = false)
          if (decision == DndRules.DragDecision.IGNORE_TO_WEBVIEW) return@setOnDragListener false
          val cssX = DndRules.toCssPx(event.x, density)
          val cssY = DndRules.toCssPx(event.y, density)
          if (decision == DndRules.DragDecision.OWN_DRAG) {
            val own = activeOwnDrag
            own?.recordRotation(currentDisplayRotation(view))
            own?.recordPosition(cssX, cssY)
            if (own != null) {
              if (lastHoverX.isNaN() || abs(event.x - lastHoverX) >= HOVER_MIN_DELTA_PX || abs(event.y - lastHoverY) >= HOVER_MIN_DELTA_PX) {
                lastHoverX = event.x
                lastHoverY = event.y
                emitHover("over", cssX, cssY, own)
              }
            }
            return@setOnDragListener true
          }
          if (lastHoverX.isNaN() || abs(event.x - lastHoverX) >= HOVER_MIN_DELTA_PX || abs(event.y - lastHoverY) >= HOVER_MIN_DELTA_PX) {
            lastHoverX = event.x
            lastHoverY = event.y
            emitHover("over", cssX, cssY, null)
          }
          true
        }
        DragEvent.ACTION_DRAG_EXITED -> {
          val decision = dragGate.consume(isEnded = false)
          if (decision == DndRules.DragDecision.IGNORE_TO_WEBVIEW) return@setOnDragListener false
          lastHoverX = Float.NaN
          lastHoverY = Float.NaN
          val own = if (decision == DndRules.DragDecision.OWN_DRAG) activeOwnDrag else null
          if (own == null || own.dragId.isNotEmpty()) emitHover("leave", null, null, own)
          true
        }
        DragEvent.ACTION_DRAG_ENDED -> {
          cancelActiveShadowAnimation()
          val decision = dragGate.consume(isEnded = true)
          val own = activeOwnDrag
          activeOwnDrag = null
          if (bridge.hasListener("dnd_drag_ended")) {
            bridge.trigger(
              "dnd_drag_ended",
              JSObject()
                .put("dragId", own?.dragId ?: "")
                .put("accepted", event.result),
            )
          }
          if (decision == DndRules.DragDecision.IGNORE_TO_WEBVIEW) return@setOnDragListener false
          lastHoverX = Float.NaN
          lastHoverY = Float.NaN
          if (decision != DndRules.DragDecision.OWN_DRAG || (own != null && own.dragId.isNotEmpty())) {
            emitHover("leave", null, null, if (decision == DndRules.DragDecision.OWN_DRAG) own else null)
          }
          true
        }
        DragEvent.ACTION_DROP -> {
          val decision = dragGate.consume(isEnded = false)
          if (decision == DndRules.DragDecision.IGNORE_TO_WEBVIEW) return@setOnDragListener false
          val cssX = DndRules.toCssPx(event.x, density)
          val cssY = DndRules.toCssPx(event.y, density)
          lastHoverX = Float.NaN
          lastHoverY = Float.NaN
          if (decision == DndRules.DragDecision.OWN_DRAG) {
            val own = (event.localState as? DndRules.OwnDragToken) ?: activeOwnDrag
            if (own != null) {
              own.recordRotation(currentDisplayRotation(view))
              own.recordPosition(cssX, cssY)
              if (own.dragId.isNotEmpty()) emitHover("leave", null, null, own)
              if (own.tryClaim() && bridge.hasListener("dnd_own_drop")) {
                bridge.trigger(
                  "dnd_own_drop",
                  JSObject()
                    .put("dragId", own.dragId)
                    .put("x", cssX.toDouble())
                    .put("y", cssY.toDouble())
                    .put("moved", own.moved)
                    .put("rotated", own.rotated),
                )
              }
            }
            // Consume our own drag so WebView never treats it as an external file drop.
            return@setOnDragListener true
          }
          emitHover("leave", null, null, null)
          handleDrop(event, cssX, cssY)
        }
        else -> false
      }
    }
  }

  private fun emitHover(type: String, x: Float?, y: Float?, own: DndRules.OwnDragToken?) {
    if (!bridge.hasListener("dnd_hover")) return
    val payload = JSObject().put("type", type)
    if (x != null && y != null) {
      payload.put("x", x.toDouble())
      payload.put("y", y.toDouble())
    }
    if (own != null) {
      payload.put("own", true)
      if (own.dragId.isNotEmpty()) payload.put("dragId", own.dragId)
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

    // Reject when the sender did not grant temporary read permissions.
    val perms = try {
      activity.requestDragAndDropPermissions(event)
    } catch (_: Exception) {
      null
    }
    if (perms == null) {
      errors.put("この項目は読み込めません")
      share.enqueue(dropPayload(files, errors, cssX, cssY))
      return true
    }

    val batch = if (uris.size > DndRules.MAX_DROP_FILES) {
      errors.put("一度に ${DndRules.MAX_DROP_FILES} 件までです")
      uris.subList(0, DndRules.MAX_DROP_FILES).toList()
    } else {
      uris
    }

    val dropId = nextDropId.getAndIncrement()
    // Emit drop coordinates immediately on ACTION_DROP so JS locks the destination before copying finishes.
    if (bridge.hasListener("dnd_drop_start")) {
      bridge.trigger(
        "dnd_drop_start",
        JSObject()
          .put("id", dropId)
          .put("x", cssX.toDouble())
          .put("y", cssY.toDouble()),
      )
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

      share.enqueue(dropPayload(files, errors, cssX, cssY, dropId))
    }
    return true
  }

  private fun dropPayload(files: JSArray, errors: JSArray, cssX: Float, cssY: Float, dropId: Long? = null): JSObject =
    JSObject()
      .put("source", "drop")
      .put("x", cssX.toDouble())
      .put("y", cssY.toDouble())
      .put("files", files)
      .put("errors", errors)
      .also { if (dropId != null) it.put("dropId", dropId) }

  /**
   * Start a read-only global cross-app drag for prepared cache files under cacheDir/dnd-out/.
   */
  fun startDrag(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(StartDragArgs::class.java)
      val requested = args.items?.takeIf { it.isNotEmpty() } ?: listOfNotNull(
        args.path?.let { p ->
          StartDragItem().apply {
            path = p
            name = args.name
            mime = args.mime
          }
        },
      )
      if (requested.isEmpty()) {
        invoke.reject("ドラッグするファイルがありません")
        return
      }
      val rootCanonical = File(activity.cacheDir, DND_OUT_DIR).canonicalPath
      val uris = ArrayList<Uri>(requested.size)
      val mimes = ArrayList<String>(requested.size)
      var firstName = ""
      for (item in requested) {
        val rawPath = item.path ?: run {
          invoke.reject("ドラッグするファイルがありません")
          return
        }
        val file = File(rawPath)
        if (!file.exists() || !file.isFile || !DndRules.isSafeOutgoingFile(file.canonicalPath, rootCanonical)) {
          invoke.reject("このファイルはドラッグできません")
          return
        }
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
        val mime = item.mime?.takeIf { it.isNotBlank() }
          ?: activity.contentResolver.getType(uri)
          ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase())
          ?: "*/*"
        if (firstName.isEmpty()) firstName = DndRules.sanitizeFileName(item.name ?: file.name)
        uris.add(uri)
        mimes.add(mime)
      }
      val label = DragShadowSpec.formatLabel(firstName, uris.size)
      val fileKind = DragShadowSpec.classifyFileKind(firstName, mimes.firstOrNull())
      val desc = ClipDescription(label, DndRules.outgoingMimeTypesFor(mimes))
      val clip = ClipData(desc, ClipData.Item(uris[0]))
      for (i in 1 until uris.size) clip.addItem(ClipData.Item(uris[i]))
      val styleArg = args.shadowStyle
      activity.runOnUiThread {
        try {
          cancelActiveShadowAnimation()
          val view = bridge.webView ?: activity.window.decorView
          val token = DndRules.OwnDragToken(args.dragId ?: "", currentDisplayRotation(view))
          val shadowStyle = resolveShadowStyle(view, styleArg)
          val image = decodeCardImage(view, styleArg)
          val shadow = FileCardDragShadowBuilder(
            host = view,
            rawLabel = label,
            kind = fileKind,
            count = uris.size,
            cardStyle = shadowStyle,
            animationsEnabled = FileCardDragShadowBuilder.areAnimationsEnabled(view),
            image = image,
          )
          val flags = View.DRAG_FLAG_GLOBAL or View.DRAG_FLAG_GLOBAL_URI_READ or View.DRAG_FLAG_OPAQUE
          val started = view.startDragAndDrop(clip, shadow, token, flags)
          if (started) {
            activeShadowCancel = shadow.startEntranceAnimation(view)
            logShadowMetrics(view, styleArg, shadow, image != null)
            invoke.resolve()
          } else {
            invoke.reject("ドラッグを開始できませんでした")
          }
        } catch (ex: Exception) {
          invoke.reject("ドラッグを開始できませんでした: ${ex.message}")
        }
      }
    } catch (ex: Exception) {
      invoke.reject("ドラッグを開始できませんでした: ${ex.message}")
    }
  }

  /**
   * Start a deferred cross-app drag immediately without waiting for downloads.
   * ClipData holds unguessable DndContentProvider URIs; downloads only run when an external
   * receiver calls openFile(). Dropping inside the same app never calls openFile().
   */
  fun startDeferredDrag(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(StartDeferredDragArgs::class.java)
      val items = args.items ?: emptyList()
      if (items.isEmpty()) {
        invoke.reject("ドラッグするファイルがありません")
        return
      }
      val tokens = ArrayList<String>(items.size)
      val uris = ArrayList<Uri>(items.size)
      val mimes = ArrayList<String>(items.size)
      var firstName = ""
      for (item in items) {
        val key = item.key?.takeIf { it.isNotBlank() } ?: run {
          DndContentProvider.registry.removeTokens(tokens)
          invoke.reject("ドラッグする項目が不正です")
          return
        }
        val safeName = DndRules.sanitizeFileName(item.name)
        val mime = item.mime?.trim()?.takeIf { it.isNotEmpty() && !it.endsWith("/*") }
          ?: safeName.substringAfterLast('.', "").lowercase().takeIf { it.isNotEmpty() }
            ?.let { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) }
          ?: "application/octet-stream"
        val tok = DndContentProvider.registry.register(key = key, rawName = safeName, rawMime = mime, size = item.size)
        tokens.add(tok)
        uris.add(DndContentProvider.uriFor(activity.packageName, tok))
        mimes.add(mime)
        if (firstName.isEmpty()) firstName = safeName
      }
      val label = DragShadowSpec.formatLabel(firstName, uris.size)
      val fileKind = DragShadowSpec.classifyFileKind(firstName, mimes.firstOrNull())
      val desc = ClipDescription(label, DndRules.outgoingMimeTypesFor(mimes))
      val clip = ClipData(desc, ClipData.Item(uris[0]))
      for (i in 1 until uris.size) clip.addItem(ClipData.Item(uris[i]))
      val styleArg = args.shadowStyle
      activity.runOnUiThread {
        try {
          cancelActiveShadowAnimation()
          val view = bridge.webView ?: activity.window.decorView
          val tokenObj = DndRules.OwnDragToken(args.dragId ?: "", currentDisplayRotation(view))
          val shadowStyle = resolveShadowStyle(view, styleArg)
          val image = decodeCardImage(view, styleArg)
          val shadow = FileCardDragShadowBuilder(
            host = view,
            rawLabel = label,
            kind = fileKind,
            count = uris.size,
            cardStyle = shadowStyle,
            animationsEnabled = FileCardDragShadowBuilder.areAnimationsEnabled(view),
            image = image,
          )
          val flags = View.DRAG_FLAG_GLOBAL or View.DRAG_FLAG_GLOBAL_URI_READ or View.DRAG_FLAG_OPAQUE
          val started = view.startDragAndDrop(clip, shadow, tokenObj, flags)
          if (started) {
            activeShadowCancel = shadow.startEntranceAnimation(view)
            logShadowMetrics(view, styleArg, shadow, image != null)
            val arr = JSArray()
            for (t in tokens) arr.put(t)
            invoke.resolve(JSObject().put("tokens", arr))
          } else {
            DndContentProvider.registry.removeTokens(tokens)
            invoke.reject("ドラッグを開始できませんでした")
          }
        } catch (ex: Exception) {
          DndContentProvider.registry.removeTokens(tokens)
          invoke.reject("ドラッグを開始できませんでした: ${ex.message}")
        }
      }
    } catch (ex: Exception) {
      invoke.reject("ドラッグを開始できませんでした: ${ex.message}")
    }
  }

  /**
   * Complete a pending DndContentProvider openFile() request with a downloaded file inside
   * cacheDir/dnd-out/, or with an error message to fail the binder waiter cleanly.
   */
  fun provideDndFile(invoke: Invoke) {
    val args = invoke.parseArgs(ProvideDndFileArgs::class.java)
    val rootCanonical = try {
      File(activity.cacheDir, DND_OUT_DIR).canonicalPath
    } catch (_: Exception) {
      ""
    }
    val file = args.path?.takeIf { it.isNotBlank() }?.let { File(it) }
    val ok = DndContentProvider.registry.provide(args.token, file, rootCanonical, args.error)
    invoke.resolve(JSObject().put("ok", ok))
  }

  fun shutdown() {
    DndContentProvider.onOpenRequested = null
    DndContentProvider.onOpenTimeout = null
    DndContentProvider.registry.failAll("アプリが終了しました")
    cancelActiveShadowAnimation()
    executor.shutdown()
    // For the next activity. It has no thread until it is used
    executor = Executors.newFixedThreadPool(2)
  }

  private fun currentDisplayRotation(view: View): Int? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      activity.display?.rotation ?: view.display?.rotation
    } else {
      view.display?.rotation
    }

  private fun cancelActiveShadowAnimation() {
    val cancel = activeShadowCancel
    activeShadowCancel = null
    if (cancel != null) {
      activity.runOnUiThread { runCatching { cancel() } }
    }
  }

  private var lastShadowMetrics = ""

  /** Numbers about the card size for the diagnostic log (only when they change). A failure here must not fail the drag. */
  private fun logShadowMetrics(view: View, arg: DragShadowStyleArg?, shadow: View.DragShadowBuilder, usedImage: Boolean) {
    runCatching {
      val line = shadowDiagnostics(view, arg, shadow, usedImage).entries.joinToString(" ") { "${it.key}=${it.value}" }
      if (line != lastShadowMetrics) {
        lastShadowMetrics = line
        DiagLog.i("[dnd] card $line")
      }
    }
  }

  private fun resolveShadowStyle(view: View, arg: DragShadowStyleArg?): DragShadowSpec.Style =
    DragShadowSpec.resolveStyle(
      dark = FileCardDragShadowBuilder.isDarkTheme(view),
      bg = arg?.bg,
      surface2 = arg?.surface2,
      border = arg?.border,
      text = arg?.text,
      textMuted = arg?.textMuted,
      accent = arg?.accent,
      accentSoft = arg?.accentSoft,
      shadow = arg?.shadow,
      widthDp = arg?.widthDp,
      heightDp = arg?.heightDp,
      offsetYDp = arg?.offsetYDp,
      radiusDp = arg?.radiusDp,
      padXDp = arg?.padXDp,
      gapDp = arg?.gapDp,
      textSizeDp = arg?.textSizeDp,
      borderWidthDp = arg?.borderWidthDp,
      stackOffsetDp = arg?.stackOffsetDp,
      iconTileSizeDp = arg?.iconTileSizeDp,
      iconTileRadiusDp = arg?.iconTileRadiusDp,
      iconSizeDp = arg?.iconSizeDp,
      shadowPadDp = arg?.shadowPadDp,
      shadowSpreadDp = arg?.shadowSpreadDp,
      shadowOffsetYDp = arg?.shadowOffsetYDp,
      grabMs = arg?.grabMs,
      animStartScale = arg?.animStartScale,
      animPopScale = arg?.animPopScale,
      animTotalRatio = arg?.animTotalRatio,
      animStartStop = arg?.animStartStop,
      animPopStop = arg?.animPopStop,
      grabXDp = arg?.cardGrabXDp,
    )

  companion object {
    private const val SHARE_DIR = "disnans-share"
    private const val DND_OUT_DIR = "dnd-out"
    private const val MAX_OUT_CACHE_AGE_MS = 24L * 60 * 60 * 1000
    private const val HOVER_MIN_DELTA_PX = 4f
  }
}
