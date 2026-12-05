#!/bin/bash
# osuLiveTrack: run or double-click to start (Linux).
# Installs dependencies on first run, builds, starts the server, and opens the dashboard
# until you have entered your osu! credentials. Keep this window open while streaming.
cd "$(dirname "$0")" || exit 1

find_node() {
  command -v node >/dev/null 2>&1 && return 0
  # Desktop-launched scripts may not load your shell profile, so try the usual install locations.
  for dir in /opt/homebrew/bin /usr/local/bin "$HOME/.volta/bin" "$HOME/.local/share/fnm/aliases/default/bin"; do
    if [ -x "$dir/node" ]; then export PATH="$dir:$PATH"; return 0; fi
  done
  if [ -s "$HOME/.nvm/nvm.sh" ]; then
    # shellcheck disable=SC1091
    . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
    command -v node >/dev/null 2>&1 && return 0
  fi
  return 1
}

if ! find_node; then
  echo "osuLiveTrack needs Node.js 20 or newer: https://nodejs.org/"
  read -r -p "Press Enter to close…"
  exit 1
fi

node scripts/launch.mjs "$@"
status=$?
if [ "$status" -ne 0 ]; then
  read -r -p "osuLiveTrack stopped with an error (see above). Press Enter to close…"
fi
exit "$status"
