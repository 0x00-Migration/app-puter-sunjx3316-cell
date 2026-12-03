#!/usr/bin/env bash
set -euo pipefail

# The CI runner creates a network namespace with loopback only. Drop back to
# the original runner user before starting the packaged app or Chromium.
sudo unshare --net -- /bin/bash -euc '
  ip link set dev lo up
  uid=$1 gid=$2 home_dir=$3 tool_path=$4 chrome=$5 evidence=$6
  shift 6
  exec setpriv --reuid "$uid" --regid "$gid" --init-groups \
    env HOME="$home_dir" PATH="$tool_path" CHROME_PATH="$chrome" PUTER_EVIDENCE_DIR="$evidence" "$@"
' test-offline "$(id -u)" "$(id -g)" "$HOME" "$PATH" "${CHROME_PATH:-}" "${PUTER_EVIDENCE_DIR:-}" "$@"
