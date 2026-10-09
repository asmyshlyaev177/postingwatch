#!/usr/bin/env bash
# Launch Opera with CDP debugging on port 9223 for scraper/handler debugging.
#
# Usage:
#   ./scripts/launch-debug-browser.sh
#
# After Opera opens, connect with:
#   - DevTools: http://localhost:9223/json
#   - chrome-remote-interface CLI: npx chrome-remote-interface list
#   - Inspect a tab:  npx chrome-remote-interface inspect --port=9223
#
# The scraper reads CHROME_CDP_URL=http://localhost:9223 from settings.jsonc and will
# attach to this instance rather than launching its own browser. This means
# the Opera session keeps its LinkedIn cookies/login so auth is preserved.
#
# To capture live HTML for handler testing:
#   1. Navigate to the job listing/detail page in this browser
#   2. In devtools console: copy(document.documentElement.outerHTML)
#   3. Save to fixtures/  (e.g. src/handlers/__tests__/fixtures/linkedin-detail-3.html)
#
# To run the scraper against this browser:
#   npm start   (or npm run dev)
#   The scraper connects to CDP on port 9223 automatically.

PORT="${CHROME_LAUNCH_PORT:-9223}"
PROFILE_DIR="${CHROME_USER_DATA_DIR:-$HOME/.config/opera}"

exec opera \
  --remote-debugging-port="$PORT" \
  --user-data-dir="$PROFILE_DIR" \
  "$@"
