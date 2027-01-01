package dev.disnans.notifier

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.concurrent.thread

/** ページが無いときに撮った写真・選んだファイル。プロセス全体で 1 つ: アクティビティを再作成しても、プラグインは元のインスタンスのまま */
internal val composerFiles = Handover<JSObject>()

/**
 * WebView のファイルの選択（`<input type=file>`。カメラでの撮影を含む）。
 * wry は、選択を開いたアクティビティにのみ結果を渡すので、カメラや選択画面の間にアクティビティやプロセスが再作成されると、
 * 写真もファイルも、何も表示せずに無くなる。ここは再作成の後も結果を受け取り、ページが無ければ、共有されたファイルと同じ経路で
 * 入力欄に渡す。
 *
 * アクティビティの onCreate で、super の後に作ること。結果の受け取りは、開始の前にしか登録できない。
 */
class NotifierFileChooser(private val activity: ComponentActivity) {
  private val session: FileChooserSession<ValueCallback<Array<Uri?>?>>
  private val chooser: ActivityResultLauncher<Intent>
  private val permission: ActivityResultLauncher<String>

  init {
    DiagLog.init(activity)
    // 新しいアクティビティのページは、まだ取りに来ていない。Tauri がプラグインを作り直さなくてもわかるように、ここで伝える
    composerFiles.pageGone()
    val saved = activity.savedStateRegistry.consumeRestoredStateForKey(CHOOSER_KEY)
    val restored = saved?.takeIf { it.containsKey(MULTIPLE) }?.let { Asked(it.getString(PHOTO), it.getBoolean(MULTIPLE)) }
    if (restored != null) DiagLog.i(DiagLog.numbered("[attach] recreated while a chooser was open"))
    session = FileChooserSession(restored)
    activity.savedStateRegistry.registerSavedStateProvider(CHOOSER_KEY) {
      Bundle().apply {
        session.asked?.let {
          putString(PHOTO, it.photoPath)
          putBoolean(MULTIPLE, it.multiple)
        }
      }
    }
    // 固定のキーで登録するので、再作成したアクティビティに、前の選択の結果が届く
    val registry = activity.activityResultRegistry
    chooser = registry.register(CHOOSER_KEY, activity, ActivityResultContracts.StartActivityForResult()) { onResult(it.resultCode, it.data) }
    permission = registry.register(PERMISSION_KEY, activity, ActivityResultContracts.RequestPermission()) { onPermission(it) }
  }

  /** 扱わない選択（動画の撮影）は false */
  fun show(callback: ValueCallback<Array<Uri?>?>, params: FileChooserParams): Boolean {
    val camera = params.isCaptureEnabled && "image/*" in params.acceptTypes
    if (!camera && params.isCaptureEnabled && "video/*" in params.acceptTypes) return false
    val multiple = params.mode == FileChooserParams.MODE_OPEN_MULTIPLE
    val asked = if (camera) Asked(newPhoto().path, multiple = false) else Asked(null, multiple)
    session.ask(callback, asked)?.onReceiveValue(null)
    if (!camera) {
      openPicker(params, multiple)
    } else if (activity.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
      openCamera()
    } else {
      permission.launch(Manifest.permission.CAMERA)
    }
    return true
  }

  private fun newPhoto(): File {
    cleanShareCache(activity)
    val time = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
    return File(newShareDir(activity), "JPEG_$time.jpg")
  }

  private fun onPermission(granted: Boolean) {
    if (granted) return openCamera()
    DiagLog.w("[attach] camera permission denied")
    giveUp("カメラの権限がありません")
  }

