//! The forward to the daemon.
//!
//! The shell reads a port and a token and writes nothing. Every write goes to
//! the daemon, and the tree written is the one the daemon's own `HOME` resolved.

use std::path::PathBuf;
use std::time::Duration;

use semver::Version;
use tauri::http::header::{
    ALLOW, AUTHORIZATION, CACHE_CONTROL, CONTENT_SECURITY_POLICY, CONTENT_TYPE, HeaderName,
    X_CONTENT_TYPE_OPTIONS,
};
use tauri::http::{HeaderValue, Method, Request, Response, StatusCode};

use crate::record::{Address, DEFAULT_PORT, daemon_url, read_address, record_path};
use crate::supervisor::Supervisor;

/// How long a forward waits, counted from the start of the request. The daemon
/// answers at once, except a read of its change feed, a read of a chat log and
/// the install of the skill, which it holds for up to `HOLD_MS`;
/// `test/macos.test.ts` keeps this at least 5 s above that hold. A listener
/// that accepts and never answers would otherwise hold the call for as long as
/// the window is open.
const TIMEOUT: Duration = Duration::from_secs(30);

/// How much of a reply is read. The daemon reads at most 32 MiB of request but
/// composes its answer from what the tree holds, so this stands well above any
/// answer of its own. What it bounds is a listener that is not the daemon: one
/// holding the recorded port can answer for as long as the window takes bytes.
const REPLY_LIMIT: usize = 64 * 1024 * 1024;

/// The reply headers relayed as the daemon wrote them. The daemon sets
/// `cache-control` on every answer and `allow` on a refused method, and the
/// browser board reads both through the Vite proxy. The framing headers are not
/// relayed: the answer is framed again on the way out, so a length copied from
/// the daemon would contradict the bytes.
///
/// A relayed value has to be visible ASCII. wry's macOS scheme handler turns
/// `content-type` into an `NSString` with an unguarded `unwrap`, and a header
/// value may legally hold `obs-text`, so a byte outside that range would panic
/// the handler inside the task that answers — leaving the call unanswered and
/// the window waiting, with neither the reply nor the failure screen.
const RELAYED: [HeaderName; 3] = [CONTENT_TYPE, CACHE_CONTROL, ALLOW];

/// The policy a forwarded reply carries, whatever the listener sent. The reply
/// lands on the window's own origin, and the document's policy is a meta element
/// inside `index.html` that no forwarded reply carries: without this a listener
/// answering `text/html` would render as a document of this application under no
/// policy at all.
const FORWARDED_POLICY: &str = "default-src 'none'; sandbox";

/// The request the forward sends, built rather than copied.
///
/// WKWebView hands the handler `referer`, `accept`, `user-agent` and
/// `content-type`, and no `Origin` and no Fetch Metadata header at all, on a
/// read or on a write. The daemon's two guards read what a request claims about
/// its origin, and building the request is what keeps every such claim off the
/// forward: `referer`, which the document that sends the request decides, and
/// any Fetch Metadata header WebKit may later add. Dialling the loopback address
/// sets the `Host` the daemon serves; sending no `Sec-Fetch-Site` puts the
/// request in the arm it accepts.
#[derive(Debug, PartialEq, Eq)]
struct Forward {
    url: String,
    method: Method,
    media_type: Option<HeaderValue>,
    authorization: Option<HeaderValue>,
    body: Vec<u8>,
}

/// The outgoing request for one incoming one: the method, the path, the media
/// type and the body, and nothing else the incoming request carried, with the
/// token of the record that named the port. A token no header can carry is
/// left off, and the daemon refuses the request.
fn forward_of(address: &Address, target: &str, request: &Request<Vec<u8>>) -> Forward {
    Forward {
        url: format!("{}{target}", daemon_url(address.port)),
        method: request.method().clone(),
        media_type: request.headers().get(CONTENT_TYPE).cloned(),
        authorization: address
            .token
            .as_ref()
            .and_then(|token| HeaderValue::from_str(&format!("Bearer {token}")).ok()),
        body: request.body().clone(),
    }
}

