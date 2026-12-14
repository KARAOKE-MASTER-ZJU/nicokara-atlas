#!/bin/sh
# 收集两个工作程序的运行文件和服务文件，默认用当前提交命名。
set -eu
cd "$(dirname "$0")/../.."
commit=$(git rev-parse HEAD)
revision=${1:-$(git rev-parse --short "$commit")}
case "$revision" in
  [!a-zA-Z0-9]*|*[!a-zA-Z0-9._+-]*) echo "无效的版本名 $revision" >&2; exit 1 ;;
esac

set -- apps/importer/package.json \
  ':(glob)apps/importer/src/*.ts' ':(glob)apps/importer/src/sources/*.ts' \
  apps/vocal-worker/worker.py apps/vocal-worker/analyze.py apps/vocal-worker/download.py \
  apps/vocal-worker/scoring.py apps/vocal-worker/requirements.txt \
  apps/vocal-worker/models/README.md apps/vocal-worker/models/singing-mobilenetv2.onnx \
  ops/workers/nicokara-importer.service ops/workers/nicokara-vocal-worker.service
changes=$(git status --porcelain --untracked-files=all -- "$@")
if [ -n "$changes" ]; then
  printf '工作程序包内有文件尚未提交，请先提交改动再打包\n%s\n' "$changes" >&2
  exit 1
fi
mark=$(git log -1 --format=%h "$commit" -- "$@")
# 浅克隆在历史截断处会把当时已有的文件也算作新增。
shallow=$(git rev-parse --git-path shallow)
if [ -f "$shallow" ] && grep -q "^$mark" "$shallow"; then
  echo "当前克隆缺少工作程序的提交历史，请先运行 git fetch --unshallow 再打包" >&2
  exit 1
fi

output=outputs/worker-package/$revision
mkdir -p "$output"
stage=$(mktemp -d "$output/.build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/source"
git archive -o "$stage/source.tar" "$commit" -- "$@"
tar -xf "$stage/source.tar" -C "$stage/source"
mv "$stage/source/apps/importer" "$stage/source/apps/vocal-worker" "$stage/"
mv "$stage/source/ops/workers" "$stage/ops"
printf '%s\n' "$mark" >"$stage/REVISION"

package=nicokara-workers-$revision.tar.gz
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$stage/$package" -C "$stage" importer vocal-worker ops REVISION
(cd "$stage" && sha256sum "$package" >SHA256SUMS)
mv "$stage/$package" "$stage/SHA256SUMS" "$output/"
printf '%s\n' "$output/$package" "$output/SHA256SUMS"
