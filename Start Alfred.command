#!/bin/bash
# Double-click this file to start Alfred. Keep the window open while you use it.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Alfred needs Node.js. Opening the download page. Install it, then double-click this file again."
  open "https://nodejs.org/en/download"
  read -n 1 -s -r -p "Press any key to close."
  exit 1
fi
[ -d node_modules ] || npm install --no-fund --no-audit
command -v ollama >/dev/null 2>&1 || { echo "Tip: install Ollama from https://ollama.com/download. Alfred needs it to think."; }
npm start
