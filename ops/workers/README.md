# 用发布包部署工作程序

推送 `v*` 标签后，GitHub Releases 会与站点包一起附带两个独立的工作程序发布包和包含三份校验值的 `SHA256SUMS`：

| 服务                            | 发布包                                | 安装目录                     | 放在哪                         |
| ------------------------------- | ------------------------------------- | ---------------------------- | ------------------------------ |
| `nicokara-importer.service`     | `nicokara-importer-<版本>.tar.gz`     | `/opt/nicokara-importer`     | 任意能连本站的机器             |
| `nicokara-vocal-worker.service` | `nicokara-vocal-worker-<版本>.tar.gz` | `/opt/nicokara-vocal-worker` | 国内机器（或走回国代理的机器） |

也可以在仓库根目录分别运行 `ops/workers/build.sh importer [版本]`、`ops/workers/build.sh vocal-worker [版本]` 本地构建，产物在 `outputs/worker-package/<版本>/`。

两个程序都只主动连本站，不开端口，各自独立打包、各有自己的内容标记（包内 `REVISION` 记录最后一次改动该包文件的短提交号；只要打进该包的文件没变，不同版本发布包里的标记相同）。不开它们网站照常运行，只是没有自动采集和人声检测。

以下步骤均以 root 执行，服务启动时由 systemd 分配运行账号（`DynamicUser=yes`）。只跑其中一个程序的机器，只看对应一节即可。

## 企划导入

