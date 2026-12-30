# Installing PostingWatch

The one-command installs are in the [README](../README.md#install). This page covers what they do, their options, updating, installing by hand and removing PostingWatch.

## What the installer adds

| Part | Why | Where it goes |
| --- | --- | --- |
| PostingWatch | the app itself, downloaded as an archive (no git needed) | `~/postingwatch`, on Windows `%USERPROFILE%\postingwatch` |
| [Podman](https://podman.io) | runs PostingWatch's browsers in a container, so no windows open on your desktop | the system's package manager, Podman's own package on macOS, winget on Windows |
| the browser image | the browsers themselves | about 2 GB to download and 8 GB on disk |
| [pnpm](https://pnpm.io) | installs the packages and downloads the Node version PostingWatch runs on | your home folder; a Node you already have stays as it is |
| [uv](https://docs.astral.sh/uv/) | runs the small Python program that starts the browsers | your home folder |

Where the container cannot run, the installer uses [Brave](https://brave.com) instead, and its windows open on your desktop during a run.

Installing again is safe: it downloads the latest code over the old and skips what is already there.

## Linux

Ubuntu, Linux Mint, Fedora and Arch are supported.

- It asks for your password (sudo) only to install system packages, and only when they are missing: Podman and what it needs, a download tool, or Brave where the container can't run.
- The container needs an AMD, Intel or NVIDIA GPU. With only an NVIDIA GPU, the installer also adds the NVIDIA Container Toolkit, on Ubuntu, Mint and Fedora from NVIDIA's package repository.
- On Arch without an AUR helper, Brave's AUR package is built with makepkg.
- Two optional packages show you a captcha that needs a person: `libnotify` (`libnotify-bin` on Debian and Ubuntu) for the desktop notification, and `wmctrl` to raise the browser window. Without them a run waits in silence.

Afterwards PostingWatch is in the app menu.

## macOS

The installer is tested on macOS 15.

- It asks for your password once, for Podman's installer package. Apple's Command Line Tools are not needed.
- Podman runs the browsers inside a small Linux virtual machine, which adds about 1 GB to the download.
- An Intel Mac gets Podman 5.8, the last version for it, which gets fixes until June 2027.
- Where Brave is used instead, it goes to `/Applications`, or to `~/Applications` for an account that is not an administrator.

Afterwards a PostingWatch shortcut is on the desktop.

## Windows

Windows 10 and 11 are supported. The installer is tested on Windows 11.

- Podman needs WSL, a part of Windows. Where WSL is missing, Windows asks for your permission to install it. Restart Windows when the installer says so, and it goes on by itself once you sign in again.
- When you refuse WSL, or the PC cannot run it, the installer uses Brave.
- Everything but WSL installs for your user only.
- The installer needs winget, which Windows 10 gets from App Installer in the Microsoft Store. Without winget, install Podman or Brave yourself first.

Afterwards a PostingWatch shortcut is on the desktop.

## Installer options

Set these in front of `bash`, as in `curl … | BROWSER_CONTAINER=off bash`. In PowerShell, set them first, as in `$env:BROWSER_CONTAINER = 'off'`.

| Option | What it does |
| --- | --- |
| `BROWSER_CONTAINER=off` | uses Brave on your desktop instead of the container |
| `POSTINGWATCH_DIR=<folder>` | installs into another folder |
| `POSTINGWATCH_GIT=1` | clones with git instead of downloading an archive, and installs git when it is missing |
| `POSTINGWATCH_START=0` | does not start PostingWatch at the end |

## Updating

Run the install command again. `settings.jsonc` and `data/`, which hold your settings and your jobs, stay as they are.

- **From a download:** unpack it anywhere and run its `./install.sh`, on Windows `powershell -ExecutionPolicy Bypass -File install.ps1`.
- **From a git clone:** `git pull`, then the same script inside the clone.

## By hand

You need [pnpm](https://pnpm.io/installation), and either Podman 4.3 or newer or the Brave browser.

```bash
git clone https://github.com/asmyshlyaev177/postingwatch.git
cd postingwatch
pnpm install
pnpm start --open
```

The first start installs uv when it is missing, writes `settings.jsonc` with the defaults and adds the shortcut. `pnpm shortcut` adds the shortcut again.

## Removing it

1. Stop PostingWatch with Ctrl+C in its terminal window.
2. Remove the container and its image: `podman rm -f postingwatch-browser`, then `podman rmi postingwatch-browser`. Then remove the image it was built on, `podman rmi ghcr.io/m1k1o/neko/nvidia-base` (`ghcr.io/m1k1o/neko/base` on Apple silicon), and the cache, `podman volume rm postingwatch-uv-cache`. On macOS and Windows also `podman volume rm postingwatch-profiles`.
3. Delete the PostingWatch folder and the shortcut. The folder holds your settings and job history.

Podman, Brave, pnpm and uv stay, because other programs may use them.
