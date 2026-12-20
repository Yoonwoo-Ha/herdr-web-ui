use rustix::fs::{fcntl_getfl, fcntl_setfl, OFlags};
use rustix::io::{fcntl_getfd, fcntl_setfd, retry_on_intr, Errno, FdFlags};
#[cfg(target_os = "linux")]
use rustix::process::{getpid, getppid, set_parent_process_death_signal};
use rustix::process::{
    ioctl_tiocsctty, kill_process, kill_process_group, setsid, waitid, waitpid, Pid, Signal,
    WaitId, WaitIdOptions, WaitOptions, WaitStatus,
};
use rustix::termios::{tcsetwinsize, Winsize};
use std::ffi::{OsStr, OsString};
use std::io;
use std::os::fd::{AsFd, AsRawFd, BorrowedFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicI32, Ordering};
use std::time::Duration;

fn check(rc: libc::c_int) -> io::Result<libc::c_int> {
    if rc == -1 {
        Err(io::Error::last_os_error())
    } else {
        Ok(rc)
    }
}

/// node-pty 1.1.0's termios (src/unix/pty.cc), so a program sees the same line discipline under either host.
fn termios() -> libc::termios {
    // SAFETY: termios is plain C data, for which all zero bytes is a valid value
    let mut term: libc::termios = unsafe { std::mem::zeroed() };
    term.c_iflag =
        libc::ICRNL | libc::IXON | libc::IXANY | libc::IMAXBEL | libc::BRKINT | libc::IUTF8;
    term.c_oflag = libc::OPOST | libc::ONLCR;
    term.c_cflag = libc::CREAD | libc::CS8 | libc::HUPCL;
    term.c_lflag = libc::ICANON
        | libc::ISIG
        | libc::IEXTEN
        | libc::ECHO
        | libc::ECHOE
        | libc::ECHOK
        | libc::ECHOKE
        | libc::ECHOCTL;
    let cc = &mut term.c_cc;
    cc[libc::VEOF] = 4;
    // node-pty assigns -1 to an unsigned cc_t
    cc[libc::VEOL] = 0xff;
    cc[libc::VEOL2] = 0xff;
    cc[libc::VERASE] = 0x7f;
    cc[libc::VWERASE] = 23;
    cc[libc::VKILL] = 21;
    cc[libc::VREPRINT] = 18;
    cc[libc::VINTR] = 3;
    cc[libc::VQUIT] = 0x1c;
    cc[libc::VSUSP] = 26;
    cc[libc::VSTART] = 17;
    cc[libc::VSTOP] = 19;
    cc[libc::VLNEXT] = 22;
    cc[libc::VDISCARD] = 15;
    cc[libc::VMIN] = 1;
    cc[libc::VTIME] = 0;
    #[cfg(target_os = "macos")]
    {
        cc[libc::VDSUSP] = 25;
        cc[libc::VSTATUS] = 20;
    }
    // SAFETY: `term` is a valid termios this function owns; the calls only set its speed fields
    unsafe {
        libc::cfsetispeed(&mut term, libc::B38400);
        libc::cfsetospeed(&mut term, libc::B38400);
    }
    term
}

fn set_flags(fd: impl AsFd, nonblocking: bool) -> io::Result<()> {
    let fd = fd.as_fd();
    let flags = fcntl_getfd(fd)?;
    fcntl_setfd(fd, flags | FdFlags::CLOEXEC)?;
    if nonblocking {
        let status = fcntl_getfl(fd)?;
        fcntl_setfl(fd, status | OFlags::NONBLOCK)?;
    }
    Ok(())
}

/// pty-host.mjs runs the command in `HOME`, or `/` without one; node-pty takes an empty one as its own cwd.
fn working_directory() -> io::Result<PathBuf> {
    match std::env::var_os("HOME") {
        None => Ok(PathBuf::from("/")),
        Some(home) if home.is_empty() => std::env::current_dir(),
        Some(home) => Ok(PathBuf::from(home)),
    }
}

