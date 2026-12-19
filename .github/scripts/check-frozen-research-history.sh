#!/usr/bin/env bash
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
pin="$(sed -nE "s/^export const frozenV1Commit = '([0-9a-f]{40})';\$/\1/p" \
  "$root/evaluation/lib/tool-exposure/frozen-v1-source.mjs")"
if [[ ! "$pin" =~ ^[0-9a-f]{40}$ ]]; then
  printf '%s\n' 'Invalid frozen V1 source pin declaration.' >&2
  exit 1
fi

if [[ "$(git -C "$root" cat-file -t "$pin:src/main/plugins/research/role-tools.ts" 2>/dev/null)" != blob ]]; then
  printf 'Missing frozen research test source at %s. Use a full checkout in CI, or run:\n' "$pin" >&2
  printf '  git fetch --no-write-fetch-head --no-tags --depth=1 origin %s\n' "$pin" >&2
  exit 1
fi
printf 'Frozen research test source verified: %s\n' "$pin"
