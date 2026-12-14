#!/bin/sh
# Source installer. No sudo, IAM changes, global runtime replacement or client edits.
set -eu
umask 077

usage() {
  printf '%s\n' \
    'Install SHAPE from an exact trusted Git commit.' \
    '  ./install-shape.sh --source checkout --repository /path/to/clean/checkout' \
    '  ./install-shape.sh --source aws-samples --version FULL_40_CHARACTER_COMMIT' \
    '  ./install-shape.sh --source git --repository YOUR_AUTHORIZED_GIT_URL --version FULL_40_CHARACTER_COMMIT' \
    '' \
    'Options:' \
    '  --prefix ABSOLUTE_DIRECTORY  User-owned install root (default ~/.local/share/shape)' \
    '  --node ABSOLUTE_EXECUTABLE   Reuse supported Node 22.12+ or 24' \
    '  --allow-runtime-install     Permit private Node/uv/Python downloads if needed' \
    '  --managed-runtime          Use pinned private Node and uv even if available globally' \
    '' \
    'Verify this installer and the source commit through your trusted distribution channel.' \
    'The public AWS Samples channel is usable only after that repository is published.'
}
fail() { printf 'SHAPE INSTALL FAILED: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*" >&2; }
sample_notice='This is sample code, for non-production usage. You should work with your security and legal teams to meet your organizational security, regulatory and compliance requirements before deployment.'
source_kind=checkout
repository=
revision=
install_prefix="${HOME}/.local/share/shape"
requested_node=
allow_runtime=no
managed_runtime=no
while [ "$#" -gt 0 ]; do
  case "$1" in
    --source|--repository|--version|--prefix|--node)
      [ "$#" -ge 2 ] || fail "Missing value for $1."
      case "$1" in
        --source) source_kind=$2 ;;
        --repository) repository=$2 ;;
        --version) revision=$2 ;;
        --prefix) install_prefix=$2 ;;
        --node) requested_node=$2 ;;
      esac
      shift 2 ;;
    --allow-runtime-install) allow_runtime=yes; shift ;;
    --managed-runtime) managed_runtime=yes; shift ;;
    --help|-h) usage; exit 0 ;;
    *) fail "Unknown option $1. Run --help." ;;
  esac
