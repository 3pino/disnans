//! The names of the commands in what is printed and written. The texts are written as `3pino-works` runs them
//! (`3pino-works disnans …`), the way which is the same for every app. A device whose `3pino-works` does not, with an
//! older Pinohub or none, is told `disnans`, so that what it is told to run can be run.

use std::process::{Command, Stdio};
use std::sync::OnceLock;

/// Whether `3pino-works disnans` is there. Starts that program to ask.
pub fn pinohub_commands() -> bool {
    static THERE: OnceLock<bool> = OnceLock::new();
    *THERE.get_or_init(|| {
        Command::new("3pino-works")
            .args(["help", "disnans"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    })
}

/// `text` with the program's own name.
pub fn own_names(text: &str) -> String {
    text.replace("3pino-works disnans", "disnans")
}

/// `text`, written for `3pino-works disnans`, as this device can run it.
pub fn runnable(text: &str) -> String {
    if pinohub_commands() {
        text.to_owned()
    } else {
        own_names(text)
    }
}
