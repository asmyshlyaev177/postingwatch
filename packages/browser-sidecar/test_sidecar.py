# /// script
# requires-python = ">=3.11,<3.15"
# dependencies = ["seleniumbase>=4.60.5", "psutil>=7"]
# ///
"""Sidecar protocol self-check, no browser needed: uv run --script test_sidecar.py"""

import asyncio
import concurrent.futures
import contextlib
import io
import json
import pathlib
import re
import subprocess
import sys
import tempfile
import time
import types

import psutil

import sidecar


class FakeTab:
    def __init__(self, target_id, solves=True, hangs=False):
        self.target = types.SimpleNamespace(target_id=target_id)
        self._solves = solves
        self._hangs = hangs
        self.solve_calls = 0
        self.real_fronts = 0

    async def bring_to_front(self):
        self.real_fronts += 1

    async def solve_captcha(self):
        self.solve_calls += 1
        # What SeleniumBase does internally before clicking reCAPTCHA.
        await self.bring_to_front()
        if self._hangs:
            # A tab closed under the solve: the answer it waits for never comes.
            await asyncio.Event().wait()
        return self._solves


class FakeBrowser:
    def __init__(self, port):
        self.port = port
        self.stops = 0
        self.tabs = []
        self.updates = 0

    async def update_targets(self):
        self.updates += 1

    def get_rd_host(self):
        return "127.0.0.1"

    def get_rd_port(self):
        return self.port

    def is_running(self):
        return True

    def stop(self):
        self.stops += 1


class FakeCdpUtil:
    def __init__(self, fail=None):
        self.calls = []
        self.browsers = []
        self.fail = fail
        self.browser_class = FakeBrowser

    async def start(self, **kwargs):
        self.calls.append(kwargs)
        if self.fail:
            raise self.fail
        browser = self.browser_class(9000 + len(self.calls))
        self.browsers.append(browser)
        return browser


def send(line):
    """Feeds one raw line in and returns the parsed reply, or None if silent."""
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        asyncio.run(sidecar._dispatch(line.encode()))
    printed = out.getvalue().strip()
    return json.loads(printed) if printed else None


def reset(fake):
    sidecar._browsers.clear()
    sidecar.cdp_util = fake
    return fake


LAUNCH = {
    "id": 1,
    "cmd": "launch",
    "profile": "main",
    "userDataDir": "/tmp/prof",
    "binary": "/usr/bin/brave",
}


def test_launch_reports_endpoint_and_forwards_flags():
    fake = reset(FakeCdpUtil())
    reply = send(json.dumps({**LAUNCH, "binary": "/usr/bin/brave", "args": ["--class=x"]}))
    assert reply == {"id": 1, "ok": True, "host": "127.0.0.1", "port": 9001}, reply
    call = fake.calls[0]
    assert call["user_data_dir"] == "/tmp/prof"
    assert call["browser_executable_path"] == "/usr/bin/brave"
    assert call["browser_args"] == ["--class=x"]
    # Linux would otherwise start an Xvfb display and hide the window.
    assert call["headed"] is True


def test_the_browser_starts_with_its_sandbox_on():
    from seleniumbase.undetected.cdp_driver import cdp_util as real_cdp_util

    with tempfile.TemporaryDirectory() as profile:
        # Called, as the launch does: the flags it adds then are in no property.
        args = real_cdp_util.Config(user_data_dir=profile)()

    assert "--no-sandbox" not in args
    assert "--disable-setuid-sandbox" not in args
    # The rest of SeleniumBase's defaults stay, the anti-throttling flags among them.
    assert "--disable-renderer-backgrounding" in args


def test_a_launch_leaves_the_browser_no_saved_session_to_reopen():
    with tempfile.TemporaryDirectory() as profile:
        sessions = pathlib.Path(profile) / "Default" / "Sessions"
        sessions.mkdir(parents=True)
        (sessions / "Session_13434731443074594").write_text("SNSS")
        seen = []

        class Reopening(FakeCdpUtil):
            async def start(self, **kwargs):
                seen.append(sessions.exists())
                return await super().start(**kwargs)

        reset(Reopening())
        # A browser already running is using its session file.
        send(json.dumps({**LAUNCH, "profile": "attached", "userDataDir": profile, "host": "h", "port": 1}))
        reply = send(json.dumps({**LAUNCH, "userDataDir": profile}))

        assert seen == [True, False], seen
        assert reply["ok"] is True and "warning" not in reply, reply