/// This process's environment as pty-host.mjs and node-pty hand it on: no bridge token under either name,
/// `TERM=xterm-256color`, `PWD` the working directory.
fn environment(cwd: &OsStr) -> Vec<(OsString, OsString)> {
    let mut env: Vec<(OsString, OsString)> = std::env::vars_os()
        .filter(|(key, _)| {
            key != "OVIS_TOKEN"
                && key != "HERDR_WEB_TOKEN"
                && key != "OVIS_TEST_PTY_NO_CLOSE_DEADLINE"
                && key != "TERM"
                && key != "PWD"
        })
        .collect();
    env.push(("PWD".into(), cwd.to_owned()));
    env.push(("TERM".into(), "xterm-256color".into()));
    env
}

pub fn spawn(
    command: &OsStr,
    args: &[OsString],
    cols: u16,
    rows: u16,
) -> io::Result<(OwnedFd, Pid)> {
    let (mut master, mut slave): (RawFd, RawFd) = (-1, -1);
    let mut term = termios();
    let mut size = libc::winsize {
        ws_row: rows,
        ws_col: cols,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    // *mut: macOS declares both mutable, Linux const
    // SAFETY: every pointer is to a live local or null (no name); openpty writes only the descriptors
    check(unsafe {
        libc::openpty(
            &mut master,
            &mut slave,
            std::ptr::null_mut(),
            &raw mut term,
            &raw mut size,
        )
    })?;
    // SAFETY: openpty succeeded, so `master` is an open descriptor nothing else owns
    let master = unsafe { OwnedFd::from_raw_fd(master) };
    // SAFETY: the same holds for `slave`
    let slave = unsafe { OwnedFd::from_raw_fd(slave) };
    set_flags(&master, false)?;
    set_flags(&slave, false)?;

    let cwd = working_directory()?;
    #[cfg(target_os = "linux")]
    let host = getpid();
    let mut cmd = Command::new(command);
    cmd.args(args)
        .env_clear()
        .envs(environment(cwd.as_os_str()))
        .current_dir(&cwd)
        .stdin(Stdio::from(slave.try_clone()?))
        .stdout(Stdio::from(slave.try_clone()?))
        .stderr(Stdio::from(slave.try_clone()?));
    // SAFETY: main.rs spawns before it starts any thread, so the forked child is single-threaded and
    // may allocate (io::Error::other); the closure touches only its own memory (a zeroed local sigset_t)
    // and the child's process state
    unsafe {
        // runs in the child after std has put the slave on 0, 1 and 2, and before exec
        cmd.pre_exec(move || {
            setsid()?;
            ioctl_tiocsctty(rustix::stdio::stdin())?;
            let mut none: libc::sigset_t = std::mem::zeroed();
            libc::sigemptyset(&mut none);
            libc::pthread_sigmask(libc::SIG_SETMASK, &none, std::ptr::null_mut());
            // a host killed outright (SIGKILL, the OOM killer) takes the command with it
            #[cfg(target_os = "linux")]
            {
                set_parent_process_death_signal(Some(Signal::KILL))?;
                if getppid() != Some(host) {
                    return Err(io::Error::other("the PTY host exited"));
                }
            }
            Ok(())
        });
    }
    let child = cmd.spawn()?;
    drop(cmd);
    drop(slave);
    Ok((master, Pid::from_child(&child)))
}

pub fn resize(master: BorrowedFd<'_>, cols: u16, rows: u16) -> io::Result<()> {
    let size = Winsize {
        ws_row: rows,
        ws_col: cols,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    tcsetwinsize(master, size).map_err(io::Error::from)
}

pub fn wake_pipe() -> io::Result<(OwnedFd, OwnedFd)> {
    let (read, write) = rustix::pipe::pipe()?;
    set_flags(&read, true)?;
    set_flags(&write, true)?;
    Ok((read, write))
}

pub struct Ready {
    pub master: bool,
    pub wake: bool,
}

/// select, not poll: macOS's poll does not support terminal devices.
pub fn wait_readable(
    master: BorrowedFd<'_>,
    wake: BorrowedFd<'_>,
    timeout: Option<Duration>,
) -> io::Result<Option<Ready>> {
    let master = master.as_raw_fd();
    let wake = wake.as_raw_fd();
    if master.max(wake) >= libc::FD_SETSIZE as RawFd {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "descriptor above FD_SETSIZE",
        ));
    }
    // SAFETY: both descriptors are open (borrowed via BorrowedFd) and below FD_SETSIZE (checked above),
    // an all-zero fd_set is valid, and every pointer select gets is to a live local or null
    unsafe {
        let mut set: libc::fd_set = std::mem::zeroed();
        libc::FD_ZERO(&mut set);
        libc::FD_SET(master, &mut set);
        libc::FD_SET(wake, &mut set);
        let mut limit = timeout.map(|left| libc::timeval {
            tv_sec: left.as_secs() as _,
            tv_usec: left.subsec_micros() as _,
        });
        let limit = limit
            .as_mut()
            .map_or(std::ptr::null_mut(), |limit| limit as *mut libc::timeval);
        let ready = check(libc::select(
            master.max(wake) + 1,
            &mut set,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            limit,
        ))?;
        if ready == 0 {
            return Ok(None);
        }
        Ok(Some(Ready {
            master: libc::FD_ISSET(master, &set),
            wake: libc::FD_ISSET(wake, &set),
        }))
    }
}