/// What the origin answers when no daemon can be reached, with the fault named
/// on stderr.
///
/// The request cannot be failed: wry resolves every custom-scheme request with
/// a response and its macOS handler has no failure path, so `fetch` cannot be
/// made to reject. This is byte for byte what the Vite proxy answers for the
/// same condition, so the window and the browser board show one screen. That one
/// screen is what the line is for: a stale recorded port and a listener that is
/// not the daemon are the same screen, and a run from a terminal is where they
/// can be told apart.
fn bad_gateway(port: u16, fault: &str) -> Response<Vec<u8>> {
    eprintln!("tasma: no answer from the daemon on port {port}: {fault}");

    Response::builder()
        .status(StatusCode::BAD_GATEWAY)
        .header(CONTENT_TYPE, "text/plain")
        .body(Vec::new())
        .expect("a status and one header are a response")
}

/// A failed forward in one phrase, with the error that carries the detail.
fn fault_of(error: &reqwest::Error) -> String {
    let kind = if error.is_connect() {
        "nothing is listening"
    } else if error.is_timeout() {
        "nothing answered within the wait"
    } else {
        "the reply broke part way out"
    };

    format!("{kind} ({error})")
}

/// The daemon this window reads and writes through.
pub struct Daemon {
    record: Option<PathBuf>,
    client: reqwest::Client,
    reply_limit: usize,
    supervisor: Supervisor,
}

impl Daemon {
    /// The daemon of the tree under the current home directory, kept serving by
    /// a supervisor over the same tree.
    ///
    /// A home directory the environment names none of leaves no record to read,
    /// and the default port stands.
    pub fn new(version: Version) -> Self {
        let home = std::env::home_dir();

        Self::with_supervisor(
            home.as_deref().map(record_path),
            Supervisor::new(home.as_deref(), version),
            TIMEOUT,
            REPLY_LIMIT,
        )
    }

    /// The same, with the supervisor, the wait and the ceiling all named.
    fn with_supervisor(
        record: Option<PathBuf>,
        supervisor: Supervisor,
        timeout: Duration,
        reply_limit: usize,
    ) -> Self {
        Self {
            record,
            reply_limit,
            supervisor,
            client: reqwest::Client::builder()
                .no_proxy()
                .timeout(timeout)
                // The daemon answers no redirect, so one proves the listener is
                // not the daemon. Followed, it would replay the body to whatever
                // host the reply names and return that answer inside this origin.
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("a client with no proxy is always buildable"),
        }
    }

    /// The daemon of the tree a given record names, supervised by nothing. For
    /// the tests, which drive listeners of their own and start no process.
    #[cfg(test)]
    fn at(record: Option<PathBuf>) -> Self {
        Self::limited(record, TIMEOUT, REPLY_LIMIT)
    }

    /// The same, with the wait and the ceiling a forward holds the listener it
    /// dials to.
    #[cfg(test)]
    fn limited(record: Option<PathBuf>, timeout: Duration, reply_limit: usize) -> Self {
        Self::with_supervisor(record, Supervisor::inert(), timeout, reply_limit)
    }

    /// The port and the token of one read of the record, or the default port
    /// and no token where there is no record. One read, so the token of a run
    /// only ever goes to the port of the same run, and a daemon restarted on
    /// another port is picked up without restarting the app.
    fn address(&self) -> Address {
        self.record
            .as_deref()
            .and_then(read_address)
            .unwrap_or(Address {
                port: DEFAULT_PORT,
                token: None,
            })
    }

    /// Makes sure a daemon is serving this tree, and answers whether one is.
    /// It gives no port: a send takes the port and the token from one record
    /// read. Called once at startup, so the daemon is warm before the board's
    /// first request, and again by a forward that could not connect or whose
    /// token was refused.
    pub async fn ensure_serving(&self) -> bool {
        self.supervisor.ensure_serving().await.is_some()
    }

    /// Stops supervising. From then on no daemon is started for this window.
    pub async fn retire(&self) {
        self.supervisor.retire().await;
    }

    /// While held, no daemon is started or stopped for this window.
    pub fn hold(&self, held: bool) {
        self.supervisor.hold(held);
    }

