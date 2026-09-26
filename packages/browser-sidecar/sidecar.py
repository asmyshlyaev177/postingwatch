# /// script
# requires-python = ">=3.11"
# dependencies = ["seleniumbase>=4.44"]
# ///
"""Launches jobbot's browsers through SeleniumBase CDP Mode and reports each
remote-debugging endpoint. One JSON command per stdin line, one reply per line."""

import asyncio
import contextlib
import json
import os
import sys
from typing import Any, NamedTuple

from seleniumbase.undetected.cdp_driver import cdp_util


class Live(NamedTuple):
    browser: Any
    """An attached browser has no child process, so is_running() reads False for
    it; the flag is what tells the two apart when deciding to reuse."""
    attached: bool


_browsers: dict[str, Live] = {}

# Commands run one at a time, so a solve on a tab closed under it held up the
# search browser's relaunch until that run gave up. Under the Node side's 60 s.
SOLVE_TIMEOUT_SECONDS = 45


def _reusable(live: Live) -> bool:
    return live.attached or live.browser.is_running()


async def _launch(req: dict) -> dict:
    """Starts a browser for the profile, or attaches when host+port are given."""
    name = req["profile"]
    live = _browsers.get(name)
    # Chrome refuses a second instance on one user-data-dir, so a relaunch over
    # a live profile would hang rather than fail.
    if live is not None and _reusable(live):
        return {"host": live.browser.get_rd_host(), "port": live.browser.get_rd_port()}

    # Without one SeleniumBase picks its own default, which is Chrome — and the
    # stealth here rests on Brave's fingerprinting defences, so it must not guess.
    binary = req.get("binary")
    if not binary:
        raise ValueError("launch needs an explicit browser binary")

    host, port = req.get("host"), req.get("port")
    browser = await cdp_util.start(
        user_data_dir=req["userDataDir"],
        browser_executable_path=binary,
        browser_args=list(req.get("args") or []),
        host=host,
        port=port,
        # Linux defaults to an Xvfb virtual display, which would hide the window
        # a challenge has to be solved in. Both jobbot browsers are visible.
        headed=True,
    )
    _browsers[name] = Live(browser, attached=bool(host and port))
    return {"host": browser.get_rd_host(), "port": browser.get_rd_port()}


async def _close(req: dict) -> dict:
    live = _browsers.pop(req["profile"], None)
    if live is not None and not live.attached:
        live.browser.stop()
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
                live.browser.stop()
    _browsers.clear()


async def _read_commands(reader: asyncio.StreamReader) -> None:
    while line := await reader.readline():
        await _dispatch(line)


async def _wait_for_owner_exit(pid: int, poll_seconds: float = 2.0) -> None:
    """The `uv run` wrapper can outlive the run and hold stdin open, so EOF on
    its own has left browsers running for minutes. The owner's pid is the truth."""
    while True:
        await asyncio.sleep(poll_seconds)
        try:
            os.kill(pid, 0)
        except OSError:
            return


async def main() -> None:
    reader = asyncio.StreamReader()
    loop = asyncio.get_running_loop()
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)

    owner_pid = int(sys.argv[1]) if len(sys.argv) > 1 else None
    waits = [asyncio.create_task(_read_commands(reader))]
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
