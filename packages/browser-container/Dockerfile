# PostingWatch's browsers in a container: neko shows the X screen in a browser tab and the sidecar
# launches Brave on it. Brave renders through ANGLE's GL backend, which on the dummy X server is
# llvmpipe until the base image's VirtualGL sends EGL to the GPU (wrapper below).
# VirtualGL comes with neko's NVIDIA base, which is built for amd64 alone. An arm64 computer, a Mac, takes
# neko's plain base (browser-container.ts): its container gets no GPU to send EGL to.
ARG BASE=nvidia-base
FROM ghcr.io/m1k1o/neko/${BASE}:latest

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends curl gpg openbox \
        # A desktop's usual faces: a bare image has few, and a short font list is a fingerprint.
        fonts-liberation fonts-dejavu fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji fonts-freefont-ttf; \
    # neko's base adds the Indic, CJK and X bitmap faces of a Puppeteer image (~580 in fc-list), an
    # unusual set for an en-US desktop; only fonts go, xfonts-encodings/xfonts-utils stay for Xorg.
    apt-get purge -y --autoremove 'fonts-arphic-*' 'fonts-beng*' 'fonts-deva*' fonts-gargi fonts-gubbi \
        'fonts-gujr*' 'fonts-guru*' fonts-indic 'fonts-ipafont-*' fonts-kalapi fonts-knda 'fonts-lohit-*' \
        fonts-mlym fonts-nakula fonts-navilu 'fonts-orya*' fonts-pagul fonts-sahadeva 'fonts-samyak-*' \
        fonts-sil-annapurna 'fonts-smc*' fonts-takao-mincho fonts-taml 'fonts-telu*' fonts-teluguvijayam \
        fonts-unfonts-core 'fonts-wqy-*' fonts-yrsa-rasa xfonts-intl-chinese xfonts-wqy; \
    curl -fsSLo /usr/share/keyrings/brave-browser-archive-keyring.gpg \
        https://brave-browser-apt-release.s3.brave.com/brave-browser-archive-keyring.gpg; \
    echo "deb [signed-by=/usr/share/keyrings/brave-browser-archive-keyring.gpg arch=$(dpkg --print-architecture)] https://brave-browser-apt-release.s3.brave.com/ stable main" \
        > /etc/apt/sources.list.d/brave-browser-release.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends brave-browser; \
    curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin INSTALLER_NO_MODIFY_PATH=1 sh; \
    apt-get clean -y; \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/*

# neko's core pointer is a touchscreen driver, so Brave reported maxTouchPoints 10, pointer coarse and
# no hover: a touch-only Linux desktop. Without it the dummy mouse becomes the core pointer, and neko
# still moves it through XTest. The grep fails the build if a base image update renames the device.
RUN set -eux; \
    sed -i -e '/^Section "InputDevice"/{N;/dummy_touchscreen/{:a;N;/EndSection/!ba;d}}' \
        -e '/"dummy_touchscreen" "CorePointer"/d' /etc/neko/xorg.conf; \
    ! grep -q dummy_touchscreen /etc/neko/xorg.conf

# The screen is 1440x900, a common laptop size with 38% fewer pixels for neko to capture than 1920x1080.
# neko's xorg.conf has no such mode; this is cvt's, at 60 Hz because requestAnimationFrame follows the mode.
RUN set -eux; \
    sed -i -e '/Modeline "1920x1080_60.00"/i\  Modeline "1440x900_60.00" 106.50 1440 1520 1672 1904 900 903 909 934 -HSync +Vsync' \
        -e 's/Modes "1920x1080_60.00"/Modes "1440x900_60.00" "1920x1080_60.00"/' /etc/neko/xorg.conf; \
    grep -q 'Modes "1440x900_60.00"' /etc/neko/xorg.conf

# Brave's usage reports stay off: P3A, the daily usage ping and crash reports. None changes what a page sees,
# and with P3A off its notice bar no longer takes 56 px from every new window's page. The bar about nvidia
# mode's --disable-gpu-sandbox took the same 56 px.
COPY brave-policies.json /etc/brave/policies/managed/postingwatch.json
COPY openbox.conf /etc/neko/supervisord/openbox.conf
COPY openbox.xml /etc/neko/openbox.xml
# Both are volumes: the sidecar's packages, so they resolve once rather than on every container start, and
# the profiles where Podman runs in a virtual machine. Made here, owned by neko, because a new volume copies
# the ownership of the folder it mounts over, and is root's where there is none. .cache itself is named too:
# made as root, Mesa could not create its shader cache there, and each Brave launch cost 3.1 CPU-seconds
# instead of 2.5 (2026-11-04).
ENV UV_CACHE_DIR=/home/neko/.cache/uv
RUN install -d -o neko -g neko /home/neko/.cache /home/neko/.cache/uv /postingwatch/profiles

# Without VirtualGL the GL backend lands on llvmpipe: the dummy X server has no DRI3. -d egl is the first
# EGL device, the one render node in amd/intel mode and the GPU in nvidia mode.
RUN set -eux; \
    [ -x /usr/bin/vglrun ] || exit 0; \
    printf '#!/bin/sh\nexec /usr/bin/vglrun -d egl /opt/brave.com/brave/brave-browser "$@"\n' \
        > /usr/local/bin/brave-browser-vgl; \
    chmod 755 /usr/local/bin/brave-browser-vgl; \
    update-alternatives --install /usr/bin/brave-browser brave-browser /usr/local/bin/brave-browser-vgl 900; \
    test "$(readlink -f /usr/bin/brave-browser)" = /usr/local/bin/brave-browser-vgl