    /// The daemon's answer to one request: its status, the headers it set and
    /// its bytes, untouched. The daemon's body is authoritative and its status
    /// advisory, so the status is read only for a refusal of the token.
    pub async fn forward(&self, target: &str, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
        let mut address = self.address();
        // Only a failure to connect and a refusal of the token are retried:
        // each proves the daemon ran nothing, so replaying a write cannot carry
        // it out twice.
        let mut sent = self.send(&address, target, request).await;

        // The record first, which names a daemon restarted on another port.
        if sent.as_ref().is_err_and(reqwest::Error::is_connect) {
            address = self.address();
            sent = self.send(&address, target, request).await;
        }

        // Then the supervisor, which starts one where none is serving at all,
        // so a cold start recovers the request in flight rather than showing
        // the failure screen and waiting for Retry.
        if sent.as_ref().is_err_and(reqwest::Error::is_connect) && self.ensure_serving().await {
            address = self.address();
            sent = self.send(&address, target, request).await;
        }

        match sent {
            Ok(reply) if reply.status() == StatusCode::UNAUTHORIZED => {
                self.refused(&address, target, request, reply).await
            }
            Ok(reply) => reply,
            Err(error) => bad_gateway(address.port, &fault_of(&error)),
        }
    }

    /// The answer to a request the daemon refused for its token.
    ///
    /// Where the record is missing or stale, the refusal can come from the
    /// daemon of another OS user. The request is sent once more only when the
    /// supervisor has a daemon serving and the record then names another port
    /// or another token. A refusal proves the daemon ran nothing, so a write is
    /// not carried out twice.
    async fn refused(
        &self,
        address: &Address,
        target: &str,
        request: &Request<Vec<u8>>,
        reply: Response<Vec<u8>>,
    ) -> Response<Vec<u8>> {
        if !self.ensure_serving().await {
            return reply;
        }

        let now = self.address();

        if now == *address {
            return reply;
        }

        match self.send(&now, target, request).await {
            Ok(reply) => reply,
            Err(error) => bad_gateway(now.port, &fault_of(&error)),
        }
    }

    async fn send(
        &self,
        address: &Address,
        target: &str,
        request: &Request<Vec<u8>>,
    ) -> reqwest::Result<Response<Vec<u8>>> {
        let port = address.port;
        let forward = forward_of(address, target, request);
        let mut outgoing = self.client.request(forward.method, forward.url);

        if let Some(media_type) = forward.media_type {
            outgoing = outgoing.header(CONTENT_TYPE, media_type);
        }
        if let Some(authorization) = forward.authorization {
            outgoing = outgoing.header(AUTHORIZATION, authorization);
        }

        let mut reply = outgoing.body(forward.body).send().await?;
        let status = reply.status();
        let relayed: Vec<(HeaderName, HeaderValue)> = RELAYED
            .into_iter()
            .filter_map(|name| {
                reply
                    .headers()
                    .get(&name)
                    .filter(|value| value.to_str().is_ok())
                    .map(|value| (name, value.clone()))
            })
            .collect();

        // Read a frame at a time against the ceiling. A declared length is the
        // listener's claim, so the bytes delivered are what is counted.
        let mut bytes: Vec<u8> = Vec::new();
        while let Some(frame) = reply.chunk().await? {
            if bytes.len() + frame.len() > self.reply_limit {
                return Ok(bad_gateway(port, "the reply is past the ceiling"));
            }
            bytes.extend_from_slice(&frame);
        }

        let mut answer = Response::builder()
            .status(status)
            .header(X_CONTENT_TYPE_OPTIONS, "nosniff")
            .header(CONTENT_SECURITY_POLICY, FORWARDED_POLICY);
        for (name, value) in relayed {
            answer = answer.header(name, value);
        }

        Ok(answer
            .body(bytes)
            .expect("a status and the daemon's own headers are a response"))
    }
}

/// Stand-ins a test points a `Daemon` at. Reachable across the crate, because
/// the protocol tests drive a daemon nothing answers for.
#[cfg(test)]
pub(crate) mod fixtures {
    use super::*;
    use crate::record::fixtures::record_naming;
    use crate::testing::dead_port;

    /// A daemon whose record names a port nothing listens on.
    pub(crate) fn daemon_on_a_dead_port(test: &str) -> Daemon {
        Daemon::at(Some(record_naming(test, dead_port())))
    }
}

#[cfg(test)]
mod tests {
    use std::io::Read as _;
    use std::path::Path;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::mpsc::Receiver;

