#!/bin/sh
# 在仓库中构建可直接解压运行的站点，默认用当前提交命名。
set -eu
cd "$(dirname "$0")/../.."
revision=${1:-$(git rev-parse --short HEAD)}
case "$revision" in
  [!a-zA-Z0-9]*|*[!a-zA-Z0-9._+-]*) echo "无效的版本名 $revision" >&2; exit 1 ;;
esac

pnpm install --frozen-lockfile
pnpm run build

output=outputs/site-package/$revision
mkdir -p "$output"
stage=$(mktemp -d "$output/.build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
pnpm_config_inject_workspace_packages=true pnpm pm --filter=@atlas/server deploy --prod --offline "$stage/server"
cp -R apps/server/resources/migrations "$stage/server/migrations"
cp -R dist "$stage/dist"
mkdir "$stage/ops"
cp ops/package/compose.yaml ops/package/site.env.example ops/package/nicokara-atlas.service \
  ops/package/switch.sh ops/package/init-db.sql ops/package/nginx.conf \
  ops/package/nicokara-atlas-backup.service ops/package/nicokara-atlas-backup.timer \
  ops/package/pg-tool.sh "$stage/ops/"
ln -s pg-tool.sh "$stage/ops/pg_dump"
ln -s pg-tool.sh "$stage/ops/pg_restore"
printf '%s\n' "$revision" >"$stage/REVISION"

native=$(find "$stage" -name '*.node' -print)
if [ -n "$native" ]; then
  printf '发布包中含有平台相关的原生模块\n%s\n' "$native" >&2
  exit 1
fi

package=nicokara-atlas-$revision.tar.gz
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$stage/$package" -C "$stage" server dist ops REVISION
(cd "$stage" && sha256sum "$package" >SHA256SUMS)
mv "$stage/$package" "$stage/SHA256SUMS" "$output/"
printf '%s\n' "$output/$package" "$output/SHA256SUMS"
