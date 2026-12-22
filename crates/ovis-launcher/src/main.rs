//! The Ovis launcher: the one process `plugin start` leaves running beside the server (apps/host/index.ts).
//!
//! It asks the server's own `launch-plan` entry what to run (apps/host/launch-plan.ts: the active release, the
//! state folders, the environment), holds the checkout's lock, starts the server, waits until that exact
//! server answers, and then keeps it running: it restarts it after a crash (with backoff), on a runtime
//! switch, and on an update the server built or downloaded (`activate`: start the new release, roll back to the
//! running one when it fails, or when it keeps stopping in its first minutes). Everything that needs the server's code (choosing the release, legacy folders,
//! update checks and builds) stays in TypeScript and runs in the server or for a moment in `launch-plan`,
//! so nothing else stays resident.
//!
//! The server talks to it over a loopback TCP connection the launcher opens for each start
//! (OVIS_LAUNCHER_CHANNEL, OVIS_LAUNCHER_TOKEN; apps/host/platform/launcher-channel.ts): one JSON object per line,
//! the same messages on every OS.

use serde_json::{json, Value};
use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{exit, Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

const USAGE: &str = "Usage: ovis-launcher PLAN-COMMAND [ARGS...]   (the server's launch-plan entry: `bun <root>/apps/host/launch-plan.ts` or `<root>/ovis-server launch-plan`)";
/// What OVIS_LAUNCHER_PROTOCOL tells the server: a server of a later release keeps speaking this one to an older launcher.
/// 2: runs an installed binary's release (the plan's `binary`) and points its link at it (apps/host/services/updates/binary-updates.ts).
/// 3: OVIS_UPDATE_NOTICE names no path, since the server shows it to every device (apps/host/platform/shown-failure.ts).
const PROTOCOL: &str = "3";
/// What the app says of a server that gave no reason; its console has it (apps/host/platform/shown-failure.ts says the same).
const FAILED_START: &str =
    "The new bridge failed its startup health check. Ovis's console or log on the PC says why.";
const READY_WITHIN: Duration = Duration::from_secs(20);
/// The server drains for up to 2 s before it exits (apps/host/index.ts); past this it is killed.
const STOP_GRACE: Duration = Duration::from_secs(6);
const PLAN_WITHIN: Duration = Duration::from_secs(120);
const HELLO_WITHIN: Duration = Duration::from_secs(5);
const TICK: Duration = Duration::from_millis(100);
/// How long the last words of a server that ended may still be on their way, and how much of them is kept.
const LAST_WORDS_WITHIN: Duration = Duration::from_secs(1);
const REFUSAL_LIMIT: usize = 600;
/// More crashes than this within CRASH_WINDOW and the launcher gives up, as the supervisor always did on the first.
const CRASH_LIMIT: usize = 5;
const CRASH_WINDOW: Duration = Duration::from_secs(600);
/// An update that stops this many times within TRIAL_WINDOW of starting is taken back: the release that ran before it
/// starts again, told why, instead of the new one being started until CRASH_LIMIT gives up on both.
const ROLLBACK_AFTER: usize = 3;
const TRIAL_WINDOW: Duration = Duration::from_secs(600);
const BACKOFF_MAX: Duration = Duration::from_secs(30);
const LINE_LIMIT: u64 = 1 << 20;

static STOP: AtomicBool = AtomicBool::new(false);

fn stopping() -> bool {
    STOP.load(Ordering::SeqCst)
}

#[derive(Clone, Debug, PartialEq)]
struct Release {
    directory: PathBuf,
    revision: String,
}

/// An installed compiled server (install.sh, scripts/server-install.ts): each release is a folder of `releases` holding
/// the server binary `name`, and the link `link` names the one that runs. Absent for a checkout, and on Windows, where
/// the installed folder is the release itself and cannot be replaced while it runs.
#[derive(Debug)]
struct Binary {
    link: PathBuf,
    releases: PathBuf,
    name: String,
}

impl Binary {
    /// A release folder of `releases` (not one an install is still staging, `.stage-*`) that holds the server binary.
    fn holds(&self, directory: &Path) -> bool {
        let named = directory
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| !name.starts_with('.'));
        if !named || !plain(directory) {
            return false;
        }
        match (directory.canonicalize(), self.releases.canonicalize()) {
            (Ok(real), Ok(releases)) => {
                real.parent() == Some(releases.as_path()) && real.join(&self.name).is_file()
            }
            _ => false,
        }
    }

    /// What the link names for `directory`: `releases/<name>`, relative, as the installers write it (install.sh reads it so).
    fn target(&self, directory: &Path) -> PathBuf {
        PathBuf::from(self.releases.file_name().unwrap_or_default())
            .join(directory.file_name().unwrap_or_default())
    }
}

#[derive(Debug)]
struct Plan {
    lock: PathBuf,
    state_dir: PathBuf,
    probe: String,
    /// herdr's socket (a named pipe on Windows): a server on herdr that cannot reach it yet is ready on its own answer
    herdr: String,
    argv: Vec<String>,
    env: Vec<(String, String)>,
    release: Release,
    source: Release,
    binary: Option<Binary>,
}

fn text(value: &Value, key: &str) -> Result<String, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| format!("the launch plan has no {key}"))
}

fn release_of(value: &Value, key: &str) -> Result<Release, String> {
    let release = value
        .get(key)
        .ok_or_else(|| format!("the launch plan has no {key}"))?;
    Ok(Release {
        directory: PathBuf::from(text(release, "directory")?),
        revision: text(release, "revision")?,
    })
}

