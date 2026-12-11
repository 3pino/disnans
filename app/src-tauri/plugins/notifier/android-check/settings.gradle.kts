rootProject.name = "disnans-notifier-compile"
include(":notifier", ":screen", ":tauri-android", ":tauri-plugin-pinohub")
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
