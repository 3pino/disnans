// コマンドの実体は Kotlin（android/）にある。ここでは権限の生成だけをする
const COMMANDS: &[&str] = &[
    "start_call",
    "stop_call",
    "native_call_start",
    "native_call_stop",
    "native_call_snapshot",
    "native_call_control",
    "native_call_kick",
    "native_call_emit",
    "take_call_actions",
    "list_audio_outputs",
    "set_audio_output",
    "take_shared",
    "start_drag",
    "start_deferred_drag",
    "provide_dnd_file",
    "status",
    "request_permission",
    "take_launch_target",
    "register_listener",
    "remove_listener",
    "recent_images",
    "request_recent_images_permission",
    "read_image",
    "clipboard_image",
    "clipboard_peek",
    "clipboard_text",
    "set_orientation",
    "set_keep_web_view",
    "connection_facts",
    "open_settings",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).android_path("android").build();
}
