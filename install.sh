#!/bin/sh
# Install Baton: curl -fsSL https://raw.githubusercontent.com/k6w/baton/main/install.sh | sh
#
#   BATON_VERSION=0.2.0   install that version (default: latest release)
#   BATON_INSTALL_DIR=…   where the binary goes (default: ~/.local/bin)
#   BATON_REPO=owner/name GitHub repository to download from
#   BATON_DICTATION=yes|no  install voice dictation, or don't, without being asked. The same as flags:
#                         curl … | sh -s -- --dictation      (or --no-dictation)
#   BATON_DOWNLOAD_BASE=… mirror holding v<version>/<archive> and v<version>/SHA256SUMS
#
# Downloads the release archive for this OS/CPU from GitHub, verifies its SHA-256 against the
# release's SHA256SUMS, and puts `baton` on your PATH. Then it asks whether to download voice
# dictation too (with no terminal to ask on, it doesn't). Nothing else is touched.
set -eu

REPO="${BATON_REPO:-k6w/baton}"
DIR="${BATON_INSTALL_DIR:-$HOME/.local/bin}"
VERSION="${BATON_VERSION:-}"

say() { printf '%s\n' "$*"; }
die() { printf 'baton install: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

voice="${BATON_DICTATION:-}"
for arg in "$@"; do
  case "$arg" in
    --dictation) voice=yes ;;
    --no-dictation) voice=no ;;
    *) die "unknown option: $arg (there are --dictation and --no-dictation)" ;;
  esac
done
case "$voice" in
  "") ;;
  1 | [Yy] | [Yy][Ee][Ss] | [Tt][Rr][Uu][Ee]) voice=yes ;;
  0 | [Nn] | [Nn][Oo] | [Ff][Aa][Ll][Ss][Ee]) voice=no ;;
  *) die "BATON_DICTATION must be yes or no, not: $voice" ;;
esac

fetch() { # url → stdout
  if have curl; then curl -fsSL --retry 3 "$1"
  elif have wget; then wget -qO- "$1"
  else die "needs curl or wget"; fi
}

os=$(uname -s)
arch=$(uname -m)
case "$os" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  MINGW* | MSYS* | CYGWIN*) die "on Windows, run this in PowerShell instead:  irm https://k6w.github.io/baton/install.ps1 | iex" ;;
  *) die "unsupported OS: $os" ;;
esac
case "$arch" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) die "unsupported CPU: $arch" ;;
esac
# Apple Silicon running this shell under Rosetta: get the native build
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then arch=arm64; fi
target="$os-$arch"
# musl (Alpine): only x64 has a musl build
if [ "$os" = linux ] && { [ -f /etc/alpine-release ] || ldd --version 2>&1 | grep -qi musl; }; then
  [ "$arch" = x64 ] || die "no musl build for $arch yet"
  target="linux-x64-musl"
  musl_note="Alpine: baton needs  apk add libstdc++ libgcc"
fi

if [ -z "$VERSION" ]; then
  # releases/latest redirects to .../tag/vX.Y.Z: no API call, so no API rate limit
  if have curl; then
    VERSION=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" 2>/dev/null | sed -n 's#.*/tag/v\{0,1\}##p')
  fi
  if [ -z "$VERSION" ]; then
    VERSION=$(fetch "https://api.github.com/repos/$REPO/releases/latest" | sed -n 's/.*"tag_name": *"v\{0,1\}\([^"]*\)".*/\1/p' | head -n1)
  fi
  [ -n "$VERSION" ] || die "could not find the latest release of $REPO"
fi
VERSION=${VERSION#v}
base="${BATON_DOWNLOAD_BASE:-https://github.com/$REPO/releases/download}/v$VERSION"
archive="baton-$target.tar.gz"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM
say "Downloading Baton $VERSION ($target)…"
fetch "$base/$archive" >"$tmp/$archive" || die "download failed: $base/$archive"
fetch "$base/SHA256SUMS" >"$tmp/SHA256SUMS" || die "download failed: $base/SHA256SUMS"

want=$(grep " $archive\$" "$tmp/SHA256SUMS" | cut -d' ' -f1)
[ -n "$want" ] || die "$archive is not listed in SHA256SUMS"
if have sha256sum; then got=$(sha256sum "$tmp/$archive" | cut -d' ' -f1)
elif have shasum; then got=$(shasum -a 256 "$tmp/$archive" | cut -d' ' -f1)
else die "needs sha256sum or shasum to verify the download"; fi
[ "$got" = "$want" ] || die "checksum mismatch for $archive (expected $want, got $got)"

tar -xzf "$tmp/$archive" -C "$tmp"
mkdir -p "$DIR"
# replace atomically: a running baton keeps its old inode
cp "$tmp/baton-$target/baton" "$DIR/.baton.new"
chmod 755 "$DIR/.baton.new"
mv -f "$DIR/.baton.new" "$DIR/baton"

say "Installed baton $VERSION → $DIR/baton"
[ -n "${musl_note:-}" ] && say "$musl_note"

# Voice dictation is optional and nothing below may fail the install. Baton itself downloads it and remembers
# a no. Its input is never ours: under `curl | sh` that is the rest of this script.
baton() { "$DIR/baton" "$@" </dev/null; }
add_voice="baton dictation install"
voice_size=""
ask_voice() { # sets voice to yes or no; leaves it empty when there is nobody to ask
  [ -z "${CI:-}" ] && (: </dev/tty >/dev/tty) 2>/dev/null || return 0
  trap 'say ""; exit 130' INT
  while [ -z "$voice" ]; do
    printf 'Install voice dictation (%s MB, runs on this computer)? [Y/n] ' "$voice_size" >/dev/tty
    IFS= read -r reply </dev/tty || { say ""; break; }
    case "$reply" in
      "" | [Yy] | [Yy][Ee][Ss]) voice=yes ;;
      [Nn] | [Nn][Oo]) voice=no ;;
    esac
  done
  trap 'rm -rf "$tmp"' INT
}
setup_voice() {
  # an older version has no such command and would take its words for a task
  case "$(baton --help 2>/dev/null || true)" in *"baton dictation"*) ;; *) return 0 ;; esac
  state=$(baton dictation --short 2>/dev/null || true)
  voice_size=${state#* }
  case "$state" in
    "missing "*) [ -n "$voice" ] || { say ""; ask_voice; } ;;
    "declined "*) ;; # they said no before: only a flag changes that
    *) [ "$voice" = yes ] || return 0 ;;
  esac
  case "$voice" in
    yes) baton dictation install --yes || say "Voice dictation was not installed; Baton itself is. To try again:  $add_voice" ;;
    no) baton dictation skip || true ;;
    *) say "Voice dictation is not installed. To add it ($voice_size MB):  $add_voice" ;;
  esac
}
setup_voice
case ":$PATH:" in
  *":$DIR:"*) ;;
  *)
    say ""
    say "$DIR is not on your PATH. Add it:"
    say "  echo 'export PATH=\"$DIR:\$PATH\"' >> ~/.$(basename "${SHELL:-sh}")rc"
    ;;
esac
say ""
say "Next: cd into a project and run  baton"
say "      (baton doctor shows which agents it found)"
