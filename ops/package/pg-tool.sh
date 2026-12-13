#!/bin/sh
# 可直接传工具名，也可通过发布包中的 pg_dump、pg_restore 链接调用。
set -eu

case ${0##*/} in
  pg_dump|pg_restore) set -- "${0##*/}" "$@" ;;
esac
case ${1:-} in
  pg_dump|pg_restore) ;;
  *) echo "用法：pg-tool.sh <pg_dump|pg_restore> [参数...]" >&2; exit 2 ;;
esac

CDPATH='' cd "${BACKUP_COMPOSE_DIR:?请设置 BACKUP_COMPOSE_DIR 为数据库的 Compose 目录}"
# 固定使用容器内的地址，密码只按环境变量名转交。
exec docker compose exec -T -e PGHOST=127.0.0.1 -e PGPORT=5432 \
  -e PGUSER -e PGPASSWORD -e PGDATABASE db "$@"
