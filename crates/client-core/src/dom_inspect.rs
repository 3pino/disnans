//! Read-only DOM/HTML inspection of a running 3pino Works desktop app over local IPC.
//!
//! The module is app-agnostic (every entry point takes an `app_id`) so that it can move to a
//! shared crate. One connection carries one request line and one response line (NDJSON).
//!
//! - Linux / macOS: a Unix domain socket `<base>/3pino-works/<app_id>/dom-inspect.sock`
//!   (folder 0700, socket 0600, peers of the same user only)
//! - Windows: the named pipe `\\.\pipe\3pino-works-<app_id>-dom-inspect-<user SID>`, open to
//!   that user and the system only, without remote clients
//!
//! The protocol types compile on every target; the transport is desktop only.

use std::fmt;
use std::time::Duration;

use serde::{Deserialize, Serialize};

pub const DISNANS_APP_ID: &str = "disnans";
pub const PROTOCOL_VERSION: u32 = 1;
pub const OP_DOM: &str = "dom";
pub const DEFAULT_WINDOW: &str = "main";
pub const DEFAULT_MAX_BYTES: usize = 128 * 1024;
pub const MAX_ALLOWED_BYTES: usize = 2 * 1024 * 1024;
pub const DEFAULT_LIMIT: usize = 20;
pub const MAX_ALLOWED_LIMIT: usize = 200;
pub const MAX_ALLOWED_DEPTH: usize = 128;
pub const MAX_SELECTOR_BYTES: usize = 2048;
pub const MAX_REQUEST_LINE_BYTES: usize = 16 * 1024;
pub const MAX_RESPONSE_LINE_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_CONCURRENT_REQUESTS: usize = 4;
pub const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

/// A random 128-bit identifier as 32 hex digits.
pub fn new_request_id() -> String {
    format!("{:016x}{:016x}", fastrand::u64(..), fastrand::u64(..))
}

#[cfg_attr(
    not(any(windows, target_os = "linux", target_os = "macos")),
    allow(dead_code)
)]
fn validate_app_id(app_id: &str) -> Result<(), DomInspectError> {
    let ok = !app_id.is_empty()
        && app_id.len() <= 32
        && app_id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if ok {
        Ok(())
    } else {
        Err(DomInspectError::InvalidAppId)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DomRequest {
    pub v: u32,
    pub op: String,
    pub window: String,
    #[serde(default)]
    pub selector: Option<String>,
    #[serde(default)]
    pub max_depth: Option<usize>,
    pub max_bytes: usize,
    pub limit: usize,
}

impl Default for DomRequest {
    fn default() -> Self {
        Self {
            v: PROTOCOL_VERSION,
            op: OP_DOM.to_owned(),
            window: DEFAULT_WINDOW.to_owned(),
            selector: None,
            max_depth: None,
            max_bytes: DEFAULT_MAX_BYTES,
            limit: DEFAULT_LIMIT,
        }
    }
}

impl DomRequest {
    pub fn validate(&self) -> Result<(), DomInspectError> {
        let fail = |message: &str| Err(DomInspectError::InvalidRequest(message.to_owned()));
        if self.v != PROTOCOL_VERSION {
            return fail("unsupported protocol version");
        }
        if self.op != OP_DOM {
            return fail("unsupported operation");
        }
        let window_chars = self.window.chars().count();
        if !(1..=64).contains(&window_chars) || self.window.chars().any(char::is_control) {
            return fail("invalid window label");
        }
        if let Some(selector) = &self.selector {
            if selector.trim().is_empty() {
                return fail("selector is empty");
            }
            if selector.len() > MAX_SELECTOR_BYTES {
                return fail("selector is too long");
            }
        }
        if !(1..=MAX_ALLOWED_BYTES).contains(&self.max_bytes) {
            return fail("max_bytes is out of range");
        }
        if !(1..=MAX_ALLOWED_LIMIT).contains(&self.limit) {
            return fail("limit is out of range");
        }
        if self.max_depth.is_some_and(|d| d > MAX_ALLOWED_DEPTH) {
            return fail("max_depth is out of range");
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DomSnapshot {
    pub app: String,
    pub window: String,
    pub title: String,
    pub selector: Option<String>,
    pub total_matches: usize,
    pub returned_matches: usize,
    pub truncated: bool,
    pub truncation_reasons: Vec<String>,
    pub html: String,
}

/// One response line: either a snapshot (`ok: true`) or `code` and `message` (`ok: false`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DomResponse {
    pub v: u32,
    pub ok: bool,
    #[serde(flatten)]
    pub snapshot: Option<DomSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl DomResponse {
    pub fn success(snapshot: DomSnapshot) -> Self {
        Self {
            v: PROTOCOL_VERSION,
            ok: true,
            snapshot: Some(snapshot),
            code: None,
            message: None,
        }
    }

    pub fn err(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            v: PROTOCOL_VERSION,
            ok: false,
            snapshot: None,
            code: Some(code.into()),
            message: Some(message.into()),
        }
    }

    pub fn into_result(self) -> Result<DomSnapshot, DomInspectError> {
        if self.v != PROTOCOL_VERSION {
            return Err(DomInspectError::Protocol(
                "unsupported protocol version".to_owned(),
            ));
        }
        match (self.ok, self.snapshot, self.code) {
            (true, Some(snapshot), _) => Ok(snapshot),
            (false, _, Some(code)) => Err(DomInspectError::Remote {
                code,
                message: self.message.unwrap_or_default(),
            }),
            _ => Err(DomInspectError::Protocol("incomplete response".to_owned())),
        }
    }
}

#[derive(Debug)]
pub enum DomInspectError {
    InvalidAppId,
    InvalidRequest(String),
    UnsupportedPlatform,
    NotAvailable(String),
    Timeout,
    Remote { code: String, message: String },
    Protocol(String),
    Io(std::io::Error),
}

impl fmt::Display for DomInspectError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidAppId => f.write_str("invalid app id"),
            Self::InvalidRequest(m) => write!(f, "invalid request: {m}"),
            Self::UnsupportedPlatform => f.write_str("unsupported platform"),
            Self::NotAvailable(m) => write!(f, "DOM inspection is not available: {m}"),
            Self::Timeout => f.write_str("request timed out"),
            Self::Remote { code, message } => write!(f, "{code}: {message}"),
            Self::Protocol(m) => write!(f, "protocol error: {m}"),
            Self::Io(e) => write!(f, "I/O error: {e}"),
        }
    }
}

impl std::error::Error for DomInspectError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(e) => Some(e),
            _ => None,
        }
    }
}

