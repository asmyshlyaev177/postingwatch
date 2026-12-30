# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["seleniumbase>=4.60.5", "psutil>=7"]
# ///
# Capped because uv downloads the newest Python when the machine has none, and the first weeks of a
# release have no Windows wheels to install: PyYAML needed a C compiler on 3.15.0 (2026-10-11).
"""Launches PostingWatch's browsers through SeleniumBase CDP Mode and reports each
remote-debugging endpoint. One JSON command per stdin line, one reply per line."""

import asyncio
import contextlib
import json
import os
import pathlib
import shutil
import sys
import threading
import time
from typing import Any, NamedTuple

import mycdp as cdp
import psutil
from seleniumbase.undetected.cdp_driver import cdp_util


class Live(NamedTuple):
    browser: Any
    """An attached browser has no child process, so is_running() reads False for
    it; the flag is what tells the two apart when deciding to reuse."""
    attached: bool
    """Held here because asyncio keeps only a weak reference to a running task."""
    recorder: asyncio.Task | None = None
    relay: asyncio.Server | None = None


_browsers: dict[str, Live] = {}

# Commands run one at a time, so a solve on a tab closed under it held up the
# search browser's relaunch until that run gave up. Under the Node side's 60 s.
SOLVE_TIMEOUT_SECONDS = 45

# Never run: an attach starts no browser. Given no path at all, SeleniumBase looks for Chrome
# and fails where none is installed, and CHROME_CDP_URL is the way out on such a machine.
_ATTACH_WITHOUT_BINARY = "attached-browser"

DISCLAIM = pathlib.Path(__file__).with_name("disclaim.py")

# A move raises no CDP event, and a signal stops the browser together with this process, so the
# bounds are read while it runs, for the next launch to open the window where the user left it.
WINDOW_POLL_SECONDS = 2.0

# "first-last": the ports Podman publishes on macOS and Windows, where the container runs in a virtual
# machine. A browser listens on loopback only, on a port of its own choice, so each gets one relayed.
RELAY_PORTS = os.environ.get("POSTINGWATCH_RELAY_PORTS")

IS_WINDOWS = sys.platform == "win32"
# Chromium's clock: microseconds since 1601, where Unix time starts this many seconds in.
_WINDOWS_EPOCH_OFFSET_SECONDS = 11_644_473_600

_start_browser = cdp_util.Browser.start


async def _start_with_a_window(browser) -> None:
    """cdp_util.start fails on a browser with no tab, as one started with --no-startup-window is.
    Its first window opens here, in the background: on macOS a window Chromium opens itself comes
    up active and takes the focus from the app in use."""
    await _start_browser(browser)
    if not browser.tabs:
        await browser.connection.send(
            cdp.target.create_target("about:blank", new_window=True, background=True)
        )
        await browser.update_targets()


cdp_util.Browser.start = _start_with_a_window


# SeleniumBase passes both on every Linux. Without its sandbox one bug in Brave gives a page the user's
# files and logins. Without the setuid half Ubuntu 23.10+ leaves none: "No usable sandbox!" on 26.04.
_SANDBOX_OFF_FLAGS = {"--no-sandbox", "--disable-setuid-sandbox"}


class _SandboxedConfig(cdp_util.Config):
    def __call__(self):
        return [arg for arg in super().__call__() if arg not in _SANDBOX_OFF_FLAGS]


cdp_util.Config = _SandboxedConfig


def _answer_blank_password_check(user_data_dir: pathlib.Path) -> None:
    """Brave on Windows asks whether the account's password is blank by signing in with an empty one,
    once per user-data dir, and Windows counts that as a failed sign-in. The e2e suite's fresh profiles
    locked the account out (ten in ten minutes, Windows 11 VM, 2026-10-11). An answer in Local State
    skips the sign-in; a password changed after it gets checked again."""
    local_state = user_data_dir / "Local State"
    try:
        state = json.loads(local_state.read_text(encoding="utf-8")) if local_state.exists() else {}
        manager = state.setdefault("password_manager", {})
        if int(manager.get("os_password_last_changed", "0")) > 0:
            return
    except (OSError, ValueError, AttributeError):
        # Brave's own file, unreadable or unexpected: left alone, Brave just asks.
        return
    now = int((time.time() + _WINDOWS_EPOCH_OFFSET_SECONDS) * 1_000_000)
    # Chromium keeps int64 prefs as strings, and reads a number as 0, which asks again.
    manager.update(os_password_blank=False, os_password_last_changed=str(now))
    with contextlib.suppress(OSError):
        user_data_dir.mkdir(parents=True, exist_ok=True)
        local_state.write_text(json.dumps(state), encoding="utf-8")


