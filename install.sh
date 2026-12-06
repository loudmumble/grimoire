#!/usr/bin/env bash
set -euo pipefail

if [ "${EUID:-$(id -u)}" -eq 0 ]; then
  echo "Do not run install.sh as root (avoid 'sudo ./install.sh')." >&2
  echo "Run './install.sh' as your normal user; it uses sudo only for system package installs." >&2
  exit 1
fi

APP_NAME="grimoire"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BOLD='\033[1m'
RESET='\033[0m'

ok()   { echo -e "${GREEN}✓${RESET} $*"; }
warn() { echo -e "${YELLOW}⚠${RESET}  $*"; }
err()  { echo -e "${RED}✗${RESET}  $*" >&2; }
step() { echo -e "\n${BOLD}[${1}]${RESET} ${2}"; }

detect_distro() {
  if [ -f /etc/os-release ]; then
    . /etc/os-release
    case "${ID:-}" in
      arch|manjaro|endeavouros|garuda) echo "arch" ;;
      debian|ubuntu|kali|linuxmint|pop|raspbian|deepin) echo "debian" ;;
      fedora) echo "fedora" ;;
      opensuse*|sles) echo "suse" ;;
      alpine) echo "alpine" ;;
      centos|rhel|rocky|almalinux) echo "rhel" ;;
      void) echo "void" ;;
      gentoo) echo "gentoo" ;;
      nixos) echo "nixos" ;;
      android) echo "android" ;;
      *)
        case "${ID_LIKE:-}" in
          *arch*)   echo "arch" ;;
          *debian*) echo "debian" ;;
          *rhel*)   echo "rhel" ;;
          *suse*)   echo "suse" ;;
          *)        echo "unknown" ;;
        esac
        ;;
    esac
  else
    echo "unknown"
  fi
}

# Node.js and Rust are only installed from the distro when they are missing.
# If they already exist (nvm, NodeSource, rustup, ...), the distro packages are
# skipped: installing them on top can conflict (e.g. Debian's `npm` package vs
# a NodeSource `nodejs`) or shadow the newer toolchain that is already set up.
# $1 = distro package names for Node.js + npm, $2 = for Rust + cargo.
toolchain_pkgs() {
  local pkgs=""
  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    pkgs="$pkgs $1"
  fi
  if ! command -v cargo >/dev/null 2>&1 || ! command -v rustc >/dev/null 2>&1; then
    pkgs="$pkgs $2"
  fi
  echo "$pkgs"
}

install_deps_arch() {
  # shellcheck disable=SC2046
  sudo pacman -S --needed --noconfirm \
    $(toolchain_pkgs "nodejs npm" "rust") base-devel electron \
    git sqlite wl-clipboard
}

install_deps_debian() {
  sudo apt update -qq
  # shellcheck disable=SC2046
  sudo apt install -y \
    $(toolchain_pkgs "nodejs npm" "rustc cargo") build-essential python3 \
    libsqlite3-dev libssl-dev \
    git wl-clipboard
}

install_deps_fedora() {
  # shellcheck disable=SC2046
  sudo dnf install -y \
    $(toolchain_pkgs "nodejs npm" "rust cargo") gcc \
    sqlite-devel openssl-devel \
    git
}

install_deps_suse() {
  # shellcheck disable=SC2046
  sudo zypper install -y \
    $(toolchain_pkgs "nodejs npm" "rust cargo") gcc \
    sqlite3-devel libopenssl-devel \
    git
}

install_deps_rhel() {
  # shellcheck disable=SC2046
  sudo yum install -y \
    $(toolchain_pkgs "nodejs npm" "rust cargo") gcc \
    sqlite-devel openssl-devel \
    git
}

install_deps_alpine() {
  # shellcheck disable=SC2046
  sudo apk add \
    $(toolchain_pkgs "nodejs npm" "rust cargo") gcc \
    sqlite-dev openssl-dev \
    git make
}

install_deps_void() {
  # shellcheck disable=SC2046
  sudo xbps-install -S \
    $(toolchain_pkgs "nodejs npm" "rust cargo") gcc \
    sqlite-devel openssl-devel \
    git make
}

install_deps() {
  local distro="$1"
  case "$distro" in
    arch)   install_deps_arch ;;
    debian) install_deps_debian ;;
    fedora) install_deps_fedora ;;
    suse)   install_deps_suse ;;
    rhel)   install_deps_rhel ;;
    alpine) install_deps_alpine ;;
    void)   install_deps_void ;;
    *)      warn "Unsupported distro for auto-deps. Install manually: nodejs, npm, rust, cargo, git, sqlite"; return 0 ;;
  esac
}

