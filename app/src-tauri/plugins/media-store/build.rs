// コマンドの実体は Kotlin（android/）にある。WebView からは呼ばない（Rust が MediaHandle で呼ぶ）ので、権限のコマンドは無い
const COMMANDS: &[&str] = &[];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).android_path("android").build();
}
