# 用发布包部署工作程序

推送 `v*` 标签后，GitHub Releases 会与站点包一起附带工作程序发布包 `nicokara-workers-<版本>.tar.gz` 和包含两份校验值的 `SHA256SUMS`。也可以在仓库根目录运行 `ops/workers/build.sh [版本]` 本地构建，产物在 `outputs/worker-package/<版本>/`。

| 文件                            | 程序                                          | 放在哪                         |
| ------------------------------- | --------------------------------------------- | ------------------------------ |
| `nicokara-importer.service`     | [企划导入](../../apps/importer/)              | 任意能连本站的机器             |
| `nicokara-vocal-worker.service` | [人声检测](../../apps/vocal-worker/README.md) | 国内机器（或走回国代理的机器） |

两个程序都只主动连本站，不开端口；使用独立的工作程序发布包部署，不随站点包分发。不开它们网站照常运行，只是没有自动采集和人声检测。

主机上的目录布局：

- `/opt/nicokara-workers/releases/<标记>/`：各版本解压目录（含 `importer/`、`vocal-worker/`、`ops/`、`REVISION`）。`<标记>` 是包内 `REVISION` 记录的短提交号，代表最后一次改动包内工作程序文件的提交；只要打进包的文件没变，不同版本发布包里的标记相同
- `/opt/nicokara-workers/current`：指向当前版本（`releases/<标记>`）的软链接
- `/opt/nicokara-workers/venv/`：Python 虚拟环境（仅跑人声检测的机器需要，放在版本目录外，升级不用重建）
- `/etc/nicokara-atlas/importer.env`、`vocal-worker.env`：工作程序环境文件

## 安装

以下步骤以 root 执行，服务启动时由 systemd 分配运行账号（`DynamicUser=yes`）。

- **企划导入**使用 `/opt/nicokara-atlas/node/bin/node`；与站点同机时直接共用，单独部署时按 [发布包部署说明](../package/README.md#1-准备发布包和-node) 安装 Node。
- **人声检测**需要 Python 3.11+ 和 FFmpeg（只装企划导入可跳过虚拟环境一步）。系统的 `python3` 低于 3.11 时，第 2 步改用对应版本的命令（如 `python3.11`）。

### 1. 下载、校验并解压

按 [发布包部署说明](../package/README.md#1-准备发布包和-node) 的下载命令从 GitHub Releases 下载 `nicokara-workers-<版本>.tar.gz` 和 `SHA256SUMS` 到同一目录（与站点同机时已一起下载好），进入该目录后执行：

```sh
VERSION=<版本>
sha256sum -c --ignore-missing SHA256SUMS
MARK=$(tar -xzOf "nicokara-workers-${VERSION}.tar.gz" REVISION)
mkdir -p "/opt/nicokara-workers/releases/${MARK}"
tar -xzf "nicokara-workers-${VERSION}.tar.gz" --no-same-owner -C "/opt/nicokara-workers/releases/${MARK}"
chmod -R a+rX "/opt/nicokara-workers/releases/${MARK}"
ln -sfn "releases/${MARK}" /opt/nicokara-workers/current
```

### 2. 建立 Python 虚拟环境（仅人声检测）

```sh
python3 -m venv /opt/nicokara-workers/venv
/opt/nicokara-workers/venv/bin/pip install -r /opt/nicokara-workers/current/vocal-worker/requirements.txt
```

### 3. 写环境文件

在网站「导入」页点「添加工作程序」，一台机器一个 Key，按用途勾选。按本机需要创建对应文件（只跑其中一个程序可只写对应的文件）：

```sh
mkdir -p /etc/nicokara-atlas
(
  cd /etc/nicokara-atlas || exit 1
  touch importer.env vocal-worker.env
  chown root:root importer.env vocal-worker.env
  chmod 0600 importer.env vocal-worker.env
)
```

在文件里填入：

```env
ATLAS_URL=https://atlas.example.org
ATLAS_API_KEY=atk_…
```

### 4. 安装并启动服务

```sh
install -m 0644 /opt/nicokara-workers/current/ops/nicokara-*.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now nicokara-importer nicokara-vocal-worker
```

只部署其中一个程序时，`enable --now` 只填对应的服务名即可。启动后网站「导入」页对应的工作程序显示「在线」。查看日志：`journalctl -u nicokara-importer -n 100 --no-pager`、`journalctl -u nicokara-vocal-worker -n 100 --no-pager`。

## 升级

先看 GitHub Release 说明里的「工作程序：`<标记>`」——如果与本机 `readlink /opt/nicokara-workers/current` 的末尾一致，工作程序无改动，本节整节跳过，不用下载也不用重启。

已下载新版本的 `nicokara-workers-<版本>.tar.gz` 和 `SHA256SUMS`（按 [发布包部署说明](../package/README.md#升级)）时，进入所在目录先校验并比对包内标记：

```sh
VERSION=<版本>
sha256sum -c --ignore-missing SHA256SUMS
MARK=$(tar -xzOf "nicokara-workers-${VERSION}.tar.gz" REVISION)
if [ "$(readlink /opt/nicokara-workers/current 2>/dev/null)" = "releases/${MARK}" ]; then
  echo "工作程序无改动"
else
  echo "工作程序有改动（${MARK}），继续升级"
fi
```

输出「工作程序无改动」时整节跳过，不解压也不重启。确认有改动后，再解压切换、同步依赖和服务文件并重启（同步依赖与安装服务文件重复执行无副作用，每次升级都做；只跑企划导入时跳过 `pip install`，`restart` 只填本机启用的服务）：

```sh
mkdir -p "/opt/nicokara-workers/releases/${MARK}"
tar -xzf "nicokara-workers-${VERSION}.tar.gz" --no-same-owner -C "/opt/nicokara-workers/releases/${MARK}"
chmod -R a+rX "/opt/nicokara-workers/releases/${MARK}"
ln -sfn "releases/${MARK}" /opt/nicokara-workers/current

# 仅跑人声检测的机器需要
/opt/nicokara-workers/venv/bin/pip install -r /opt/nicokara-workers/current/vocal-worker/requirements.txt

install -m 0644 /opt/nicokara-workers/current/ops/nicokara-*.service /etc/systemd/system/
systemctl daemon-reload
systemctl restart nicokara-importer nicokara-vocal-worker
```

停止或重启时手上的任务会报失败或超时收回，资源回到队列，重启后接着做。人声检测不领任务，重启后从曲库重新挑 `vocal` 为 `unknown` 的资源。

需要回退时，将 `/opt/nicokara-workers/current` 重新指向旧标记（`ln -sfn releases/<旧标记> /opt/nicokara-workers/current`）再重启对应服务即可。
