// 本体の Android ビルドと同じプラグインで、Rust や APK のインストールなしに Kotlin を検証する。
buildscript {
    repositories {
        google()
        mavenCentral()
    }
    dependencies {
        classpath("com.android.tools.build:gradle:9.5.2")
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.10")
    }
}
allprojects {
    repositories {
        google()
        mavenCentral()
    }
    // 試験が失敗したとき、CI の記録に例外の全体を出す（既定は 1 行だけで、起きた場所が分からない）
    tasks.withType<Test>().configureEach {
        testLogging { exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
    }
}
