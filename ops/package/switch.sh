#!/bin/sh
# 在已安装 Node 和 systemd 服务的主机上切换站点版本。
set -eu

fail() {
  echo "$*" >&2
  exit 1
}

[ "$#" -eq 1 ] || fail "用法：switch.sh <站点发布包>"
[ "$(id -u)" -eq 0 ] || fail "请用 root 运行"
base=/opt/nicokara-atlas
unit=nicokara-atlas.service
backup_unit=nicokara-atlas-backup.service
cd "$(dirname "$1")"
package=$(basename "$1")
if [ -f SHA256SUMS ]; then
  awk -v file="$package" '$2 == file {print $1 "  " file}' SHA256SUMS | sha256sum -c -
fi

umask 022
mkdir -p "$base/releases"
exec 9<"$base/releases"
flock -n 9 || fail "已有版本切换正在进行"
stage=$(mktemp -d "$base/releases/.switch.XXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/site"
tar -xzf "$package" --no-same-owner -C "$stage/site"
revision=$(cat "$stage/site/REVISION")
case "$revision" in
  ''|[!a-zA-Z0-9]*|*[!a-zA-Z0-9._+-]*) fail "发布包中的 REVISION 无效" ;;
esac
[ -f "$stage/site/server/dist/main.js" ] && [ -f "$stage/site/dist/index.html" ] || fail "发布包缺少站点文件"

target=releases/$revision
if [ -d "$base/$target" ]; then
  diff -qr --no-dereference "$stage/site" "$base/$target" || fail "已有同名版本且内容不同，请检查发布包"
else
  chmod -R a+rX "$stage/site"
  mv "$stage/site" "$base/$target"
fi

# 只读取健康检查所需的两项，避免把环境文件当作 shell 脚本执行。
[ -r "$base/site.env" ] || fail "无法读取 $base/site.env"
setting() {
  sed -n "s/^[[:space:]]*$1=//p" "$base/site.env" | tail -n 1 | tr -d "\"'[:space:]"
}
host=$(setting LISTEN_HOST)
port=$(setting PORT)
case "$host" in
  ''|0.0.0.0) host=127.0.0.1 ;;
  ::) host='[::1]' ;;
  *:*) host="[$host]" ;;
esac

activate() {
  ln -s "$1" "$stage/current"
  mv -Tf "$stage/current" "$base/current"
}

healthy() {
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    sleep 2
    if systemctl is-active --quiet "$unit" &&
      curl -fs --max-time 3 "http://$host:${port:-8788}/api/health" | grep -Eq '"success":[[:space:]]*true'; then
      return 0
    fi
  done
  return 1
}

prune_releases() {
  # 当前版本和回退版本都占一个保留名额，相同版本只算一次。
  keep=5
  for dir in "$base/releases"/*; do
    [ -d "$dir" ] && [ ! -L "$dir" ] || continue
    name=${dir##*/}
    case "$name" in
      [!a-zA-Z0-9]*|*[!a-zA-Z0-9._+-]*) continue ;;
    esac
    [ -f "$dir/REVISION" ] && [ "$(cat "$dir/REVISION")" = "$name" ] || continue
    if [ "$dir" -ef "$base/current" ] || [ "$dir" -ef "$previous_dir" ]; then
      keep=$((keep - 1))
    else
      LC_ALL=C find "$dir" -maxdepth 0 -printf '%T@ %f\n'
    fi
  done >"$stage/candidates"
  LC_ALL=C sort -nr "$stage/candidates" >"$stage/newest-first"
  tail -n "+$((keep + 1))" "$stage/newest-first" | while read -r _ name; do
    rm -rf -- "$base/releases/$name"
    echo "已清理旧版本 $name"
  done
}

previous=
previous_dir=
if [ -L "$base/current" ]; then
  previous=$(readlink "$base/current")
  previous_dir=$(realpath -m "$base/current")
  if [ "$(systemctl show --property=LoadState "$backup_unit")" = "LoadState=not-found" ]; then
    echo "未安装 $backup_unit，跳过升级前备份并继续切换"
  else
    systemctl start "$backup_unit" || fail "升级前备份失败，没有切换版本，请查看 journalctl -u $backup_unit"
  fi
elif [ -e "$base/current" ]; then
  fail "$base/current 应为指向版本目录的软链接"
fi
activate "$target"
if systemctl restart "$unit" && healthy; then
  echo "站点已切换到 $revision"
  prune_releases
  exit 0
fi

echo "版本 $revision 启动或健康检查失败" >&2
if [ -n "$previous" ]; then
  activate "$previous"
  systemctl restart "$unit"
  echo "已切回 $previous" >&2
else
  rm -f "$base/current"
  systemctl stop "$unit"
fi
exit 1
