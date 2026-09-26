#!/bin/sh
# Start the API (which also serves the dashboard) unless one is already serving.
#
# `pnpm start` is often typed while an API from an earlier `pnpm start` is up,
# holding the queue and every open dashboard. Taking its route with --force
# would kill it, so probe first and stand down if the answer comes back —
# exit 0, because a running API is the desired state.
#
# The probe is an HTTP request, not a route lookup: a crashed server can leave
# its route behind, and that one *should* be replaced.
set -e
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
name=jobbot
url=$("$root/scripts/portless.sh" get "$name")

if node -e 'fetch(process.argv[1]).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' \
     "$url/api/health" 2>/dev/null; then
  echo "[serve] API already serving at $url — leaving it running."
  exit 0
fi

# portless would infer the route name from packages/api/package.json (@jobbot/api
# -> api.localhost); name it so the URL stays jobbot.localhost and the probe above matches.
# The fixed port is the phone's way in: portless reaches the LAN only as mDNS <name>.local,
# which Android 10 cannot resolve. API_HOST=0.0.0.0 in .env opens it beyond loopback.
cd "$root/packages/api"
exec "$root/scripts/portless.sh" --name "$name" --app-port 1356 -- tsx src/index.ts