done
case "$source_kind" in checkout|aws-samples|git) ;; *) fail "Choose checkout, aws-samples or git." ;; esac
case "$install_prefix" in /*) ;; *) fail "--prefix must be absolute." ;; esac
[ "$install_prefix" != "/" ] && [ "$install_prefix" != "$HOME" ] &&
  [ "$install_prefix" != "$PWD" ] || fail "Choose a dedicated installation directory."
[ ! -L "$install_prefix" ] || fail "The installation root cannot be a symbolic link."
for prerequisite in git curl tar mktemp; do
  command -v "$prerequisite" >/dev/null 2>&1 || fail "Install the prerequisite $prerequisite through your approved OS tooling."
done
if command -v shasum >/dev/null 2>&1; then
  checksum() { shasum -a 256 "$1" | awk '{print $1}'; }
elif command -v sha256sum >/dev/null 2>&1; then
  checksum() { sha256sum "$1" | awk '{print $1}'; }
else fail "Install shasum or sha256sum before continuing."
fi
case "$source_kind" in
  checkout)
    repository=${repository:-$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)}
    [ -d "$repository" ] || fail "Local source checkout does not exist."
    [ -z "$(git -C "$repository" status --porcelain)" ] ||
      fail "Local source is dirty. Use a reviewed clean commit; no private working files are copied."
    revision=${revision:-$(git -C "$repository" rev-parse HEAD)}
    ;;
  aws-samples)
    [ -z "$repository" ] || fail "The aws-samples source has a fixed repository. Use checkout for a partner fork."
    repository=https://github.com/aws-samples/sample-fde-shape-on-aws.git
    ;;
  git)
    [ -n "$repository" ] || fail "Provide the authorized Git URL using --repository. No internal endpoint is embedded in this sample."
    case "$repository" in ssh://*|git@*:*) ;; *) fail "Use your existing authenticated SSH Git URL. Do not put tokens in URLs." ;; esac
    ;;
esac
[ "${#revision}" -eq 40 ] || fail "--version must be a complete 40-character Git commit, not a moving branch or tag."
case "$revision" in *[!0-9a-f]*) fail "The commit must contain lowercase hexadecimal characters only." ;; esac
if [ "$source_kind" = checkout ]; then
  [ "$(git -C "$repository" rev-parse "$revision^{commit}")" = "$revision" ] ||
    fail "The exact local source commit could not be resolved."
fi
mkdir -p "$install_prefix"
install_prefix=$(CDPATH= cd -- "$install_prefix" && pwd -P)
[ "$install_prefix" != "/" ] && [ "$install_prefix" != "$HOME" ] &&
  [ "$install_prefix" != "$PWD" ] || fail "Choose a dedicated installation directory."
owned_directory() {
  [ ! -L "$1" ] &&
    [ -n "$(find "$1" -prune -type d -user "$(id -u)" ! -perm -0020 ! -perm -0002 -print)" ] ||
    fail "Installation directories must be owned by you and not writable by other users: $1"
}
owned_directory "$install_prefix"
install_lock="$install_prefix/.install-lock"
mkdir "$install_lock" 2>/dev/null || fail "Another install is running, or a prior lock needs inspection: $install_lock"
stage=
cleanup() {
  status=$?
  rmdir "$install_lock" 2>/dev/null || true
  if [ "$status" -ne 0 ] && [ -n "$stage" ]; then
    say "The previous active installation was not replaced. Private diagnostic files remain in $stage."
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir -p "$install_prefix/releases" "$install_prefix/bin" "$install_prefix/cache/uv" "$install_prefix/toolchain/python"
for directory in releases bin cache cache/uv toolchain toolchain/python; do
  owned_directory "$install_prefix/$directory"
done
release="$install_prefix/releases/$revision"
if [ -e "$release" ] || [ -L "$release" ]; then
  owned_directory "$release"
  [ -x "$release/bin/node" ] &&
    [ -f "$release/source/.shape-installation.json" ] ||
    fail "This release is incomplete. Inspect it before retrying; it was not overwritten."
  "$release/bin/node" "$release/source/scripts/finalize-installation.mjs" \
    "$release" "$release" "$install_prefix" "$revision" ||
    fail "The existing release failed verification. It was not overwritten."
  say "This exact SHAPE release is installed: $install_prefix/bin/shape"
  say "$sample_notice"
  exit 0
fi
stage=$(mktemp -d "$install_prefix/.install-XXXXXXXX")
mkdir "$stage/source" "$stage/bin" "$stage/toolchain"
say "Preparing exact SHAPE source $revision. This creates no AWS resources."
if [ "$source_kind" = checkout ]; then
  git -C "$repository" archive --format=tar "$revision" > "$stage/source.tar"
else
  git init -q "$stage/acquisition"
  git -C "$stage/acquisition" -c protocol.ext.allow=never fetch --depth=1 "$repository" "$revision" > "$stage/source-fetch.log" 2>&1 ||
    fail "Could not fetch the exact source revision. Check source publication/authentication. See the private source-fetch.log."
  [ "$(git -C "$stage/acquisition" rev-parse FETCH_HEAD)" = "$revision" ] ||
    fail "Fetched source did not match the requested immutable commit."
  git -C "$stage/acquisition" archive --format=tar FETCH_HEAD > "$stage/source.tar"
fi
tar -xf "$stage/source.tar" -C "$stage/source"
[ -f "$stage/source/packages/cli/src/setup.ts" ] &&
  [ -f "$stage/source/package-lock.json" ] ||
  fail "The selected commit does not contain the guided installer implementation."
[ -z "$(find "$stage/source" -type l -print -quit)" ] ||
  fail "Source delivery contains symbolic links. Inspect the selected release."
download() {
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --tlsv1.2 --connect-timeout 15 --max-time 180 --retry 2 "$1" --output "$2"
  [ "$(checksum "$2")" = "$3" ] || fail "Download checksum mismatch. Nothing from that archive was executed."
}
consent_runtime() {
  if [ "$allow_runtime" != yes ]; then
    [ -t 0 ] || fail "Private prerequisite downloads require --allow-runtime-install in a noninteractive session."
    printf 'Allow private runtime/prerequisite downloads, without replacing system software? [y/N] ' >&2
    read -r response
    case "$response" in y|Y|yes) allow_runtime=yes ;; *) fail "Runtime installation declined." ;; esac
  fi
}
supported_node() {
  "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit((a===22&&b>=12)||a===24?0:1)' >/dev/null 2>&1
}
selected_node=$requested_node
if [ -z "$selected_node" ] && [ "$managed_runtime" != yes ]; then
  selected_node=$(command -v node || true)
fi
if [ -n "$selected_node" ] && [ "$managed_runtime" != yes ]; then
  case "$selected_node" in /*) ;; *) fail "The selected Node executable must be absolute." ;; esac
  supported_node "$selected_node" || selected_node=
fi
case "$(uname -s):$(uname -m)" in
  Darwin:arm64)
    node_target=darwin-arm64
    node_hash=e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d
    uv_target=aarch64-apple-darwin
    uv_hash=14b459d51ea2e71eeba28c45a268c922bdf8607fc6455e3f40b4e082895d160d ;;
  Darwin:x86_64)
    node_target=darwin-x64
    node_hash=c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422
    uv_target=x86_64-apple-darwin
    uv_hash=2a26ea71bbeff1c7e12c2cc40245c96a041deff276bc921e7038e304d5d3e04c ;;
  Linux:aarch64)
    node_target=linux-arm64
    node_hash=8bd3dc69eee8f3f226315a80d7d1d4faccf217a4c8fae500168ac2e38f3bdba3
    uv_target=aarch64-unknown-linux-gnu
    uv_hash=d58030acd26159499ac82f32da12d1b3c12a3a1bfc414232d9082070c03e128d ;;
  Linux:x86_64)
    node_target=linux-x64
    node_hash=c54118104acc524633b5abe106bbf44a53126ec8b4e5fa105cb92b5d7de8a1a1
    uv_target=x86_64-unknown-linux-gnu
    uv_hash=8681d8921e7d520fb368991dcf5f9c1905b80f5bf2a265a0ed085c8d8e342477 ;;
  *) fail "This installer supports macOS and glibc Linux on arm64/x64 only. Native Windows and musl Linux are not supported." ;;
esac
if [ "$(uname -s)" = Linux ]; then
  getconf GNU_LIBC_VERSION >/dev/null 2>&1 || fail "This release requires glibc Linux, not musl."
fi
if [ -z "$selected_node" ] || [ "$managed_runtime" = yes ] || ! command -v npm >/dev/null 2>&1; then
  consent_runtime
  say "Installing checksum-pinned Node 22.23.5 privately."
  download "https://nodejs.org/dist/v22.23.5/node-v22.23.5-$node_target.tar.gz" "$stage/node.tar.gz" "$node_hash"
  mkdir "$stage/toolchain/node"
  tar -xzf "$stage/node.tar.gz" --strip-components=1 -C "$stage/toolchain/node"
  ln -s ../toolchain/node/bin/node "$stage/bin/node"
  selected_node="$stage/toolchain/node/bin/node"
  npm_bootstrap="$stage/toolchain/node/bin/npm"
else
  ln -s "$selected_node" "$stage/bin/node"
  npm_bootstrap=$(command -v npm)
fi
supported_node "$stage/bin/node" || fail "The prepared runtime failed its compatibility check."
uvx_path=$(command -v uvx || true)
uv_path=$(command -v uv || true)
if [ -z "$uvx_path" ] || [ -z "$uv_path" ] || [ "$managed_runtime" = yes ]; then
  consent_runtime
  say "Installing checksum-pinned uv 0.12.6 privately."
  download "https://github.com/astral-sh/uv/releases/download/0.12.6/uv-$uv_target.tar.gz" "$stage/uv.tar.gz" "$uv_hash"
  mkdir "$stage/toolchain/uv"
  tar -xzf "$stage/uv.tar.gz" --strip-components=1 -C "$stage/toolchain/uv"
  ln -s ../toolchain/uv/uvx "$stage/bin/uvx"
  ln -s ../toolchain/uv/uv "$stage/bin/uv"
else
  ln -s "$uvx_path" "$stage/bin/uvx"
  ln -s "$uv_path" "$stage/bin/uv"
fi
export PATH="$stage/bin:$PATH"
export UV_CACHE_DIR="$install_prefix/cache/uv"
export UV_PYTHON_INSTALL_DIR="$install_prefix/toolchain/python"
say "Preparing pinned npm and the locked SHAPE dependencies. Details are in the private build log."
"$npm_bootstrap" install --prefix "$stage/toolchain/npm" --ignore-scripts --no-audit --no-fund \
  --registry=https://registry.npmjs.org npm@10.9.8 > "$stage/build.log" 2>&1 ||
  fail "Could not prepare pinned npm. See build.log."
ln -s ../toolchain/npm/node_modules/npm/bin/npm-cli.js "$stage/bin/npm"
(
  cd "$stage/source"
  npm ci --no-audit --no-fund
  npm run build:shape
  npm run build:infra
) >> "$stage/build.log" 2>&1 || fail "The locked source build failed. See build.log; the previous installation is preserved."
say "Preparing AWS's official Registry proxy and its Python prerequisites."
# Probe the private cache without network or Python downloads before requesting consent.
if ! UV_PYTHON_DOWNLOADS=never "$stage/bin/uvx" --offline --from mcp-proxy-for-aws-cli==1.8.0 --python 3.12 mcp-proxy-for-aws --help \
  > "$stage/proxy-prepare.log" 2>&1; then
  # Python may need to be prepared by uv. This never authorizes AWS writes.
  consent_runtime
  "$stage/bin/uvx" --from mcp-proxy-for-aws-cli==1.8.0 --python 3.12 mcp-proxy-for-aws --help \
    >> "$stage/proxy-prepare.log" 2>&1 || fail "Official Registry proxy preparation failed. See proxy-prepare.log."
fi
UV_PYTHON_DOWNLOADS=never "$stage/bin/uvx" --offline --from mcp-proxy-for-aws-cli==1.8.0 --python 3.12 mcp-proxy-for-aws --help \
  >> "$stage/proxy-prepare.log" 2>&1 || fail "The official proxy cannot start from the prepared offline cache."
"$stage/bin/node" "$stage/source/scripts/finalize-installation.mjs" "$stage" "$release" "$install_prefix" "$revision" ||
  fail "Installation verification/activation failed. The previous active installation is preserved."
say "SHAPE installed at $install_prefix/bin/shape"
say "Add this directory to PATH if needed: $install_prefix/bin"
say "Next: shape configure"
say "The guided setup can create your AWS environment after showing the changes and asking for approval."
say "$sample_notice"
