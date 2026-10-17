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
for entry in https://nshiro.umi-cv.com; do
  # Nginx reload returns before the new workers replace the old listeners.
  redirected=false
  for attempt in $(seq 1 10); do
    headers=$(curl -fsS -D - -o /dev/null --max-time 10 "$entry/?source=domain-switch")
    if printf '%s\n' "$headers" | grep -qi '^location: https://nicokara-atlas.com/?source=domain-switch'; then
      redirected=true
      break
    fi
    sleep 1
  done
  printf '%s\n' "$headers"
  test "$redirected" = true
done
for entry in http://47.114.43.254 https://47.114.43.254; do
  retired=false
  for attempt in $(seq 1 10); do
    headers=$(curl -sS -D - -o /dev/null --max-time 10 "$entry/?source=retired-entry")
    if printf '%s\n' "$headers" | grep -qE '^HTTP/[^ ]+ 410' && ! printf '%s\n' "$headers" | grep -qi '^location:'; then
      retired=true
      break
    fi
    sleep 1
  done
  printf '%s\n' "$headers"
  test "$retired" = true
done
trap - ERR
printf 'Primary domain enabled; rollback configuration: %s\n' "$backup/previous.conf"
