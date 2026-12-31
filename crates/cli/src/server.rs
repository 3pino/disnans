//! 接続先。`--server` が無ければ、Pinohub が持つサーバー（開発では環境変数 `PINOHUB_SERVER_URL`）。
//! Disnans には、接続先の設定は無い。

use disnans_client_core::{ServerUrl, UrlError};
use pinohub_link::{Phase, Server};

/// 使う接続先。
#[derive(Debug)]
pub struct Found {
    pub url: ServerUrl,
    /// Pinohub が接続できない状態で、設定ファイルのアドレスを使うときの、その状態。
    /// つながらなかったときに添える。
    pub state: Option<&'static str>,
}

#[derive(Debug)]
pub enum PinohubError {
    /// 使える接続先が無い。
    State(&'static str),
    Url(UrlError),
}

impl From<UrlError> for PinohubError {
    fn from(value: UrlError) -> Self {
        Self::Url(value)
    }
}

/// Pinohub の返事から、接続先を決める。`saved` は Pinohub の設定ファイルのアドレス。
///
/// 停止中などで返事にアドレスが無くても、設定ファイルにあれば使う（接続できる状態なのに、
/// 接続しないままにしないため）。サーバーが未設定の場合は使わない。
pub fn choose(
    server: &Server,
    saved: impl FnOnce() -> Option<String>,
) -> Result<Found, PinohubError> {
    let state = match server.phase {
        Phase::Connecting | Phase::Connected => {
            return Ok(Found {
                url: api_url(&server.url)?,
                state: None,
            });
        }
        Phase::Unset => return Err(PinohubError::State("no server set in Pinohub")),
        Phase::Missing => "Pinohub is required",
        Phase::Old => "Pinohub needs an update",
        Phase::Stopped => "Pinohub is not running",
        Phase::Denied => "cannot use Pinohub",
    };
    let saved = saved().ok_or(PinohubError::State(state))?;
    Ok(Found {
        url: api_url(&saved)?,
        state: Some(state),
    })
}

/// サーバーのアドレスから、Disnans の API のアドレスを作る。
fn api_url(server: &str) -> Result<ServerUrl, UrlError> {
    ServerUrl::parse(&format!("{}/disnans", server.trim_end_matches('/')))
}

/// Pinohub がいま答える内容。停止中は、少し待ってから決める（起動の直後や、更新の再起動中のことがある）。
#[cfg(any(windows, target_os = "linux"))]
pub fn ask_pinohub() -> Server {
    use std::time::{Duration, Instant};
    const SETTLE: Duration = Duration::from_secs(5);
    const AGAIN: Duration = Duration::from_millis(500);
    let start = Instant::now();
    loop {
        let server = pinohub_link::pc::status("disnans");
        if server.phase != Phase::Stopped || start.elapsed() >= SETTLE {
            return server;
        }
        std::thread::sleep(AGAIN);
    }
}

/// Linux と Windows 以外では、Pinohub に尋ねられない（設定ファイルのアドレスのみ）。
#[cfg(not(any(windows, target_os = "linux")))]
pub fn ask_pinohub() -> Server {
    Server::absent()
}

/// Pinohub が言う、このデバイスの名前と ID。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Told {
    pub name: String,
    pub id: Option<String>,
}

/// このデバイスの名前（tailnet の名前）と ID。Pinohub が言わないときは `None`（待たずに 1 回だけ尋ねる）。
pub fn this_device() -> Option<Told> {
    #[cfg(any(windows, target_os = "linux"))]
    let server = pinohub_link::pc::status("disnans");
    #[cfg(not(any(windows, target_os = "linux")))]
    let server = Server::absent();
    (!server.device_name.is_empty()).then(|| Told {
        name: server.device_name,
        id: Some(server.device_id).filter(|id| !id.is_empty()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(phase: Phase, url: &str) -> Server {
        Server {
            phase,
            url: url.into(),
            ..Server::default()
        }
    }

    const NOT_RUNNING: [Phase; 4] = [Phase::Missing, Phase::Old, Phase::Stopped, Phase::Denied];

    #[test]
    fn the_address_is_pinohubs_server_and_the_apps_path() {
        for phase in [Phase::Connecting, Phase::Connected] {
            let found = choose(&answer(phase, "http://100.64.0.1:8100/"), || {
                panic!("pinohub's answer is enough")
            })
            .unwrap();
            assert_eq!(found.url.as_str(), "http://100.64.0.1:8100/disnans");
            assert_eq!(found.state, None);
        }
    }

    #[test]
    fn the_address_in_pinohubs_file_is_used_while_pinohub_cannot_be_asked() {
        for phase in NOT_RUNNING {
            let found = choose(&answer(phase, ""), || Some("http://s:8100".into())).unwrap();
            assert_eq!(found.url.as_str(), "http://s:8100/disnans");
            assert!(found.state.is_some_and(|text| text.contains("Pinohub")));
        }
    }

    #[test]
    fn without_any_address_the_state_is_named() {
        for phase in NOT_RUNNING {
            assert!(matches!(
                choose(&answer(phase, ""), || None),
                Err(PinohubError::State(text)) if text.contains("Pinohub")
            ));
        }
        // A server removed in pinohub is not used again
        assert!(matches!(
            choose(&answer(Phase::Unset, ""), || Some("http://s:8100".into())),
            Err(PinohubError::State(text)) if text.contains("no server set")
        ));
    }
}
