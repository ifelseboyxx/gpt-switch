#!/bin/sh
set -eu

REPO="ifelseboyxx/gpt-switch"
BIN_DIR="${GPT_SWITCH_BIN_DIR:-$HOME/.local/bin}"
VERSION=""
FROM_MAIN=0
UNINSTALL=0
LOCAL_FILE=""

usage() {
  cat <<'EOF'
Install or uninstall gpt-switch (single-file zero-dependency CLI).

Usage:
  install.sh [options]

Options:
  --version <vX.Y.Z>  Install a specific GitHub Release tag (verified via SHA256SUMS.txt)
  --from-main         Install prebuilt dist/cli.mjs directly from main branch
  --bin-dir <dir>     Install directory (default: ~/.local/bin)
  --local <file>      Install from a local dist/cli.mjs file
  --uninstall         Remove installed gpt-switch binary
  -h, --help          Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      shift
      [ "$#" -gt 0 ] || { echo "[FAIL] --version requires a value" >&2; exit 1; }
      VERSION="$1"
      ;;
    --from-main)
      FROM_MAIN=1
      ;;
    --bin-dir)
      shift
      [ "$#" -gt 0 ] && [ -n "$1" ] || { echo "[FAIL] --bin-dir requires a value" >&2; exit 1; }
      BIN_DIR="$1"
      ;;
    --local)
      shift
      [ "$#" -gt 0 ] || { echo "[FAIL] --local requires a file path" >&2; exit 1; }
      LOCAL_FILE="$1"
      ;;
    --uninstall)
      UNINSTALL=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[FAIL] Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
  shift
done

while [ "$BIN_DIR" != "/" ] && [ "${BIN_DIR%/}" != "$BIN_DIR" ]; do
  BIN_DIR="${BIN_DIR%/}"
done
TARGET_PATH="${BIN_DIR}/gpt-switch"

check_target() {
  if [ -L "$BIN_DIR" ] || [ -L "$TARGET_PATH" ]; then
    echo "[FAIL] Refusing to modify a symlinked directory or target: ${TARGET_PATH}" >&2
    exit 1
  fi
  if [ ! -e "$TARGET_PATH" ]; then
    return
  fi
  if [ ! -f "$TARGET_PATH" ]; then
    echo "[FAIL] Refusing to modify non-regular file: ${TARGET_PATH}" >&2
    exit 1
  fi
  if ! head -n 1 "$TARGET_PATH" | grep -q '^#!/usr/bin/env node$' || ! grep -q 'gpt-switch-vault' "$TARGET_PATH"; then
    echo "[FAIL] Refusing to modify ${TARGET_PATH}: file does not appear to be a gpt-switch binary" >&2
    exit 1
  fi
}

if [ "$UNINSTALL" -eq 1 ]; then
  check_target
  if [ -e "$TARGET_PATH" ]; then
    rm -f "$TARGET_PATH"
    echo "[OK] Removed ${TARGET_PATH}"
  else
    echo "[INFO] ${TARGET_PATH} is not installed"
  fi
  exit 0
fi

check_node() {
  if ! command -v node >/dev/null 2>&1; then
    echo "[FAIL] Node.js (^22.20.0 || >=24.0.0) is required. Install Node.js first." >&2
    exit 1
  fi
  NODE_VER="$(node -p 'process.versions.node')"
  if ! node -e 'const [maj, min] = process.versions.node.split(".").map(Number); process.exit((maj >= 24 || (maj === 22 && min >= 20)) ? 0 : 1)'; then
    echo "[FAIL] Node.js ${NODE_VER} does not satisfy ^22.20.0 || >=24.0.0" >&2
    exit 1
  fi
}

sha256_of() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    node -e 'const fs=require("node:fs"),c=require("node:crypto");console.log(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "$1"
  fi
}

check_node

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/gpt-switch-install.XXXXXX")"
TMP_TARGET=""
trap 'rm -rf "$TMP_DIR"; [ -n "$TMP_TARGET" ] && rm -f "$TMP_TARGET"' EXIT INT TERM
STAGED="${TMP_DIR}/gpt-switch.mjs"

if [ -n "$LOCAL_FILE" ]; then
  [ -f "$LOCAL_FILE" ] || { echo "[FAIL] Local file not found: ${LOCAL_FILE}" >&2; exit 1; }
  cp "$LOCAL_FILE" "$STAGED"
elif [ "$FROM_MAIN" -eq 1 ]; then
  URL="https://raw.githubusercontent.com/${REPO}/main/dist/cli.mjs"
  echo "[WARN] --from-main downloads directly from main without SHA256SUMS.txt checksum verification. Prefer a tagged release for verified installs." >&2
  echo "[INFO] Downloading ${URL}"
  curl -fsSL "$URL" -o "$STAGED"
else
  if [ -n "$VERSION" ]; then
    BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
  else
    BASE_URL="https://github.com/${REPO}/releases/latest/download"
  fi
  SUMS_FILE="${TMP_DIR}/SHA256SUMS.txt"
  echo "[INFO] Downloading gpt-switch release from ${BASE_URL}"
  if ! curl -fsSL "${BASE_URL}/gpt-switch.mjs" -o "$STAGED"; then
    echo "[FAIL] Failed to download release asset. If no GitHub Release exists yet, retry with --from-main." >&2
    exit 1
  fi
  curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "$SUMS_FILE"
  EXPECTED_SHA="$(awk '$2 == "gpt-switch.mjs" || $2 == "*gpt-switch.mjs" { print $1; exit }' "$SUMS_FILE")"
  if [ -z "$EXPECTED_SHA" ]; then
    echo "[FAIL] SHA256SUMS.txt does not contain an entry for gpt-switch.mjs" >&2
    exit 1
  fi
  ACTUAL_SHA="$(sha256_of "$STAGED")"
  if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
    echo "[FAIL] SHA-256 checksum mismatch (expected ${EXPECTED_SHA}, got ${ACTUAL_SHA})" >&2
    exit 1
  fi
  echo "[OK] Verified SHA-256 (${ACTUAL_SHA})"
fi

check_target
mkdir -p "$BIN_DIR"
TMP_TARGET="$(mktemp "${BIN_DIR}/.gpt-switch-stage-XXXXXX")"
cp "$STAGED" "$TMP_TARGET"
chmod 755 "$TMP_TARGET"
if ! INSTALLED_VER="$(node "$TMP_TARGET" --version)"; then
  echo "[FAIL] Cannot run gpt-switch in ${BIN_DIR}. Choose a --bin-dir outside CommonJS packages." >&2
  exit 1
fi
case "$INSTALLED_VER" in
  "gpt-switch "*)
    ;;
  *)
    echo "[FAIL] Staged artifact failed --version verification: ${INSTALLED_VER}" >&2
    exit 1
    ;;
esac

mv -f "$TMP_TARGET" "$TARGET_PATH"
TMP_TARGET=""

echo "[OK] Installed ${INSTALLED_VER} to ${TARGET_PATH}"

case ":${PATH}:" in
  *":${BIN_DIR}:"*)
    ;;
  *)
    echo "[NOTE] ${BIN_DIR} is not in your PATH. Add this to your shell profile:"
    echo "  export PATH=\"${BIN_DIR}:\$PATH\""
    ;;
esac