impl From<std::io::Error> for DomInspectError {
    fn from(value: std::io::Error) -> Self {
        Self::Io(value)
    }
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
pub use transport::{
    DomInspectServer, Endpoint, HandlerFuture, default_endpoint, request_dom, request_dom_at,
};

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
mod transport {
    use std::future::Future;
    use std::io;
    use std::pin::Pin;
    use std::sync::Arc;
    use std::time::Duration;

    use tokio::io::{
        AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
    };
    use tokio::sync::{Semaphore, watch};
    use tokio::task::{JoinHandle, JoinSet};

    use super::{
        DomInspectError, DomRequest, DomResponse, DomSnapshot, MAX_CONCURRENT_REQUESTS,
        MAX_REQUEST_LINE_BYTES, MAX_RESPONSE_LINE_BYTES, validate_app_id,
    };

    /// How long the server waits for the request line, and for the client to close.
    const IO_TIMEOUT: Duration = Duration::from_secs(2);

    pub type HandlerFuture = Pin<Box<dyn Future<Output = DomResponse> + Send>>;
    type Handler = Arc<dyn Fn(DomRequest) -> HandlerFuture + Send + Sync>;

    pub use imp::{Endpoint, default_endpoint};

    enum LineError {
        Closed,
        TooLong,
        Io(io::Error),
    }

    /// Reads one line of at most `max` bytes, without the newline.
    async fn read_line<R: AsyncRead + Unpin>(
        reader: &mut R,
        max: usize,
    ) -> Result<Vec<u8>, LineError> {
        let mut line = Vec::new();
        BufReader::new(reader.take(max as u64 + 1))
            .read_until(b'\n', &mut line)
            .await
            .map_err(LineError::Io)?;
        if line.is_empty() {
            return Err(LineError::Closed);
        }
        if line.last() == Some(&b'\n') {
            line.pop();
        } else if line.len() > max {
            return Err(LineError::TooLong);
        }
        Ok(line)
    }

    fn encode_response(response: &DomResponse) -> Vec<u8> {
        let fallback = |code: &str, message: &str| {
            serde_json::to_vec(&DomResponse::err(code, message)).unwrap_or_default()
        };
        let mut line = match serde_json::to_vec(response) {
            Ok(line) if line.len() <= MAX_RESPONSE_LINE_BYTES => line,
            Ok(_) => fallback("response_too_large", "response is too large"),
            Err(_) => fallback("internal", "response could not be encoded"),
        };
        line.push(b'\n');
        line
    }

    async fn write_response<S: AsyncWrite + Unpin>(stream: &mut S, response: &DomResponse) {
        let line = encode_response(response);
        if stream.write_all(&line).await.is_ok() {
            let _ = stream.flush().await;
            let _ = stream.shutdown().await;
        }
    }