def test_launch_refuses_to_guess_the_browser():
    fake = reset(FakeCdpUtil())
    reply = send(json.dumps({**LAUNCH, "binary": None}))
    # Guessing means Chrome, and the stealth here is Brave's.
    assert reply["ok"] is False, reply
    assert "explicit browser binary" in reply["error"]
    assert fake.calls == []


def test_second_launch_reuses_the_live_browser():
    fake = reset(FakeCdpUtil())
    first = send(json.dumps(LAUNCH))
    second = send(json.dumps({**LAUNCH, "id": 2}))
    assert len(fake.calls) == 1, fake.calls
    assert first["port"] == second["port"]


def test_close_stops_it_and_frees_the_profile():
    fake = reset(FakeCdpUtil())
    send(json.dumps(LAUNCH))
    assert send(json.dumps({"id": 2, "cmd": "close", "profile": "main"})) == {"id": 2, "ok": True}
    assert fake.browsers[0].stops == 1
    send(json.dumps({**LAUNCH, "id": 3}))
    assert len(fake.calls) == 2


class WrappedBrowser(FakeBrowser):
    """Started the way Brave's .deb starts it: a shell script whose browser is its child. Its stop
    ends only that script's pid, as SeleniumBase's does."""

    def __init__(self, port):
        super().__init__(port)
        # The trailing `:` keeps sh from exec-ing sleep, so sleep stays a child, as brave does.
        self._process = subprocess.Popen(["sh", "-c", "sleep 60; :"])
        self._process_pid = self._process.pid

    def stop(self):
        super().stop()
        self._process.terminate()
        self._process.wait()


def test_close_ends_a_browser_its_wrapper_script_left_running():
    if sys.platform == "win32":
        return
    fake = reset(FakeCdpUtil())
    fake.browser_class = WrappedBrowser
    send(json.dumps(LAUNCH))
    wrapper = psutil.Process(fake.browsers[0]._process.pid)
    deadline = time.monotonic() + 5
    while not wrapper.children() and time.monotonic() < deadline:
        time.sleep(0.05)
    [browser] = wrapper.children()

    send(json.dumps({"id": 2, "cmd": "close", "profile": "main"}))

    assert not browser.is_running() or browser.status() == psutil.STATUS_ZOMBIE


class ForgottenBrowser(FakeBrowser):
    """What SeleniumBase returns after a start slower than its 4 s wait: it connected to the browser it
    had launched itself as to a stranger's, and holds no process."""

    _process_pid = None

    def is_running(self):
        return self._process_pid is not None


class SlowCdpUtil(FakeCdpUtil):
    """Starts a real process per launch, as SeleniumBase does before it returns or gives up."""

    def __init__(self, fail=None):
        super().__init__(fail)
        self.browser_class = ForgottenBrowser
        self.launched = []

    async def start(self, **kwargs):
        sleep = "import time; time.sleep(60)"
        flag = f"--user-data-dir={kwargs['user_data_dir']}"
        self.launched.append(subprocess.Popen([sys.executable, "-c", sleep, flag]))
        return await super().start(**kwargs)


def test_a_browser_slow_to_start_is_reused_and_then_closed():
    fake = reset(SlowCdpUtil())
    first = send(json.dumps(LAUNCH))
    assert send(json.dumps(LAUNCH)) == first
    [process] = fake.launched

    send(json.dumps({"id": 2, "cmd": "close", "profile": "main"}))

    assert process.wait(timeout=5) is not None


def test_a_launch_that_fails_leaves_no_browser_on_the_profile():
    fake = reset(SlowCdpUtil(fail=RuntimeError("Failed to connect to the browser")))
    assert send(json.dumps(LAUNCH))["ok"] is False
    [process] = fake.launched
    assert process.wait(timeout=5) is not None


def test_attach_needs_no_binary():
    # CHROME_CDP_URL is the way out on a machine where PostingWatch finds no browser.
    fake = reset(FakeCdpUtil())
    reply = send(json.dumps({**LAUNCH, "binary": None, "host": "127.0.0.1", "port": 9223}))
    assert reply == {"id": 1, "ok": True, "host": "127.0.0.1", "port": 9001}, reply
    call = fake.calls[0]
    assert (call["host"], call["port"]) == ("127.0.0.1", 9223)
    # Given none, SeleniumBase looks for Chrome and fails where none is installed.
    assert call["browser_executable_path"]