pub fn read(fd: BorrowedFd<'_>, buf: &mut [u8]) -> io::Result<usize> {
    rustix::io::read(fd, buf).map_err(io::Error::from)
}

pub fn write_all(fd: BorrowedFd<'_>, mut data: &[u8]) -> io::Result<()> {
    while !data.is_empty() {
        match rustix::io::write(fd, data) {
            Ok(0) => {
                return Err(io::Error::new(
                    io::ErrorKind::WriteZero,
                    "failed to write whole buffer",
                ));
            }
            Ok(written) => data = &data[written..],
            Err(Errno::INTR) => continue,
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

pub fn drain(fd: BorrowedFd<'_>) {
    let mut buf = [0u8; 64];
    while matches!(rustix::io::read(fd, &mut buf), Ok(read) if read > 0) {}
}

pub fn wake(fd: BorrowedFd<'_>) {
    let _ = rustix::io::write(fd, &[1u8]);
}

/// Blocks until the child has exited, without reaping it, so that its pid (also its process group's id)
/// cannot be reused before `reap`. SIGCHLD must not be ignored (`default_sigchld`), or the kernel reaps it.
pub fn wait_exited(pid: Pid) -> io::Result<()> {
    retry_on_intr(|| {
        waitid(
            WaitId::Pid(pid),
            WaitIdOptions::EXITED | WaitIdOptions::NOWAIT,
        )
    })?;
    Ok(())
}

pub fn has_exited(pid: Pid) -> bool {
    matches!(
        waitid(
            WaitId::Pid(pid),
            WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT,
        ),
        Ok(Some(_))
    )
}

/// SIGCHLD back to its default: an ignored one, which survives exec, would have the kernel reap the child.
pub fn default_sigchld() -> io::Result<()> {
    // SAFETY: an all-zero sigaction with SIG_DFL is valid
    unsafe {
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = libc::SIG_DFL;
        libc::sigemptyset(&mut action.sa_mask);
        check(libc::sigaction(
            libc::SIGCHLD,
            &action,
            std::ptr::null_mut(),
        ))
        .map(drop)
    }
}

pub enum Reap {
    Status(WaitStatus),
    Running,
    Gone,
}

pub fn reap(pid: Pid, nohang: bool) -> Reap {
    let options = if nohang {
        WaitOptions::NOHANG
    } else {
        WaitOptions::empty()
    };
    match retry_on_intr(|| waitpid(Some(pid), options)) {
        Ok(Some((waited, status))) if waited == pid => Reap::Status(status),
        Ok(None) => Reap::Running,
        Ok(Some(_)) | Err(_) => Reap::Gone,
    }
}

/// A wait status as the host's exit code: the child's own code, or 128 + the signal's number when a
/// signal ended it (as a shell reports it, and pty-host.mjs); 0 when that signal is in `sent`, one the
/// host itself sent to stop it.
pub fn exit_code(status: WaitStatus, sent: &[Signal]) -> i32 {
    if let Some(code) = status.exit_status() {
        code
    } else if let Some(sig) = status.terminating_signal() {
        if sent.iter().any(|sent| sent.as_raw() == sig) {
            0
        } else {
            128 + sig
        }
    } else {
        0
    }
}

pub fn signal(pid: Pid, signal: Signal) {
    let _ = kill_process(pid, signal);
}

/// Signals every process in the group `group`, the child's: it is a session leader, so its pid is the group's id.
/// Never 0 or 1: kill(0) and kill(-1) would reach this host's own group (the server's) or every process.
pub fn signal_group(group: Pid, signal: Signal) {
    if group.as_raw_pid() > 1 {
        let _ = kill_process_group(group, signal);
    }
}

static GROUP: AtomicI32 = AtomicI32::new(0);

extern "C" fn kill_group(signal: libc::c_int) {
    let group = GROUP.load(Ordering::Relaxed);
    // SAFETY: kill and raise are async-signal-safe
    unsafe {
        if group > 1 {
            libc::kill(-group, libc::SIGKILL);
        }
        // SA_RESETHAND restored the default action: once this returns, it ends the host
        libc::raise(signal);
    }
}

/// SA_ONSTACK: a stack overflow runs it on std's own stack.
pub fn kill_group_on_crash(group: Pid) -> io::Result<()> {
    GROUP.store(group.as_raw_pid(), Ordering::Relaxed);
    for signal in [
        libc::SIGABRT,
        libc::SIGSEGV,
        libc::SIGBUS,
        libc::SIGILL,
        libc::SIGFPE,
    ] {
        // SAFETY: an all-zero sigaction is valid; the handler only reads an atomic and calls kill and raise
        unsafe {
            let mut action: libc::sigaction = std::mem::zeroed();
            action.sa_sigaction = kill_group as extern "C" fn(libc::c_int) as libc::sighandler_t;
            action.sa_flags = libc::SA_RESETHAND | libc::SA_ONSTACK;
            libc::sigemptyset(&mut action.sa_mask);
            check(libc::sigaction(signal, &action, std::ptr::null_mut()))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[expect(clippy::zombie_processes, reason = "reap() waits for it")]
    fn status_of(script: &str) -> WaitStatus {
        let child = Command::new("sh").args(["-c", script]).spawn().unwrap();
        match reap(Pid::from_child(&child), false) {
            Reap::Status(status) => status,
            Reap::Running | Reap::Gone => panic!("expected child wait status"),
        }
    }

    #[test]
    fn tells_a_signal_end_as_128_plus_its_number() {
        assert_eq!(
            exit_code(status_of("kill -TERM $$"), &[]),
            128 + Signal::TERM.as_raw()
        );
    }

    #[test]
    fn tells_an_exit_as_its_own_code() {
        assert_eq!(exit_code(status_of("exit 3"), &[]), 3);
        assert_eq!(
            exit_code(status_of("exit 3"), &[Signal::HUP, Signal::KILL]),
            3
        );
    }

    #[test]
    #[expect(clippy::zombie_processes, reason = "reap() waits for it")]
    fn tells_a_running_child_from_an_exited_one_without_reaping_it() {
        let mut child = Command::new("sh")
            .args(["-c", "read -r _; exit 0"])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        let pid = Pid::from_child(&child);
        assert!(!has_exited(pid));
        drop(child.stdin.take());
        wait_exited(pid).unwrap();
        assert!(has_exited(pid));
        let code = match reap(pid, false) {
            Reap::Status(status) => Some(exit_code(status, &[])),
            Reap::Running | Reap::Gone => None,
        };
        assert_eq!(code, Some(0));
    }

    #[test]
    fn tells_a_signal_the_host_did_not_send_as_its_own() {
        assert_eq!(
            exit_code(status_of("kill -TERM $$"), &[Signal::HUP, Signal::KILL]),
            128 + Signal::TERM.as_raw()
        );
    }

    #[test]
    fn tells_an_end_the_host_asked_for_as_before() {
        assert_eq!(exit_code(status_of("kill -HUP $$"), &[Signal::HUP]), 0);
    }
}
