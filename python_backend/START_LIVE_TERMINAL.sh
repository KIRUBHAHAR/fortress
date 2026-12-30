#!/usr/bin/env bash
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
python3 bridge_v3.py &
BRIDGE_PID=$!
echo "Bridge V3 running (PID $BRIDGE_PID) on http://127.0.0.1:8765"
if command -v open >/dev/null 2>&1; then
  open indian_options_terminal.html
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open indian_options_terminal.html
fi
wait $BRIDGE_PID
