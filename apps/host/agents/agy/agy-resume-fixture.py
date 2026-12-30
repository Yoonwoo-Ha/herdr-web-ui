"""Two jobs in a fresh Linux PTY, without running AGY or touching a live pane."""
import ctypes
import fcntl
import json
import os
import pty
import select
import signal
import sys
import termios

lock_path, initial_database, other_database = sys.argv[1:4]
master, slave = pty.openpty()
controller = os.fork()
if controller:
    os.close(master)
    os.close(slave)
    _, status = os.waitpid(controller, 0)
    sys.exit(os.waitstatus_to_exitcode(status))

os.setsid()
fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
signal.signal(signal.SIGTTOU, signal.SIG_IGN)
ready_read, ready_write = os.pipe()
control_read, control_write = os.pipe()


def name_our_job():
    os.setpgid(0, 0)
    ctypes.CDLL(None).prctl(15, b"agy", 0, 0, 0)


old = os.fork()
if not old:
    for fd in (ready_read, ready_write, control_read, control_write):
        os.close(fd)
    name_our_job()
    with open(lock_path, 'rb') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        os.kill(os.getpid(), signal.SIGSTOP)
        while True:
            signal.pause()

os.waitpid(old, os.WUNTRACED)
active = os.fork()
if not active:
    os.close(ready_read)
    os.close(control_write)
    name_our_job()
    session = os.path.basename(lock_path).split('.')[0]
    log = None
    if len(sys.argv) > 4:
        folder = os.path.join(os.path.dirname(os.path.dirname(lock_path)), "log")
        os.makedirs(folder, exist_ok=True)
        log = open(os.path.join(folder, "cli-20261228_100000.log"), "w")

    def event(source, detail):
        print(f"I1228 10:00:00.000001      1 {source}.go:10] {detail}", file=log, flush=True)

    with os.fdopen(control_read, 'r') as commands:
        database = open(initial_database, 'rb')
        os.write(ready_write, b'1')
        for line in commands:
            if database:
                database.close()
            choice = line.strip()
            if choice == "stream":
                event("common", "Resuming conversation " + session)
                event("conversation_manager", "Streaming conversation " + session)
                event("server", "Starting conversation update stream for " + session)
                event("manager", "Full redraw completed (RerenderAll) for conversation " + session + " (epoch 0, items 2) in 1ms")
            if choice == "switch":
                event("conversation_manager", "Stopping conversation stream")
            database = None if choice == 'close' else open(other_database if choice == 'other' else initial_database, 'rb')
            os.write(ready_write, b'1')
        if database:
            database.close()
    os._exit(0)


def acknowledged():
    if not select.select([ready_read], [], [], 5)[0]:
        raise TimeoutError("AGY fixture did not acknowledge in time")
    if os.read(ready_read, 1) != b'1':
        raise RuntimeError("AGY fixture exited before acknowledgement")


try:
    os.close(ready_write)
    os.close(control_read)
    acknowledged()
    os.tcsetpgrp(slave, active)
    print(json.dumps({'active': active, 'old': old}), flush=True)
    for instruction in sys.stdin:
        command = instruction.strip()
        if command == 'quit':
            break
        if command == 'resume':
            os.kill(old, signal.SIGCONT)
        else:
            os.write(control_write, (command + '\n').encode())
            acknowledged()
        print('ok', flush=True)
finally:
    for pid in [active, old]:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        os.waitpid(pid, 0)
