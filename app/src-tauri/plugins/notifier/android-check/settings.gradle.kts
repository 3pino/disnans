rootProject.name = "disnans-notifier-compile"
include(":notifier", ":screen", ":tauri-android", ":tauri-plugin-pinohub", ":tauri-plugin-diag", ":tauri-plugin-update-restart")
project(":notifier").projectDir = file("../android")
project(":screen").projectDir = file("../../screen/android")

val apiDir = System.getenv("TAURI_ANDROID_DIR")?.let(::file)
    ?: file("../android/.tauri/tauri-api")
require(apiDir.resolve("build.gradle.kts").isFile) {
    "Set TAURI_ANDROID_DIR to the locked tauri crate's mobile/android directory"
}
project(":tauri-android").projectDir = apiDir

// pinohub のメッセージの受け口（tauri-kit の tauri-plugin-pinohub。notifier が使う）
val pinohubDir = file(
    System.getenv("TAURI_PINOHUB_DIR")
        ?: error("Set TAURI_PINOHUB_DIR to the android directory of the locked tauri-plugin-pinohub crate (tauri-kit)"),
)
require(pinohubDir.resolve("build.gradle.kts").isFile) { "TAURI_PINOHUB_DIR has no build.gradle.kts: $pinohubDir" }
project(":tauri-plugin-pinohub").projectDir = pinohubDir

// The diagnostic log (tauri-plugin-diag of tauri-kit; the notifier plugin uses it)
val diagDir = file(
    System.getenv("TAURI_DIAG_DIR")
        ?: error("Set TAURI_DIAG_DIR to the android directory of the locked tauri-plugin-diag crate (tauri-kit)"),
)
require(diagDir.resolve("build.gradle.kts").isFile) { "TAURI_DIAG_DIR has no build.gradle.kts: $diagDir" }
project(":tauri-plugin-diag").projectDir = diagDir

// Saving and restoring across an update (tauri-plugin-update-restart of tauri-kit; the notifier plugin uses it)
val updateRestartDir = file(
    System.getenv("TAURI_UPDATE_RESTART_DIR")
        ?: error("Set TAURI_UPDATE_RESTART_DIR to the android directory of the locked tauri-plugin-update-restart crate (tauri-kit)"),
)
require(updateRestartDir.resolve("build.gradle.kts").isFile) {
    "TAURI_UPDATE_RESTART_DIR has no build.gradle.kts: $updateRestartDir"
}
project(":tauri-plugin-update-restart").projectDir = updateRestartDir
