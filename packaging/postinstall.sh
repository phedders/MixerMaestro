#!/bin/sh
set -e

systemd-sysusers >/dev/null 2>&1 || true
systemd-tmpfiles --create /usr/lib/tmpfiles.d/xremote-switch.conf >/dev/null 2>&1 || true
systemctl daemon-reload >/dev/null 2>&1 || true

cat <<'EOF'
xremote-switch installed.

  Config:  /etc/xremote-switch/config.json
  Service: systemctl enable --now xremote-switch

The packaged config starts in demo mode. Edit the config, add user tokens and
set "desk", then restart the service. A generated admin token is printed to the
journal on first start.
EOF
