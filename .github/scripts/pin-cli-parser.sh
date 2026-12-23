#!/usr/bin/env bash
# @lezer/lr 1.4.14 rejects the undefined "json" dialect that Parcel's JSON parser requests, so a freshly
# installed aio CLI fails with "Undefined dialect json specified". Restore 1.4.13 inside the CLI.
# Remove this script and its workflow steps once a fresh aio CLI builds the app without it.
set -euo pipefail

version=1.4.13
sha256=07b262963f115d8a95569ba1a05d35f54ea712709e3505312b99a19f9d27c3a4
cli_root="$(dirname "$(dirname "$(readlink -f "$(command -v aio)")")")"
target="$cli_root/node_modules/@lezer/lr"
[ -f "$target/package.json" ] || { echo "::error::@lezer/lr not found in $cli_root"; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -sSfL -o "$tmp/lr.tgz" "https://registry.npmjs.org/@lezer/lr/-/lr-$version.tgz"
echo "$sha256  $tmp/lr.tgz" | sha256sum -c -

# The setup action installs the CLI with sudo, so its files may belong to root.
as_owner=(); [ -w "$target" ] || as_owner=(sudo)
"${as_owner[@]}" tar -xzf "$tmp/lr.tgz" -C "$target" --strip-components=1
grep -q "\"version\": \"$version\"" "$target/package.json"
echo "Pinned @lezer/lr $version in $target"
