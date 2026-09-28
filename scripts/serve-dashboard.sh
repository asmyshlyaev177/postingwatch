#!/bin/sh
# Serve the built dashboard alone, where `pnpm start` would serve it, with /api sent to
# the API `pnpm api` runs: one API, whose log stays in its own terminal.
#
# Two APIs on one database each run a worker, and each keeps its own count of what
# the model failed: on 2026-09-28 neither reached the count that stops the run.
#
# A dashboard already on the route is replaced (portless.sh runs with --force). An API
# from `pnpm start` is left running: it serves this build from dist already, and --force
# would kill it along with any fetch run it started.
set -e
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
url=$("$root/scripts/portless.sh" get jobbot)

# That API answers /api/health itself; a page vite preview serves carries the header
# vite.config.ts gives it.
if node -e '
  const url = process.argv[1];
  const get = (path) => fetch(url + path).catch(() => null);
  Promise.all([get("/api/health"), get("/")]).then(([health, page]) =>
    process.exit(health?.ok && !page?.headers.has("x-jobbot-preview") ? 0 : 1));
' "$url" 2>/dev/null; then
  echo "[dashboard] The API from \`pnpm start\` serves $url and this build with it — leaving it running."
  exit 0
fi

cd "$root/packages/dashboard"
exec "$root/scripts/portless.sh" --name jobbot --app-port 1356 -- vite preview