def test_attached_browser_is_never_stopped():
    fake = reset(FakeCdpUtil())
    send(json.dumps({**LAUNCH, "host": "127.0.0.1", "port": 9223}))
    send(json.dumps({"id": 2, "cmd": "close", "profile": "main"}))
    assert fake.browsers[0].stops == 0


def test_launch_failure_is_reported_not_raised():
    reset(FakeCdpUtil(fail=RuntimeError("chrome is gone")))
    reply = send(json.dumps(LAUNCH))
    assert reply["ok"] is False
    assert "chrome is gone" in reply["error"]


def test_solve_clicks_the_widget_in_the_named_tab():
    fake = reset(FakeCdpUtil())
    send(json.dumps(LAUNCH))
    tab = FakeTab("T1")
    fake.browsers[0].tabs = [tab]

    reply = send(json.dumps({"id": 2, "cmd": "solve", "profile": "main", "targetId": "T1"}))

    assert reply == {"id": 2, "ok": True, "solved": True}, reply
    assert tab.solve_calls == 1
    # Node opens the tab over its own CDP connection, so this one has to re-list.
    assert fake.browsers[0].updates == 1


def test_solve_never_takes_the_foreground():
    fake = reset(FakeCdpUtil())
    send(json.dumps(LAUNCH))
    tab = FakeTab("T1")
    fake.browsers[0].tabs = [tab]

    send(json.dumps({"id": 2, "cmd": "solve", "profile": "main", "targetId": "T1"}))

    # Raising the user's window is the manual fallback's job, not the click's.
    assert tab.real_fronts == 0
    # Restored afterwards, so nothing else on the tab is left patched.
    asyncio.run(tab.bring_to_front())
    assert tab.real_fronts == 1


def test_solve_reports_a_widget_it_does_not_recognise():
    fake = reset(FakeCdpUtil())
    send(json.dumps(LAUNCH))
    fake.browsers[0].tabs = [FakeTab("T1", solves=False)]

    reply = send(json.dumps({"id": 2, "cmd": "solve", "profile": "main", "targetId": "T1"}))

    assert reply["solved"] is False, reply


def test_solve_declines_for_an_unknown_browser_or_tab():
    fake = reset(FakeCdpUtil())
    no_browser = send(json.dumps({"id": 1, "cmd": "solve", "profile": "main", "targetId": "T1"}))
    assert no_browser["solved"] is False
    assert "no browser" in no_browser["reason"]

    send(json.dumps(LAUNCH))
    fake.browsers[0].tabs = [FakeTab("T1")]
    no_tab = send(json.dumps({"id": 2, "cmd": "solve", "profile": "main", "targetId": "gone"}))
    assert no_tab["solved"] is False
    assert "no tab gone" in no_tab["reason"]


def test_a_solve_that_never_answers_gives_the_sidecar_back():
    fake = reset(FakeCdpUtil())
    send(json.dumps(LAUNCH))
    tab = FakeTab("T1", hangs=True)
    fake.browsers[0].tabs = [tab]
    bound = sidecar.SOLVE_TIMEOUT_SECONDS
    sidecar.SOLVE_TIMEOUT_SECONDS = 0.1
    try:
        reply = send(json.dumps({"id": 2, "cmd": "solve", "profile": "main", "targetId": "T1"}))
    finally:
        sidecar.SOLVE_TIMEOUT_SECONDS = bound

    assert reply["ok"] is True and reply["solved"] is False, reply
    assert "no answer" in reply["reason"]
    # Restored on the way out, as after any solve.
    asyncio.run(tab.bring_to_front())
    assert tab.real_fronts == 1


def test_the_solve_bound_answers_before_the_node_side_gives_up():
    # A reply after the Node side's own timeout is dropped unread.
    ts = (pathlib.Path(__file__).parent.parent / "fetcher/src/sidecar.ts").read_text()
    node_ms = int(re.search(r"SOLVE_TIMEOUT_MS = ([\d_]+)", ts).group(1).replace("_", ""))
    assert sidecar.SOLVE_TIMEOUT_SECONDS * 1000 < node_ms