step 1 "Detecting distribution"
DISTRO=$(detect_distro)
if [ "$DISTRO" = "unknown" ]; then
  err "Could not detect a supported distribution."
  err "Supported: Arch, Debian/Ubuntu/Kali, Fedora, openSUSE, Alpine, RHEL, Void"
  exit 1
fi
ok "Detected: $DISTRO"

step 2 "Installing system dependencies"
install_deps "$DISTRO"
ok "Dependencies installed"

step 3 "Building $APP_NAME"
# Electron 45, @electron/rebuild 4 and Vitest 5 all declare engines
# node >=22.12 (Capacitor CLI 8 needs >=22). Older Node fails later with
# confusing errors, so stop here with a clear one.
MIN_NODE="22.12"
if ! command -v node >/dev/null 2>&1; then
  err "Node.js not found after dependency install. Install Node.js ${MIN_NODE}+ and re-run."
  exit 1
fi
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=12)?0:1)'; then
  err "Node.js $(node --version) is too old — $APP_NAME needs Node.js ${MIN_NODE}+."
  err "Install a newer Node.js (https://nodejs.org or NodeSource setup_22.x) and re-run."
  exit 1
fi
ok "Node.js $(node --version)"

npm install 2>&1 | tail -3
ok "npm install complete"

make build-all 2>&1 | tail -5
ok "Build complete"

step 4 "Packaging"
make package 2>&1 | tail -10

# Do not report success unless electron-builder actually produced a binary.
shopt -s nullglob
ARTIFACTS=(release/*.AppImage release/*.deb)
shopt -u nullglob
if [ "${#ARTIFACTS[@]}" -eq 0 ]; then
  err "Packaging finished but no .AppImage or .deb was produced in release/."
  err "Re-run to see the full output: make package"
  exit 1
fi
for artifact in "${ARTIFACTS[@]}"; do
  if [ ! -s "$artifact" ]; then
    err "Empty artifact: $artifact"
    exit 1
  fi
  ok "Built ${artifact} ($(du -h "$artifact" | cut -f1))"
done

step 5 "Installing system-wide (optional)"
echo ""
DEB_PKG="$(ls -t release/*.deb 2>/dev/null | head -1 || true)"
APPIMAGE="$(ls -t release/*.AppImage 2>/dev/null | head -1 || true)"
case "$DISTRO" in
  debian)
    # The generated .deb is self-contained (bundles Electron). Do NOT use
    # `make install-system`, whose launcher runs `exec electron …` — Debian
    # has no system `electron`, so that path would be broken here.
    if [ -n "$DEB_PKG" ]; then
      read -rp "Install ${DEB_PKG##*/} system-wide via apt? [y/N] " confirm
      if [[ "$confirm" =~ ^[Yy]$ ]]; then
        sudo apt install -y "./$DEB_PKG"
        ok "Installed — launch with: $APP_NAME"
      else
        echo "Skipped. Install later: sudo apt install ./$DEB_PKG"
      fi
    else
      warn "No .deb found in release/ — re-run: make package-linux"
    fi
    ;;
  arch)
    # Canonical Arch path is the bundled PKGBUILD (also self-contained).
    echo "On Arch, install via the bundled PKGBUILD:"
    echo "    makepkg -si"
    [ -n "$APPIMAGE" ] && echo "Or run the self-contained AppImage: ./$APPIMAGE"
    ;;
  *)
    if [ -n "$APPIMAGE" ]; then
      echo "Run the self-contained AppImage: chmod +x ./$APPIMAGE && ./$APPIMAGE"
    else
      echo "Build packages first: make package-linux"
    fi
    ;;
esac

echo ""
echo -e "${BOLD}${GREEN}══════════════════════════════════════════${RESET}"
echo -e "${BOLD}${GREEN}  $APP_NAME ready!${RESET}"
echo -e "${BOLD}${GREEN}══════════════════════════════════════════${RESET}"
echo ""
echo "  Build:          make build-all"
echo "  Package:        make package-linux   (AppImage + .deb in release/)"
echo "  AppImage only:  make appimage"
echo "  Debian install: sudo apt install ./release/*.deb"
echo "  Arch install:   makepkg -si"
echo ""