fn parse_plan(output: &[u8]) -> Result<Plan, String> {
    // the plan is the last line the entry prints: anything a module logs before it is not the plan
    let line = String::from_utf8_lossy(output)
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .map(str::to_owned)
        .ok_or("the launch plan printed nothing")?;
    let value: Value = serde_json::from_str(&line)
        .map_err(|error| format!("the launch plan is not JSON: {error}"))?;
    let argv: Vec<String> = value
        .get("argv")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    if argv.is_empty() {
        return Err("the launch plan names no server command".into());
    }
    let env = value
        .get("env")
        .and_then(Value::as_object)
        .map(|items| {
            items
                .iter()
                .filter_map(|(key, value)| {
                    value.as_str().map(|value| (key.clone(), value.to_owned()))
                })
                .collect()
        })
        .unwrap_or_default();
    let binary = match value.get("binary") {
        Some(binary) if binary.is_object() => {
            let name = text(binary, "name")?;
            if Path::new(&name).file_name().and_then(|file| file.to_str()) != Some(name.as_str()) {
                return Err("the launch plan's binary name is not a file name".into());
            }
            Some(Binary {
                link: PathBuf::from(text(binary, "link")?),
                releases: PathBuf::from(text(binary, "releases")?),
                name,
            })
        }
        _ => None,
    };
    Ok(Plan {
        lock: PathBuf::from(text(&value, "lock")?),
        state_dir: PathBuf::from(text(&value, "state_dir")?),
        probe: text(&value, "probe")?,
        herdr: text(&value, "herdr")?,
        argv,
        env,
        release: release_of(&value, "release")?,
        source: release_of(&value, "source")?,
        binary,
    })
}

fn random_hex(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    getrandom::getrandom(&mut buffer)
        .unwrap_or_else(|error| fail(&format!("no randomness from the OS: {error}")));
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn same_secret(left: &str, right: &str) -> bool {
    left.len() == right.len()
        && left
            .bytes()
            .zip(right.bytes())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            == 0
}

fn is_revision(value: &str) -> bool {
    (40..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// An absolute path with no `.` or `..` in it.
fn plain(directory: &Path) -> bool {
    directory.is_absolute()
        && !directory.components().any(|part| {
            matches!(
                part,
                std::path::Component::ParentDir | std::path::Component::CurDir
            )
        })
}

/// A release the server's updater built: `<state dir>/release-*`, nothing else (apps/host/platform/update-state.ts releaseIn).
fn release_in(state_dir: &Path, directory: &Path) -> bool {
    let named = directory
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with("release-"));
    if !named || !plain(directory) {
        return false;
    }
    match (directory.canonicalize(), state_dir.canonicalize()) {
        (Ok(real), Ok(state)) => real.is_dir() && real.parent() == Some(state.as_path()),
        _ => false,
    }
}

fn write_private(path: &Path, contents: &str) -> io::Result<()> {
    let temporary = path.with_extension("json.tmp");
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temporary)?;
    file.write_all(contents.as_bytes())?;
    file.sync_all()?;
    drop(file);
    fs::rename(&temporary, path)
}

/// What says which release runs, as it was at some moment: current.json's text (none: the checkout runs), or for an
/// installed binary the release its link named. An update puts it back when it is taken back.
#[derive(Clone)]
enum Record {
    Current(Option<String>),
    Link(Option<PathBuf>),
}

/// An update the launcher started, while it may still be taken back: the release that ran before it, what recorded that
/// one, when the update started, and how often it has stopped since.
struct Trial {
    previous: Release,
    before: Record,
    since: Instant,
    stops: usize,
}

enum Event {
    Connected(u64, TcpStream),
    Message(u64, Value),
}

/// The reason in a server's `start-refused`: one line, since it is handed on in an environment variable (OVIS_UPDATE_NOTICE).
fn start_refusal(message: &Value) -> Option<String> {
    if message.get("type").and_then(Value::as_str) != Some("start-refused") {
        return None;
    }
    let reason: String = message
        .get("reason")
        .and_then(Value::as_str)?
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(REFUSAL_LIMIT)
        .collect();
    let reason = reason.trim();
    (!reason.is_empty()).then(|| reason.to_owned())
}

/// Accepts the one connection of the server started as `generation`: the first line must carry its token.
fn accept_channel(
    generation: u64,
    listener: TcpListener,
    token: String,
    closed: Arc<AtomicBool>,
    events: Sender<Event>,
) {
    let _ = listener.set_nonblocking(true);
    while !closed.load(Ordering::SeqCst) {
        let stream = match listener.accept() {
            Ok((stream, peer)) if peer.ip().is_loopback() => stream,
            Ok(_) => continue,
            Err(_) => {
                thread::sleep(Duration::from_millis(50));
                continue;
            }
        };
        let _ = stream.set_nonblocking(false);
        let Ok(reading) = stream.try_clone() else {
            continue;
        };
        // on the handle that reads: on Windows a cloned socket keeps a timeout of its own, and one left there ends this
        // channel after any quiet spell longer than the hello's, every message after it (a runtime switch, an update) lost
        let _ = reading.set_read_timeout(Some(HELLO_WITHIN));
        let mut reader = BufReader::new(reading);
        let mut hello = String::new();
        if (&mut reader)
            .take(LINE_LIMIT)
            .read_line(&mut hello)
            .is_err()
        {
            continue;
        }
        let told = serde_json::from_str::<Value>(&hello).ok();
        let token_ok = told.as_ref().is_some_and(|value| {
            value.get("type").and_then(Value::as_str) == Some("hello")
                && value
                    .get("token")
                    .and_then(Value::as_str)
                    .is_some_and(|told| same_secret(told, &token))
        });
        if !token_ok {
            continue;
        }
        let _ = reader.get_ref().set_read_timeout(None);
        let Ok(writing) = stream.try_clone() else {
            continue;
        };
        if events.send(Event::Connected(generation, writing)).is_err() {
            return;
        }
        drop(listener);
        loop {
            let mut line = String::new();
            match (&mut reader).take(LINE_LIMIT).read_line(&mut line) {
                Ok(0) => {
                    // read to the end: a server that refused to start waits for this before it ends, since on Windows
                    // its end throws away what was not read by then (apps/host/platform/start-refusal.ts)
                    let _ = reader.get_ref().shutdown(Shutdown::Write);
                    break;
                }
                Err(_) => break,
                Ok(_) => {
                    if let Ok(value) = serde_json::from_str::<Value>(&line) {
                        if events.send(Event::Message(generation, value)).is_err() {
                            return;
                        }
                    }
                }
            }
        }
        // a server whose channel closed stops by itself (apps/host/platform/launcher-channel.ts); its exit is what counts
        return;
    }
}

struct Bridge {
    generation: u64,
    child: Child,
    channel: Option<TcpStream>,
    closed: Arc<AtomicBool>,
}

impl Bridge {
    fn send(&mut self, message: &Value) -> bool {
        match self.channel.as_mut() {
            Some(channel) => channel
                .write_all(format!("{message}\n").as_bytes())
                .and_then(|_| channel.flush())
                .is_ok(),
            None => false,
        }
    }

    fn exited(&mut self) -> Option<ExitStatus> {
        self.child.try_wait().ok().flatten()
    }
}

/// One HTTP/1.0 GET of the server's own answer: its status and body, or nothing within a second.
fn get(probe: &str, path: &str) -> Option<(u16, Value)> {
    let address = probe.to_socket_addrs().ok()?.next()?;
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(1)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(1))).ok()?;
    stream
        .set_write_timeout(Some(Duration::from_secs(1)))
        .ok()?;
    write!(
        stream,
        "GET {path} HTTP/1.0\r\nHost: {probe}\r\nConnection: close\r\n\r\n"
    )
    .ok()?;
    let mut response = Vec::new();
    stream.take(LINE_LIMIT).read_to_end(&mut response).ok()?;
    let response = String::from_utf8_lossy(&response);
    let (head, body) = response.split_once("\r\n\r\n")?;
    let status = head.split_whitespace().nth(1)?.parse().ok()?;
    Some((status, serde_json::from_str(body).unwrap_or(Value::Null)))
}

