#!/bin/sh
# 收集两个工作程序的运行文件和服务文件，默认用当前提交命名。
set -eu
cd "$(dirname "$0")/../.."
revision=${1:-$(git rev-parse --short HEAD)}
case "$revision" in
  [!a-zA-Z0-9]*|*[!a-zA-Z0-9._+-]*) echo "无效的版本名 $revision" >&2; exit 1 ;;
esac

output=outputs/worker-package/$revision
mkdir -p "$output"
stage=$(mktemp -d "$output/.build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/importer/src/sources" "$stage/vocal-worker/models" "$stage/ops"
cp apps/importer/package.json "$stage/importer/"
cp apps/importer/src/*.ts "$stage/importer/src/"
cp apps/importer/src/sources/*.ts "$stage/importer/src/sources/"
vocal=apps/vocal-worker
cp "$vocal/worker.py" "$vocal/analyze.py" "$vocal/download.py" "$vocal/scoring.py" \
  "$vocal/requirements.txt" "$stage/vocal-worker/"
cp "$vocal/models/README.md" "$vocal/models/singing-mobilenetv2.onnx" "$stage/vocal-worker/models/"
cp ops/workers/nicokara-importer.service ops/workers/nicokara-vocal-worker.service "$stage/ops/"
printf '%s\n' "$revision" >"$stage/REVISION"

package=nicokara-workers-$revision.tar.gz
COPYFILE_DISABLE=1 tar --no-xattrs -czf "$stage/$package" -C "$stage" importer vocal-worker ops REVISION
(cd "$stage" && sha256sum "$package" >SHA256SUMS)
mv "$stage/$package" "$stage/SHA256SUMS" "$output/"
printf '%s\n' "$output/$package" "$output/SHA256SUMS"
