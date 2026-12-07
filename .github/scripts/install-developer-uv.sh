#!/usr/bin/env bash
# Install the macOS arm64 developer uv from the repository lock into this job only.
set -euo pipefail
lock="${GITHUB_WORKSPACE:?}/resources/research-runtime/python-tools.lock.json"
dir="$(mktemp -d "${RUNNER_TEMP:?}/roc-developer-uv.XXXXXXXX")"
cd "$dir"
trap 'rm -f uv.tar.gz' EXIT
pin() { node -p 'require(process.argv[1]).uv[process.argv[2]]' "$lock" "$1"; }
check() { printf '%s  %s\n' "$(pin "$1")" "$2" | shasum -a 256 -c -; }

curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --retry 2 --max-time 120 --output uv.tar.gz -- "$(pin url)"
check sha256 uv.tar.gz
# Stream exactly the locked member; do not unpack archive paths into the runner.
tar -xOzf uv.tar.gz -- "$(pin member)" > uv
check binarySha256 uv
chmod 0755 uv
printf '%s\n' "$dir" >> "${GITHUB_PATH:?}"