fn boot_of(body: &Value) -> Option<&str> {
    body.get("web_ui")
        .and_then(|ui| ui.get("boot_id"))
        .and_then(Value::as_str)
}

/// Whether herdr may be listening on its socket: only a missing socket, or one that refuses, says no
/// (apps/host/herdr/client.ts herdrMayListen); a connect that does not settle within a second says yes.
fn herdr_may_listen(address: &str) -> bool {
    let address = address.to_owned();
    let (sender, answer) = mpsc::channel();
    thread::spawn(move || {
        let _ = sender.send(platform::connect_refused(&address));
    });
    !matches!(answer.recv_timeout(Duration::from_secs(1)), Ok(true))
}

/// Only this exact server's answers count: another program may hold the port, and an older server of ours too.
fn ready(plan: &Plan, boot: &str) -> bool {
    let Some((200, own)) = get(&plan.probe, "/api/health?scope=bridge") else {
        return false;
    };
    if boot_of(&own) != Some(boot) {
        return false;
    }
    // a server on herdr while herdr is stopped is no failed start: Settings offers to start herdr
    let runtime = own.get("runtime").and_then(Value::as_str);
    if matches!(runtime, None | Some("herdr")) && !herdr_may_listen(&plan.herdr) {
        return true;
    }
    matches!(get(&plan.probe, "/api/health"), Some((200, whole)) if boot_of(&whole) == Some(boot))
}

struct Launcher {
    plan: Plan,
    plan_command: Vec<String>,
    events: Receiver<Event>,
    sender: Sender<Event>,
    generation: u64,
    /// messages read while the launcher was busy (a start, a stop), handled once it is not
    pending: VecDeque<(u64, Value)>,
    active: Release,
    /// told to every server started on the release an update failed to replace, until the next update
    notice: Option<String>,
    trial: Option<Trial>,
    /// when the server stopped within the last CRASH_WINDOW, for the backoff and CRASH_LIMIT
    crashes: Vec<Instant>,
    /// whether the last start that failed still ran unanswered at READY_WITHIN: slow (a busy host), not seen to fail
    unanswered: bool,
    /// the saved release that was still starting at READY_WITHIN on the first start: current.json keeps it for the next
    /// start, and every server started on the checkout meanwhile is told it (OVIS_KEPT_RELEASE), so that its updater
    /// neither takes it for the release that runs nor removes it (#6980)
    kept: Option<PathBuf>,
}

impl Launcher {
    /// A server started and accepted: it may act on what the launcher recorded from now on.
    fn start(&mut self, release: &Release) -> Result<Bridge, String> {
        let mut bridge = self.launch(release)?;
        accept(&mut bridge, release);
        Ok(bridge)
    }