  private fun openCamera() {
    val photo = session.asked?.photoPath?.let(::File) ?: return
    try {
      photo.parentFile?.mkdirs()
      photo.createNewFile()
      chooser.launch(Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uriOf(photo)))
      DiagLog.i(DiagLog.numbered("[attach] camera opened"))
    } catch (e: ActivityNotFoundException) {
      DiagLog.w("[attach] no camera app", e)
      openImagePicker()
    } catch (e: Exception) {
      DiagLog.w("[attach] camera not opened", e)
      giveUp("カメラを起動できませんでした")
    }
  }

  /** 撮影できるアプリの無いデバイスでは、画像を選べるようにする */
  private fun openImagePicker() {
    try {
      chooser.launch(Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*"))
    } catch (e: ActivityNotFoundException) {
      DiagLog.w("[attach] file picker not opened", e)
      giveUp("カメラを起動できませんでした")
    }
  }

  private fun openPicker(params: FileChooserParams, multiple: Boolean) {
    try {
      val intent = params.createIntent()
      if (multiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
      // createIntent は accept の 1 件目のみを型にする。拡張子で書かれた accept は、型として使えない
      val extension = intent.type?.startsWith(".") == true
      if (params.acceptTypes.size > 1 || extension) {
        val types = mimeTypes(params.acceptTypes)
        intent.putExtra(Intent.EXTRA_MIME_TYPES, types)
        if (extension) intent.type = types.firstOrNull() ?: "*/*"
      }
      chooser.launch(intent)
      DiagLog.i(DiagLog.numbered("[attach] file picker opened"))
    } catch (e: Exception) {
      DiagLog.w("[attach] file picker not opened", e)
      giveUp("ファイルの選択を起動できませんでした")
    }
  }

  private fun mimeTypes(accept: Array<String>): Array<String> = accept
    .mapNotNull { if (it.startsWith(".")) MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.substring(1)) else it }
    .distinct()
    .toTypedArray()

  /** 画面が開かなかった。WebView に応答して、理由を出す */
  private fun giveUp(text: String) {
    session.answer(ok = false, files = 0)?.page?.onReceiveValue(null)
    tell(text)
  }

  private fun onResult(code: Int, data: Intent?) {
    val asked = session.asked ?: return DiagLog.w("[attach] a result arrived with nothing asked, code=$code")
    val ok = code == Activity.RESULT_OK
    val photo = asked.photoPath?.let(::File)
    val bytes = photo?.length() ?: 0L
    val files: List<Uri> = when {
      !ok -> emptyList()
      photo == null -> picked(code, data)
      bytes > 0 -> listOf(uriOf(photo))
      // EXTRA_OUTPUT に書かず、自分のファイルを返すカメラアプリがある
      else -> listOfNotNull(data?.data)
    }
    val answer = session.answer(ok, files.size) ?: return
    val what = if (photo == null) "files" else "camera bytes=$bytes"
    DiagLog.i(DiagLog.numbered("[attach] result: $what code=$code count=${files.size} -> ${answer.delivery}"))
    answer.page?.onReceiveValue(if (answer.delivery == ChooserDelivery.PAGE) files.toTypedArray<Uri?>() else null)
    when (answer.delivery) {
      ChooserDelivery.PAGE, ChooserDelivery.CANCELLED -> {}
      ChooserDelivery.COMPOSER -> toComposer(photo?.takeIf { bytes > 0 }, files)
      ChooserDelivery.EMPTY -> tell(if (photo != null) "写真を受け取れませんでした" else "ファイルを受け取れませんでした")
      ChooserDelivery.LOST -> tell("ファイルを受け取れませんでした")
    }
    if (bytes == 0L) photo?.delete()
  }

  private fun picked(code: Int, data: Intent?): List<Uri> {
    val clip = data?.clipData
    if (clip != null) return (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
    return FileChooserParams.parseResult(code, data)?.filterNotNull() ?: emptyList()
  }

  private fun toComposer(photo: File?, files: List<Uri>) {
    if (photo != null) {
      composerFiles.add(share(JSArray().apply { put(sharedFile(photo, "image/jpeg")) }))
      return
    }
    // 他のアプリのファイルは、このアクティビティが読める間にコピーする
    composerFiles.expect()
    thread(name = "disnans-attach") {
      val copied = JSArray()
      var failed = false
      val dir = newShareDir(activity)
      for (uri in files) {
        try {
          copied.put(copyToShare(activity, uri, null, dir))
        } catch (e: Exception) {
          failed = true
          DiagLog.w("[attach] a chosen file could not be read", e)
        }
      }
      composerFiles.deliver(share(copied))
      if (failed) tell("ファイルを読み込めませんでした")
    }
  }

  private fun share(files: JSArray): JSObject = JSObject().apply { put("files", files) }

  private fun uriOf(file: File): Uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)

  private fun tell(text: String) = activity.runOnUiThread { Toast.makeText(activity.applicationContext, text, Toast.LENGTH_LONG).show() }

  private companion object {
    const val CHOOSER_KEY = "disnans:file-chooser"
    const val PERMISSION_KEY = "disnans:camera-permission"
    const val PHOTO = "photo"
    const val MULTIPLE = "multiple"
  }
}
