# PostingWatch's browsers in a container: neko shows the X screen in a browser tab and the sidecar
# launches Brave on it. Brave renders through ANGLE on Vulkan, on NVIDIA's driver (CUDA base image)
# or Mesa's RADV on an AMD render node; the base image's VirtualGL is not needed for either.
FROM ghcr.io/m1k1o/neko/nvidia-base:latest

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends curl gpg openbox \
        # A desktop's usual faces: a bare image has few, and a short font list is a fingerprint.
        fonts-liberation fonts-dejavu fonts-noto-core fonts-noto-cjk fonts-freefont-ttf; \
    curl -fsSLo /usr/share/keyrings/brave-browser-archive-keyring.gpg \
        https://brave-browser-apt-release.s3.brave.com/brave-browser-archive-keyring.gpg; \
    echo "deb [signed-by=/usr/share/keyrings/brave-browser-archive-keyring.gpg arch=amd64] https://brave-browser-apt-release.s3.brave.com/ stable main" \
        > /etc/apt/sources.list.d/brave-browser-release.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends brave-browser; \
    curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin INSTALLER_NO_MODIFY_PATH=1 sh; \
    apt-get clean -y; \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/*

COPY openbox.conf /etc/neko/supervisord/openbox.conf
COPY openbox.xml /etc/neko/openbox.xml
# On a volume, so the sidecar's packages resolve once rather than on every container start. Made here,
# owned by neko, because a new volume copies the ownership of the folder it mounts over.
ENV UV_CACHE_DIR=/home/neko/.cache/uv
RUN install -d -o neko -g neko /home/neko/.cache/uv
