# Maintainer: LoudMumble <contact@loudmumble.com>
pkgname=grimoire
pkgver=1.2.3
pkgrel=1
pkgdesc="Local-first markdown knowledge base"
arch=('x86_64')
url="https://github.com/loudmumble/grimoire"
license=('AGPL-3.0-or-later')
depends=('sqlite' 'nss' 'alsa-lib' 'gtk3' 'libnotify' 'libpulse' 'libxss' 'libxtst')
optdepends=('wl-clipboard: screenshot/image paste on Wayland (provides wl-paste)')
# nodejs must be >= 22.12 (Electron 45, @electron/rebuild 4, Vitest 5).
# python is needed by node-gyp when native modules are rebuilt for Electron.
makedepends=('rust' 'cargo' 'npm' 'nodejs' 'base-devel' 'openssl' 'python')
# !strip / !debug: the payload is a prebuilt Electron runtime plus prebuilt
#   native addons; stripping them gains nothing and can break them.
# !lto: makepkg's -flto CFLAGS break the C code compiled inside Rust crates
#   (rusqlite's bundled SQLite, rustls' crypto backend) at link time.
options=('!strip' '!debug' '!lto')

# Built in place from the repository checkout (no source=() tarball), so the
# version always comes from package.json and cannot drift from the app.
pkgver() {
  cd "$startdir"
  grep -m1 '"version"' package.json | sed -E 's/.*"version"[^"]*"([^"]+)".*/\1/' | tr '-' '_'
}

build() {
  cd "$startdir"
  npm install
  npm run build:all
  npx electron-builder --linux dir -c.linux.target=dir
}

package() {
  cd "$startdir"
  if [ ! -x release/linux-unpacked/grimoire ]; then
    echo "release/linux-unpacked/grimoire not found — electron-builder did not produce the app" >&2
    return 1
  fi
  mkdir -p "$pkgdir/usr/lib/grimoire"
  cp -r release/linux-unpacked/* "$pkgdir/usr/lib/grimoire/"

  install -Dm755 <(cat << 'EOF'
#!/usr/bin/env bash
export ELECTRON_DISABLE_GPU=1
exec /usr/lib/grimoire/grimoire "$@"
EOF
  ) "$pkgdir/usr/bin/grimoire"

  install -Dm644 packaging/grimoire.desktop "$pkgdir/usr/share/applications/grimoire.desktop"
  install -Dm644 public/grimoire.svg "$pkgdir/usr/share/icons/hicolor/scalable/apps/grimoire.svg"
  install -Dm644 public/grimoire.svg "$pkgdir/usr/share/pixmaps/grimoire.svg"
  install -Dm644 LICENSE "$pkgdir/usr/share/licenses/grimoire/LICENSE"
}
