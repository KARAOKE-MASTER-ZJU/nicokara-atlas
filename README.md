<div align="center">

<img src="apps/web/public/icons/apple-touch-icon.png" alt="Nicokara Song Atlas 图标" width="88" />

# Nicokara Song Atlas

[在线访问](https://nicokara-atlas.com) / [功能](#功能) / [快速开始](#快速开始) / [开发说明](DEVELOP.md) / [架构导航](docs/architecture.md)

</div>

Nicokara Song Atlas 是面向日系歌曲与 Nicokara 伴奏的资料库，支持曲库检索、多维标签筛选、B 站资源搜索与导入、账户收藏和 KTV 点歌。线上由阿里云 ECS 与 PostgreSQL 提供服务，Supabase 仅用于存放加密备份。

## 功能

- **曲库检索与筛选**：支持歌曲与资源标题检索，以及系列、歌手、属性、UP 主多维组合筛选，内置樱粉 / 蔚蓝双皮肤与移动端筛选抽屉。
- **收藏与点歌**：支持默认收藏夹、多合集管理、拖拽与序号自定义排序、优先伴奏资源设置，以及连接 KTV 房间单首或批量点歌。
- **收录与审核**：粘贴视频、合集、收藏夹或 UP 主链接收录资源，曲名和演唱者都对上时自动挂歌并标注人声；新资源先以「未审核」上线，任何人都能报错，编辑模式里可以通过或拒绝。
- **曲库编辑**：支持行内改名与标签拖拽编辑，退出编辑时一次性保存；每次修改都记录操作历史，可以单条撤回。

项目正在重构：资源收录、审核与订阅将按[重构设计](docs/redesign.md)重新实现，企划元数据采集移到独立项目。

## 快速开始

安装 Node.js 24.19.0 和 pnpm 11.13.1 后，在仓库根目录运行：

```bash
pnpm install --frozen-lockfile
pnpm dev
```

启动后访问 <http://127.0.0.1:8787>（Windows 也可直接双击 `start-local.bat`）。

默认以**本地隔离模式**运行：只读浏览仓库内的示例曲库（合成数据），无需生产凭据；B 站搜索会按需访问公开上游。如需账户、编辑和点歌联调，请见[本机后端与配置](DEVELOP.md#本机后端与配置)。

## 参与开发

项目基于 **Vue 3 + TypeScript + Vite**、**Node.js 24 + Fastify 5 + PostgreSQL** 与 **Cloudflare Workers** 构建，使用 **pnpm workspace** 管理。

工程目录、本地前后端联调、命令速查、测试、打包发布与跨电脑协作见[开发说明](DEVELOP.md)，模块分工见[架构导航](docs/architecture.md)，早期建站记录见[历史建站方案](docs/history/README-before-github.md)。

## 仓库与说明

本项目为私有仓库，未添加开源许可证，也未完成曲库与素材的公开授权审查。

组织主仓为 [KARAOKE-MASTER-ZJU/nicokara-atlas](https://github.com/KARAOKE-MASTER-ZJU/nicokara-atlas)，日常开发在个人私有 fork 进行。协作背景与内部规范见[组织飞书首页](https://jcntv1iqoo5s.feishu.cn/wiki/SG9vw1JOViCrQfkl9tbcNqClnXe)、[内部开发说明](https://jcntv1iqoo5s.feishu.cn/wiki/FozEw4uCki4Q2ik4vcYc1znknAe)与[点歌项目说明](https://jcntv1iqoo5s.feishu.cn/wiki/C8wvw4bGYi5cokkMFJDcAar3nZg)。