    /// Reads until the client closes, so that closing does not discard the response.
    async fn drain<S: AsyncRead + Unpin>(stream: &mut S) {
        let _ = tokio::time::timeout(IO_TIMEOUT, async {
            let mut buf = [0u8; 4096];
            while matches!(stream.read(&mut buf).await, Ok(n) if n > 0) {}
        })
        .await;
    }

    async fn serve<S>(mut stream: S, handler: Handler, limiter: Arc<Semaphore>)
    where
        S: AsyncRead + AsyncWrite + Unpin,
    {
        let Ok(permit) = limiter.try_acquire_owned() else {
            let busy = DomResponse::err("busy", "too many concurrent requests");
            write_response(&mut stream, &busy).await;
            drain(&mut stream).await;
            return;
        };
        let read =
            tokio::time::timeout(IO_TIMEOUT, read_line(&mut stream, MAX_REQUEST_LINE_BYTES)).await;
        let response = match read {
            Ok(Ok(line)) => match serde_json::from_slice::<DomRequest>(&line) {
                Ok(request) => match request.validate() {
                    Ok(()) => handler(request).await,
                    Err(e) => DomResponse::err("invalid_request", e.to_string()),
                },
                Err(_) => DomResponse::err("invalid_request", "request is not valid JSON"),
            },
            Ok(Err(LineError::TooLong)) => {
                DomResponse::err("invalid_request", "request line is too long")
            }
            Ok(Err(LineError::Closed | LineError::Io(_))) | Err(_) => return,
        };
        write_response(&mut stream, &response).await;
        drop(permit);
        drain(&mut stream).await;
    }

    /// A listening inspection server. Dropping it stops listening.
    pub struct DomInspectServer {
        stop: watch::Sender<bool>,
        task: Option<JoinHandle<()>>,
        endpoint: Endpoint,
    }

    impl DomInspectServer {
        /// Listens on the default endpoint of `app_id`.
        pub async fn bind<F>(app_id: &str, handler: F) -> Result<Self, DomInspectError>
        where
            F: Fn(DomRequest) -> HandlerFuture + Send + Sync + 'static,
        {
            let endpoint = default_endpoint(app_id)?;
            imp::prepare_default(&endpoint)?;
            Self::bind_at(endpoint, handler).await
        }

        pub async fn bind_at<F>(endpoint: Endpoint, handler: F) -> Result<Self, DomInspectError>
        where
            F: Fn(DomRequest) -> HandlerFuture + Send + Sync + 'static,
        {
            let listener = imp::Listener::bind(&endpoint)?;
            let (stop, stopped) = watch::channel(false);
            let task = tokio::spawn(listener.run(Arc::new(handler), stopped));
            Ok(Self {
                stop,
                task: Some(task),
                endpoint,
            })
        }

        /// Stops accepting, aborts open connections and removes the socket.
        pub fn shutdown(&mut self) {
            if !self.stop.send_replace(true) {
                imp::remove_endpoint(&self.endpoint);
            }
        }

        /// `shutdown`, then waits until the endpoint is released.
        pub async fn close(mut self) {
            self.shutdown();
            if let Some(task) = self.task.take() {
                let _ = task.await;
            }
        }
    }

    impl Drop for DomInspectServer {
        fn drop(&mut self) {
            self.shutdown();
        }
    }

    fn connect_error(e: io::Error) -> DomInspectError {
        // 2: ERROR_FILE_NOT_FOUND, 231: ERROR_PIPE_BUSY
        let windows_missing = cfg!(windows) && matches!(e.raw_os_error(), Some(2 | 231));
        if windows_missing
            || matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
            )
        {
            DomInspectError::NotAvailable(e.to_string())
        } else {
            DomInspectError::Io(e)
        }
    }

    async fn exchange<S>(
        mut stream: S,
        request: &DomRequest,
    ) -> Result<DomSnapshot, DomInspectError>
    where
        S: AsyncRead + AsyncWrite + Unpin,
    {
        let mut line =
            serde_json::to_vec(request).map_err(|e| DomInspectError::Protocol(e.to_string()))?;
        line.push(b'\n');
        // A busy server answers without reading, so read even when writing fails.
        let written = async {
            stream.write_all(&line).await?;
            stream.flush().await
        }
        .await;
        let answer = match read_line(&mut stream, MAX_RESPONSE_LINE_BYTES).await {
            Ok(answer) => answer,
            Err(error) => {
                written?;
                return Err(match error {
                    LineError::Closed => {
                        DomInspectError::Protocol("closed without a response".to_owned())
                    }
                    LineError::TooLong => {
                        DomInspectError::Protocol("response line is too long".to_owned())
                    }
                    LineError::Io(e) => DomInspectError::Io(e),
                });
            }
        };
        serde_json::from_slice::<DomResponse>(&answer)
            .map_err(|e| DomInspectError::Protocol(e.to_string()))?
            .into_result()
    }

