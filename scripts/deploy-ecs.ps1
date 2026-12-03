param([switch]$DryRun)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
& node scripts/build.ts
if($LASTEXITCODE -ne 0){throw 'Build failed'}
$release=[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')+'-'+[Guid]::NewGuid().ToString('N').Substring(0,8)
$directory="outputs/ecs-release-$release"
& node scripts/build/package-ecs.ts $directory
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
old=$(readlink -f /opt/nicokara-atlas/current)
# 人声检测、调度和企划采集已移出本项目；新版本只跑 nicokara-ecs，旧服务在切换前停用。
retired_services='nicokara-scheduler.service nicokara-vocal.service nicokara-bandori.timer nicokara-llfans.timer nicokara-fuji.timer'
active_retired=$(systemctl list-units --all --state=active --no-legend $retired_services | awk '{print $1}')
rollback() {
  ln -s "$old" /opt/nicokara-atlas/rollback-RELEASE
  mv -Tf /opt/nicokara-atlas/rollback-RELEASE /opt/nicokara-atlas/current
  systemctl restart nicokara-ecs
  for unit in $active_retired; do systemctl start "$unit" || true; done
  echo 'New release failed health check; previous code restored' >&2
}
trap rollback ERR
for unit in $active_retired; do systemctl stop "$unit"; done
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
trap - ERR
for unit in $retired_services; do systemctl disable "$unit" 2>/dev/null || true; done
echo "Deployed ECS release RELEASE"
'@.Replace('RELEASE',$release)
$commandFile="$directory.deploy.sh"
[IO.File]::WriteAllText((Join-Path $root $commandFile),$command,[Text.UTF8Encoding]::new($false))
& "$PSScriptRoot/ecs-command.ps1" -CommandFile $commandFile -Timeout 180