def test_unknown_command_answers_and_library_chatter_is_ignored():
    reset(FakeCdpUtil())
    assert send(json.dumps({"id": 7, "cmd": "nope"}))["ok"] is False
    assert send("Chromium 141 starting...") is None


# The process itself, over real pipes: the Windows event loop cannot read a pipe on stdin, and
# os.kill(pid, 0) sends Ctrl+C there, so both only show in a real child on a real OS.
SIDECAR = pathlib.Path(__file__).with_name("sidecar.py")
REPLY_TIMEOUT = 60


def start_sidecar(*args):
    return subprocess.Popen(
        [sys.executable, str(SIDECAR), *map(str, args)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )


def ping(proc):
    proc.stdin.write(b'{"id": 1, "cmd": "ping"}\n')
    proc.stdin.flush()
    with concurrent.futures.ThreadPoolExecutor(1) as pool:
        line = pool.submit(proc.stdout.readline).result(timeout=REPLY_TIMEOUT)
    assert json.loads(line) == {"id": 1, "ok": True}, line


def test_the_process_answers_and_exits_when_stdin_closes():
    proc = start_sidecar()
    try:
        ping(proc)
        proc.stdin.close()
        assert proc.wait(timeout=10) == 0
    finally:
        proc.kill()


def test_the_process_exits_when_its_owner_dies_with_stdin_still_open():
    # The owner ends when told, not after a fixed time: a slow start would otherwise meet it gone
    # (Windows keeps no zombie) and exit before the ping.
    owner = subprocess.Popen(
        [sys.executable, "-c", "import sys; sys.stdin.read()"], stdin=subprocess.PIPE
    )
    proc = start_sidecar(owner.pid)
    try:
        ping(proc)
        owner.stdin.close()
        owner.wait()
        # 0, not the abort a daemon thread's read of sys.stdin.buffer causes at exit.
        assert proc.wait(timeout=15) == 0
    finally:
        proc.kill()
        owner.kill()


def test_the_process_leaves_its_owner_alone_and_stays_up_while_it_lives():
    owner = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    proc = start_sidecar(owner.pid)
    try:
        ping(proc)
        time.sleep(5)  # past two of the owner watch's polls
        assert owner.poll() is None, "the owner watch ended its owner"
        assert proc.poll() is None, "the sidecar left while its owner was alive"
    finally:
        proc.kill()
        owner.kill()


class FakeConnection:
    def __init__(self):
        self.sent = []

    async def send(self, command):
        self.sent.append(command)


class StartedBrowser:
    """What SeleniumBase's own start leaves: a connection and the tabs it found."""

    def __init__(self, tabs):
        self.tabs = list(tabs)
        self.connection = FakeConnection()
        self.updates = 0

    async def update_targets(self):
        self.updates += 1


def start_with_a_window(browser):
    """Runs the sidecar's start over SeleniumBase's, stubbed out, and returns the windows it opened."""
    opened = []

    async def started(_browser):
        return None

    real_start, real_create = sidecar._start_browser, sidecar.cdp.target.create_target
    sidecar._start_browser = started
    sidecar.cdp.target.create_target = lambda url, **kw: opened.append((url, kw)) or url
    try:
        asyncio.run(sidecar._start_with_a_window(browser))
    finally:
        sidecar._start_browser, sidecar.cdp.target.create_target = real_start, real_create
    return opened


# On macOS and Windows the container is inside Podman's virtual machine: the fetcher reaches only the
# ports it publishes, and a browser listens on a port of its own choice, on the container's loopback.
RELAY_PORTS = "46360-46362"


class ListeningCdpUtil(FakeCdpUtil):
    """Each browser answers on a real port, as a browser's debugging port does."""

    async def start(self, **kwargs):
        async def answer(reader, writer):
            writer.write(b"browser " + str(browser.port).encode() + b" got " + await reader.read(100))
            writer.close()

        server = await asyncio.start_server(answer, "127.0.0.1", 0)
        browser = await super().start(**kwargs)
        browser.port = server.sockets[0].getsockname()[1]
        return browser


async def ask(port):
    reader, writer = await asyncio.open_connection("127.0.0.1", port)
    writer.write(b"hello")
    answer = await asyncio.wait_for(reader.read(), 5)
    writer.close()
    return answer.decode()


def test_browsers_are_reached_through_the_published_ports():
    fake = reset(ListeningCdpUtil())

    async def scenario():
        main = await sidecar._launch({**LAUNCH, "profile": "main"})
        search = await sidecar._launch({**LAUNCH, "profile": "search"})
        assert main == {"host": "127.0.0.1", "port": 46360}, main
        assert search == {"host": "127.0.0.1", "port": 46361}, search
        assert await sidecar._launch({**LAUNCH, "profile": "main"}) == main
        assert await ask(46360) == f"browser {fake.browsers[0].port} got hello"
        assert await ask(46361) == f"browser {fake.browsers[1].port} got hello"
        # The sweep closes its browser and launches the next profile's; its port must come free.
        await sidecar._close({"profile": "search"})
        again = await sidecar._launch({**LAUNCH, "profile": "search"})
        assert again["port"] == 46361, again

    with published(RELAY_PORTS):
        asyncio.run(scenario())


def test_a_launch_with_no_published_port_left_says_so():
    reset(ListeningCdpUtil())

    async def scenario():
        for profile in ("a", "b", "c"):
            await sidecar._launch({**LAUNCH, "profile": profile})
        try:
            await sidecar._launch({**LAUNCH, "profile": "d"})
        except RuntimeError as err:
            assert RELAY_PORTS in str(err), err
        else:
            raise AssertionError("a fourth browser found a port")

    with published(RELAY_PORTS):
        asyncio.run(scenario())


@contextlib.contextmanager
def published(ports):
    sidecar.RELAY_PORTS = ports
    try:
        yield
    finally:
        sidecar.RELAY_PORTS = None


def test_a_browser_started_with_no_window_opens_one_in_the_background():
    browser = StartedBrowser(tabs=[])

    opened = start_with_a_window(browser)

    assert opened == [("about:blank", {"new_window": True, "background": True})]
    assert browser.connection.sent == ["about:blank"]
    assert browser.updates == 1, "cdp_util.start takes its main tab from the targets just read"


def test_a_browser_with_its_own_window_gets_no_other():
    browser = StartedBrowser(tabs=[FakeTab("T1")])

    assert start_with_a_window(browser) == []
    assert browser.connection.sent == []


class MovingWindowBrowser:
    """Answers each bounds read with the next of `moves`, and stops running once they run out."""

    def __init__(self, moves, tabs, record):
        self.moves = list(moves)
        self.tabs = tabs
        self.record = record
        self.asked = []
        self.seen_on_disk = []
        self.connection = self

    def is_running(self):
        return bool(self.moves)

    async def send(self, command):
        target_id = next(command)["params"]["targetId"]
        self.asked.append(target_id)
        if target_id == "closed":
            raise RuntimeError("No target with given id found")
        self.seen_on_disk.append(self.record.read_text() if self.record.exists() else None)
        return "window-1", self.moves.pop(0)


def bounds(x, state="normal"):
    return sidecar.cdp.browser.Bounds(
        left=x, top=25, width=960, height=775, window_state=sidecar.cdp.browser.WindowState(state)
    )


def record_window(moves, tabs, tmp):
    record = pathlib.Path(tmp) / "window-main.json"
    browser = MovingWindowBrowser(moves, tabs, record)
    real_poll = sidecar.WINDOW_POLL_SECONDS
    sidecar.WINDOW_POLL_SECONDS = 0
    try:
        # Bounded, so a recorder that stops reading the window fails here instead of hanging.
        asyncio.run(asyncio.wait_for(sidecar._record_window(browser, record), 5))
    finally:
        sidecar.WINDOW_POLL_SECONDS = real_poll
    return browser, record


def test_the_window_is_recorded_each_time_it_moves():
    with tempfile.TemporaryDirectory() as tmp:
        moves = [bounds(0), bounds(0), bounds(960)]

        browser, record = record_window(moves, [FakeTab("closed"), FakeTab("T1")], tmp)

        at_0 = '{"x": 0, "y": 25, "width": 960, "height": 775}'
        assert browser.seen_on_disk == [None, at_0, at_0], browser.seen_on_disk
        assert json.loads(record.read_text()) == {"x": 960, "y": 25, "width": 960, "height": 775}
        # A closed tab no longer has a window to ask about.
        assert browser.asked[:2] == ["closed", "T1"], browser.asked
        assert sorted(p.name for p in pathlib.Path(tmp).iterdir()) == ["window-main.json"]


def test_a_full_screen_window_keeps_the_bounds_it_had_before():
    with tempfile.TemporaryDirectory() as tmp:
        _, record = record_window([bounds(0), bounds(0, "fullscreen")], [FakeTab("T1")], tmp)

        assert json.loads(record.read_text())["x"] == 0


def test_launch_records_the_window_only_where_asked_and_never_an_attached_one():
    attach = {"host": "127.0.0.1", "port": 9223}
    cases = [({"windowFile": "/tmp/w"}, True), ({}, False), ({"windowFile": "/tmp/w", **attach}, False)]
    for extra, records in cases:
        reset(FakeCdpUtil())
        send(json.dumps({**LAUNCH, **extra}))
        assert (sidecar._browsers["main"].recorder is not None) == records, extra


def launch_on_windows(local_state=None, **extra):
    """A launch as on Windows into a fresh user-data dir; returns the Local State it left."""
    reset(FakeCdpUtil())
    real = sidecar.IS_WINDOWS
    sidecar.IS_WINDOWS = True
    try:
        with tempfile.TemporaryDirectory() as profile:
            path = pathlib.Path(profile, "Local State")
            if local_state is not None:
                path.write_text(json.dumps(local_state), encoding="utf-8")
            send(json.dumps({**LAUNCH, "userDataDir": profile, **extra}))
            return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
    finally:
        sidecar.IS_WINDOWS = real


def test_a_windows_launch_answers_the_blank_password_check_before_brave_signs_in_to_ask():
    windows_epoch_now = (time.time() + 11_644_473_600) * 1_000_000

    state = launch_on_windows({"browser": {"enabled_labs_experiments": []}})

    manager = state["password_manager"]
    assert manager["os_password_blank"] is False
    # Chromium's int64 prefs are strings; a number would read as 0 and the check would run.
    assert abs(int(manager["os_password_last_changed"]) - windows_epoch_now) < 60_000_000
    assert state["browser"] == {"enabled_labs_experiments": []}


def test_an_answer_brave_cached_itself_stays():
    cached = {"password_manager": {"os_password_blank": True, "os_password_last_changed": "13400000000000000"}}

    assert launch_on_windows(cached) == cached


def test_no_local_state_is_written_off_windows_or_for_an_attached_browser():
    assert launch_on_windows(host="127.0.0.1", port=9223) is None
    reset(FakeCdpUtil())
    with tempfile.TemporaryDirectory() as profile:
        send(json.dumps({**LAUNCH, "userDataDir": profile}))
        assert not pathlib.Path(profile, "Local State").exists()


def test_spawns_go_through_disclaim_only_while_it_is_on():
    calls = []

    async def spawn(*args, **kwargs):
        calls.append((args, kwargs))

    real = asyncio.create_subprocess_exec
    asyncio.create_subprocess_exec = spawn
    try:
        with sidecar._answering_for_itself():
            asyncio.run(asyncio.create_subprocess_exec("/Applications/Brave", "--flag", stdin=None))
        asyncio.run(asyncio.create_subprocess_exec("/bin/true"))
    finally:
        asyncio.create_subprocess_exec = real

    assert calls == [
        ((sys.executable, str(sidecar.DISCLAIM), "/Applications/Brave", "--flag"), {"stdin": None}),
        (("/bin/true",), {}),
    ]


def test_disclaim_turns_into_the_program_under_the_same_pid():
    # The sidecar stops the browser through the pid SeleniumBase got for the launch.
    if sys.platform != "darwin":
        return
    proc = subprocess.Popen(
        [sys.executable, str(sidecar.DISCLAIM), "/bin/sh", "-c", "echo $$"], stdout=subprocess.PIPE
    )
    out, _ = proc.communicate(timeout=15)
    assert out.decode().strip() == str(proc.pid)


if __name__ == "__main__":
    for name, case in sorted(globals().items()):
        if name.startswith("test_"):
            case()
            print(f"ok  {name}")
    print("all sidecar checks passed")
