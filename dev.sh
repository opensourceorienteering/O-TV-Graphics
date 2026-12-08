#!/usr/bin/env bash
# Run Split Control locally:  ./dev.sh            the app (dev server on port 5175)
#                             ./dev.sh 5180       the app, dev server on another port
#                             ./dev.sh site       the website, as GitHub Pages will publish it (port 8000)
#                             ./dev.sh site 8080  the website on another port
# If the port is taken, it uses the next free one and says so.
# The first run installs everything (including the NDI SDK); after that it just starts.
# Run it again after a git pull: it reinstalls when package-lock.json has changed.
set -euo pipefail
cd "$(dirname "$0")"

MODE=app
if [[ "${1:-}" == "site" ]]; then MODE=site; shift; fi
if [[ "$MODE" == "site" ]]; then PORT="${1:-8000}"; else PORT="${1:-5175}"; fi
[[ "$PORT" =~ ^[0-9]+$ ]] || { echo "✗ '$PORT' isn't a port. Usage: ./dev.sh [site] [port]"; exit 1; }

need() { command -v "$1" >/dev/null || { echo "✗ $1 isn't installed. $2"; exit 1; }; }
need node "Install Node.js 22 or newer (macOS: brew install node)."
need npm "It comes with Node.js: reinstall Node."
node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' \
  || { echo "✗ Node.js 22+ is needed (found $(node -v))."; exit 1; }

# If the port is already taken (say, another dev server is running), use the next free one
port_taken() {
  node -e 'const s=require("net").connect(+process.argv[1],"127.0.0.1");
    s.on("connect",()=>process.exit(0)); s.on("error",()=>process.exit(1));
    s.setTimeout(200,()=>process.exit(1));' "$1"
}
WANTED="$PORT"
while port_taken "$PORT"; do
  PORT=$((PORT + 1))
  (( PORT - WANTED < 50 )) || { echo "✗ Ports $WANTED to $PORT are all taken. Pass a free one: ./dev.sh 9000"; exit 1; }
done
[[ "$PORT" == "$WANTED" ]] || echo "⚠ Port $WANTED is taken, so using $PORT instead."

# Dependencies: install on first run, and again whenever package-lock.json changes
if [[ ! -f node_modules/.package-lock.json || package-lock.json -nt node_modules/.package-lock.json ]]; then
  echo "→ Installing dependencies (the first time this also downloads the NDI SDK)…"
  npm install
  touch node_modules/.package-lock.json
fi

if [[ "$MODE" == "site" ]]; then
  OUT="$(mktemp -d)"
  trap 'rm -rf "$OUT"' EXIT
  echo "→ Building the website with every look…"
  scripts/build-site.sh "$OUT" >/dev/null
  echo
  echo "✓ Website: http://localhost:$PORT"
  echo "  It's a copy built now: run ./dev.sh site again to see later changes. Stop with Ctrl+C."
  echo
  npx --yes serve --no-clipboard -l "$PORT" "$OUT"
  exit
fi

echo
echo "✓ Dev server: http://localhost:$PORT"
echo "  The Split Control window opens by itself. A newer dev app takes over from an older one."
echo "  Stop with Ctrl+C."
echo
# VS Code terminals set ELECTRON_RUN_AS_NODE, which stops Electron from opening a window
unset ELECTRON_RUN_AS_NODE
SPLIT_DEV_PORT="$PORT" exec npm run dev