[企划导入](../../apps/importer/)使用 `/opt/nicokara-atlas/node/bin/node`；与站点同机时直接共用，单独部署时按 [发布包部署说明](../package/README.md#1-准备发布包和-node) 安装 Node。

主机上的目录布局：

- `/opt/nicokara-importer/releases/<标记>/`：各标记解压目录（含 `importer/`、`nicokara-importer.service`、`REVISION`）
- `/opt/nicokara-importer/current`：指向当前标记（`releases/<标记>`）的软链接
- `/etc/nicokara-atlas/importer.env`：环境文件

### 安装

1. **下载、校验并解压**。新建或进入临时工作目录执行（与站点同机部署时可省略下载，直接使用站点步骤下载的文件）：

   ```sh
   VERSION=<版本>
   BASE="https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas/releases/download/${VERSION}"
   curl -fsSLO "${BASE}/nicokara-importer-${VERSION}.tar.gz"
   curl -fsSLO "${BASE}/SHA256SUMS"
   sha256sum -c --ignore-missing SHA256SUMS
   MARK=$(tar -xzOf "nicokara-importer-${VERSION}.tar.gz" REVISION)
   mkdir -p "/opt/nicokara-importer/releases/${MARK}"
   tar -xzf "nicokara-importer-${VERSION}.tar.gz" --no-same-owner -C "/opt/nicokara-importer/releases/${MARK}"
   chmod -R a+rX "/opt/nicokara-importer/releases/${MARK}"
   ln -sfn "releases/${MARK}" /opt/nicokara-importer/current
   ```

2. **写环境文件**。在网站「导入」页点「添加工作程序」，勾选「企划导入」拿到 Key，创建环境文件：

   ```sh
   mkdir -p /etc/nicokara-atlas
   (
     cd /etc/nicokara-atlas || exit 1
     touch importer.env
     chown root:root importer.env
     chmod 0600 importer.env
   )
   ```

   在 `/etc/nicokara-atlas/importer.env` 里填入：

   ```env
   ATLAS_URL=https://atlas.example.org
   ATLAS_API_KEY=atk_…
   ```

3. **安装并启动服务**：

   ```sh
   install -m 0644 /opt/nicokara-importer/current/nicokara-importer.service /etc/systemd/system/
   systemctl daemon-reload
   systemctl enable --now nicokara-importer
   ```

   启动后网站「导入」页显示「在线」。查看日志：`journalctl -u nicokara-importer -n 100 --no-pager`。

### 升级

先看 GitHub Release 说明里的「企划导入：`<标记>`」——如果与本机 `readlink /opt/nicokara-importer/current` 的末尾一致，企划导入无改动，本节整节跳过，不用下载也不用重启。

已下载新版本的 `nicokara-importer-<版本>.tar.gz` 和 `SHA256SUMS`（可复用「安装」第 1 步或 [站点升级说明](../package/README.md#升级) 的下载命令）时，进入所在目录先校验并比对包内标记：

```sh
VERSION=<版本>
sha256sum -c --ignore-missing SHA256SUMS
MARK=$(tar -xzOf "nicokara-importer-${VERSION}.tar.gz" REVISION)
if [ "$(readlink /opt/nicokara-importer/current 2>/dev/null)" = "releases/${MARK}" ]; then
  echo "企划导入无改动"
else
  echo "企划导入有改动（${MARK}），继续升级"
fi
```

输出「企划导入无改动」时整节跳过，不解压也不重启。确认有改动后，解压切换、同步服务文件并重启：

```sh
mkdir -p "/opt/nicokara-importer/releases/${MARK}"
tar -xzf "nicokara-importer-${VERSION}.tar.gz" --no-same-owner -C "/opt/nicokara-importer/releases/${MARK}"
chmod -R a+rX "/opt/nicokara-importer/releases/${MARK}"
ln -sfn "releases/${MARK}" /opt/nicokara-importer/current
install -m 0644 /opt/nicokara-importer/current/nicokara-importer.service /etc/systemd/system/
systemctl daemon-reload
systemctl restart nicokara-importer
```

停止或重启时手上的采集任务会报失败或超时收回，资源回到队列，重启后接着做。需要回退时，将 `/opt/nicokara-importer/current` 重新指向旧标记（`ln -sfn releases/<旧标记> /opt/nicokara-importer/current`）再执行 `systemctl restart nicokara-importer` 即可。

## 人声检测

[人声检测](../../apps/vocal-worker/README.md)需要 Python 3.11+ 和 FFmpeg，须放在国内机器（或走回国代理的机器）。系统的 `python3` 低于 3.11 时，下面建虚拟环境一步改用对应版本的命令（如 `python3.11`）。

主机上的目录布局：

- `/opt/nicokara-vocal-worker/releases/<标记>/`：各标记解压目录（含 `vocal-worker/`、`nicokara-vocal-worker.service`、`REVISION`）
- `/opt/nicokara-vocal-worker/current`：指向当前标记（`releases/<标记>`）的软链接
- `/opt/nicokara-vocal-worker/venv/`：Python 虚拟环境（放在版本目录外，升级不用重建）
- `/etc/nicokara-atlas/vocal-worker.env`：环境文件

### 安装

1. **下载、校验并解压**。新建或进入临时工作目录执行（与站点同机部署时可省略下载，直接使用站点步骤下载的文件）：

   ```sh
   VERSION=<版本>
   BASE="https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas/releases/download/${VERSION}"
   curl -fsSLO "${BASE}/nicokara-vocal-worker-${VERSION}.tar.gz"
   curl -fsSLO "${BASE}/SHA256SUMS"
   sha256sum -c --ignore-missing SHA256SUMS
   MARK=$(tar -xzOf "nicokara-vocal-worker-${VERSION}.tar.gz" REVISION)
   mkdir -p "/opt/nicokara-vocal-worker/releases/${MARK}"
   tar -xzf "nicokara-vocal-worker-${VERSION}.tar.gz" --no-same-owner -C "/opt/nicokara-vocal-worker/releases/${MARK}"
   chmod -R a+rX "/opt/nicokara-vocal-worker/releases/${MARK}"
   ln -sfn "releases/${MARK}" /opt/nicokara-vocal-worker/current
   ```

2. **建立 Python 虚拟环境**：

   ```sh
   python3 -m venv /opt/nicokara-vocal-worker/venv
   /opt/nicokara-vocal-worker/venv/bin/pip install -r /opt/nicokara-vocal-worker/current/vocal-worker/requirements.txt
   chmod -R a+rX /opt/nicokara-vocal-worker/venv
   ```

3. **写环境文件**。在网站「导入」页点「添加工作程序」，勾选「人声检测」拿到 Key，创建环境文件：

   ```sh
   mkdir -p /etc/nicokara-atlas
   (
     cd /etc/nicokara-atlas || exit 1
     touch vocal-worker.env
     chown root:root vocal-worker.env
     chmod 0600 vocal-worker.env
   )
   ```

   在 `/etc/nicokara-atlas/vocal-worker.env` 里填入：

   ```env
   ATLAS_URL=https://atlas.example.org
   ATLAS_API_KEY=atk_…
   ```

4. **安装并启动服务**：

   ```sh
   install -m 0644 /opt/nicokara-vocal-worker/current/nicokara-vocal-worker.service /etc/systemd/system/
   systemctl daemon-reload
   systemctl enable --now nicokara-vocal-worker
   ```

   启动后网站「导入」页显示「在线」。查看日志：`journalctl -u nicokara-vocal-worker -n 100 --no-pager`。

### 升级

先看 GitHub Release 说明里的「人声检测：`<标记>`」——如果与本机 `readlink /opt/nicokara-vocal-worker/current` 的末尾一致，人声检测无改动，本节整节跳过，不用下载也不用重启。

已下载新版本的 `nicokara-vocal-worker-<版本>.tar.gz` 和 `SHA256SUMS`（可复用「安装」第 1 步或 [站点升级说明](../package/README.md#升级) 的下载命令）时，进入所在目录先校验并比对包内标记：

```sh
VERSION=<版本>
sha256sum -c --ignore-missing SHA256SUMS
MARK=$(tar -xzOf "nicokara-vocal-worker-${VERSION}.tar.gz" REVISION)
if [ "$(readlink /opt/nicokara-vocal-worker/current 2>/dev/null)" = "releases/${MARK}" ]; then
  echo "人声检测无改动"
else
  echo "人声检测有改动（${MARK}），继续升级"
fi
```

输出「人声检测无改动」时整节跳过，不解压也不重启。确认有改动后，解压切换、同步依赖与服务文件并重启（同步依赖与安装服务文件重复执行无副作用，每次升级都做）：

```sh
mkdir -p "/opt/nicokara-vocal-worker/releases/${MARK}"
tar -xzf "nicokara-vocal-worker-${VERSION}.tar.gz" --no-same-owner -C "/opt/nicokara-vocal-worker/releases/${MARK}"
chmod -R a+rX "/opt/nicokara-vocal-worker/releases/${MARK}"
ln -sfn "releases/${MARK}" /opt/nicokara-vocal-worker/current
/opt/nicokara-vocal-worker/venv/bin/pip install -r /opt/nicokara-vocal-worker/current/vocal-worker/requirements.txt
install -m 0644 /opt/nicokara-vocal-worker/current/nicokara-vocal-worker.service /etc/systemd/system/
systemctl daemon-reload
systemctl restart nicokara-vocal-worker
```

人声检测不领任务，重启后从曲库重新挑 `vocal` 为 `unknown` 的资源。需要回退时，将 `/opt/nicokara-vocal-worker/current` 重新指向旧标记（`ln -sfn releases/<旧标记> /opt/nicokara-vocal-worker/current`）再执行 `systemctl restart nicokara-vocal-worker` 即可。
