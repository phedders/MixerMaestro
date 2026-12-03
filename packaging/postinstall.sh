#!/bin/sh
set -e

systemd-sysusers >/dev/null 2>&1 || true
systemd-tmpfiles --create /usr/lib/tmpfiles.d/mixer-maestro.conf >/dev/null 2>&1 || true
systemctl daemon-reload >/dev/null 2>&1 || true

cat <<'EOF'
mixer-maestro installed.

  Config:  /etc/mixer-maestro/config.json
  Service: systemctl enable --now mixer-maestro

The packaged config starts in demo mode. Edit the config, add user tokens and
set "desk", then restart the service. A generated admin token is printed to the
journal on first start.
EOF
