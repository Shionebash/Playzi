#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

CARGO_TOML="$REPO_ROOT/Cargo.toml"
TAURI_CONF="$REPO_ROOT/crates/playzi-desktop/tauri.conf.json"
CARGO_LOCK="$REPO_ROOT/Cargo.lock"
ACTIVITY_APP="$REPO_ROOT/vercel-hub/public/activity/app.js"

ARG="${1:-}"

CURRENT_VERSION=$(awk '
  /^\[workspace\.package\]/ { in_ws = 1; next }
  /^\[/ { in_ws = 0 }
  in_ws && /^version[[:space:]]*=/ {
    gsub(/.*"|".*/, "", $0)
    print $0
    exit
  }
' "$CARGO_TOML")

if [ -z "$CURRENT_VERSION" ]; then
  echo "Error: Could not find [workspace.package] version in $CARGO_TOML" >&2
  exit 1
fi

if [ "$ARG" = "--check" ]; then
  FAILED=0
  if [ -f "$TAURI_CONF" ]; then
    TAURI_VER=$(awk '/"version"[[:space:]]*:/ { sub(/.*"version"[[:space:]]*:[[:space:]]*"/, ""); sub(/".*/, ""); print; exit }' "$TAURI_CONF")
    if [ "$TAURI_VER" != "$CURRENT_VERSION" ]; then
      echo "Version mismatch in tauri.conf.json: $TAURI_VER (expected $CURRENT_VERSION)" >&2
      FAILED=1
    fi
  fi
  if [ -f "$CARGO_LOCK" ]; then
    LOCK_BAD=$(awk -v ver="$CURRENT_VERSION" '
      /^name = "playzi-core"$/ || /^name = "playzi-desktop"$/ || /^name = "playzi-native"$/ || /^name = "playzi-discord-bot"$/ { pkg = $0; target = 1; next }
      target && /^version = "/ {
        v = $0; gsub(/.*"|".*/, "", v)
        if (v != ver) print pkg " -> " v
        target = 0
      }
    ' "$CARGO_LOCK")
    if [ -n "$LOCK_BAD" ]; then
      echo "Version mismatch in Cargo.lock (expected $CURRENT_VERSION): $LOCK_BAD" >&2
      FAILED=1
    fi
  fi
  if [ -f "$ACTIVITY_APP" ]; then
    ACT_VER=$(awk '/const[[:space:]]+ACTIVITY_VERSION[[:space:]]*=/ { sub(/.*"v/, ""); sub(/".*/, ""); print; exit }' "$ACTIVITY_APP")
    if [ "$ACT_VER" != "$CURRENT_VERSION" ]; then
      echo "Version mismatch in vercel-hub/public/activity/app.js: $ACT_VER (expected $CURRENT_VERSION)" >&2
      FAILED=1
    fi
  fi
  if [ "$FAILED" -ne 0 ]; then
    exit 1
  fi
  echo "All Playzi versions are aligned: $CURRENT_VERSION"
  exit 0
fi

OLD_IFS=$IFS
IFS=.
set -- $CURRENT_VERSION
CUR_MAJOR=$1
CUR_MINOR=$2
CUR_PATCH=$3
IFS=$OLD_IFS

case "$ARG" in
  ""|"--patch")
    if [ "$CUR_PATCH" -ge 9 ]; then
      NEW_VERSION="$CUR_MAJOR.$((CUR_MINOR + 1)).0"
    else
      NEW_VERSION="$CUR_MAJOR.$CUR_MINOR.$((CUR_PATCH + 1))"
    fi
    ;;
  "--minor")
    NEW_VERSION="$CUR_MAJOR.$((CUR_MINOR + 1)).0"
    ;;
  "--major")
    NEW_VERSION="$((CUR_MAJOR + 1)).0.0"
    ;;
  *)
    CLEANED=$(printf '%s' "$ARG" | sed 's/^[vV]//')
    if ! printf '%s' "$CLEANED" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
      echo "Error: Invalid version '$ARG'. Expected X.Y.Z (e.g. 1.2.0)." >&2
      exit 1
    fi
    NEW_VERSION="$CLEANED"
    ;;
esac

# Update Cargo.toml
awk -v new_ver="$NEW_VERSION" '
  /^\[workspace\.package\]/ { in_ws = 1 }
  /^\[/ && !/^\[workspace\.package\]/ { in_ws = 0 }
  in_ws && !done && /^version[[:space:]]*=/ {
    sub(/"[0-9]+\.[0-9]+\.[0-9]+"/, "\"" new_ver "\"")
    done = 1
  }
  { print }
' "$CARGO_TOML" > "$CARGO_TOML.tmp" && mv "$CARGO_TOML.tmp" "$CARGO_TOML"

# Update crates/playzi-desktop/tauri.conf.json
if [ -f "$TAURI_CONF" ]; then
  awk -v new_ver="$NEW_VERSION" '
    !done && /"version"[[:space:]]*:/ {
      sub(/"[0-9]+\.[0-9]+\.[0-9]+"/, "\"" new_ver "\"")
      done = 1
    }
    { print }
  ' "$TAURI_CONF" > "$TAURI_CONF.tmp" && mv "$TAURI_CONF.tmp" "$TAURI_CONF"
fi

# Update Cargo.lock for playzi-core, playzi-desktop, playzi-native, and playzi-discord-bot
if [ -f "$CARGO_LOCK" ]; then
  awk -v new_ver="$NEW_VERSION" '
    /^name = "playzi-core"$/ || /^name = "playzi-desktop"$/ || /^name = "playzi-native"$/ || /^name = "playzi-discord-bot"$/ { target = 1; print; next }
    target && /^version = "/ {
      sub(/"[0-9]+\.[0-9]+\.[0-9]+"/, "\"" new_ver "\"")
      target = 0
    }
    { print }
  ' "$CARGO_LOCK" > "$CARGO_LOCK.tmp" && mv "$CARGO_LOCK.tmp" "$CARGO_LOCK"
fi

# Update Discord Activity version in vercel-hub/public/activity/app.js
if [ -f "$ACTIVITY_APP" ]; then
  awk -v new_ver="$NEW_VERSION" '
    !done && /const[[:space:]]+ACTIVITY_VERSION[[:space:]]*=/ {
      sub(/"v[0-9]+\.[0-9]+\.[0-9]+"/, "\"v" new_ver "\"")
      done = 1
    }
    { print }
  ' "$ACTIVITY_APP" > "$ACTIVITY_APP.tmp" && mv "$ACTIVITY_APP.tmp" "$ACTIVITY_APP"
fi

echo "Playzi version updated: $CURRENT_VERSION -> $NEW_VERSION"
