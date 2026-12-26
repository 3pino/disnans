//! 接続できないときの、原因の手がかり。サーバーに 1 回尋ねて、失敗の種類と理由コードを返す。
//! 原因の表示（どの文を出すか）は、呼び出し側が決める。

use std::error::Error;
use std::io;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::RestClient;

/// 1 回の問い合わせを待つ時間。
const WAIT: Duration = Duration::from_secs(10);

/// サーバーに尋ねた結果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Probe {
    /// 利用者の確認まで成功した。
    Reachable,
    /// サーバーは応答したが、失敗した。
    Http {
        status: u16,
        /// サーバーの理由コード（付けない版もある）。
        reason: Option<String>,
        /// `/api/health` の内容（404 と 5xx のときのみ尋ねる）。
        health: Health,
    },
    /// 名前が引けない。
    Dns,
    /// 接続が拒否された（デバイスには届くが、サーバーが待ち受けていない）。
    Refused,
    /// 証明書を確認できない。
    Certificate,
    /// 時間内に応答が無い。
    Timeout,
    /// その他の通信の失敗。
    Network,
}

/// `/api/health` の内容。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Health {
    /// 尋ねていないか、分からない。
    Unknown,
    /// 動作中。
    Ok,
    /// 不調。
    Unhealthy,
    /// 以前の形のサーバー（アプリごとの状態 `apps` が無い）。
    Old,
}

impl RestClient {
    /// 自分の情報（`GET /api/me`）を 1 回尋ねる。何も変更しない。
    pub async fn probe(&self) -> Probe {
        let response = match self.get_request("/api/me").timeout(WAIT).send().await {
            Ok(response) => response,
            Err(e) => return failure(&e),
        };
        let status = response.status();
        if status.is_success() {
            return Probe::Reachable;
        }
        let reason = response
            .json::<Value>()
            .await
            .ok()
            .and_then(|body| Some(body.get("reason")?.as_str()?.to_owned()));
        let health = if status.as_u16() == 404 || status.is_server_error() {
            self.health().await
        } else {
            Health::Unknown
        };
        Probe::Http {
            status: status.as_u16(),
            reason,
            health,
        }
    }

    /// サーバー全体の状態。Disnans の API は `/disnans` の下で、`/api/health` はその外にある。
    async fn health(&self) -> Health {
        let base = self.server().as_str().trim_end_matches('/');
        let root = base.strip_suffix("/disnans").unwrap_or(base);
        let request = self
            .health_request(&format!("{root}/api/health"))
            .timeout(WAIT);
        let Ok(response) = request.send().await else {
            return Health::Unknown;
        };
        let healthy = response.status().is_success();
        let Ok(body) = response.json::<Value>().await else {
            return Health::Unknown;
        };
        if body.get("apps").is_none() {
            Health::Old
        } else if healthy && body.get("ok").and_then(Value::as_bool) != Some(false) {
            Health::Ok
        } else {
            Health::Unhealthy
        }
    }
}

fn failure(error: &reqwest::Error) -> Probe {
    let mut source = error.source();
    while let Some(cause) = source {
        match cause.downcast_ref::<io::Error>().map(io::Error::kind) {
            Some(io::ErrorKind::ConnectionRefused) => return Probe::Refused,
            Some(io::ErrorKind::TimedOut) => return Probe::Timeout,
            _ => {}
        }
        let text = cause.to_string();
        if text.contains("dns error") {
            return Probe::Dns;
        }
        if text.contains("certificate") {
            return Probe::Certificate;
        }
        source = cause.source();
    }
    if error.is_timeout() {
        Probe::Timeout
    } else {
        Probe::Network
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;
    use crate::ServerUrl;

    /// 順に応答する偽のサーバー。返り値は、受け取った要求の 1 行目。
    async fn server(
        responses: Vec<(&'static str, &'static str)>,
    ) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            let mut lines = Vec::new();
            for (status, body) in responses {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = vec![0; 8192];
                let read = socket.read(&mut request).await.unwrap();
                let request = String::from_utf8_lossy(&request[..read]);
                lines.push(request.lines().next().unwrap_or_default().to_owned());
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                socket.write_all(response.as_bytes()).await.unwrap();
            }
            lines
        });
        (format!("http://{address}/disnans"), task)
    }

    async fn probe(base: &str) -> Probe {
        RestClient::new(ServerUrl::parse(base).unwrap(), None)
            .unwrap()
            .probe()
            .await
    }

    fn http(status: u16, reason: Option<&str>, health: Health) -> Probe {
        Probe::Http {
            status,
            reason: reason.map(str::to_owned),
            health,
        }
    }

    #[tokio::test]
    async fn a_server_that_knows_the_user_is_reachable() {
        let (base, task) = server(vec![("200 OK", "{}")]).await;
        assert_eq!(probe(&base).await, Probe::Reachable);
        assert_eq!(task.await.unwrap(), ["GET /disnans/api/me HTTP/1.1"]);
    }

    #[tokio::test]
    async fn a_refusal_keeps_the_reason() {
        let (base, _task) = server(vec![(
            "401 Unauthorized",
            r#"{"code":"unauthorized","message":"x","reason":"unknown_device"}"#,
        )])
        .await;
        assert_eq!(
            probe(&base).await,
            http(401, Some("unknown_device"), Health::Unknown)
        );
    }

    #[tokio::test]
    async fn a_missing_page_on_an_old_server_is_told_by_its_health() {
        let (base, task) = server(vec![
            ("404 Not Found", ""),
            ("200 OK", r#"{"ok":true,"version":"0.1.0"}"#),
        ])
        .await;
        assert_eq!(probe(&base).await, http(404, None, Health::Old));
        assert_eq!(
            task.await.unwrap(),
            ["GET /disnans/api/me HTTP/1.1", "GET /api/health HTTP/1.1"]
        );
    }

    #[tokio::test]
    async fn an_unhealthy_server_is_told_apart() {
        let (base, _task) = server(vec![
            ("500 Internal Server Error", "{}"),
            (
                "503 Service Unavailable",
                r#"{"ok":false,"apps":{"disnans":false}}"#,
            ),
        ])
        .await;
        assert_eq!(probe(&base).await, http(500, None, Health::Unhealthy));
    }

    #[tokio::test]
    async fn failures_before_a_response_are_told_apart() {
        // Nothing listens on a port that was just freed
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        assert_eq!(probe(&format!("http://{address}")).await, Probe::Refused);
        // `.invalid` never resolves
        assert_eq!(probe("http://disnans.invalid:8100").await, Probe::Dns);
    }
}
