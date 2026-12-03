#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SKIP_BUILD=false
for arg in "$@"; do
  case "$arg" in
    --skip-build)
      SKIP_BUILD=true
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      exit 1
      ;;
  esac
done

PUBLISHER="${PUBLISHER:-${NOSTR_PUBLISHER:-npub1g3vdg46zq7xpkmtdnta7l8u9684zd2p4e9wrp3xd7wv4xk7vq03svh653x}}"
VERSION="${VERSION:-$(node -p "require('./src-tauri/tauri.conf.json').version")}"
BINARY_PATH="${BINARY_PATH:-src-tauri/target/release/post}"
OUT_DIR="${OUT_DIR:-dist/npack}"
REPO_URL="${REPO_URL:-}"
COMMIT_SHA="${COMMIT_SHA:-$(git rev-parse HEAD 2>/dev/null || echo "")}"
ARTIFACT="post-${VERSION}-linux-x86_64.npk"
MANIFEST_OUT="$OUT_DIR/post-${VERSION}.manifest.json"

if [ "$SKIP_BUILD" = false ]; then
  if command -v pnpm >/dev/null 2>&1; then
    pnpm build
  else
    ./node_modules/.bin/next build
  fi
  cargo build --release --manifest-path src-tauri/Cargo.toml
fi

if [ ! -x "$BINARY_PATH" ]; then
  echo "Expected release binary at $BINARY_PATH" >&2
  exit 1
fi

STAGE_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$STAGE_DIR"
}
trap cleanup EXIT

mkdir -p \
  "$STAGE_DIR/bin" \
  "$STAGE_DIR/.npack" \
  "$STAGE_DIR/share/applications" \
  "$STAGE_DIR/share/icons/hicolor/128x128/apps" \
  "$STAGE_DIR/share/metainfo" \
  "$OUT_DIR"

install -m 0755 "$BINARY_PATH" "$STAGE_DIR/bin/post"
cp flatpak/app.nostr.post.desktop "$STAGE_DIR/share/applications/"
cp flatpak/app.nostr.post.png "$STAGE_DIR/share/icons/hicolor/128x128/apps/"
cp flatpak/app.nostr.post.metainfo.xml "$STAGE_DIR/share/metainfo/"

runtime_requires="$(
  npack inspect "$BINARY_PATH" \
    | awk '/^needed: / { sub(/^needed: /, ""); print }' \
    | jq -R -s 'split("\n") | map(select(length > 0))'
)"

jq -n \
  --arg publisher "$PUBLISHER" \
  --arg name "post" \
  --arg version "$VERSION" \
  --arg artifact "$ARTIFACT" \
  --argjson runtime_requires "$runtime_requires" \
  --arg repo "$REPO_URL" \
  --arg commit "$COMMIT_SHA" \
  '{
    publisher: $publisher,
    name: $name,
    version: $version,
    artifact: $artifact,
    sha256: "",
    dependencies: [],
    conflicts: [],
    repo: (if ($repo | length) > 0 then $repo else null end),
    commit: (if ($commit | length) > 0 then $commit else null end),
    os: "linux",
    arch: "x86_64",
    format: "npk",
    runtime_requires: $runtime_requires,
    provides: [],
    post_install: [],
    app: {
      summary: "Private messaging for Nostr",
      description: "Post is a Nostr-based, email-styled private messaging and productivity suite featuring NIP-17 direct messages with NIP-44 encryption, relay health monitoring, Blossom Drive, Calendar, Notes, Tasks, and Contacts.",
      homepage: "https://github.com/imattau/post",
      license: "LicenseRef-proprietary",
      categories: ["Network", "Chat", "Email"],
      icon: "share/icons/hicolor/128x128/apps/app.nostr.post.png",
      screenshots: [],
      desktop_file: "share/applications/app.nostr.post.desktop",
      release_date: null,
      install_inputs: []
    }
  }' > "$STAGE_DIR/.npack/manifest.json"

npack pack "$STAGE_DIR" --output "$OUT_DIR/$ARTIFACT"
npack manifest "$OUT_DIR/$ARTIFACT" --output "$MANIFEST_OUT"
sha256sum "$OUT_DIR/$ARTIFACT" > "$OUT_DIR/SHA256SUMS"
npack verify "$MANIFEST_OUT"

echo "Built $OUT_DIR/$ARTIFACT"
echo "Manifest: $MANIFEST_OUT"