def _clear_saved_session(user_data_dir: pathlib.Path) -> str | None:
    """Brave reopens the last session's tabs at launch, and SeleniumBase replaces Default/Preferences
    before every launch, so no pref can stop it. Cleared here, as only this process always sees the
    profile. Returns what went wrong: the tabs then come back and pile up."""
    try:
        shutil.rmtree(user_data_dir / "Default" / "Sessions")
    except FileNotFoundError:
        return None
    except OSError as err:
        return f"could not clear the saved session of {user_data_dir}: {err}"
    return None


@contextlib.contextmanager
def _answering_for_itself():
    """macOS charges a browser started under Terminal to Terminal. Brave changes its own app at
    launch, which macOS then refuses with a "Terminal was prevented from modifying apps" banner
    and a denial it keeps for Terminal. Started through disclaim.py, Brave answers for itself."""
    spawn = asyncio.create_subprocess_exec

    async def spawn_disclaimed(program, *args, **kwargs):
        return await spawn(sys.executable, str(DISCLAIM), program, *args, **kwargs)

    asyncio.create_subprocess_exec = spawn_disclaimed
    try:
        yield
    finally:
        asyncio.create_subprocess_exec = spawn


def _reusable(live: Live) -> bool:
    return live.attached or live.browser.is_running()


async def _get_window_bounds(browser) -> dict | None:
    """None for a full-screen window, so the bounds it had before going full screen stay recorded."""
    for tab in browser.tabs:
        with contextlib.suppress(Exception):
            command = cdp.browser.get_window_for_target(tab.target.target_id)
            _, bounds = await browser.connection.send(command)
            if bounds.window_state == cdp.browser.WindowState.FULLSCREEN:
                return None
            return {"x": bounds.left, "y": bounds.top, "width": bounds.width, "height": bounds.height}
    return None


async def _record_window(browser, path: pathlib.Path) -> None:
    recorded = None
    while browser.is_running():
        await asyncio.sleep(WINDOW_POLL_SECONDS)
        bounds = await _get_window_bounds(browser)
        if bounds is None or bounds == recorded:
            continue
        partial = path.with_name(f"{path.name}.partial")
        with contextlib.suppress(OSError):
            partial.write_text(json.dumps(bounds), encoding="utf-8")
            # A rename replaces the file in one step, so a launch never reads half of one.
            partial.replace(path)
            recorded = bounds