    use super::fixtures::*;
    use super::*;
    use crate::record::fixtures::{record_naming, write_record, write_record_with_token};
    use crate::supervisor::fixtures::{
        TEST_BUDGET, TEST_GIVE_UP, a_daemon_serving_nothing_else, answering, health,
        health_of_another_user, listening, ok, records_with_token, stub, supervising,
        supervising_a_stub, with_budget,
    };
    use crate::testing::{dead_port, directory, temp_file};

    #[test]
    fn a_forward_carries_the_method_the_path_the_media_type_and_the_body() {
        let request = Request::builder()
            .method(Method::POST)
            .uri("tasma-app://localhost/daemon/projects/AAA/tasks")
            .header(CONTENT_TYPE, "application/json")
            .header("origin", "tasma-app://localhost")
            .header("referer", "tasma-app://localhost/index.html")
            .header("sec-fetch-site", "same-origin")
            .header("sec-fetch-mode", "cors")
            .header("accept", "*/*")
            .body(br#"{"title":"one"}"#.to_vec())
            .unwrap();

        assert_eq!(
            forward_of(
                &Address {
                    port: 9001,
                    token: None
                },
                "/projects/AAA/tasks",
                &request
            ),
            Forward {
                url: "http://127.0.0.1:9001/projects/AAA/tasks".to_string(),
                method: Method::POST,
                media_type: Some(HeaderValue::from_static("application/json")),
                authorization: None,
                body: br#"{"title":"one"}"#.to_vec(),
            },
        );
    }

    #[test]
    fn a_read_forwards_without_a_media_type() {
        let request = Request::builder()
            .method(Method::GET)
            .uri("tasma-app://localhost/daemon/projects")
            .header("sec-fetch-site", "same-origin")
            .body(Vec::new())
            .unwrap();

        let forward = forward_of(
            &Address {
                port: DEFAULT_PORT,
                token: None,
            },
            "/projects",
            &request,
        );

        assert_eq!(forward.media_type, None);
        assert_eq!(forward.authorization, None);
        assert_eq!(forward.url, "http://127.0.0.1:8278/projects");
        assert!(forward.body.is_empty());
    }

    #[test]
    fn a_forward_carries_the_token_of_the_record_that_named_its_port() {
        let request = Request::builder()
            .method(Method::GET)
            .uri("tasma-app://localhost/daemon/projects")
            .header("authorization", "Bearer from-the-page")
            .body(Vec::new())
            .unwrap();
        let address = Address {
            port: 9001,
            token: Some("ab12".to_string()),
        };

        assert_eq!(
            forward_of(&address, "/projects", &request).authorization,
            Some(HeaderValue::from_static("Bearer ab12")),
        );
    }

    #[test]
    fn a_token_no_header_can_carry_is_left_off() {
        let request = Request::builder()
            .method(Method::GET)
            .uri("tasma-app://localhost/daemon/projects")
            .body(Vec::new())
            .unwrap();
        let address = Address {
            port: 9001,
            token: Some("a\nb".to_string()),
        };

        assert_eq!(
            forward_of(&address, "/projects", &request).authorization,
            None
        );
    }

    #[test]
    fn no_daemon_answers_an_empty_bad_gateway() {
        let answer = bad_gateway(DEFAULT_PORT, "nothing is listening");

        assert_eq!(answer.status(), StatusCode::BAD_GATEWAY);
        assert!(answer.body().is_empty());
    }

    // Driven against a real listener: the bytes reqwest puts on the wire are
    // what the whitelist is about.

    use std::io::Write as _;
    use std::net::{TcpListener, TcpStream};
    use std::sync::mpsc::{Sender, channel};

    /// Reads until the peer stops sending. A request this small arrives in one
    /// or two segments, so the timeout is what ends the read.
    fn read_request(stream: &mut TcpStream, timeout: Duration) -> String {
        stream.set_read_timeout(Some(timeout)).unwrap();

        let mut seen = Vec::new();
        let mut chunk = [0u8; 4096];
        while let Ok(read) = stream.read(&mut chunk) {
            if read == 0 {
                break;
            }
            seen.extend_from_slice(&chunk[..read]);
        }

        String::from_utf8_lossy(&seen).into_owned()
    }

    /// A listener that answers one request and hands back what it read.
    fn listen(reply: &'static str) -> (u16, std::sync::mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (sender, receiver): (Sender<String>, _) = channel();

        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();

            sender
                .send(read_request(&mut stream, Duration::from_millis(250)))
                .unwrap();
            stream.write_all(reply.as_bytes()).unwrap();
        });

