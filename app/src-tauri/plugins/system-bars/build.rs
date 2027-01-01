const COMMANDS: &[&str] = &["set_style", "set_navigation_bar_hidden", "set_immersive"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).android_path("android").build();
}