    /// A server started and answering, not yet accepted: what it is to find when it is (an update's current.json)
    /// is recorded first, since an accepted server's updater reads it.
    fn launch(&mut self, release: &Release) -> Result<Bridge, String> {
        if stopping() {
            return Err("Ovis is stopping".into());
        }
        self.generation += 1;
        let generation = self.generation;
        let boot = random_hex(16);
        let token = random_hex(32);
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|error| format!("no channel for the server: {error}"))?;
        let port = listener
            .local_addr()
            .map_err(|error| error.to_string())?
            .port();
        // an installed binary's release runs its own server binary; a checkout's runs the plan's command in its folder
        let program = match &self.plan.binary {
            Some(binary) => release.directory.join(&binary.name),
            None => PathBuf::from(&self.plan.argv[0]),
        };
        let mut command = Command::new(program);
        command
            .args(&self.plan.argv[1..])
            .current_dir(&release.directory)
            .envs(self.plan.env.iter().map(|(key, value)| (key, value)))
            .env("OVIS_BOOT_ID", &boot)
            .env("OVIS_REVISION", &release.revision)
            .env("OVIS_LAUNCHER_CHANNEL", format!("127.0.0.1:{port}"))
            .env("OVIS_LAUNCHER_TOKEN", &token)
            .env("OVIS_LAUNCHER_PROTOCOL", PROTOCOL)
            .env_remove("NODE_CHANNEL_FD")
            .stdin(Stdio::null());
        match &self.notice {
            Some(notice) => command.env("OVIS_UPDATE_NOTICE", notice),
            None => command.env_remove("OVIS_UPDATE_NOTICE"),
        };
        // an installed binary's server keeps the release a rollback would run when it downloads another (apps/host/services/updates/binary-updates.ts)
        match self.trial.as_ref().filter(|_| self.plan.binary.is_some()) {
            Some(trial) => command.env("OVIS_ROLLBACK_RELEASE", &trial.previous.directory),
            None => command.env_remove("OVIS_ROLLBACK_RELEASE"),
        };
        match self
            .kept
            .as_ref()
            .filter(|_| release.directory == self.plan.source.directory)
        {
            Some(kept) => command.env("OVIS_KEPT_RELEASE", kept),
            None => command.env_remove("OVIS_KEPT_RELEASE"),
        };
        platform::no_window(&mut command);
        let child = command
            .spawn()
            .map_err(|error| format!("the server did not start: {error}"))?;
        let closed = Arc::new(AtomicBool::new(false));
        {
            let (closed, events) = (closed.clone(), self.sender.clone());
            thread::spawn(move || accept_channel(generation, listener, token, closed, events));
        }
        let mut bridge = Bridge {
            generation,
            child,
            channel: None,
            closed,
        };
        let deadline = Instant::now() + READY_WITHIN;
        while Instant::now() < deadline && !stopping() {
            if bridge.exited().is_some() {
                break;
            }
            self.collect(Some(&mut bridge), TICK);
            if bridge.channel.is_some() && ready(&self.plan, &boot) {
                return Ok(bridge);
            }
        }
        // read before the stop ends it
        self.unanswered = bridge.exited().is_none();
        let refusal = self.refusal(&mut bridge);
        self.stop(&mut bridge);
        Err(if stopping() {
            "Ovis is stopping".into()
        } else {
            refusal.unwrap_or_else(|| FAILED_START.into())
        })
    }

    /// Why the server of a start that failed says it did not start (`start-refused`, apps/host/platform/start-refusal.ts).
    /// One that ended said so just before, and is given LAST_WORDS_WITHIN to be heard.
    fn refusal(&mut self, bridge: &mut Bridge) -> Option<String> {
        let deadline = Instant::now() + LAST_WORDS_WITHIN;
        loop {
            let said = self
                .pending
                .iter()
                .filter(|(from, _)| *from == bridge.generation)
                .find_map(|(_, value)| start_refusal(value));
            if said.is_some() || self.unanswered || stopping() || Instant::now() >= deadline {
                return said;
            }
            self.collect(Some(bridge), TICK);
        }
    }

    /// Waits up to `wait` for what the servers say: the connection of `starting`, and messages, kept for later.
    fn collect(&mut self, mut starting: Option<&mut Bridge>, wait: Duration) {
        let mut first = true;
        loop {
            let event = if first {
                self.events.recv_timeout(wait)
            } else {
                self.events
                    .try_recv()
                    .map_err(|_| RecvTimeoutError::Timeout)
            };
            first = false;
            match event {
                Ok(Event::Connected(generation, stream)) => match starting.as_deref_mut() {
                    Some(bridge) if bridge.generation == generation => {
                        bridge.channel = Some(stream)
                    }
                    _ => {}
                },
                Ok(Event::Message(generation, value)) => {
                    self.pending.push_back((generation, value))
                }
                Err(_) => return,
            }
        }
    }

    fn stop(&mut self, bridge: &mut Bridge) {
        bridge.closed.store(true, Ordering::SeqCst);
        if bridge.exited().is_none() {
            platform::ask_to_stop(bridge);
            let deadline = Instant::now() + STOP_GRACE;
            while Instant::now() < deadline && bridge.exited().is_none() {
                thread::sleep(Duration::from_millis(50));
            }
            if bridge.exited().is_none() {
                let _ = bridge.child.kill();
                let _ = bridge.child.wait();
            }
        }
        bridge.channel = None;
    }

    fn run_plan(&self, extra: &[&str]) -> (i32, Vec<u8>) {
        // an installed binary's plan runs from the release that runs now: the one the launcher started with may be gone,
        // removed by an update since (scripts/server-install.ts keeps bin's, the running one and the new one)
        match &self.plan.binary {
            Some(binary) => {
                let mut command = self.plan_command.clone();
                command[0] = self
                    .active
                    .directory
                    .join(&binary.name)
                    .to_string_lossy()
                    .into_owned();
                run_plan(&command, extra)
            }
            None => run_plan(&self.plan_command, extra),
        }
    }

    fn take_message(&mut self, generation: u64) -> Option<Value> {
        let at = self
            .pending
            .iter()
            .position(|(from, _)| *from == generation)?;
        self.pending.remove(at).map(|(_, value)| value)
    }

    fn run(mut self) -> ! {
        let first = self.active.clone();
        let mut current = match self.start(&first) {
            Ok(bridge) => Some(bridge),
            Err(_) if stopping() => exit(0),
            Err(error) if first.directory == self.plan.source.directory => fail(&error),
            Err(error) => {
                // only a server that ended during its start forgets the release; one still running was slow (herdr
                // restoring its panes on a busy host), so the checkout runs this time and the next start tries it again
                if self.unanswered {
                    eprintln!("Saved release did not answer in time ({error}); starting the source checkout for this run only.");
                    self.kept = Some(first.directory.clone());
                } else {
                    eprintln!("Saved release failed ({error}); starting the source checkout.");
                    let _ = fs::remove_file(self.plan.state_dir.join("current.json"));
                }
                self.active = self.plan.source.clone();
                let source = self.active.clone();
                Some(self.start(&source).unwrap_or_else(|error| {
                    if stopping() {
                        exit(0)
                    } else {
                        fail(&error)
                    }
                }))
            }
        };
        let mut retry_at: Option<Instant> = None;
        loop {
            if stopping() {
                if let Some(bridge) = current.as_mut() {
                    self.stop(bridge);
                }
                exit(0);
            }
            let mut stopped = false;
            if let Some(bridge) = current.as_mut() {
                if let Some(status) = bridge.exited() {
                    eprintln!("Bridge exited unexpectedly ({status}).");
                    bridge.closed.store(true, Ordering::SeqCst);
                    stopped = true;
                }
            }
            if !stopped && current.is_none() && retry_at.is_some_and(|at| Instant::now() >= at) {
                let active = self.active.clone();
                match self.start(&active) {
                    Ok(bridge) => {
                        current = Some(bridge);
                        retry_at = None;
                    }
                    Err(error) => {
                        eprintln!("{error}");
                        stopped = true;
                    }
                }
            }
            if stopped {
                (current, retry_at) = match self.roll_back() {
                    Some(bridge) => (Some(bridge), None),
                    None => (None, Some(self.crashed())),
                };
            }
            self.collect(None, TICK);
            let Some(generation) = current.as_ref().map(|bridge| bridge.generation) else {
                continue;
            };
            // messages of a server no longer running are dropped: the one now running started on the saved choices
            self.pending.retain(|(from, _)| *from >= generation);
            while let Some(message) = self.take_message(generation) {
                let Some(bridge) = current.take() else { break };
                current = self.handle(bridge, &message);
                if current.as_ref().map(|bridge| bridge.generation) != Some(generation) {
                    break;
                }
            }
        }
    }

    /// Counts a stop (a crash, or a start that did not answer) of an update still on trial. At ROLLBACK_AFTER the update
    /// is taken back as one that failed to start is: what recorded the release before it is put back, failed.json names
    /// it, and the release before it starts, told why. None while the update stays, or when that start fails too.
    fn roll_back(&mut self) -> Option<Bridge> {
        let trial = self.trial.as_mut()?;
        if trial.since.elapsed() >= TRIAL_WINDOW {
            self.trial = None;
            return None;
        }
        trial.stops += 1;
        if trial.stops < ROLLBACK_AFTER {
            return None;
        }
        let trial = self.trial.take()?;
        let failed = std::mem::replace(&mut self.active, trial.previous);
        self.crashes.clear();
        let mut notice = format!("The update stopped {ROLLBACK_AFTER} times within {} minutes of starting. Previous version restored.", TRIAL_WINDOW.as_secs() / 60);
        // the restored release runs either way; what would make the next start or check take the update again is said
        if let Err(error) = self.put_back(&trial.before) {
            // the error can name the link's path, which stays on the console
            eprintln!("What records the restored version could not be put back: {error}");
            notice.push_str(" What records it could not be put back, so the next start may run the update again.");
        }
        if let Err(error) = write_private(
            &self.plan.state_dir.join("failed.json"),
            &json!({ "revision": failed.revision }).to_string(),
        ) {
            notice.push_str(&format!(" failed.json could not be written ({error}), so an automatic update may install it again."));
        }
        eprintln!("{notice}");
        self.notice = Some(notice);
        let previous = self.active.clone();
        match self.start(&previous) {
            Ok(bridge) => Some(bridge),
            Err(_) if stopping() => exit(0),
            Err(error) => {
                eprintln!("{error}");
                None
            }
        }
    }

    /// What records the release that runs now.
    fn record_now(&self) -> Record {
        match &self.plan.binary {
            Some(binary) => Record::Link(fs::read_link(&binary.link).ok()),
            None => {
                Record::Current(fs::read_to_string(self.plan.state_dir.join("current.json")).ok())
            }
        }
    }

    /// Records `next` as the release that runs: current.json for a checkout's update, the link for an installed binary's.
    /// The link moves only from where it pointed when the update started, to a release still there: an installer that
    /// ran meanwhile owns it, and may have removed the update's folder. The error becomes the update's notice: no path in it.
    fn record(&self, next: &Release, record: &Value, before: &Record) -> Result<(), String> {
        match &self.plan.binary {
            Some(binary) => {
                let unmoved = matches!(before, Record::Link(Some(target)) if fs::read_link(&binary.link).ok().as_ref() == Some(target));
                if !unmoved || !binary.holds(&next.directory) {
                    eprintln!("{} does not name the release from before the update, or the update's folder is gone.", binary.link.display());
                    return Err(
                        "Another install changed this Ovis while the update started.".into(),
                    );
                }
                platform::point_link(&binary.link, &binary.target(&next.directory)).map_err(
                    |error| {
                        eprintln!(
                            "{} could not be pointed at the update: {error}",
                            binary.link.display()
                        );
                        "The install could not be pointed at the update. Ovis's console or log on the PC says why.".into()
                    },
                )
            }
            None => write_private(
                &self.plan.state_dir.join("current.json"),
                &record.to_string(),
            )
            .map_err(|error| format!("current.json could not be written ({error}).")),
        }
    }

    fn put_back(&self, before: &Record) -> io::Result<()> {
        match (before, &self.plan.binary) {
            (Record::Link(Some(target)), Some(binary)) => {
                platform::point_link(&binary.link, target)
            }
            (Record::Link(_), _) => Ok(()),
            (Record::Current(Some(text)), _) => {
                write_private(&self.plan.state_dir.join("current.json"), text)
            }
            (Record::Current(None), _) => {
                match fs::remove_file(self.plan.state_dir.join("current.json")) {
                    Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
                    _ => Ok(()),
                }
            }
        }
    }

    /// Notes a crash and says when to start again, or gives up past CRASH_LIMIT within CRASH_WINDOW.
    fn crashed(&mut self) -> Instant {
        let now = Instant::now();
        self.crashes
            .retain(|at| now.duration_since(*at) < CRASH_WINDOW);
        self.crashes.push(now);
        if self.crashes.len() > CRASH_LIMIT {
            fail(&format!(
                "The server stopped {} times within {} minutes; not starting it again.",
                self.crashes.len(),
                CRASH_WINDOW.as_secs() / 60
            ));
        }
        let delay = backoff(self.crashes.len());
        eprintln!(
            "ovis-launcher: starting the server again in {} s",
            delay.as_secs()
        );
        now + delay
    }

    fn handle(&mut self, mut bridge: Bridge, message: &Value) -> Option<Bridge> {
        match message.get("type").and_then(Value::as_str) {
            Some("runtime-restart") => match message.get("id").and_then(Value::as_str) {
                Some(id) => Some(self.restart_for_runtime(bridge, id)),
                None => Some(bridge),
            },
            Some("activate") => match self.checked_release(message.get("release")) {
                Ok(next) => Some(self.activate(
                    bridge,
                    next,
                    message.get("release").cloned().unwrap_or(Value::Null),
                )),
                Err(error) => {
                    eprintln!("Update not activated: {error}");
                    bridge.send(&json!({ "type": "activate-refused", "error": error }));
                    Some(bridge)
                }
            },
            _ => Some(bridge),
        }
    }

    fn restart_for_runtime(&mut self, mut bridge: Bridge, id: &str) -> Bridge {
        self.stop(&mut bridge);
        let active = self.active.clone();
        match self.start(&active) {
            Ok(next) => next,
            Err(_) if stopping() => exit(0),
            Err(error) => {
                let restored = self.run_plan(&["restore-runtime", id]).0 == 0;
                if stopping() {
                    exit(0);
                }
                if !restored {
                    fail(&error);
                }
                eprintln!("The bridge failed to start on the chosen runtime ({error}); going back to the previous one.");
                self.start(&active)
                    .unwrap_or_else(|error| if stopping() { exit(0) } else { fail(&error) })
            }
        }
    }

    fn checked_release(&self, release: Option<&Value>) -> Result<Release, String> {
        let release = release
            .filter(|value| value.is_object())
            .ok_or("no release")?;
        let directory = PathBuf::from(
            release
                .get("directory")
                .and_then(Value::as_str)
                .ok_or("the release names no directory")?,
        );
        let revision = release
            .get("revision")
            .and_then(Value::as_str)
            .ok_or("the release names no revision")?
            .to_owned();
        if !is_revision(&revision) {
            return Err("the release's revision is not a commit".into());
        }
        let ours = match &self.plan.binary {
            Some(binary) => binary.holds(&directory),
            None => release_in(&self.plan.state_dir, &directory),
        };
        if !ours {
            return Err(format!(
                "{} is not a release of this install's updater",
                directory.display()
            ));
        }
        Ok(Release {
            directory,
            revision,
        })
    }

    /// The update the server built or downloaded: the new release runs only once it answers, and is then recorded
    /// (current.json, or an installed binary's link); otherwise the release that ran before starts again, told why. It
    /// stays on trial for TRIAL_WINDOW (roll_back).
    fn activate(&mut self, mut bridge: Bridge, next: Release, record: Value) -> Bridge {
        let replaced = bridge.generation;
        self.stop(&mut bridge);
        // the new release starts without the reason an earlier update failed: it is not the release that failure restored
        self.notice = None;
        // an update replaces another still on trial: what is taken back from now on is the release that runs now, and the
        // earlier trial goes on if this update does not start
        let earlier = self.trial.take();
        let found = self.record_now();
        // what a rollback puts back names the release that runs now: an installer may have pointed the link elsewhere
        // since it started, at the very release this update runs
        let before = match &self.plan.binary {
            Some(binary) => Record::Link(Some(binary.target(&self.active.directory))),
            None => found.clone(),
        };
        // on trial from its first start: every server started meanwhile is told the release a rollback runs
        self.trial = Some(Trial {
            previous: self.active.clone(),
            before,
            since: Instant::now(),
            stops: 0,
        });
        // an update that is not recorded is not taken: the next start would run the previous release, and the new
        // server's updater would remove the one it runs (the supervisor rolled back when its commit failed)
        let outcome =
            self.launch(&next)
                .and_then(|mut started| match self.record(&next, &record, &found) {
                    Ok(()) => Ok(started),
                    Err(error) => {
                        self.stop(&mut started);
                        Err(error)
                    }
                });
        self.collect(None, Duration::ZERO);
        // a runtime switch the replaced server asked for before it stopped, read until now: the new server started on
        // the saved choice, and a rollback puts the runtime from before it back
        let switched = self
            .pending
            .iter()
            .filter(|(from, value)| {
                *from == replaced
                    && value.get("type").and_then(Value::as_str) == Some("runtime-restart")
            })
            .filter_map(|(_, value)| value.get("id").and_then(Value::as_str).map(str::to_owned))
            .next_back();
        self.pending.retain(|(from, _)| *from != replaced);
        match outcome {
            Ok(mut started) => {
                let _ = fs::remove_file(self.plan.state_dir.join("failed.json"));
                accept(&mut started, &next);
                self.active = next;
                // the release before it crashed on its own account: the update's stops alone decide its trial
                self.crashes.clear();
                started
            }
            Err(_) if stopping() => exit(0),
            Err(error) => {
                self.trial = earlier;
                let _ = write_private(
                    &self.plan.state_dir.join("failed.json"),
                    &json!({ "revision": next.revision }).to_string(),
                );
                if let Some(id) = switched {
                    if self.run_plan(&["restore-runtime", &id]).0 == 0 {
                        eprintln!("Going back to the runtime from before the switch made during the update.");
                    }
                }
                let notice = format!("{error} Previous version restored.");
                eprintln!("{notice}");
                self.notice = Some(notice);
                let previous = self.active.clone();
                self.start(&previous).unwrap_or_else(|error| {
                    if stopping() {
                        exit(0)
                    } else {
                        fail(&error)
                    }
                })
            }
        }
    }
}