    pub async fn request_dom(
        app_id: &str,
        request: &DomRequest,
        timeout: Duration,
    ) -> Result<DomSnapshot, DomInspectError> {
        request_dom_at(&default_endpoint(app_id)?, request, timeout).await
    }

    pub async fn request_dom_at(
        endpoint: &Endpoint,
        request: &DomRequest,
        timeout: Duration,
    ) -> Result<DomSnapshot, DomInspectError> {
        request.validate()?;
        tokio::time::timeout(timeout, async {
            let stream = imp::connect(endpoint).await.map_err(connect_error)?;
            exchange(stream, request).await
        })
        .await
        .map_err(|_| DomInspectError::Timeout)?
    }

    #[cfg(unix)]
    mod imp {
        use std::ffi::OsString;
        use std::fs;
        use std::io;
        use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
        use std::path::{Path, PathBuf};
        use std::sync::Arc;
        use std::time::Duration;

        use tokio::net::{UnixListener, UnixStream};
        use tokio::sync::{Semaphore, watch};

        use super::{
            DomInspectError, Handler, JoinSet, MAX_CONCURRENT_REQUESTS, serve, validate_app_id,
        };

        /// The path of the socket.
        #[derive(Debug, Clone, PartialEq, Eq)]
        pub struct Endpoint(PathBuf);

        impl Endpoint {
            pub fn from_path(path: PathBuf) -> Self {
                Self(path)
            }

            pub fn path(&self) -> &Path {
                &self.0
            }
        }

        pub(super) fn socket_path(
            app_id: &str,
            runtime: Option<OsString>,
            config: Option<OsString>,
            home: Option<OsString>,
        ) -> Option<PathBuf> {
            let absolute = |v: Option<OsString>| v.map(PathBuf::from).filter(|p| p.is_absolute());
            let base = absolute(runtime)
                .or_else(|| absolute(config))
                .or_else(|| absolute(home).map(|p| p.join(".config")))?;
            Some(
                base.join("3pino-works")
                    .join(app_id)
                    .join("dom-inspect.sock"),
            )
        }

        pub fn default_endpoint(app_id: &str) -> Result<Endpoint, DomInspectError> {
            validate_app_id(app_id)?;
            let var = std::env::var_os;
            socket_path(
                app_id,
                var("XDG_RUNTIME_DIR"),
                var("XDG_CONFIG_HOME"),
                var("HOME"),
            )
            .map(Endpoint)
            .ok_or_else(|| DomInspectError::NotAvailable("no folder for the socket".to_owned()))
        }

        fn private_dir(dir: &Path) -> io::Result<()> {
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(dir)?;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
        }

        /// Secures the shared `3pino-works` folder above the app's folder.
        pub(super) fn prepare_default(endpoint: &Endpoint) -> io::Result<()> {
            match endpoint.0.parent().and_then(Path::parent) {
                Some(dir) => private_dir(dir),
                None => Ok(()),
            }
        }

        fn is_socket(path: &Path) -> bool {
            fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_socket())
        }

        pub(super) fn remove_endpoint(endpoint: &Endpoint) {
            if is_socket(&endpoint.0) {
                let _ = fs::remove_file(&endpoint.0);
            }
        }

        pub(super) struct Listener {
            listener: UnixListener,
            owner_uid: u32,
        }

        impl Listener {
            pub(super) fn bind(endpoint: &Endpoint) -> Result<Self, DomInspectError> {
                let path = &endpoint.0;
                let dir = path
                    .parent()
                    .ok_or_else(|| io::Error::other("the socket needs a folder"))?;
                private_dir(dir)?;
                match fs::symlink_metadata(path) {
                    Ok(meta) => {
                        if !meta.file_type().is_socket() {
                            return Err(io::Error::new(
                                io::ErrorKind::AlreadyExists,
                                "the socket path is not a socket",
                            )
                            .into());
                        }
                        if std::os::unix::net::UnixStream::connect(path).is_ok() {
                            return Err(io::Error::new(
                                io::ErrorKind::AddrInUse,
                                "another instance is listening",
                            )
                            .into());
                        }
                        fs::remove_file(path)?;
                    }
                    Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e.into()),
                }
                let listener = UnixListener::bind(path)?;
                fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
                let owner_uid = fs::metadata(path)?.uid();
                Ok(Self {
                    listener,
                    owner_uid,
                })
            }

