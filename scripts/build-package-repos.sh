#!/usr/bin/env bash
set -euo pipefail

PACKAGE_DIR="${1:-dist-pkg}"
SITE_DIR="${2:-site}"
PAGES_URL="${PAGES_URL:-https://phedders.github.io/MixerMaestro}"
OWNER_REPO="${GITHUB_REPOSITORY:-phedders/MixerMaestro}"
GHCR_IMAGE="${GHCR_IMAGE:-ghcr.io/phedders/mixermaestro}"

mkdir -p \
  "$SITE_DIR/apt/pool/main/m/mixer-maestro" \
  "$SITE_DIR/apt/dists/stable/main/binary-amd64" \
  "$SITE_DIR/apt/dists/stable/main/binary-arm64" \
  "$SITE_DIR/rpm"

shopt -s nullglob
debs=("$PACKAGE_DIR"/*.deb)
rpms=("$PACKAGE_DIR"/*.rpm)
shopt -u nullglob

if [ ${#debs[@]} -eq 0 ] && [ ${#rpms[@]} -eq 0 ]; then
  echo "no .deb or .rpm files in $PACKAGE_DIR" >&2
  exit 1
fi

cp -f "${debs[@]}" "$SITE_DIR/apt/pool/main/m/mixer-maestro/" 2>/dev/null || true
cp -f "${rpms[@]}" "$SITE_DIR/rpm/" 2>/dev/null || true

# APT repository
(
  cd "$SITE_DIR/apt"
  for arch in amd64 arm64; do
    packages="dists/stable/main/binary-$arch/Packages"
    gz="$packages.gz"
    if compgen -G "pool/main/m/mixer-maestro/*_${arch}.deb" >/dev/null; then
      dpkg-scanpackages --arch "$arch" pool /dev/null > "$packages"
    else
      : > "$packages"
    fi
    gzip -9 -c "$packages" > "$gz"
  done

  apt-ftparchive \
    -o APT::FTPArchive::Release::Origin="Mixer Maestro" \
    -o APT::FTPArchive::Release::Label="Mixer Maestro" \
    -o APT::FTPArchive::Release::Suite="stable" \
    -o APT::FTPArchive::Release::Codename="stable" \
    -o APT::FTPArchive::Release::Architectures="amd64 arm64" \
    -o APT::FTPArchive::Release::Components="main" \
    -o APT::FTPArchive::Release::Description="Mixer Maestro Debian repository" \
    release dists/stable > dists/stable/Release

  rm -f dists/stable/Release.gpg dists/stable/InRelease
  if [ -n "${GPG_KEY_ID:-}" ]; then
    gpg_args=(--batch --yes --local-user "$GPG_KEY_ID")
    if [ -n "${GPG_PASSPHRASE:-}" ]; then
      gpg_args+=(--pinentry-mode loopback --passphrase "$GPG_PASSPHRASE")
    fi
    gpg "${gpg_args[@]}" --armor --detach-sign -o dists/stable/Release.gpg dists/stable/Release
    gpg "${gpg_args[@]}" --clearsign -o dists/stable/InRelease dists/stable/Release
    gpg --armor --export "$GPG_KEY_ID" > mixer-maestro.gpg
  fi
)

# RPM repository
if [ ${#rpms[@]} -gt 0 ]; then
  createrepo_c --update --quiet "$SITE_DIR/rpm"
  if [ -n "${GPG_KEY_ID:-}" ]; then
    gpg_args=(--batch --yes --local-user "$GPG_KEY_ID")
    if [ -n "${GPG_PASSPHRASE:-}" ]; then
      gpg_args+=(--pinentry-mode loopback --passphrase "$GPG_PASSPHRASE")
    fi
    gpg "${gpg_args[@]}" --armor --detach-sign \
      -o "$SITE_DIR/rpm/repodata/repomd.xml.asc" \
      "$SITE_DIR/rpm/repodata/repomd.xml"
    gpg --armor --export "$GPG_KEY_ID" > "$SITE_DIR/rpm/RPM-GPG-KEY-mixer-maestro"
  fi
fi

if [ -n "${GPG_KEY_ID:-}" ]; then
  apt_source="curl -fsSL ${PAGES_URL}/apt/mixer-maestro.gpg | sudo gpg --dearmor -o /usr/share/keyrings/mixer-maestro.gpg
echo \"deb [signed-by=/usr/share/keyrings/mixer-maestro.gpg] ${PAGES_URL}/apt stable main\" | sudo tee /etc/apt/sources.list.d/mixer-maestro.list"
  rpm_check="gpgcheck=1
gpgkey=${PAGES_URL}/rpm/RPM-GPG-KEY-mixer-maestro"
else
  apt_source="echo \"deb [trusted=yes] ${PAGES_URL}/apt stable main\" | sudo tee /etc/apt/sources.list.d/mixer-maestro.list"
  rpm_check="gpgcheck=0"
fi

cat > "$SITE_DIR/index.html" <<HTML
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Mixer Maestro packages</title>
  <style>
    body { max-width: 860px; margin: 48px auto; padding: 0 22px; font: 15px/1.6 system-ui, sans-serif; background: #0b1012; color: #dbe5e8; }
    h1, h2 { line-height: 1.2; }
    h1 { font-size: 28px; }
    h2 { font-size: 17px; margin-top: 30px; }
    a { color: #57c7d4; }
    code, pre { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
    code { background: #151d21; padding: 2px 5px; border-radius: 4px; }
    pre { overflow-x: auto; padding: 14px; border: 1px solid #29363d; border-radius: 8px; background: #0f1518; }
    .muted { color: #8b9aa0; }
  </style>
</head>
<body>
  <h1>Mixer Maestro packages</h1>
  <p class="muted">APT and RPM repositories generated from tagged releases. Container images are hosted on GHCR.</p>

  <h2>Container</h2>
  <pre>docker pull ${GHCR_IMAGE}:latest</pre>

  <h2>Debian / Ubuntu</h2>
  <pre>${apt_source}
sudo apt update
sudo apt install mixer-maestro</pre>

  <h2>Fedora / RHEL / openSUSE</h2>
  <pre>[mixer-maestro]
name=Mixer Maestro
baseurl=${PAGES_URL}/rpm/
enabled=1
${rpm_check}</pre>

  <h2>Links</h2>
  <ul>
    <li><a href="apt/">APT repository</a></li>
    <li><a href="rpm/">RPM repository</a></li>
    <li><a href="https://github.com/${OWNER_REPO}/releases">GitHub releases and checksums</a></li>
    <li><a href="https://github.com/${OWNER_REPO}/pkgs/container/${GHCR_IMAGE##*/}">Container packages</a></li>
  </ul>
