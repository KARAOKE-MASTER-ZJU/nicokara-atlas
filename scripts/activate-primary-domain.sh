#!/usr/bin/env bash
set -euo pipefail
config=/etc/nginx/conf.d/nicokara-atlas.conf
backup=/var/lib/nicokara-migration/primary-domain-$(date -u +%Y%m%d-%H%M%S)
install -d -m 0700 "$backup"
cp -p "$config" "$backup/previous.conf"
rollback() {
  cp -p "$backup/previous.conf" "$config"
  nginx -t && systemctl reload nginx
}
trap rollback ERR
curl -fsS https://nicokara-atlas.com/api/health
install -m 0644 /opt/nicokara-atlas/current/server/legacy-entry-redirect.conf "$config"
nginx -t
systemctl reload nginx
curl -fsS https://nicokara-atlas.com/api/health
for entry in https://47.114.43.254 https://nshiro.umi-cv.com; do
  headers=$(curl -fsS -D - -o /dev/null --max-time 30 "$entry/?source=domain-switch")
  printf '%s\n' "$headers"
  printf '%s\n' "$headers" | grep -qi '^location: https://nicokara-atlas.com/?source=domain-switch'
done
trap - ERR
printf 'Primary domain enabled; rollback configuration: %s\n' "$backup/previous.conf"
