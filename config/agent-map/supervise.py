"""Contain one local provider tree, including double-forked services, on Linux."""
import ctypes
import os
import select
import signal
import sys
import time
from pathlib import Path

stopping = False


def request_stop(*_):
    global stopping
    stopping = True


def children(pid):
    result = set()
    for entry in Path(f"/proc/{pid}/task").glob("*/children"):
        try:
            result.update(map(int, entry.read_text().split()))
        except ProcessLookupError:
            pass
        except FileNotFoundError:
            pass
    return result


def descendants(parent):
    for pid in children(parent):
        try:
            fd = os.pidfd_open(pid)
        except ProcessLookupError:
            continue
        try:
            if pid in children(parent):
                yield from descendants(pid)
                yield pid, fd
        finally:
            os.close(fd)


def reap():
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return False
        if not pid:
            return True


me = os.getpid()
parent = os.getppid()
signal.signal(signal.SIGTERM, request_stop)
signal.signal(signal.SIGINT, request_stop)
lib = ctypes.CDLL(None)
if lib.prctl(36, 1, 0, 0, 0) or lib.prctl(1, signal.SIGTERM, 0, 0, 0):
    sys.exit(1)
if parent == 1 or os.getppid() != parent or not hasattr(signal, "pidfd_send_signal"):
    sys.exit(1)
os.close(os.pidfd_open(me))
os.set_inheritable(3, False)
provider = os.fork()
if not provider:
    os.execv(sys.argv[1], sys.argv[1:])
last = 0
while not stopping:
    if not reap():
        sys.exit(0)
    roots = children(me)
    if provider not in roots:
        break
    count = len(roots) - 1 + len(children(provider))
    if count != last:
        try:
            os.write(3, f"{count}\n".encode())
        except OSError:
            break
        last = count
    time.sleep(0.4)

# Keep the provider alive until its own background tasks have stopped.
for include_provider in (False, True):
    started = time.monotonic()
    while reap():
        remaining = False
        for pid, fd in descendants(me):
            if select.select([fd], [], [], 0)[0]:
                continue
            if pid == provider and not include_provider:
                continue
            remaining = True
            try:
                signal.pidfd_send_signal(fd, signal.SIGKILL if time.monotonic()-started > 1 else signal.SIGTERM)
            except ProcessLookupError:
                pass
        if not remaining:
            break
        time.sleep(0.05)
