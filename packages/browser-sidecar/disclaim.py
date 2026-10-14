"""Turns this process into the program named in argv[1:], keeping its pid, and makes that program
answer for itself in macOS's privacy checks rather than the app that started PostingWatch. The sidecar
starts the browser through it on macOS."""

import ctypes
import os
import sys

# posix_spawn replaces the calling process, as exec does, so the pid the sidecar holds stays the browser's.
POSIX_SPAWN_SETEXEC = 0x0040


def _get_disclaiming_attrs(libc: ctypes.CDLL) -> ctypes.c_void_p | None:
    attr = ctypes.c_void_p()
    # Private, as the apps that start programs for a user use it (Terminal among them): no public call does it.
    disclaim = getattr(libc, "responsibility_spawnattrs_setdisclaim", None)
    ready = (
        disclaim is not None
        and libc.posix_spawnattr_init(ctypes.byref(attr)) == 0
        and libc.posix_spawnattr_setflags(ctypes.byref(attr), ctypes.c_short(POSIX_SPAWN_SETEXEC)) == 0
        and disclaim(ctypes.byref(attr), 1) == 0
    )
    return attr if ready else None


def exec_disclaimed(argv: list[str]) -> None:
    try:
        libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
        attr = _get_disclaiming_attrs(libc)
    except OSError:
        attr = None
    if attr is not None:
        args = [a.encode() for a in argv]
        env = [f"{k}={v}".encode() for k, v in os.environ.items()]
        libc.posix_spawn(
            None,
            args[0],
            None,
            ctypes.byref(attr),
            (ctypes.c_char_p * (len(args) + 1))(*args, None),
            (ctypes.c_char_p * (len(env) + 1))(*env, None),
        )
    # Reached only when that failed: the program still starts, answered for as before.
    os.execv(argv[0], argv)


if __name__ == "__main__":
    exec_disclaimed(sys.argv[1:])