async def _pump(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    with contextlib.suppress(ConnectionError):
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()
    # The end of one direction only: the other may still have an answer on its way.
    with contextlib.suppress(OSError, RuntimeError):
        writer.write_eof()


async def _start_relay(port: int, published: str) -> asyncio.Server:
    async def forward(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        with contextlib.suppress(OSError):
            browser_reader, browser_writer = await asyncio.open_connection("127.0.0.1", port)
            await asyncio.gather(_pump(reader, browser_writer), _pump(browser_reader, writer))
            browser_writer.close()
        writer.close()

    first, last = map(int, published.split("-"))
    for candidate in range(first, last + 1):
        # Another sidecar in this container may hold it: a login browser stays open through a fetch.
        with contextlib.suppress(OSError):
            return await asyncio.start_server(forward, "0.0.0.0", candidate)
    raise RuntimeError(f"every published port ({published}) already serves a browser")


def _get_endpoint(live: Live) -> dict:
    if live.relay is not None:
        return {"host": "127.0.0.1", "port": live.relay.sockets[0].getsockname()[1]}
    return {"host": live.browser.get_rd_host(), "port": live.browser.get_rd_port()}


async def _launch(req: dict) -> dict:
    """Starts a browser for the profile, or attaches when host+port are given."""
    name = req["profile"]
    live = _browsers.get(name)
    # Chrome refuses a second instance on one user-data-dir, so a relaunch over
    # a live profile would hang rather than fail.
    if live is not None and _reusable(live):
        return _get_endpoint(live)

    # Without one SeleniumBase picks its own default, which is Chrome — and the
    # stealth here rests on Brave's fingerprinting defences, so it must not guess.
    host, port = req.get("host"), req.get("port")
    binary = req.get("binary")
    if not binary and not (host and port):
        raise ValueError("launch needs an explicit browser binary")

    warning = None if host and port else _clear_saved_session(pathlib.Path(req["userDataDir"]))
    if IS_WINDOWS and not (host and port):
        _answer_blank_password_check(pathlib.Path(req["userDataDir"]))
    disclaimed = _answering_for_itself() if sys.platform == "darwin" else contextlib.nullcontext()
    try:
        with disclaimed:
            browser = await cdp_util.start(
                user_data_dir=req["userDataDir"],
                browser_executable_path=binary or _ATTACH_WITHOUT_BINARY,
                browser_args=list(req.get("args") or []),
                host=host,
                port=port,
                # Linux defaults to an Xvfb virtual display, which would hide the window
                # a challenge has to be solved in. Both PostingWatch browsers are visible.
                headed=True,
            )
    except Exception:
        # Left running, it holds the profile and every retry is refused.
        _end_processes(_get_process_tree(_find_started_pid(req["userDataDir"])))
        raise
    attached = bool(host and port)
    # Past about 4 s SeleniumBase connects to the browser it started as to a stranger's, without its pid,
    # so no close reached it and the next launch met a held profile (arm64 under emulation, 2026-12-29).
    if not attached and getattr(browser, "_process_pid", None) is None:
        browser._process_pid = _find_started_pid(req["userDataDir"])
    window_file = req.get("windowFile")
    recorder = None
    if window_file and not attached:
        recorder = asyncio.create_task(_record_window(browser, pathlib.Path(window_file)))
    live = Live(browser, attached=attached, recorder=recorder)
    _browsers[name] = live
    if RELAY_PORTS and not attached:
        live = live._replace(relay=await _start_relay(browser.get_rd_port(), RELAY_PORTS))
        _browsers[name] = live
    return _get_endpoint(live) | ({"warning": warning} if warning else {})


def _find_started_pid(user_data_dir: str) -> int | None:
    """The browser this process started on the profile, or the script that wraps it."""
    flag = f"--user-data-dir={user_data_dir}"
    for child in psutil.Process().children():
        with contextlib.suppress(psutil.Error):
            if flag in child.cmdline():
                return child.pid
    return None


def _get_process_tree(pid: int | None) -> list[psutil.Process]:
    if pid is None:
        return []
    try:
        root = psutil.Process(pid)
        return [root, *root.children(recursive=True)]
    except psutil.NoSuchProcess:
        return []


def _end_processes(processes: list[psutil.Process]) -> None:
    for process in processes:
        with contextlib.suppress(psutil.NoSuchProcess):
            process.terminate()
    _, alive = psutil.wait_procs(processes, timeout=5)
    for process in alive:
        with contextlib.suppress(psutil.NoSuchProcess):
            process.kill()


def _stop_browser(browser) -> None:
    """SeleniumBase ends only the pid it started. Brave's .deb starts the browser from a script that
    does not exec, so that pid is the script's, and the browser lived on with its tabs (Ubuntu)."""
    tree = _get_process_tree(getattr(browser, "_process_pid", None))
    browser.stop()
    _end_processes(tree)


async def _close(req: dict) -> dict:
    live = _browsers.pop(req["profile"], None)
    if live is not None and live.recorder is not None:
        live.recorder.cancel()
    if live is not None and live.relay is not None:
        live.relay.close()
    if live is not None and not live.attached:
        _stop_browser(live.browser)
    return {}


async def _solve(req: dict) -> dict:
    """Clicks the captcha widget in one tab, on SeleniumBase's own detection."""
    live = _browsers.get(req["profile"])
    if live is None:
        return {"solved": False, "reason": "no browser for that profile"}

    # The tab was opened by the Node side over CDP, so the target list this
    # connection holds can predate it.
    await live.browser.update_targets()
    target_id = req["targetId"]
    tab = next((t for t in live.browser.tabs if t.target.target_id == target_id), None)
    if tab is None:
        return {"solved": False, "reason": f"no tab {target_id}"}

    # SeleniumBase fronts the tab before clicking reCAPTCHA and hCaptcha, which
    # raises the user's window. Measured 2026-09-20: the click lands on a tab
    # that is not even active without it, so only the manual fallback interrupts.
    original_bring_to_front = tab.bring_to_front

    async def _stay_in_the_background() -> None:
        return None

    tab.bring_to_front = _stay_in_the_background
    try:
        solved = await asyncio.wait_for(tab.solve_captcha(), SOLVE_TIMEOUT_SECONDS)
        return {"solved": bool(solved)}
    except TimeoutError:
        return {"solved": False, "reason": f"no answer in {SOLVE_TIMEOUT_SECONDS} s"}
    finally:
        tab.bring_to_front = original_bring_to_front


async def _ping(_req: dict) -> dict:
    return {}


_COMMANDS = {"launch": _launch, "close": _close, "solve": _solve, "ping": _ping}


async def _dispatch(line: bytes) -> None:
    try:
        req = json.loads(line)
    except ValueError:
        return
    reply = {"id": req.get("id")}
    handler = _COMMANDS.get(req.get("cmd"))
    if handler is None:
        reply |= {"ok": False, "error": f"unknown command: {req.get('cmd')!r}"}
    else:
        try:
            reply |= {"ok": True, **await handler(req)}
        except Exception as err:  # reported to the caller; the sidecar stays up
            reply |= {"ok": False, "error": f"{type(err).__name__}: {err}"}
    print(json.dumps(reply), flush=True)


def _stop_all() -> None:
    for live in _browsers.values():
        if not live.attached:
            with contextlib.suppress(Exception):
                _stop_browser(live.browser)
    _browsers.clear()


def _read_stdin(loop: asyncio.AbstractEventLoop, lines: asyncio.Queue) -> None:
    """A thread, on every OS: the Windows event loop cannot read a pipe on stdin (cpython #71019).
    A daemon, so a read still blocked never holds the process open after main returns."""
    # Its own reader, not sys.stdin.buffer: exit closes that one, waits on the lock this blocked
    # read holds, and aborts (Python 3.14, 2026-09-29).
    stdin = open(sys.stdin.fileno(), "rb", closefd=False)
    with contextlib.suppress(RuntimeError):  # the loop closed first: the owner is gone
        for line in stdin:
            loop.call_soon_threadsafe(lines.put_nowait, line)
        loop.call_soon_threadsafe(lines.put_nowait, b"")


async def _read_commands() -> None:
    lines: asyncio.Queue[bytes] = asyncio.Queue()
    reader = threading.Thread(
        target=_read_stdin, args=(asyncio.get_running_loop(), lines), daemon=True
    )
    reader.start()
    while line := await lines.get():
        await _dispatch(line)


async def _wait_for_owner_exit(pid: int, poll_seconds: float = 2.0) -> None:
    """The `uv run` wrapper can outlive the run and hold stdin open, so EOF on
    its own has left browsers running for minutes. The owner's pid is the truth."""
    try:
        # Not os.kill(pid, 0): on Windows it sends a Ctrl+C event and succeeds for a dead pid too.
        owner = psutil.Process(pid)
    except psutil.NoSuchProcess:
        return
    while owner.is_running():
        await asyncio.sleep(poll_seconds)


async def main() -> None:
    owner_pid = int(sys.argv[1]) if len(sys.argv) > 1 else None
    waits = [asyncio.create_task(_read_commands())]
    if owner_pid:
        waits.append(asyncio.create_task(_wait_for_owner_exit(owner_pid)))
    try:
        # Either stdin closing or the owner dying ends this process.
        done, pending = await asyncio.wait(waits, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
    finally:
        _stop_all()


if __name__ == "__main__":
    asyncio.run(main())
