# 自动更新范围与本地预览

本地预览只读取曲库与采集快照文件，生成新文件，不连接数据库、不触发服务器任务、不发布。生产更新入口会写数据库，不能用来做本地演示。

## 已实现的自动更新

当前定时更新由 nicokara-scheduler 派发，以 scheduled_tasks 配置为准。以下为默认北京时间；旧来源 timer 保留但不同时启用。执行通道和并行规则见 task-execution.md。

| 曲库             | 来源与收录规则                                                                                | 可自动变化的范围                                                                                                            | 仓库定时配置 |
| ---------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------ |
| BanG Dream! 原创 | Bestdori、Moenotes 日本区；明确原创，排除标题限制项                                           | 追加歌曲和原唱、修复来源歌手标签；已有曲名及人工资源不按来源覆盖                                                            | 周一 05:00   |
| BanG Dream! 翻唱 | 同次完整来源刷新；明确 cover 及指定 Moenotes 非原创分类                                       | 已关联歌曲保留「邦多利翻唱」标签，移除 BanG Dream! 大类；新曲追加占位歌手版本；未关联的同名曲暂缓并进入核对                 | 周一 05:00   |
| Love Live!       | LL-Fans 系列 ID 1—8；具名非伴奏版本中取最小版本 ID                                            | 追加歌曲、稳定原唱，更新来源曲名、歌手和系列；与上次来源不同的人工曲名/歌手保留                                             | 周二 05:00   |
| 偶像大师         | ふじわらはじめ；支持系列，排除 cover/remix、人工排除项；按源 ID 保留，仅合并核实同曲的指定 ID | 追加歌曲和关联成员版本；有上次来源基线时更新未人工修改的曲名/成员；系列标签跟随来源；新增歌自动搜索资源，同名候选写核对报告 | 周三 05:00   |

LL 的最小 ID 是当前收录约定，不是来源认证的原创/原唱事实。偶像大师的成员可能跨版本或来自关联组合，不能作为录音版本完整演唱阵容。LLWiki、Bandori Wiki 等旧候选采集工具没有经真实样本验证的原唱自动导入能力；其余人工曲库也没有统一的自动更新适配器。资源搜索、可用性检查和人声检测是另外的任务，不等于歌曲目录同步。

来源消失不自动删除歌曲。邦多利失去原创确认时暂停提升候选目录；LL 分页不完整时不导入；偶像大师失败或目录异常缩减时不导入。

## 本地预览

先安装依赖。`--library` 接受曲库 JSON，或只读 `/api/library` 响应的 `{data,version}`。默认基线是仓库测试快照；线上当前曲库应另下载到被忽略的 `outputs/`，不包含账号与收藏。

```powershell
pnpm run metadata:preview --library=tests/fixtures/published-library.json --bandori-root=outputs --out=outputs/local-preview
pnpm run metadata:preview:test
```

预览复用服务器导入的合并函数。`--bandori-root` 下必须有成功且相互对应的 `bang-dream-originals/latest-run.json`、原创 catalog 和 `bang-dream-jp` 来源报告/catalog。获取新数据使用独立输出目录：

```powershell
$env:BANDORI_OUTPUT_ROOT='outputs/local-sources'
# 已有本地成功原创 catalog 时，先复制到新目录的 bang-dream-originals/catalog.json
# 作为来源增量基线；没有基线时，本轮来源增量会将整个目录视为新增。
pnpm run metadata:bandori-originals

$env:LLFANS_OUT='outputs/local-sources/llfans'
node apps/server/dist/modules/metadata/sources/llfans/download.js --refresh

# 偶像大师完整刷新可能需要较长时间；使用独立目录，并复制必要人工排除/关联配置。
$env:FUJI_OUT='outputs/local-sources/idolmaster'
pnpm run metadata:fuji-sync
```

这些采集命令只写本地元数据，不调用 `*-server-update.mjs`。失败目录不能作为成功更新；需要展示旧快照时显式传入旧目录，并检查报告中的来源时间。

```powershell
pnpm run metadata:preview --library=outputs/current-library.json --provenance=outputs/previous-source-data.json --bandori-root=outputs/local-sources --llfans-root=outputs/local-sources/llfans --fuji-root=outputs/local-sources/idolmaster --out=outputs/local-preview
```

`--provenance` 是上次已导入 `metadata_entities` 中 track 的 `source_data` 数组，仅供可信维护者通过只读方式导出。已有 LL 曲库必须提供它，否则预览拒绝 LL 阶段，避免没有人工修改基线时覆盖曲名/歌手。偶像大师没有该基线时不更新已有曲名/成员。来源字段和完整曲库都不提交 Git。

输出 `REPORT.md`（摘要）、`report.json`（完整差异与核对证据）、`library-preview.json`（合并后曲库）。每个来源顺序基于上一阶段的结果，失败阶段保持曲库不变，命令最终返回非零退出码。差异区分业务字段与仅标签顺序变化，并标出上次导入过但当前缺失、可能被重新加入的歌曲；预览不会自动裁决人工删除。

## 2026-10-12 本地验证

使用当日线上曲库与来源记录的只读副本作为基线。邦多利现场刷新成功：437 首原创，378 首翻唱候选；来源相较旧本地目录有 2 首新增，但线上基线已有这两首，因此实际新增 0。366 首翻唱将补回企划标签，12 首同名翻唱暂缓；资源、原唱没有改变。

LL-Fans 本次刷新返回 HTTP 503。改用 2026-10-07 的完整 917 首快照演示：1 首《As Time Goes By》及其版本会重新加入，属于来源记录已有、当前曲库缺失的恢复候选，不能当成新曲。偶像大师使用 2026-10-09 的 2,022 首快照，没有业务字段新增或修改。两者快照结果均不能证明当前来源最新状态。

需进一步明确的生产策略：是否允许重新加入人工删除的歌曲，以及手工移除的企划/系列标签是否应被同步补回。本次仅生成本地预览，不修改现有生产策略。

随后已定位 LL 旧接口503：官网脚本使用的地址为 `https://ll-fans.jp/api/graphql`，采集器现已切换并完成最新分页验证。新接口下载917首 / 3,329个版本，与已导入来源比较无新增、修改或消失；来源内部无完全同名歌曲。当前曲库仍缺少之前已导入的《As Time Goes By》，应核对人工删除意图。当前库有7组完全同名，其中LL涉及3组：《Memories》《Anniversary》与偶像大师同名但属于不同作品；《異次元★♥BIGBANG》是跨企划同一歌曲的两条来源记录，偶像大师关联成员少于官方七人阵容。只报告，不自动合并或写入曲库。

用户随后确认排除 As Time Goes By 和广播体操，并合并聯动曲。策略已在两种来源导入中实现；实际选入915首，原始采集仍保留917首供审计。当前曲库副本的本地预览删除广播体操歌曲/版本、合并聯动歌曲/版本，没有新增歌曲或删除视频，全部9,548条视频内容保持不变。只有指定来源ID参与合并，Memories、Anniversary等其他同名作品保持分开。详细规则见 README 的“用户确认的 LL 策略”。本次仅修改个人 fork 和本地预览，尚未向线上应用数据修正。
