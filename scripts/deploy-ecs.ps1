param([switch]$DryRun,[switch]$ResetLegacyUsers)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
& node --check apps/worker/src/index.js
if($LASTEXITCODE -ne 0){throw 'Worker syntax check failed'}
& node scripts/build.mjs
if($LASTEXITCODE -ne 0){throw 'Build failed'}
$release=[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')+'-'+[Guid]::NewGuid().ToString('N').Substring(0,8)
$directory="outputs/ecs-release-$release"
& node scripts/build/package-ecs.mjs $directory
if($LASTEXITCODE -ne 0){throw 'Packaging failed'}
$archive="$directory.tar.gz"
& tar -czf $archive -C $directory .
if($LASTEXITCODE -ne 0){throw 'Archive failed'}
if($DryRun){Write-Output "ECS package verified: $archive";exit 0}
. "$PSScriptRoot/workbench-config.ps1"
$cli=$workbenchCli
$remoteArchive="/var/lib/nicokara-migration/release-$release.tar.gz"
$preflight=& $cli exec --instance-id $ecsInstanceId --command "test -L /opt/nicokara-atlas/current && test ! -e $remoteArchive && test ! -e /opt/nicokara-atlas/releases/$release" --output json
if($LASTEXITCODE -ne 0){throw 'ECS preflight failed; nothing deployed'}
$null=$preflight
& $cli upload $archive $remoteArchive --instance-id $ecsInstanceId
if($LASTEXITCODE -ne 0){throw 'Upload failed'}
$command=@'
set -euo pipefail
install -d -m 0755 /opt/nicokara-atlas/releases/RELEASE
tar -xzf /var/lib/nicokara-migration/release-RELEASE.tar.gz -C /opt/nicokara-atlas/releases/RELEASE
chown -R root:root /opt/nicokara-atlas/releases/RELEASE
find /opt/nicokara-atlas/releases/RELEASE -type d -exec chmod 0755 {} +
find /opt/nicokara-atlas/releases/RELEASE -type f -exec chmod 0644 {} +
MIGRATION
old=$(readlink -f /opt/nicokara-atlas/current)
active_metadata_timers=$(systemctl list-units --type=timer --state=active --no-legend 'nicokara-bandori.timer' 'nicokara-llfans.timer' 'nicokara-fuji.timer' | awk '{print $1}')
rollback() {
  systemctl stop nicokara-scheduler.service || true
  ln -s "$old" /opt/nicokara-atlas/rollback-RELEASE
  mv -Tf /opt/nicokara-atlas/rollback-RELEASE /opt/nicokara-atlas/current
  if [ -f "$old/server/nicokara-vocal.service" ]; then
    install -m 0644 "$old/server/nicokara-vocal.service" /etc/systemd/system/nicokara-vocal.service
    systemctl daemon-reload
    systemctl restart nicokara-vocal.service || true
  else
    systemctl disable --now nicokara-vocal.service || true
  fi
  systemctl restart nicokara-ecs
  if [ -f "$old/server/nicokara-scheduler.service" ]; then
    install -m 0644 "$old/server/nicokara-scheduler.service" /etc/systemd/system/nicokara-scheduler.service
    systemctl daemon-reload
    systemctl restart nicokara-scheduler.service || true
  else
    systemctl disable --now nicokara-scheduler.service || true
    for timer in $active_metadata_timers; do systemctl enable --now "$timer" || true; done
  fi
  echo 'New release failed health check; previous code restored' >&2
}
trap rollback ERR
if systemctl cat nicokara-scheduler.service >/dev/null 2>&1; then systemctl stop nicokara-scheduler.service; fi
ln -s /opt/nicokara-atlas/releases/RELEASE /opt/nicokara-atlas/next-RELEASE
mv -Tf /opt/nicokara-atlas/next-RELEASE /opt/nicokara-atlas/current
systemctl restart nicokara-ecs
healthy=false
for n in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:8788/api/health; then healthy=true; break; fi
  sleep 1
done
if [ "$healthy" != true ]; then
  rollback
  exit 1
fi
nginx -t && systemctl reload nginx
if [ -f /etc/systemd/system/nicokara-bandori.service ]; then
  install -m 0644 /opt/nicokara-atlas/current/scripts/metadata/nicokara-bandori.service /etc/systemd/system/nicokara-bandori.service
  systemctl daemon-reload
fi
install -d -o nicokara -g nicokara -m 0750 /var/lib/nicokara-vocal
install -m 0644 /opt/nicokara-atlas/current/server/nicokara-vocal.service /etc/systemd/system/nicokara-vocal.service
systemctl daemon-reload
systemctl enable nicokara-vocal.service
systemctl restart nicokara-vocal.service
sleep 3
systemctl is-active --quiet nicokara-vocal.service
curl -fsS http://127.0.0.1:8788/api/health
install -d -o nicokara -g nicokara -m 0750 /var/lib/nicokara-atlas/metadata
install -m 0644 /opt/nicokara-atlas/current/server/nicokara-scheduler.service /etc/systemd/system/nicokara-scheduler.service
systemctl daemon-reload
systemctl disable --now nicokara-bandori.timer nicokara-llfans.timer nicokara-fuji.timer
systemctl enable nicokara-scheduler.service
systemctl restart nicokara-scheduler.service
sleep 3
systemctl is-active --quiet nicokara-scheduler.service
curl -fsS http://127.0.0.1:8788/api/health
trap - ERR
echo "Deployed ECS release RELEASE"
'@.Replace('RELEASE',$release)
$migration = ''
if($ResetLegacyUsers){
  $migration = @'
systemctl start nicokara-backup.service
systemctl stop nicokara-ecs
set -a
. /etc/nicokara-atlas/app.env
set +a
if ! /opt/node-v24.19.0-linux-x64/bin/node /opt/nicokara-atlas/releases/RELEASE/server/reset-legacy-users.mjs; then
  systemctl start nicokara-ecs
  exit 1
fi
'@.Replace('RELEASE',$release)
}
$command=$command.Replace('MIGRATION',$migration)
$commandFile="$directory.deploy.sh"
[IO.File]::WriteAllText((Join-Path $root $commandFile),$command,[Text.UTF8Encoding]::new($false))
& "$PSScriptRoot/ecs-command.ps1" -CommandFile $commandFile -Timeout 180