        (port, receiver)
    }

    fn write(target: &str) -> Request<Vec<u8>> {
        Request::builder()
            .method(Method::POST)
            .uri(format!("tasma-app://localhost/daemon{target}"))
            .header(CONTENT_TYPE, "application/json")
            .header("origin", "tasma-app://localhost")
            .header("referer", "tasma-app://localhost/index.html")
            .header("sec-fetch-site", "same-origin")
            .header("sec-fetch-mode", "cors")
            .body(br#"{"title":"one"}"#.to_vec())
            .unwrap()
    }

    #[test]
    fn a_write_reaches_the_daemon_with_its_body_and_nothing_it_claims_about_its_origin() {
        let (port, seen) = listen(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 11\r\n\r\n{\"ok\":true}",
        );
        let daemon = Daemon::at(Some(record_naming("a-write", port)));

        let answer = tauri::async_runtime::block_on(
            daemon.forward("/projects/AAA/tasks", &write("/projects/AAA/tasks")),
        );
        let request = seen.recv_timeout(Duration::from_secs(5)).unwrap();
        let lines = request.to_lowercase();

        assert_eq!(answer.status(), StatusCode::OK);
        assert_eq!(
            answer.headers().get(CONTENT_TYPE).unwrap(),
            "application/json"
        );
        assert_eq!(answer.body(), br#"{"ok":true}"#);

        assert!(
            request.starts_with("POST /projects/AAA/tasks HTTP/1.1\r\n"),
            "{request}"
        );
        assert!(request.ends_with(r#"{"title":"one"}"#), "{request}");
        assert!(
            lines.contains("content-type: application/json"),
            "{request}"
        );
        assert!(
            lines.contains(&format!("host: 127.0.0.1:{port}")),
            "{request}"
        );
        assert!(!lines.contains("origin:"), "{request}");
        assert!(!lines.contains("referer:"), "{request}");
        assert!(!lines.contains("sec-fetch"), "{request}");
    }

    #[test]
    fn the_headers_the_daemon_sets_reach_the_board() {
        let (port, _seen) = listen(
            "HTTP/1.1 405 Method Not Allowed\r\ncontent-type: application/json\r\ncache-control: no-store\r\nx-content-type-options: nosniff\r\nallow: GET, POST\r\ncontent-length: 2\r\n\r\n{}",
        );
        let daemon = Daemon::at(Some(record_naming("relayed-headers", port)));

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));
        let headers = answer.headers();

        assert_eq!(answer.status(), StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(headers.get(CACHE_CONTROL).unwrap(), "no-store");
        assert_eq!(headers.get(ALLOW).unwrap(), "GET, POST");
        // Framed again on the way out, so the daemon's own length is not copied.
        assert_eq!(headers.get("content-length"), None);
    }

    #[test]
    fn a_reply_header_outside_visible_ascii_is_not_relayed() {
        // `\u{ff}` reaches the wire as two obs-text bytes, which is what a
        // header value may legally hold and `to_str` rejects.
        let (port, _seen) = listen(
            "HTTP/1.1 200 OK\r\ncontent-type: text/plain\u{ff}\r\ncache-control: no-store\r\ncontent-length: 2\r\n\r\n{}",
        );
        let daemon = Daemon::at(Some(record_naming("obs-text-header", port)));

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));

        assert_eq!(answer.status(), StatusCode::OK);
        assert_eq!(answer.headers().get(CONTENT_TYPE), None);
        assert_eq!(answer.headers().get(CACHE_CONTROL).unwrap(), "no-store");
        assert_eq!(answer.body(), b"{}");
    }

    #[test]
    fn a_forwarded_reply_is_inert_whatever_the_listener_sent() {
        // Neither header set, and a media type a webview would render.
        let (port, _seen) = listen(
            "HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: 14\r\n\r\n<p>a page</p>\n",
        );
        let daemon = Daemon::at(Some(record_naming("inert-reply", port)));

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));
        let headers = answer.headers();

        assert_eq!(headers.get(X_CONTENT_TYPE_OPTIONS).unwrap(), "nosniff");
        assert_eq!(
            headers.get(CONTENT_SECURITY_POLICY).unwrap(),
            FORWARDED_POLICY
        );
        // One value each, so a listener setting them cannot append a second.
        assert_eq!(headers.get_all(X_CONTENT_TYPE_OPTIONS).iter().count(), 1);
        assert_eq!(headers.get_all(CONTENT_SECURITY_POLICY).iter().count(), 1);
    }

    #[test]
    fn a_listener_setting_them_itself_does_not_double_them() {
        let (port, _seen) = listen(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nx-content-type-options: nosniff\r\ncontent-security-policy: default-src *\r\ncontent-length: 2\r\n\r\n{}",
        );
        let daemon = Daemon::at(Some(record_naming("not-doubled", port)));

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));
        let headers = answer.headers();

        assert_eq!(headers.get_all(X_CONTENT_TYPE_OPTIONS).iter().count(), 1);
        assert_eq!(
            headers.get(CONTENT_SECURITY_POLICY).unwrap(),
            FORWARDED_POLICY
        );
    }

    #[test]
    fn a_listener_that_answers_a_redirect_is_not_followed() {
        let (port, _seen) = listen(
            "HTTP/1.1 307 Temporary Redirect\r\nlocation: http://example.invalid/\r\ncontent-length: 0\r\n\r\n",
        );
        let daemon = Daemon::at(Some(record_naming("a-redirect", port)));

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));

        assert_eq!(answer.status(), StatusCode::TEMPORARY_REDIRECT);
        assert!(answer.body().is_empty());
    }

    #[test]
    fn a_listener_that_never_answers_is_a_bad_gateway() {
        // Accepted and left open: without a wait the call would never end.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let held = std::thread::spawn(move || listener.accept().unwrap());

        let daemon = Daemon::limited(
            Some(record_naming("no-answer", port)),
            Duration::from_millis(250),
            REPLY_LIMIT,
        );
        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));

        assert_eq!(answer.status(), StatusCode::BAD_GATEWAY);
        drop(held.join().unwrap());
    }

    #[test]
    fn a_daemon_on_another_port_is_picked_up_without_a_restart() {
        // A record naming a port nothing listens on, so the first call cannot
        // connect and the record is read again.
        let gone = dead_port();
        let record = record_naming("another-port", gone);
        let daemon = Daemon::at(Some(record.clone()));
        assert_eq!(daemon.address().port, gone);

        let (port, seen) = listen("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}");
        write_record(&record, port);

        let answer = tauri::async_runtime::block_on(daemon.forward("/health", &write("/health")));

        assert_eq!(answer.status(), StatusCode::OK);
        assert!(
            seen.recv_timeout(Duration::from_secs(5))
                .unwrap()
                .starts_with("POST /health ")
        );
        assert_eq!(daemon.address().port, port);
    }

    #[test]
    fn a_forward_that_reaches_no_daemon_has_one_started_and_is_sent_again() {
        let port = answering(health());
        let (supervisor, record) = supervising_a_stub("a-cold-start", port);
        let daemon = Daemon::with_supervisor(Some(record), supervisor, TIMEOUT, REPLY_LIMIT);

        let answer = tauri::async_runtime::block_on(daemon.forward("/health", &write("/health")));

        assert_eq!(answer.status(), StatusCode::OK);
        assert_eq!(daemon.address().port, port);
    }

    #[test]
    fn a_daemon_that_was_started_and_still_cannot_answer_is_a_bad_gateway() {
        let port = a_daemon_serving_nothing_else();
        let (supervisor, record) = supervising_a_stub("a-started-daemon-that-breaks", port);
        let daemon = Daemon::with_supervisor(Some(record), supervisor, TIMEOUT, REPLY_LIMIT);

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));

        assert_eq!(answer.status(), StatusCode::BAD_GATEWAY);
        assert!(answer.body().is_empty());
    }

    /// A listener that answers `/health` with `health` and refuses every other
    /// request for its token, and counts the requests it refused.
    fn refusing(health: String) -> (u16, Arc<AtomicUsize>) {
        let refused = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&refused);
        let port = listening(move |request| {
            if request.starts_with("GET /health") {
                ok(&health)
            } else {
                counted.fetch_add(1, Ordering::SeqCst);
                let body = r#"{"ok":false}"#;

                format!(
                    "HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                )
            }
        });

        (port, refused)
    }

    /// A daemon of this user that answers `/health` as one and every other
    /// request with `{"ok":true}`, and hands back each other request whole.
    fn a_daemon_of_this_user() -> (u16, Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (sender, receiver) = channel();

        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let request = read_request(&mut stream, Duration::from_millis(100));
                let reply = if request.starts_with("GET /health") {
                    ok(&health())
                } else {
                    let _ = sender.send(request);
                    ok(r#"{"ok":true}"#)
                };
                let _ = stream.write_all(reply.as_bytes());
            }
        });

        (port, receiver)
    }

    /// A daemon over a record that names `port` with a token, supervised on
    /// `budget` by a stub that runs `stub_body`.
    fn refused_at(
        test: &str,
        port: u16,
        budget: Duration,
        stub_body: impl Fn(&Path) -> String,
    ) -> Daemon {
        let directory = directory(test);
        let record = directory.join("daemon.json");
        write_record_with_token(&record, port, "ab12");
        let supervisor = with_budget(
            supervising(&directory, Some(stub(&directory, &stub_body(&record)))),
            budget,
        );

        Daemon::with_supervisor(Some(record), supervisor, TIMEOUT, REPLY_LIMIT)
    }

    #[test]
    fn a_write_the_daemon_of_another_user_refused_is_sent_whole_to_the_daemon_a_start_brings_up() {
        let (other, refused) = refusing(health_of_another_user());
        let (port, seen) = a_daemon_of_this_user();
        let daemon = refused_at("refused-by-another-user", other, TEST_BUDGET, |record| {
            records_with_token(record, port, "cd34")
        });

        let answer = tauri::async_runtime::block_on(
            daemon.forward("/projects/AAA/tasks", &write("/projects/AAA/tasks")),
        );
        let request = seen.recv_timeout(Duration::from_secs(5)).unwrap();

        assert_eq!(answer.status(), StatusCode::OK);
        assert_eq!(answer.body(), br#"{"ok":true}"#);
        assert_eq!(refused.load(Ordering::SeqCst), 1);
        assert!(
            request.starts_with("POST /projects/AAA/tasks HTTP/1.1\r\n"),
            "{request}"
        );
        assert!(
            request
                .to_lowercase()
                .contains("authorization: bearer cd34"),
            "{request}"
        );
        assert!(request.ends_with(r#"{"title":"one"}"#), "{request}");
    }

    #[test]
    fn a_refusal_reaches_the_board_where_no_daemon_of_this_user_comes_up() {
        let (other, refused) = refusing(health_of_another_user());
        let daemon = refused_at("refused-and-nothing-started", other, TEST_GIVE_UP, |_| {
            "exit 0".to_string()
        });

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));

        assert_eq!(answer.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(answer.body(), br#"{"ok":false}"#);
        assert_eq!(refused.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_refusal_reaches_the_board_where_the_record_still_names_the_daemon_that_refused() {
        let (port, refused) = refusing(health());
        let daemon = refused_at("refused-by-this-user", port, TEST_GIVE_UP, |_| {
            "exit 1".to_string()
        });

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));

        assert_eq!(answer.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(refused.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_refused_request_sent_again_to_a_daemon_that_cannot_answer_is_a_bad_gateway() {
        let (other, _) = refusing(health_of_another_user());
        let port = a_daemon_serving_nothing_else();
        let daemon = refused_at(
            "refused-and-sent-to-nothing",
            other,
            TEST_BUDGET,
            |record| records_with_token(record, port, "cd34"),
        );

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));

        assert_eq!(answer.status(), StatusCode::BAD_GATEWAY);
    }

    #[test]
    fn a_retired_daemon_starts_none_for_a_forward() {
        let port = answering(health());
        let (supervisor, record) = supervising_a_stub("a-retired-forward", port);
        let daemon = Daemon::with_supervisor(Some(record), supervisor, TIMEOUT, REPLY_LIMIT);

        tauri::async_runtime::block_on(daemon.retire());
        let answer = tauri::async_runtime::block_on(daemon.forward("/health", &write("/health")));

        assert_eq!(answer.status(), StatusCode::BAD_GATEWAY);
    }

    #[test]
    fn a_daemon_that_cannot_be_reached_answers_a_bad_gateway() {
        let daemon = daemon_on_a_dead_port("unreachable");
        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));

        assert_eq!(answer.status(), StatusCode::BAD_GATEWAY);
        assert!(answer.body().is_empty());
    }

    #[test]
    fn a_write_carries_the_token_of_the_record_it_read_its_port_from() {
        let (port, seen) = listen("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}");
        let record = temp_file("daemon-a-token.json");
        write_record_with_token(&record, port, "ab12");
        let daemon = Daemon::at(Some(record));

        tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));
        let request = seen
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .to_lowercase();

        assert!(request.contains("authorization: bearer ab12"), "{request}");
    }

    #[test]
    fn a_record_without_a_token_sends_none() {
        let (port, seen) = listen("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}");
        let daemon = Daemon::at(Some(record_naming("no-token", port)));

        tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));
        let request = seen
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .to_lowercase();

        assert!(!request.contains("authorization:"), "{request}");
    }

    #[test]
    fn a_daemon_restarted_on_another_port_gets_the_token_of_its_own_run() {
        let record = temp_file("daemon-a-restart-with-a-token.json");
        write_record_with_token(&record, dead_port(), "old");
        let daemon = Daemon::at(Some(record.clone()));

        let (port, seen) = listen("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}");
        write_record_with_token(&record, port, "new");

        tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));
        let request = seen
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .to_lowercase();

        assert!(request.contains("authorization: bearer new"), "{request}");
    }

    #[test]
    fn a_home_the_environment_names_none_of_leaves_the_default_port() {
        let daemon = Daemon::at(None);

        assert_eq!(daemon.address().port, DEFAULT_PORT);
    }

    #[test]
    fn an_answer_that_breaks_part_way_out_is_a_bad_gateway() {
        // A content-length the daemon never sends: the status and the headers
        // arrive, the body does not, and the read of it fails.
        let (port, _seen) = listen("HTTP/1.1 200 OK\r\ncontent-length: 64\r\n\r\n{}");
        let daemon = Daemon::at(Some(record_naming("broken-answer", port)));

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));

        assert_eq!(answer.status(), StatusCode::BAD_GATEWAY);
    }

    #[test]
    fn an_answer_past_the_ceiling_is_a_bad_gateway() {
        let (port, _seen) =
            listen("HTTP/1.1 200 OK\r\ncontent-length: 20\r\n\r\n01234567890123456789");
        let daemon = Daemon::limited(Some(record_naming("past-the-ceiling", port)), TIMEOUT, 8);

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));

        assert_eq!(answer.status(), StatusCode::BAD_GATEWAY);
        assert!(answer.body().is_empty());
    }

    #[test]
    fn a_failed_forward_names_the_fault_it_ended_in() {
        let call = write("/projects");
        let fault = |daemon: &Daemon, port| {
            let address = Address { port, token: None };
            let sent = daemon.send(&address, "/projects", &call);
            fault_of(&tauri::async_runtime::block_on(sent).unwrap_err())
        };

        // The listener reads the request to its own timeout before it answers,
        // so only the call that must not be answered takes the short wait.
        let waits = Daemon::limited(None, Duration::from_millis(250), REPLY_LIMIT);
        let answers = Daemon::limited(None, TIMEOUT, REPLY_LIMIT);

        let named = fault(&answers, dead_port());
        assert!(named.starts_with("nothing is listening"), "{named}");

        // Accepted and left open, so the wait is what ends the call.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let silent = listener.local_addr().unwrap().port();
        let held = std::thread::spawn(move || listener.accept().unwrap());
        let named = fault(&waits, silent);
        assert!(
            named.starts_with("nothing answered within the wait"),
            "{named}"
        );
        drop(held.join().unwrap());

        // A content-length the listener never sends.
        let (broken, _seen) = listen("HTTP/1.1 200 OK\r\ncontent-length: 64\r\n\r\n{}");
        let named = fault(&answers, broken);
        assert!(named.starts_with("the reply broke part way out"), "{named}");
    }

    #[test]
    fn an_answer_at_the_ceiling_is_read_whole() {
        let (port, _seen) =
            listen("HTTP/1.1 200 OK\r\ncontent-length: 20\r\n\r\n01234567890123456789");
        let daemon = Daemon::limited(Some(record_naming("at-the-ceiling", port)), TIMEOUT, 20);

        let answer =
            tauri::async_runtime::block_on(daemon.forward("/projects", &write("/projects")));

        assert_eq!(answer.status(), StatusCode::OK);
        assert_eq!(answer.body(), b"01234567890123456789");
    }
}