fn accept(bridge: &mut Bridge, release: &Release) {
    bridge.send(&json!({ "type": "bridge-accepted" }));
    eprintln!(
        "ovis-launcher: the server (pid {}) runs from {}",
        bridge.child.id(),
        release.directory.display()
    );
}

fn backoff(crashes: usize) -> Duration {
    let shift = crashes.saturating_sub(1).min(5) as u32;
    Duration::from_secs(1u64 << shift).min(BACKOFF_MAX)
}

fn run_plan(command: &[String], extra: &[&str]) -> (i32, Vec<u8>) {
    let mut process = Command::new(&command[0]);
    process
        .args(&command[1..])
        .args(extra)
        .env_remove("OVIS_LAUNCHER_CHANNEL")
        .env_remove("OVIS_LAUNCHER_TOKEN")
        .env_remove("NODE_CHANNEL_FD")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    platform::no_window(&mut process);
    let mut child = match process.spawn() {
        Ok(child) => child,
        Err(error) => {
            eprintln!(
                "The launch plan ({}) did not run: {error}",
                command.join(" ")
            );
            return (1, Vec::new());
        }
    };
    let mut stdout = child.stdout.take().expect("piped stdout");
    let (sender, collected) = mpsc::channel();
    thread::spawn(move || {
        let mut output = Vec::new();
        let _ = (&mut stdout).take(LINE_LIMIT).read_to_end(&mut output);
        let _ = sender.send(output);
    });
    let deadline = Instant::now() + PLAN_WITHIN;
    let status = loop {
        if let Ok(Some(status)) = child.try_wait() {
            break Some(status);
        }
        // a stop does not wait for a plan held up (git, a slow disk): the caller sees `stopping()` and ends
        if stopping() {
            let _ = child.kill();
            let _ = child.wait();
            return (1, Vec::new());
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        thread::sleep(Duration::from_millis(20));
    };
    // a helper of the plan that kept its stdout would hold the read open past the plan: it is bounded the same way
    let output = loop {
        match collected.recv_timeout(Duration::from_millis(20)) {
            Ok(output) => break output,
            Err(RecvTimeoutError::Disconnected) => break Vec::new(),
            Err(RecvTimeoutError::Timeout) if stopping() => return (1, Vec::new()),
            Err(RecvTimeoutError::Timeout) if Instant::now() >= deadline => {
                eprintln!(
                    "The launch plan's output did not end within {} s.",
                    PLAN_WITHIN.as_secs()
                );
                return (1, Vec::new());
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
    };
    match status {
        Some(status) => (status.code().unwrap_or(1), output),
        None => {
            eprintln!(
                "The launch plan did not answer within {} s.",
                PLAN_WITHIN.as_secs()
            );
            (1, output)
        }
    }
}

fn fail(message: &str) -> ! {
    eprintln!("{message}");
    exit(1)
}

#[cfg(unix)]
mod platform {
    use super::Bridge;
    use std::fs;
    use std::io::{self, ErrorKind};
    use std::os::unix::net::UnixStream;
    use std::path::Path;
    use std::process::Command;

    extern "C" fn on_signal(_: libc::c_int) {
        super::STOP.store(true, std::sync::atomic::Ordering::SeqCst);
    }

    pub fn install_signals() {
        // SAFETY: the handler only stores to an atomic
        unsafe {
            let handler = on_signal as extern "C" fn(libc::c_int) as libc::sighandler_t;
            for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
                libc::signal(signal, handler);
            }
        }
    }

    pub fn no_window(_: &mut Command) {}

    pub fn ask_to_stop(bridge: &mut Bridge) {
        // SAFETY: a plain kill(2) of our own child, which has not been reaped (try_wait said it runs)
        unsafe { libc::kill(bridge.child.id() as libc::pid_t, libc::SIGTERM) };
    }

    /// Points the installed link at `target` in one rename, as the installers swap it (scripts/server-install.ts swap).
    pub fn point_link(link: &Path, target: &Path) -> io::Result<()> {
        if fs::symlink_metadata(link).is_ok_and(|found| !found.file_type().is_symlink()) {
            return Err(io::Error::other(format!(
                "{} is not the installer's link",
                link.display()
            )));
        }
        let temporary = link.with_file_name(format!(".bin-{}", super::random_hex(4)));
        std::os::unix::fs::symlink(target, &temporary)?;
        fs::rename(&temporary, link).inspect_err(|_| {
            let _ = fs::remove_file(&temporary);
        })
    }

    pub fn connect_refused(address: &str) -> bool {
        match UnixStream::connect(address) {
            Ok(_) => false,
            Err(error) => matches!(
                error.kind(),
                ErrorKind::NotFound | ErrorKind::ConnectionRefused
            ),
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::Bridge;
    use serde_json::json;
    use std::fs::OpenOptions;
    use std::io::{self, ErrorKind};
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    /// Ovis stops a Windows server by ending its process tree (apps/cli/plugin.ts); there is no signal to wait for.
    pub fn install_signals() {}

    pub fn no_window(command: &mut Command) {
        command.creation_flags(CREATE_NO_WINDOW);
    }

    /// Windows has no SIGTERM: the server is asked over its channel and drains as it would on one.
    pub fn ask_to_stop(bridge: &mut Bridge) {
        if !bridge.send(&json!({ "type": "stop" })) {
            let _ = bridge.child.kill();
        }
    }

    /// Windows installs have no link: its installed folder is the release (the launch plan names no binary there).
    pub fn point_link(_: &Path, _: &Path) -> io::Result<()> {
        Err(io::Error::from(io::ErrorKind::Unsupported))
    }

    pub fn connect_refused(address: &str) -> bool {
        match OpenOptions::new().read(true).write(true).open(address) {
            Ok(_) => false,
            Err(error) => error.kind() == ErrorKind::NotFound,
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        None => {
            eprintln!("{USAGE}");
            exit(2);
        }
        Some("-h" | "--help") => {
            println!("{USAGE}");
            exit(0);
        }
        Some("--version") => {
            println!(
                "ovis-launcher {} (protocol {PROTOCOL})",
                env!("CARGO_PKG_VERSION")
            );
            exit(0);
        }
        Some(_) => {}
    }
    platform::install_signals();
    let (code, output) = run_plan(&args, &[]);
    if stopping() {
        exit(0);
    }
    if code != 0 {
        // the plan said why (a machine profile's folder, a state folder it cannot use) on stderr
        exit(code);
    }
    let plan = parse_plan(&output).unwrap_or_else(|error| fail(&error));
    if let Err(error) = fs::create_dir_all(&plan.state_dir) {
        fail(&format!(
            "The update state folder {} cannot be made: {error}",
            plan.state_dir.display()
        ));
    }
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&plan.lock)
        .unwrap_or_else(|error| {
            fail(&format!(
                "The lock {} cannot be opened: {error}",
                plan.lock.display()
            ))
        });
    match lock.try_lock() {
        Ok(()) => {}
        Err(fs::TryLockError::WouldBlock) => {
            fail("A managed server is already running for this checkout and port.")
        }
        Err(fs::TryLockError::Error(error)) => fail(&format!(
            "The lock {} cannot be taken: {error}",
            plan.lock.display()
        )),
    }
    let (sender, events) = mpsc::channel();
    let active = plan.release.clone();
    let launcher = Launcher {
        plan,
        plan_command: args,
        events,
        sender,
        generation: 0,
        pending: VecDeque::new(),
        active,
        notice: None,
        trial: None,
        crashes: Vec::new(),
        unanswered: false,
        kept: None,
    };
    // the lock lives as long as this process: the OS lets go of it when the process ends, however it ends
    let _lock = lock;
    launcher.run()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_channel_read_to_its_end_is_closed() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut server = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (sender, events) = mpsc::channel();
        let closed = Arc::new(AtomicBool::new(false));
        let reading =
            thread::spawn(move || accept_channel(7, listener, "t".into(), closed, sender));
        server
            .write_all(b"{\"type\":\"hello\",\"token\":\"t\"}\n{\"type\":\"start-refused\",\"reason\":\"No.\"}\n")
            .unwrap();
        server.shutdown(Shutdown::Write).unwrap();
        server
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        // the end, and no timeout
        assert_eq!(server.read(&mut [0; 1]).unwrap(), 0);
        reading.join().unwrap();
        // the launcher still holds the connection it writes to
        let Ok(Event::Connected(7, _writing)) = events.recv() else {
            panic!("not connected");
        };
        let Ok(Event::Message(7, told)) = events.recv() else {
            panic!("no message");
        };
        assert_eq!(start_refusal(&told).as_deref(), Some("No."));
    }

    #[test]
    fn plan_is_the_last_line() {
        let output = br#"a log line
{"lock":"/s/launcher.lock","state_dir":"/s","probe":"127.0.0.1:7317","herdr":"/h.sock","argv":["bun","apps/host/index.ts"],"env":{"A":"1","N":2},"release":{"directory":"/s/release-x","revision":"r"},"source":{"directory":"/root","revision":""}}
"#;
        let plan = parse_plan(output).unwrap();
        assert_eq!(plan.argv, ["bun", "apps/host/index.ts"]);
        assert_eq!(plan.env, [("A".to_owned(), "1".to_owned())]);
        assert_eq!(plan.release.directory, PathBuf::from("/s/release-x"));
        assert_eq!(plan.source.revision, "");
        assert!(parse_plan(b"{\"argv\":[]}").is_err());
        assert!(parse_plan(b"").is_err());
        assert!(plan.binary.is_none());
    }

    #[test]
    fn an_installed_binary_in_the_plan() {
        let plan = |name: &str| {
            parse_plan(format!(r#"{{"lock":"/s/l","state_dir":"/s","probe":"127.0.0.1:1","herdr":"/h","argv":["/h/ovis/releases/a/ovis-server","serve"],"release":{{"directory":"/h/ovis/bin","revision":""}},"source":{{"directory":"/h/ovis/bin","revision":""}},"binary":{{"link":"/h/ovis/bin","releases":"/h/ovis/releases","name":"{name}"}}}}"#).as_bytes())
        };
        let binary = plan("ovis-server").unwrap().binary.unwrap();
        assert_eq!(binary.link, PathBuf::from("/h/ovis/bin"));
        assert_eq!(
            binary.target(Path::new("/h/ovis/releases/0.5.15-ab")),
            PathBuf::from("releases/0.5.15-ab")
        );
        assert!(plan("../ovis-server").is_err());
    }

    #[test]
    fn only_a_release_folder_of_the_install() {
        let home = std::env::temp_dir().join(format!("ovis-launcher-binary-{}", random_hex(6)));
        let releases = home.join("releases");
        for name in ["0.5.15-ab", ".stage-x", "empty"] {
            fs::create_dir_all(releases.join(name)).unwrap();
        }
        fs::write(releases.join("0.5.15-ab").join("ovis-server"), "").unwrap();
        fs::write(releases.join(".stage-x").join("ovis-server"), "").unwrap();
        let binary = Binary {
            link: home.join("bin"),
            releases: releases.clone(),
            name: "ovis-server".into(),
        };
        assert!(binary.holds(&releases.join("0.5.15-ab")));
        assert!(!binary.holds(&releases.join(".stage-x")));
        assert!(!binary.holds(&releases.join("empty")));
        assert!(!binary.holds(&releases.join("empty").join("..").join("0.5.15-ab")));
        assert!(!binary.holds(&home));
        fs::remove_dir_all(&home).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn the_link_moves_in_one_rename_and_never_over_a_folder() {
        let home = std::env::temp_dir().join(format!("ovis-launcher-link-{}", random_hex(6)));
        fs::create_dir_all(&home).unwrap();
        let link = home.join("bin");
        std::os::unix::fs::symlink("releases/a", &link).unwrap();
        platform::point_link(&link, Path::new("releases/b")).unwrap();
        assert_eq!(fs::read_link(&link).unwrap(), PathBuf::from("releases/b"));
        let folder = home.join("folder");
        fs::create_dir_all(&folder).unwrap();
        assert!(platform::point_link(&folder, Path::new("releases/b")).is_err());
        assert_eq!(fs::read_dir(&home).unwrap().count(), 2);
        fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn backoff_doubles_up_to_its_cap() {
        let seconds: Vec<u64> = (1..=8).map(|n| backoff(n).as_secs()).collect();
        assert_eq!(seconds, [1, 2, 4, 8, 16, 30, 30, 30]);
    }

    #[test]
    fn revisions_and_secrets() {
        assert!(is_revision(&"a".repeat(40)));
        assert!(!is_revision(&"A".repeat(40)));
        assert!(!is_revision("abc"));
        assert!(same_secret("abc", "abc"));
        assert!(!same_secret("abc", "abd"));
        assert!(!same_secret("abc", "abcd"));
    }

    #[test]
    fn only_a_release_of_the_state_dir() {
        let state = std::env::temp_dir().join(format!("ovis-launcher-test-{}", random_hex(6)));
        let release = state.join("release-abc");
        fs::create_dir_all(&release).unwrap();
        fs::create_dir_all(state.join("other")).unwrap();
        assert!(release_in(&state, &release));
        assert!(!release_in(&state, &state.join("other")));
        assert!(!release_in(&state, &state.join("release-missing")));
        assert!(!release_in(
            &state,
            &state.join("other").join("..").join("release-abc")
        ));
        assert!(!release_in(&state, Path::new("release-abc")));
        fs::remove_dir_all(&state).unwrap();
    }
}
