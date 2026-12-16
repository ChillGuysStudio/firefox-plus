#!/usr/bin/env bash
# Packages a built Linux x86_64 Firefox Plus directory into:
#   - firefox-plus-<version>-linux-x86_64.tar.xz  (all Linux distros)
#   - firefox-plus_<version>_amd64.deb            (Ubuntu / Debian, if dpkg-deb exists)
#   - firefox-plus-<version>-1.x86_64.rpm         (Fedora, if rpmbuild exists)
set -euo pipefail

if [[ $# -lt 3 ]]; then
  echo "Usage: $0 <dist-firefox-dir> <version> <output-dir>" >&2
  exit 1
fi

SRC_DIR="$(cd "$1" && pwd)"
RAW_VERSION="$2"
VERSION="${RAW_VERSION#v}"
OUT_DIR="$(mkdir -p "$3" && cd "$3" && pwd)"

if [[ ! -x "$SRC_DIR/firefox" ]]; then
  echo "Error: $SRC_DIR/firefox not found or not executable" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

write_desktop_file() {
  local dest="$1"
  mkdir -p "$(dirname "$dest")"
  cat > "$dest" <<'EOF'
[Desktop Entry]
Version=1.0
Name=Firefox Plus
GenericName=Web Browser
Comment=Firefox with a native floating AI chat and quick answer tools
Exec=/usr/bin/firefox-plus %u
Icon=firefox-plus
Terminal=false
Type=Application
Categories=Network;WebBrowser;
MimeType=text/html;text/xml;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;
StartupNotify=true
StartupWMClass=firefox-nightly
EOF
}

install_icons() {
  local root="$1"
  local icon_dir="$SRC_DIR/browser/chrome/icons/default"
  for size in 16 32 48 64 128; do
    if [[ -f "$icon_dir/default${size}.png" ]]; then
      install -Dm644 "$icon_dir/default${size}.png" \
        "$root/usr/share/icons/hicolor/${size}x${size}/apps/firefox-plus.png"
    fi
  done
}

# 1. Portable tar.xz (Ubuntu, Debian, Fedora, Arch, etc.)
TAR_STAGE="$WORK_DIR/tar"
mkdir -p "$TAR_STAGE"
cp -a "$SRC_DIR" "$TAR_STAGE/firefox-plus"
tar -C "$TAR_STAGE" -cJf "$OUT_DIR/firefox-plus-${VERSION}-linux-x86_64.tar.xz" firefox-plus
echo "Created $OUT_DIR/firefox-plus-${VERSION}-linux-x86_64.tar.xz"

# 2. Debian / Ubuntu .deb
if command -v dpkg-deb >/dev/null 2>&1; then
  DEB_VERSION="${VERSION//-/.}"
  DEB_ROOT="$WORK_DIR/deb"
  mkdir -p "$DEB_ROOT/DEBIAN" "$DEB_ROOT/opt" "$DEB_ROOT/usr/bin"
  cp -a "$SRC_DIR" "$DEB_ROOT/opt/firefox-plus"
  ln -s /opt/firefox-plus/firefox "$DEB_ROOT/usr/bin/firefox-plus"
  write_desktop_file "$DEB_ROOT/usr/share/applications/firefox-plus.desktop"
  install_icons "$DEB_ROOT"

  INSTALLED_SIZE="$(du -sk "$DEB_ROOT/opt/firefox-plus" | awk '{print $1}')"
  cat > "$DEB_ROOT/DEBIAN/control" <<EOF
Package: firefox-plus
Version: ${DEB_VERSION}
Section: web
Priority: optional
Architecture: amd64
Installed-Size: ${INSTALLED_SIZE}
Depends: libasound2 | libasound2t64, libdbus-glib-1-2, libgtk-3-0 | libgtk-3-0t64, libpci3, libstdc++6, libx11-xcb1, libxt6 | libxt6t64
Maintainer: ChillGuysStudio <noreply@github.com>
Homepage: https://github.com/ChillGuysStudio/firefox-plus
Description: Firefox Plus web browser
 Firefox desktop browser with a native floating AI chat and quick answer tools.
EOF

  dpkg-deb --root-owner-group --build -Zxz "$DEB_ROOT" \
    "$OUT_DIR/firefox-plus_${DEB_VERSION}_amd64.deb"
  echo "Created $OUT_DIR/firefox-plus_${DEB_VERSION}_amd64.deb"
else
  echo "Skipping .deb (dpkg-deb not installed)"
fi

# 3. Fedora .rpm
if command -v rpmbuild >/dev/null 2>&1; then
  RPM_VERSION="${VERSION//-/_}"
  RPM_TOP="$WORK_DIR/rpmbuild"
  mkdir -p "$RPM_TOP"/{BUILD,BUILDROOT,RPMS,SOURCES,SPECS,SRPMS}

  STAGE="$WORK_DIR/rpm-stage"
  mkdir -p "$STAGE/opt" "$STAGE/usr/bin"
  cp -a "$SRC_DIR" "$STAGE/opt/firefox-plus"
  ln -s /opt/firefox-plus/firefox "$STAGE/usr/bin/firefox-plus"
  write_desktop_file "$STAGE/usr/share/applications/firefox-plus.desktop"
  install_icons "$STAGE"

  cat > "$RPM_TOP/SPECS/firefox-plus.spec" <<EOF
%define _build_id_links none
%define _binary_payload w2.xzdio
%define debug_package %{nil}

Name:           firefox-plus
Version:        ${RPM_VERSION}
Release:        1
Summary:        Firefox Plus web browser
License:        MPL-2.0
URL:            https://github.com/ChillGuysStudio/firefox-plus
AutoReqProv:    no
Requires:       gtk3, dbus-glib, alsa-lib, libXt, libX11-xcb, pciutils-libs

%description
Firefox desktop browser with a native floating AI chat and quick answer tools.

%install
cp -a "${STAGE}/." %{buildroot}/

%files
/opt/firefox-plus
/usr/bin/firefox-plus
/usr/share/applications/firefox-plus.desktop
/usr/share/icons/hicolor/*/apps/firefox-plus.png
EOF

  rpmbuild --define "_topdir $RPM_TOP" --target x86_64 -bb "$RPM_TOP/SPECS/firefox-plus.spec"
  cp "$RPM_TOP"/RPMS/x86_64/firefox-plus-*.rpm "$OUT_DIR/"
  echo "Created $(ls "$OUT_DIR"/firefox-plus-*.rpm)"
else
  echo "Skipping .rpm (rpmbuild not installed)"
fi
