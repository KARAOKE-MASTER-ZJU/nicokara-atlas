# 工作程序的 systemd 服务

| 文件                            | 程序                                          | 放在哪                         |
| ------------------------------- | --------------------------------------------- | ------------------------------ |
| `nicokara-importer.service`     | [企划导入](../../apps/importer/)              | 任意能连本站的机器             |
| `nicokara-vocal-worker.service` | [人声检测](../../apps/vocal-worker/README.md) | 国内机器（或走回国代理的机器） |

两个程序都只主动连本站，不开端口；和网站的发布目录（`/opt/nicokara-atlas/current`）分开，直接从一份仓库检出运行。不开它们网站照常运行，只是没有自动采集和人声检测。

## 安装

以 root 执行（路径与 ECS 一致：Node 在 `/opt/node-v24.19.0-linux-x64`，运行账号 `nicokara`；别的机器改服务文件里对应的几行即可）：

```sh
# 1. 仓库检出（只读，属 root）
git clone <仓库地址> /opt/nicokara-workers
# 2. 人声检测要 Python 3.10+、FFmpeg 与虚拟环境（只装企划导入可跳过）
python3 -m venv /opt/nicokara-workers/apps/vocal-worker/.venv
/opt/nicokara-workers/apps/vocal-worker/.venv/bin/pip install -r /opt/nicokara-workers/apps/vocal-worker/requirements.txt
# 3. 环境文件：网站「导入」页「添加工作程序」，一台一个 Key，按用途勾选
install -m 0600 -o nicokara -g nicokara /dev/null /etc/nicokara-atlas/importer.env
install -m 0600 -o nicokara -g nicokara /dev/null /etc/nicokara-atlas/vocal-worker.env
#    两个文件各写：
#    ATLAS_URL=https://nicokara-atlas.top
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

停止或重启时手上的任务会报失败或超时收回，资源回到队列，重启后接着做。人声检测的模型改了而工作程序没升级时，它会拒绝本站发来的任务（模型名不一致），升级后恢复。
