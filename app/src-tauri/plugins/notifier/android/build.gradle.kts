import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.util.Properties

plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "dev.disnans.notifier"
    compileSdk = 37

    defaultConfig {
        minSdk = 26
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    // The plugin is tested with mocked framework objects: a call which is not mocked answers with nothing
    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

// 版は plugins/gradle-versions.properties（プラグインの全てと試験プロジェクトで共有）
val versions = Properties().apply { file("../../gradle-versions.properties").inputStream().use { load(it) } }

dependencies {
    implementation("androidx.core:core-ktx:${versions.getProperty("androidx.core")}")
    // The file chooser registers its result with the activity
    implementation("androidx.activity:activity:${versions.getProperty("androidx.activity")}")
    implementation("com.fasterxml.jackson.core:jackson-databind:${versions.getProperty("jackson")}")
    // WebSocket クライアント（Android の標準ライブラリにはない）
    implementation("com.squareup.okhttp3:okhttp:${versions.getProperty("okhttp")}")
    implementation(project(":tauri-android"))
    // pinohub が渡すメッセージの受け口（tauri-kit。プラグインの組み込みは tauri.settings.gradle、ここだけで試すときは android-check）
    implementation(project(":tauri-plugin-pinohub"))
    // The diagnostic log: NativeLog, CrashHandler and DiagSections (tauri-plugin-diag of tauri-kit)
    implementation(project(":tauri-plugin-diag"))
    // UpdateRestart: registers the native call as work an update would interrupt (tauri-kit)
    implementation(project(":tauri-plugin-update-restart"))
    testImplementation("junit:junit:${versions.getProperty("junit")}")
    testImplementation("com.squareup.okhttp3:mockwebserver:${versions.getProperty("okhttp")}")
    testImplementation("org.mockito:mockito-core:${versions.getProperty("mockito")}")
    // android.jar has only stubs of org.json, which Tauri's JSObject is built on
    testImplementation("org.json:json:${versions.getProperty("json")}")
}
