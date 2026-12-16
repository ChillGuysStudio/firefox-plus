#!/usr/bin/env bash
# Packages a built Linux x86_64 Firefox directory into:
#   - firefox-<version>-linux-x86_64.tar.xz  (all Linux distros)
#   - firefox_<version>_amd64.deb            (Ubuntu / Debian, if dpkg-deb exists)
#   - firefox-<version>-1.x86_64.rpm         (Fedora, if rpmbuild exists)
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
Name=Firefox
GenericName=Web Browser
Comment=Browse the World Wide Web
Exec=/opt/firefox/firefox %u
Icon=/opt/firefox/browser/chrome/icons/default/default128.png
Terminal=false
Type=Application
Categories=Network;WebBrowser;
MimeType=text/html;text/xml;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;
StartupNotify=true
StartupWMClass=firefox
EOF
}

# 1. Portable tar.xz (Ubuntu, Debian, Fedora, Arch, etc.)
TAR_STAGE="$WORK_DIR/tar"
mkdir -p "$TAR_STAGE"
cp -a "$SRC_DIR" "$TAR_STAGE/firefox"
tar -C "$TAR_STAGE" -cJf "$OUT_DIR/firefox-${VERSION}-linux-x86_64.tar.xz" firefox
echo "Created $OUT_DIR/firefox-${VERSION}-linux-x86_64.tar.xz"

# 2. Debian / Ubuntu .deb
if command -v dpkg-deb >/dev/null 2>&1; then
  DEB_VERSION="${VERSION//-/.}"
  DEB_ROOT="$WORK_DIR/deb"
  mkdir -p "$DEB_ROOT/DEBIAN" "$DEB_ROOT/opt"
  cp -a "$SRC_DIR" "$DEB_ROOT/opt/firefox"
  write_desktop_file "$DEB_ROOT/usr/share/applications/firefox-browser.desktop"

  INSTALLED_SIZE="$(du -sk "$DEB_ROOT/opt/firefox" | awk '{print $1}')"
  cat > "$DEB_ROOT/DEBIAN/control" <<EOF
Package: firefox-browser
Version: ${DEB_VERSION}
Section: web
Priority: optional
Architecture: amd64
Installed-Size: ${INSTALLED_SIZE}
Depends: libasound2 | libasound2t64, libdbus-glib-1-2, libgtk-3-0 | libgtk-3-0t64, libpci3, libstdc++6, libx11-xcb1, libxt6 | libxt6t64
Maintainer: Mozilla <noreply@github.com>
Homepage: https://www.mozilla.org/firefox/
Description: Firefox Web Browser
 Firefox web browser.
EOF

  dpkg-deb --root-owner-group --build -Zxz "$DEB_ROOT" \
    "$OUT_DIR/firefox_${DEB_VERSION}_amd64.deb"
  echo "Created $OUT_DIR/firefox_${DEB_VERSION}_amd64.deb"
else
  echo "Skipping .deb (dpkg-deb not installed)"
fi

# 3. Fedora .rpm
if command -v rpmbuild >/dev/null 2>&1; then
  RPM_VERSION="${VERSION//-/_}"
  RPM_TOP="$WORK_DIR/rpmbuild"
  mkdir -p "$RPM_TOP"/{BUILD,BUILDROOT,RPMS,SOURCES,SPECS,SRPMS}

  STAGE="$WORK_DIR/rpm-stage"
  mkdir -p "$STAGE/opt"
  cp -a "$SRC_DIR" "$STAGE/opt/firefox"
  write_desktop_file "$STAGE/usr/share/applications/firefox-browser.desktop"

  cat > "$RPM_TOP/SPECS/firefox-browser.spec" <<EOF
%define _build_id_links none
%define _binary_payload w2.xzdio
%define debug_package %{nil}

Name:           firefox-browser
Version:        ${RPM_VERSION}
Release:        1
Summary:        Firefox Web Browser
License:        MPL-2.0
URL:            https://www.mozilla.org/firefox/
AutoReqProv:    no
Requires:       gtk3, dbus-glib, alsa-lib, libXt, libX11-xcb, pciutils-libs

%description
Firefox web browser.

%install
cp -a "${STAGE}/." %{buildroot}/

%files
/opt/firefox
/usr/share/applications/firefox-browser.desktop
EOF

  rpmbuild --define "_topdir $RPM_TOP" --target x86_64 -bb "$RPM_TOP/SPECS/firefox-browser.spec"
  cp "$RPM_TOP"/RPMS/x86_64/firefox-browser-*.rpm "$OUT_DIR/firefox-${RPM_VERSION}-1.x86_64.rpm"
  echo "Created $OUT_DIR/firefox-${RPM_VERSION}-1.x86_64.rpm"
else
  echo "Skipping .rpm (rpmbuild not installed)"
fi
