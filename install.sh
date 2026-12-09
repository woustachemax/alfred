#!/usr/bin/env bash
# Alfred installer for macOS and Linux:
#   curl -fsSL https://raw.githubusercontent.com/woustachemax/alfred/main/install.sh | bash
set -euo pipefail

DIR="${ALFRED_DIR:-$HOME/.alfred-app}"
REPO="https://github.com/woustachemax/alfred.git"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

if ! command -v node >/dev/null 2>&1; then
  say "Alfred needs Node.js 20 or newer."
  echo "Install it from https://nodejs.org (or: brew install node), then run this again."
  exit 1
fi
if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  say "Your Node.js is too old ($(node -v)). Please install version 20 or newer from https://nodejs.org"
  exit 1
fi
if ! command -v git >/dev/null 2>&1; then
  say "Alfred needs git. On a Mac run: xcode-select --install"
  exit 1
fi

if [ -d "$DIR/.git" ]; then
  say "Updating Alfred in $DIR"
  git -C "$DIR" pull --ff-only
else
  say "Downloading Alfred to $DIR"
  git clone --depth 1 "$REPO" "$DIR"
fi

cd "$DIR"
say "Installing (this takes a minute)"
npm install --no-fund --no-audit --omit=dev

if ! command -v ollama >/dev/null 2>&1; then
  say "One more thing: Alfred thinks with Ollama."
  echo "Install it from https://ollama.com/download and open it once. The setup page will remind you."
fi

say "Starting Alfred. Your setup page will open in the browser."
echo "To start Alfred again later, run:  cd \"$DIR\" && npm start"
exec npm start </dev/tty