</body>
</html>
HTML

cat > "$SITE_DIR/apt/index.html" <<HTML
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Mixer Maestro APT repository</title>
  <style>
    body { max-width: 820px; margin: 48px auto; padding: 0 22px; font: 15px/1.6 system-ui, sans-serif; background: #0b1012; color: #dbe5e8; }
    a { color: #57c7d4; }
    code { background: #151d21; padding: 2px 5px; border-radius: 4px; }
    pre { overflow-x: auto; padding: 14px; border: 1px solid #29363d; border-radius: 8px; background: #0f1518; }
    .muted { color: #8b9aa0; }
  </style>
</head>
<body>
  <h1>Mixer Maestro APT repository</h1>
  <p class="muted">Debian and Ubuntu packages for Mixer Maestro.</p>
  <pre>${apt_source}
sudo apt update
sudo apt install mixer-maestro</pre>
  <p><a href="../">Back to package index</a></p>
  <h2>Metadata</h2>
  <ul>
    <li><a href="dists/stable/Release">Release</a></li>
    <li><a href="dists/stable/main/binary-amd64/Packages">Packages — amd64</a></li>
    <li><a href="dists/stable/main/binary-arm64/Packages">Packages — arm64</a></li>
  </ul>
</body>
</html>
HTML

cat > "$SITE_DIR/rpm/index.html" <<HTML
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Mixer Maestro RPM repository</title>
  <style>
    body { max-width: 820px; margin: 48px auto; padding: 0 22px; font: 15px/1.6 system-ui, sans-serif; background: #0b1012; color: #dbe5e8; }
    a { color: #57c7d4; }
    code { background: #151d21; padding: 2px 5px; border-radius: 4px; }
    pre { overflow-x: auto; padding: 14px; border: 1px solid #29363d; border-radius: 8px; background: #0f1518; }
    .muted { color: #8b9aa0; }
  </style>
</head>
<body>
  <h1>Mixer Maestro RPM repository</h1>
  <p class="muted">Fedora, RHEL and openSUSE packages for Mixer Maestro.</p>
  <pre>[mixer-maestro]
name=Mixer Maestro
baseurl=${PAGES_URL}/rpm/
enabled=1
${rpm_check}</pre>
  <p><a href="../">Back to package index</a></p>
  <h2>Metadata</h2>
  <ul>
    <li><a href="repodata/repomd.xml">repomd.xml</a></li>
  </ul>
</body>
</html>
HTML

touch "$SITE_DIR/.nojekyll"