            pub(super) async fn run(self, handler: Handler, mut stopped: watch::Receiver<bool>) {
                let limiter = Arc::new(Semaphore::new(MAX_CONCURRENT_REQUESTS));
                let mut connections = JoinSet::new();
                loop {
                    tokio::select! {
                        _ = stopped.changed() => break,
                        Some(_) = connections.join_next() => {}
                        accepted = self.listener.accept() => match accepted {
                            Ok((stream, _)) => {
                                if stream.peer_cred().is_ok_and(|c| c.uid() == self.owner_uid) {
                                    connections.spawn(serve(stream, handler.clone(), limiter.clone()));
                                }
                            }
                            Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
                        },
                    }
                }
                connections.shutdown().await;
            }
        }

        pub(super) async fn connect(endpoint: &Endpoint) -> io::Result<UnixStream> {
            UnixStream::connect(&endpoint.0).await
        }
    }

    #[cfg(windows)]
    mod imp {
        use std::ffi::c_void;
        use std::io;
        use std::sync::Arc;
        use std::time::Duration;

        use tokio::net::windows::named_pipe::{
            ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
        };
        use tokio::sync::{Semaphore, watch};
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, LocalFree};
        use windows_sys::Win32::Security::Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SDDL_REVISION_1,
        };
        use windows_sys::Win32::Security::{
            GetTokenInformation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY,
            TOKEN_USER, TokenUser,
        };
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        use super::{
            DomInspectError, Handler, JoinSet, MAX_CONCURRENT_REQUESTS, serve, validate_app_id,
        };

        /// The name of the pipe.
        #[derive(Debug, Clone, PartialEq, Eq)]
        pub struct Endpoint(String);

        impl Endpoint {
            pub fn from_pipe_name(name: String) -> Self {
                Self(name)
            }

            pub fn pipe_name(&self) -> &str {
                &self.0
            }
        }

        /// The user's SID as text (`S-1-5-21-…`).
        fn user_sid() -> io::Result<String> {
            // SAFETY: the handle and the allocated text are released here, and the buffer is
            // large enough and aligned for TOKEN_USER.
            unsafe {
                let mut token: HANDLE = std::ptr::null_mut();
                if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                    return Err(io::Error::last_os_error());
                }
                let mut len = 0u32;
                GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut len);
                let mut buf = vec![0u64; (len as usize).div_ceil(8)];
                let ok = GetTokenInformation(
                    token,
                    TokenUser,
                    buf.as_mut_ptr().cast::<c_void>(),
                    len,
                    &mut len,
                );
                let failure = io::Error::last_os_error();
                CloseHandle(token);
                if ok == 0 {
                    return Err(failure);
                }
                let user = &*buf.as_ptr().cast::<TOKEN_USER>();
                let mut text: *mut u16 = std::ptr::null_mut();
                if ConvertSidToStringSidW(user.User.Sid, &mut text) == 0 {
                    return Err(io::Error::last_os_error());
                }
                let n = (0..).take_while(|&i| *text.add(i) != 0).count();
                let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, n));
                LocalFree(text.cast::<c_void>());
                Ok(sid)
            }
        }

        pub fn default_endpoint(app_id: &str) -> Result<Endpoint, DomInspectError> {
            validate_app_id(app_id)?;
            let sid = user_sid()?;
            Ok(Endpoint(format!(
                r"\\.\pipe\3pino-works-{app_id}-dom-inspect-{sid}"
            )))
        }

        pub(super) fn prepare_default(_endpoint: &Endpoint) -> io::Result<()> {
            Ok(())
        }

        /// The pipe goes away with its last handle.
        pub(super) fn remove_endpoint(_endpoint: &Endpoint) {}

        /// Only this user (and the system) may open the pipe.
        struct Security {
            attrs: SECURITY_ATTRIBUTES,
            descriptor: PSECURITY_DESCRIPTOR,
        }

        // SAFETY: the descriptor is only read after it is made.
        unsafe impl Send for Security {}
        // SAFETY: as above.
        unsafe impl Sync for Security {}

        impl Security {
            fn for_user(sid: &str) -> io::Result<Self> {
                let sddl: Vec<u16> = format!("D:P(A;;GA;;;{sid})(A;;GA;;;SY)")
                    .encode_utf16()
                    .chain(Some(0))
                    .collect();
                let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
                // SAFETY: `sddl` is NUL-terminated and `descriptor` is freed on drop.
                let ok = unsafe {
                    ConvertStringSecurityDescriptorToSecurityDescriptorW(
                        sddl.as_ptr(),
                        SDDL_REVISION_1,
                        &mut descriptor,
                        std::ptr::null_mut(),
                    )
                };
                if ok == 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(Self {
                    attrs: SECURITY_ATTRIBUTES {
                        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                        lpSecurityDescriptor: descriptor,
                        bInheritHandle: 0,
                    },
                    descriptor,
                })
            }

            fn create(&mut self, name: &str, first: bool) -> io::Result<NamedPipeServer> {
                let mut options = ServerOptions::new();
                options
                    .first_pipe_instance(first)
                    .reject_remote_clients(true);
                // SAFETY: `attrs` and its descriptor live as long as `self`.
                unsafe {
                    options.create_with_security_attributes_raw(
                        name,
                        (&raw mut self.attrs).cast::<c_void>(),
                    )
                }
            }
        }

        impl Drop for Security {
            fn drop(&mut self) {
                // SAFETY: allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW.
                unsafe { LocalFree(self.descriptor) };
            }
        }

        pub(super) struct Listener {
            name: String,
            security: Security,
            server: NamedPipeServer,
        }

        impl Listener {
            pub(super) fn bind(endpoint: &Endpoint) -> Result<Self, DomInspectError> {
                let mut security = Security::for_user(&user_sid()?)?;
                // first: a pipe of that name that already exists is not ours
                let server = security.create(&endpoint.0, true)?;
                Ok(Self {
                    name: endpoint.0.clone(),
                    security,
                    server,
                })
            }

            pub(super) async fn run(
                mut self,
                handler: Handler,
                mut stopped: watch::Receiver<bool>,
            ) {
                let limiter = Arc::new(Semaphore::new(MAX_CONCURRENT_REQUESTS));
                let mut connections = JoinSet::new();
                loop {
                    tokio::select! {
                        _ = stopped.changed() => break,
                        Some(_) = connections.join_next() => {}
                        connected = self.server.connect() => {
                            // Make the next instance first, so that the name stays ours
                            let next = match self.security.create(&self.name, false) {
                                Ok(next) => next,
                                Err(e) => {
                                    eprintln!("dom inspect: cannot create the next pipe: {e}");
                                    break;
                                }
                            };
                            let stream = std::mem::replace(&mut self.server, next);
                            if connected.is_ok() {
                                connections.spawn(serve(stream, handler.clone(), limiter.clone()));
                            } else {
                                tokio::time::sleep(Duration::from_millis(50)).await;
                            }
                        }
                    }
                }
                connections.shutdown().await;
            }
        }

        pub(super) async fn connect(endpoint: &Endpoint) -> io::Result<NamedPipeClient> {
            let mut attempts = 0;
            loop {
                match ClientOptions::new().open(&endpoint.0) {
                    // 231: ERROR_PIPE_BUSY
                    Err(e) if e.raw_os_error() == Some(231) && attempts < 40 => {
                        attempts += 1;
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                    other => return other,
                }
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use std::sync::atomic::{AtomicUsize, Ordering};

        use super::*;

        const TIMEOUT: Duration = Duration::from_secs(10);

        /// A unique endpoint, so that parallel tests never collide.
        struct TestEndpoint {
            endpoint: Endpoint,
            #[cfg(unix)]
            _dir: tempfile::TempDir,
        }

        fn test_endpoint() -> TestEndpoint {
            #[cfg(unix)]
            {
                let dir = tempfile::tempdir().unwrap();
                TestEndpoint {
                    endpoint: Endpoint::from_path(dir.path().join("app").join("d.sock")),
                    _dir: dir,
                }
            }
            #[cfg(windows)]
            {
                TestEndpoint {
                    endpoint: Endpoint::from_pipe_name(format!(
                        r"\\.\pipe\3pino-works-test-{}",
                        super::super::new_request_id()
                    )),
                }
            }
        }

        fn snapshot(html: String) -> DomSnapshot {
            DomSnapshot {
                app: "test".into(),
                window: "main".into(),
                title: "title".into(),
                selector: None,
                total_matches: 1,
                returned_matches: 1,
                truncated: false,
                truncation_reasons: vec![],
                html,
            }
        }

        fn echo(request: DomRequest) -> HandlerFuture {
            Box::pin(async move {
                match request.selector.as_deref() {
                    Some("!!") => DomResponse::err("invalid_selector", "bad selector"),
                    Some("huge") => {
                        DomResponse::success(snapshot("x".repeat(MAX_RESPONSE_LINE_BYTES + 1)))
                    }
                    _ => DomResponse::success(snapshot("<p>日本語</p>\n".repeat(20_000))),
                }
            })
        }

        fn request(selector: Option<&str>) -> DomRequest {
            DomRequest {
                selector: selector.map(str::to_owned),
                ..DomRequest::default()
            }
        }

        #[tokio::test]
        async fn round_trip_and_error_propagation() {
            let test = test_endpoint();
            let server = DomInspectServer::bind_at(test.endpoint.clone(), echo)
                .await
                .unwrap();
            let got = request_dom_at(&test.endpoint, &request(None), TIMEOUT)
                .await
                .unwrap();
            assert_eq!(got, snapshot("<p>日本語</p>\n".repeat(20_000)));
            let error = request_dom_at(&test.endpoint, &request(Some("!!")), TIMEOUT)
                .await
                .unwrap_err();
            assert!(
                matches!(&error, DomInspectError::Remote { code, .. } if code == "invalid_selector"),
                "{error}"
            );
            let error = request_dom_at(&test.endpoint, &request(Some("huge")), TIMEOUT)
                .await
                .unwrap_err();
            assert!(
                matches!(&error, DomInspectError::Remote { code, .. } if code == "response_too_large"),
                "{error}"
            );
            server.close().await;
            // Windows may release the last pipe handle a moment later
            tokio::time::timeout(TIMEOUT, async {
                while !matches!(
                    request_dom_at(&test.endpoint, &request(None), TIMEOUT).await,
                    Err(DomInspectError::NotAvailable(_))
                ) {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            })
            .await
            .unwrap();
        }

        #[tokio::test]
        async fn a_second_server_on_the_same_endpoint_is_rejected() {
            let test = test_endpoint();
            let _first = DomInspectServer::bind_at(test.endpoint.clone(), echo)
                .await
                .unwrap();
            assert!(
                DomInspectServer::bind_at(test.endpoint.clone(), echo)
                    .await
                    .is_err()
            );
            assert!(
                request_dom_at(&test.endpoint, &request(None), TIMEOUT)
                    .await
                    .is_ok()
            );
        }

        async fn raw_request(endpoint: &Endpoint, bytes: &[u8]) -> DomResponse {
            let mut stream = imp::connect(endpoint).await.unwrap();
            stream.write_all(bytes).await.unwrap();
            stream.flush().await.unwrap();
            let Ok(line) = read_line(&mut stream, MAX_RESPONSE_LINE_BYTES).await else {
                panic!("no response");
            };
            serde_json::from_slice(&line).unwrap()
        }

        #[tokio::test]
        async fn rejects_oversized_and_malformed_request_lines() {
            let test = test_endpoint();
            let _server = DomInspectServer::bind_at(test.endpoint.clone(), echo)
                .await
                .unwrap();
            let long = vec![b'x'; MAX_REQUEST_LINE_BYTES + 100];
            for bytes in [&long[..], b"not json\n", b"{\"v\":2}\n"] {
                let response = raw_request(&test.endpoint, bytes).await;
                assert_eq!(response.code.as_deref(), Some("invalid_request"));
            }
        }

        #[tokio::test]
        async fn limits_concurrent_requests() {
            let test = test_endpoint();
            let entered = Arc::new(AtomicUsize::new(0));
            let release = Arc::new(Semaphore::new(0));
            let (entered_in, release_in) = (entered.clone(), release.clone());
            let _server = DomInspectServer::bind_at(test.endpoint.clone(), move |_| {
                let (entered, release) = (entered_in.clone(), release_in.clone());
                Box::pin(async move {
                    entered.fetch_add(1, Ordering::SeqCst);
                    release.acquire().await.unwrap().forget();
                    DomResponse::success(snapshot(String::new()))
                })
            })
            .await
            .unwrap();
            let mut waiting = JoinSet::new();
            for _ in 0..MAX_CONCURRENT_REQUESTS {
                let endpoint = test.endpoint.clone();
                waiting
                    .spawn(async move { request_dom_at(&endpoint, &request(None), TIMEOUT).await });
            }
            tokio::time::timeout(TIMEOUT, async {
                while entered.load(Ordering::SeqCst) < MAX_CONCURRENT_REQUESTS {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            })
            .await
            .unwrap();
            let error = request_dom_at(&test.endpoint, &request(None), TIMEOUT)
                .await
                .unwrap_err();
            assert!(
                matches!(&error, DomInspectError::Remote { code, .. } if code == "busy"),
                "{error}"
            );
            release.add_permits(MAX_CONCURRENT_REQUESTS);
            while let Some(result) = waiting.join_next().await {
                assert!(result.unwrap().is_ok());
            }
        }

        #[tokio::test]
        async fn times_out_when_the_handler_does_not_answer() {
            let test = test_endpoint();
            let _server = DomInspectServer::bind_at(test.endpoint.clone(), |_| {
                Box::pin(std::future::pending())
            })
            .await
            .unwrap();
            let error = request_dom_at(&test.endpoint, &request(None), Duration::from_millis(100))
                .await
                .unwrap_err();
            assert!(matches!(error, DomInspectError::Timeout), "{error}");
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn unix_socket_is_private_and_removed_on_shutdown() {
            use std::os::unix::fs::PermissionsExt;

            let test = test_endpoint();
            let path = test.endpoint.path().to_owned();
            let mut server = DomInspectServer::bind_at(test.endpoint.clone(), echo)
                .await
                .unwrap();
            let mode =
                |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(path.parent().unwrap()), 0o700);
            assert_eq!(mode(&path), 0o600);
            server.shutdown();
            assert!(!path.exists());
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn unix_replaces_stale_sockets_but_never_other_files() {
            let test = test_endpoint();
            let path = test.endpoint.path().to_owned();
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            drop(std::os::unix::net::UnixListener::bind(&path).unwrap());
            assert!(path.exists());
            let server = DomInspectServer::bind_at(test.endpoint.clone(), echo)
                .await
                .unwrap();
            server.close().await;

            std::fs::write(&path, "user data").unwrap();
            assert!(
                DomInspectServer::bind_at(test.endpoint.clone(), echo)
                    .await
                    .is_err()
            );
            assert_eq!(std::fs::read_to_string(&path).unwrap(), "user data");

            std::fs::remove_file(&path).unwrap();
            let target = path.with_file_name("target");
            std::fs::write(&target, "target").unwrap();
            std::os::unix::fs::symlink(&target, &path).unwrap();
            assert!(
                DomInspectServer::bind_at(test.endpoint.clone(), echo)
                    .await
                    .is_err()
            );
            assert!(std::fs::symlink_metadata(&path).unwrap().is_symlink());
        }

        #[cfg(unix)]
        #[test]
        fn unix_socket_base_prefers_absolute_runtime_then_config_then_home() {
            let path = |r: &str, c: &str, h: &str| {
                imp::socket_path("app", Some(r.into()), Some(c.into()), Some(h.into()))
                    .map(|p| p.display().to_string())
            };
            let tail = "3pino-works/app/dom-inspect.sock";
            assert_eq!(path("/r", "/c", "/h"), Some(format!("/r/{tail}")));
            assert_eq!(path("rel", "/c", "/h"), Some(format!("/c/{tail}")));
            assert_eq!(path("", "", "/h"), Some(format!("/h/.config/{tail}")));
            assert_eq!(path("", "", "rel"), None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_requests() {
        assert!(DomRequest::default().validate().is_ok());
        let edit: [fn(&mut DomRequest); 12] = [
            |r| r.v = 2,
            |r| r.op = "eval".into(),
            |r| r.window = String::new(),
            |r| r.window = "a\nb".into(),
            |r| r.window = "a".repeat(65),
            |r| r.selector = Some("  ".into()),
            |r| r.selector = Some("a".repeat(MAX_SELECTOR_BYTES + 1)),
            |r| r.max_bytes = 0,
            |r| r.max_bytes = MAX_ALLOWED_BYTES + 1,
            |r| r.limit = 0,
            |r| r.limit = MAX_ALLOWED_LIMIT + 1,
            |r| r.max_depth = Some(MAX_ALLOWED_DEPTH + 1),
        ];
        for change in edit {
            let mut request = DomRequest::default();
            change(&mut request);
            assert!(request.validate().is_err(), "{request:?}");
        }
    }

    #[test]
    fn validates_app_ids() {
        for ok in ["disnans", "a", "app-2"] {
            assert!(validate_app_id(ok).is_ok());
        }
        let long = "a".repeat(33);
        for bad in ["", "App", "a_b", "../x", "a b", long.as_str()] {
            assert!(validate_app_id(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn serializes_responses_as_one_flat_object() {
        let snapshot = DomSnapshot {
            app: DISNANS_APP_ID.into(),
            window: "main".into(),
            title: "t".into(),
            selector: None,
            total_matches: 1,
            returned_matches: 1,
            truncated: false,
            truncation_reasons: vec![],
            html: "<p></p>".into(),
        };
        let response = DomResponse::success(snapshot.clone());
        let value = serde_json::to_value(&response).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "v": 1, "ok": true, "app": "disnans", "window": "main", "title": "t",
                "selector": null, "total_matches": 1, "returned_matches": 1,
                "truncated": false, "truncation_reasons": [], "html": "<p></p>"
            })
        );
        let back: DomResponse = serde_json::from_value(value).unwrap();
        assert_eq!(back.into_result().unwrap(), snapshot);

        let response = DomResponse::err("busy", "m");
        let value = serde_json::to_value(&response).unwrap();
        assert_eq!(
            value,
            serde_json::json!({"v": 1, "ok": false, "code": "busy", "message": "m"})
        );
        let back: DomResponse = serde_json::from_value(value).unwrap();
        assert_eq!(back, response);
    }

    #[test]
    fn request_ids_are_random_hex() {
        let (a, b) = (new_request_id(), new_request_id());
        assert_eq!(a.len(), 32);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }
}
