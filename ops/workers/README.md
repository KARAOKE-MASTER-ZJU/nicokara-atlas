# 工作程序的 systemd 服务

| 文件                            | 程序                                          | 放在哪                         |
| ------------------------------- | --------------------------------------------- | ------------------------------ |
| `nicokara-importer.service`     | [企划导入](../../apps/importer/)              | 任意能连本站的机器             |
| `nicokara-vocal-worker.service` | [人声检测](../../apps/vocal-worker/README.md) | 国内机器（或走回国代理的机器） |

两个程序都只主动连本站，不开端口；不随站点发布包部署，直接从一份仓库检出运行。不开它们网站照常运行，只是没有自动采集和人声检测。

## 安装

以下步骤以 root 执行，服务启动时由 systemd 分配运行账号。企划导入使用 `/opt/nicokara-atlas/node/bin/node`。与站点同机时可共用 Node，单独部署时按[发布包部署说明](../package/README.md)安装。

```sh
# 1. 仓库检出（只读，属 root）
git clone <仓库地址> /opt/nicokara-workers
# 2. 人声检测要 Python 3.11+、FFmpeg 与虚拟环境（只装企划导入可跳过）
python3 -m venv /opt/nicokara-workers/apps/vocal-worker/.venv
/opt/nicokara-workers/apps/vocal-worker/.venv/bin/pip install -r /opt/nicokara-workers/apps/vocal-worker/requirements.txt
# 3. 环境文件：网站「导入」页「添加工作程序」，一台一个 Key，按用途勾选
mkdir -p /etc/nicokara-atlas
(
  cd /etc/nicokara-atlas || exit 1
  touch importer.env vocal-worker.env
  chown root:root importer.env vocal-worker.env
  chmod 0600 importer.env vocal-worker.env
)
#    两个文件各写：
#    ATLAS_URL=https://atlas.example.org
#    ATLAS_API_KEY=atk_…
# 4. 安装并启动
install -m 0644 /opt/nicokara-workers/ops/workers/nicokara-*.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now nicokara-importer nicokara-vocal-worker
```

启动后导入页对应的工作程序显示「在线」。日志：`journalctl -u nicokara-importer`、`journalctl -u nicokara-vocal-worker`。

## 升级

```sh
git -C /opt/nicokara-workers pull
# requirements.txt 有变化时
/opt/nicokara-workers/apps/vocal-worker/.venv/bin/pip install -r /opt/nicokara-workers/apps/vocal-worker/requirements.txt
systemctl restart nicokara-importer nicokara-vocal-worker
```

停止或重启时手上的任务会报失败或超时收回，资源回到队列，重启后接着做。人声检测不领任务，重启后从曲库重新挑 `vocal` 为 `unknown` 的资源。
