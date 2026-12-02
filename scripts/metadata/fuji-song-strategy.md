# 偶像大师目录与关联歌手同步

定时更新使用 [歌曲目录与成员证据](../../apps/server/src/modules/metadata/sources/fuji/sync.ts)，发布包入口为 `fuji-server-update.mjs`。人工核对逐录音版本时运行 `pnpm run metadata:idolmaster-originals`。

最终规则：唯一来源ふじわらはじめ；一次 GET /list?type=music，不按系列分页。排除cover和remix；按来源song_id保留，歌名相同、大小写或标点相近均不自动合并；保留完整标题，不删除括号。四条既有用户删除记录在持久化song-overrides.json中；SC「メッセージ」5728按同一目录规则排除。合同曲标签为アイマス合同。

2026-10-13歌曲身份核对：CG「メッセージ」194（远藤フビト／滝澤俊輔）与SC 5728（鈴木静那／amazuti）是不同作品；用户随后明确选择仅保留CG194，排除SC5728，避免后续重新导入。仅合并已确认创作署名一致且共享唱片的アクセルレーション7938→3484、Large Size Party8065→3506，见[目录身份规则](../../apps/server/src/modules/metadata/sources/fuji/directory.ts)。如果保留ID消失或被人工排除，仍保留另一源条目；已核实规则的标题或系列变化则阻止导入。仅凭新同名标题不能新增合并规则，需要核对创作署名、发行信息并补充测试。

每轮输出song-identity-review.json及sync-report.identity，列出已合并ID与仍保留的同名候选。未知同名曲保留不同ID；成员证据不足进入pending-review.json。成功导入的libraryImport报告新增/更新歌曲、版本、人工覆盖及来源消失项；新加入歌曲在同一事务中自动排队搜索资源，重复运行不重复排队。历史来源消失不直接删除曲库或资源。核对脚本metadata:fuji:audit复用同一目录策略。

主要直接读取/music.member，保存歌曲级跨版本关联名义，不称为一个原唱录音版本。只有缺少member的歌曲补查其关联唱片、LIVE、明确unit链接。LIVE按song_id匹配曲目，仅提取逐曲成员，不使用活动全部出演名单；unit成员名单注明关联组合成员，不代表本曲具体阵容。没有组合成员时保留组合名为歌手，不猜人数。成员和组合都缺失的新条目进入待核验，暂不入库。指定315 ALLSTARS关联由用户规则保存；页面unit链接来源单独记录。

目录每次在线重搜；2026-10-13 完成全量详情基线后，默认依据 song_id、完整歌名、music_type 比较 selected-songs.json。已有且三项未变化的歌曲复用确认详情及真实采集时间，新增或改变的条目读取详情；改名/改系列强制刷新。无成功基线时采集全部选入歌曲。报告区分 reusedSongDetails 与 refreshedSongDetails。需要手动全量核验时运行 metadata:fuji-sync -- --full 或 metadata:fuji-server -- --full，不复用 music 详情缓存。原始补充 API 响应有效期6天。所有请求串行，默认启动间隔1000毫秒，可用FUJI_DELAY_MS设置。接口级持久缓存及同一次运行的memo去重；失败重跑继续复用已完成数据。429遵守Retry-After，临时网络/5xx最多3次；403/验证码停止并保存STOP.json，周任务不会自动绕过。来源异常不写线上曲库，成功后在同一事务内写元数据与library_state；advisory lock防止重入，保留人工标题、歌手改动及资源关联。历史源条目消失仅记录，不自动删除已有资源。

Love Live的series与偶像大师的8个目录系列标签统一采用中文分类「系列与组合」。偶像大师分类仅由/list返回的music_type映射，固定为876、765AS、SideM、アイマス合同、シャイニーカラーズ、シンデレラガールズ、ミリオンライブ！、学園アイドルマスター。具体unit不再生成此分类的筛选标签；组合名、成员和来源仍保留在歌手信息与结构化元数据中。合同系列不按成员重新拆分。

2026-10-08部署时：目录2635首，cover361，remix245，同名去重3，用户删除4，保留2022。缓存验证测试和LL标签过滤测试共17项通过。服务首次实际API完整目录重搜并导入37.288秒，/list一次，/music与/tax新增请求零，命中music2022、tax39，内存去重6。数据库新增2022首和2022条本地歌曲关联名义（非源版本ID）。网页API及过滤栏验证通过，原有1352首歌曲、2589条资源在导入前快照中均保留；重复合并新增零条。

无缓存成本约1次/list、2022次/music及约39次补充/tax，即约2062次；1秒启动间隔的理论下限约34.4分钟，通常预留35–60分钟，网络延迟和Retry-After可能延长。正常周更时多数详情超过6天，仍接近全量请求成本；缓存主要减少首次迁移、失败续跑、共享唱片/LIVE/unit和短间隔重跑的重复请求，不宣称每周仅一次请求。线上实测37秒来自迁移缓存，不能当作冷启动下载速度。

服务器：当前由 nicokara-scheduler.service 派发，默认北京时间每周三05:00。旧 nicokara-fuji.timer 保留但不同时启用。下次默认执行2026-10-14 05:00 Asia/Shanghai。脚本工作目录/opt/nicokara-atlas/current；缓存、CSV、候选证据与历史报告/var/lib/nicokara-atlas/metadata/idolmaster-originals。数据库及缓存无需重启网站才能更新歌曲。

来源：アイマス楽曲DB ふじわらはじめ https://fujiwarahaji.me/；API文档 https://api.fujiwarahaji.me/doc/v4；许可CC BY-NC 4.0 https://creativecommons.org/licenses/by-nc/4.0/。曲库备注保留署名、来源URL与许可，本站收录范围不代表全企划绝对完整。
