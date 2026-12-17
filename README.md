# dsh-quote-archive

[![npm](https://img.shields.io/npm/v/dsh-quote-archive)](https://www.npmjs.com/package/dsh-quote-archive)

Local group-chat quote archive for [DeepSeek Harness](https://github.com/deepseek-ai): a `quote` tool your agent can call, and the original AstrBot management page as a sidebar “语录库” entry (library, statistics with emoji-reaction & reply-comment charts, insights, trash, people with a per-person relationship star map, collections, collaboration, local BM25 semantic search). Requires Node.js 22.13+. The QQ channel — capturing and reposting images via SnowLuma / OneBot v11, and listening for emoji-like notices over a forward WebSocket — is optional and auto-discovered from local SnowLuma or qq-bridge config files. Delivery can optionally fall back to the [dsh-im](https://www.npmjs.com/package/dsh-im) bridge (`ctx.im`) when that plugin is installed; dsh-im is never a dependency.

DeepSeek Harness 的本地群聊语录库：提供 Agent 可调用的 `quote` 工具，并把 AstrBot 版管理页（语录库 / 统计 / 数据可视化（含表情回应、引用评论图表） / 回收站 / 人物（含关系星图） / 专题合集 / 协作维护 / 语义检索）作为侧栏「语录库」入口整页移植进来。需要 Node.js 22.13+；QQ 通道（经 SnowLuma / OneBot v11 采集与回发图片，并通过正向 WebSocket 接收表情回应通知）为可选功能，会自动从本机 SnowLuma 或 qq-bridge 配置文件发现网关地址与令牌；装了 dsh-im 时还可选把发送切到 `ctx.im`（dsh-im 永不成为硬依赖）。它是 AstrBot 版《语录收集器》的 DSH 姊妹项目，按「插件的插件」思路独立开发——本插件不自己登录 QQ，只负责语录域能力。

## 状态 / Status

v0.19.0：俗名/星图按用户反馈调整，并定下双端同步的发布约定。①星图不再画投稿人：删除 `weak` 弱节点与其边、`stats.weak` 计数与页面虚线样式，星图只保留「中心人物 + 俗名 + 群昵称」三类节点。②俗名与曾用名全量展示：`star_map` 的 `person` 现在附带 `aliases:[{name,source,confidence,group_id}]`（全部已记录俗名，manual/learned/merge 全来源）与 `names:[{name,count,group_id,groups}]`（该人物在语录里出现过的全部 `subject_name` 变体，按归一化 `alias_key` 合并计数并去掉与俗名重复者）；`max_nodes` 默认从 18 提到 240，星图节点不再因上限丢名字。星图弹窗右侧改为可滚动列表，分「俗名」「曾用名（出现 N 次）」两组，点行可在图上高亮对应节点；人物卡片与人物详情新增「俗名」按钮 / 可展开的「俗名 / 曾用名」列表（`identity/list` 增加 `alias_count`、`name_count`，`identity/detail` 增加 `aliases`、`names`）。③俗名候选门槛收紧：只有出现次数 ≥ 2 且置信度 ≥ 0.80 的候选才进入人工确认队列；`lib/alias.js` 在入库（`addCandidate`）与列表查询（`listCandidates`/`countCandidates`）两处同时过滤，本地规则学习给出的置信度按形近比例落在 0.80–1.00，单次、弱证据的候选不再入队；历史上已入库的低门槛 pending 候选也不会再显示。④README 新增「更新约定 / Release policy」：本插件的功能变更会（并应）在 AstrBot 版《语录收集器》与 DSH 版同步实现、各自发版。本版没有新增配置项，`cordis.patch.yml` 保持不变；`web/manage/{index.html,script.js,style.css}` 三处增量更新；`tests/star.test.mjs`、`tests/alias.test.mjs`、`tests/coverage.test.mjs` 已同步更新（无 weak 节点、全量俗名/曾用名、候选门槛、页面列表静态断言）。

v0.18.0：人物关系星图。新增 `lib/star.js`，以「人物」为中心把俗名（`person_alias`）、群昵称变体（`quotes.subject_name`）与投稿人（`quotes.speaker`）织成一张星图：每个 `person_id` / `target_user_id` 独立组网，别名与昵称都只连到自己的中心节点，不跨人物，也不在别名之间连边。节点分四类——中心人物（`kind:"person"`，标签优先取已确认别名，其次最新昵称，兜底 `QQ <uid>`）、别名（`kind:"alias"`，带 `source:manual|learned|merge`、`group_id` 与置信度）、昵称（`kind:"nickname"`，按归一化 `alias_key` 合并并附出现次数）、投稿人弱节点（`weak:true`，虚线）；边的权重取别名置信度或 `log(1+count)` 归一化值。新增两个只读端点：`GET identity/star_map`（`person_id` 或 `user_id`，可选 `group_id` / `max_nodes`，返回 `person` + `nodes` + `edges` + `stats`，未知人物返回 `{ok:false,error}`）与 `GET identity/star_index`（人物维度汇总 `aliases` / `nicknames` / `quotes` / `groups`，供页面人物下拉使用）。管理页「人物」模块新增「人物星图」入口（人物列表每张卡片、人物详情、顶部按钮均可打开），弹窗内用**手写 Canvas** 画放射状星图：中心实心墨黑 + lime 描边，manual 别名 lime、learned 琥珀、merge 灰，昵称白底墨线，边宽与透明度按权重变化；最多显示 12 个标签并截断长名，hover 高亮节点与相邻边并弹出 tooltip（类型 / 来源 / 群 / 次数 / 置信度），点击别名节点在右侧显示详情并可跳回别名候选列表；支持拖拽平移、滚轮缩放（0.4×–3×），空数据显示友好提示，不引入 d3 / chart.js 等任何图表库。本版没有新增配置项，`cordis.patch.yml` 保持不变；页面改动仅 `web/manage/{index.html,script.js,style.css}` 三处增量；新增 `tests/star.test.mjs`（节点 / 边结构、别名与昵称去重、合并人物、群过滤、未知人物、管理 API 与页面静态断言）。

v0.17.0：可选 dsh-im（`ctx.im`）通道。新增 `lib/transport.js` 传输层抽象与两个 driver：`onebot`（原有 SnowLuma / OneBot v11 HTTP 网关）与 `im`（宿主装了 dsh-im 时可用）；`channel.driver` 为三态 `auto|onebot|im`，`auto` 默认优先 OneBot，OneBot 未启用或不可达时自动改用 dsh-im，dsh-im 未安装则静默停留在 OneBot（插件不 import、不依赖 dsh-im，绝不写进 dependencies）。dsh-im driver 只发到 `channel.imPlatform` + `channel.imChatId` 绑定的会话（dsh-im 1.0.x 是 IM 桥核心，出站只能经已注册 adapter 的 `(platform, chatId)` 发送，不能寻址任意 QQ 群）；图片先把 buffer 写入 `<archive>/im-outbox/`（保留 24 小时后自动清理），再以 `attachments:[{kind:'image', path}]` 调 `ctx.im.send(...)`，是否渲染成图片取决于 adapter；发送结果统一返回 `{ message_id, driver }`，工具的 `send`、`dsh/send` 与自动发送都走同一个 transport，发送成功仍写 `sent_quote`。宿主加载 dsh-im 时用 `ctx.inject(['im'])` 可选注入并订阅 `im/message`、`im/dispatch`（兼容 `im/im/dispatch`）事件：payload 带 `replyTo` / `quoteId` 且命中 `sent_quote` 时记录一条引用评论（`source: "im"`，30 秒去重沿用现有规则）；dsh-im 1.0.x 实际发出的 `im/dispatch` 不带回复目标，此时安全忽略，没有 im 服务时完全静默。`dsh/status`、`dsh/discover` 与通道设置响应新增 `transport` / `driver` / `driver_active` / `im_available` / `im_platform` / `im_chat_id` 字段。配置新增 `channel.driver`、`channel.imPlatform`、`channel.imChatId`；新增 `tests/im.test.mjs`（driver 选择、im 发图/发文本、未绑定会话与未安装服务的报错、入站事件→评论去重、`dsh/send` 走 transport 并记录 `sent_quote`）。dsh-im 是可选 peer，npm 包仍保持零外部依赖。

v0.24.0：混合召回（字面命中 + 向量 / BM25）。`quote` 工具 `search` 与页面语义检索不再只看向量或词频：caption、标签、OCR 正文整句/分词字面命中的候选直接加权置顶（向量余弦 + 0.6×字面分；本地 BM25 × (1+0.5×字面分)），矢量候选上限 `limit` 由调用方控制、默认 Top 提到 8，候选人带 `literal` 分；新增 `store.hybridSearchQuotes` 与 `literalMatchScore` 工具函数及 `tests/hybrid.test.mjs`。与 AstrBot v3.8.0 同步。
v0.16.0：语义检索真实化（零依赖本地 BM25）。`semantic/*` 从兼容占位变成可用的本地检索：每条语录把正文 / caption、发言人、归属昵称（含 v0.15 别名）、群名、标签与合集名拼成文档，NFKC 归一后中文按「单字 + 双字 bigram」、英文数字按词切分，写入 schema v10 的三张表——`semantic_doc`（每条语录的文档、长度、签名与全文）、`semantic_term`（倒排索引 `term → quote_id + tf`）与 `semantic_meta`；旧库启动自动建表、幂等迁移。检索用 BM25（`k1=1.2`、`b=0.75`）加覆盖率与整句短语加成，分数按本次查询的最高分归一化到 0..1，以适配页面 `min_score` 滑块（默认 0.2）；支持群过滤、limit 与空关键词返回空，页面「语义检索」模式（`quotes?mode=semantic&q=…&min_score=…`）现在返回真实结果，条目带 `score` / `semantic_text`。`semantic/status` 返回 `{id:'local-bm25', model:'char-ngram', dimension:0, ready:true}` 与已索引 / 待索引 / 进度统计；`semantic/run` 用 `setImmediate` 每批 20 条后台构建（返回 `started` 与 `task`，重复启动会被拒），`semantic/progress` 返回 `running/total/processed/ok/failed/current/started_at/finished_at/error`，`semantic/reset` 需要 `confirm` 才清空；构建只处理未索引或文本签名变化的语录（增量）。与 AstrBot 版的差异：对方依赖视觉模型生成 caption + 嵌入模型做向量余弦检索，本版完全不调用模型、不下载权重，纯词法召回，语义泛化能力有限但可解释、可离线、零依赖。新增 `tests/semantic.test.mjs`（分词、BM25 排序、增量索引、run→progress→finished 状态机、reset、群隔离、空库、`mode=semantic` 页面契约）。本版没有新增配置项，`cordis.patch.yml` 保持不变。

v0.15.0：人物俗名（别名）与昵称整理真实化。新增 schema v9 的两张表——`person_alias`（群 / 归一化别名键 / 别名 / 目标用户 / 人物 / 来源 manual|learned|merge / 置信度，`UNIQUE(group_id, alias_key, target_user_id)`）与 `alias_candidate`（候选别名与证据、出现次数、状态 pending|confirmed|rejected），旧库启动自动建表、幂等迁移。别名开始真正影响显示名：`identity/list|detail`、`quotes` 列表的 `subject_name`、`statistics.ranking`、`statistics.reactions.top_persons|top_commenters`、`insights/annual` 都优先使用「本群已确认别名」（manual > learned > merge，同群优先、短名优先），其次才是语录里的原始 `subject_name` / 群昵称；同一人物的多个昵称变体在排行里也会合并为一行。管理页「人物 → 别名候选」列表现由真实数据驱动：`GET alias/candidates` 返回 pending 候选，`POST alias/candidate_confirm` 确认后写入别名（source=learned），`POST alias/candidate_reject` 拒绝，`POST alias/learn` 在没有大模型的情况下用本地可解释规则补候选（同一人物 ≥2 个昵称变体、或投稿昵称与已绑定人物形近），响应标注 `note: "local-rule"` 与 `added/scanned/skipped/items`。`identity/cleanup` 由占位改为真实整理：扫描已绑定语录昵称里的头衔/角色前缀（`[管理]张三`）、括号备注（`张三（备考）`）、表情与装饰包裹（`🌟阿零🌟`）并归一化，`dry_run` 只出报告，`apply` 时批量改归属并把整理结果记为 merge 别名；返回 `scanned / bound_quotes / alias_names / alias_users / drop_names / title_aliases / title_quotes / titles_cleaned / quotes_unbound / samples`，`unsupported` 为空数组。`quotes/bind_name` 也从占位改为真实绑定并记住 manual 别名。本版没有新增配置项，`cordis.patch.yml` 保持不变；新增 `tests/alias.test.mjs`（schema 幂等、别名 CRUD 与去重/群隔离、候选确认与拒绝、learn 规则、显示名生效、cleanup dry-run/apply、管理 API 端到端）。

v0.14.0：年度统计与年度报告图真实化。`insights/annual` 不再返回占位：直接基于本地 `quotes` 表（本地时区年份窗口、仅图片语录、人物归属经 `person_merge` 合并）计算完整年度报告，字段与 AstrBot v3.1.0 完全对齐——`months[12]`、`hours[24]`、`weekdays[7]`（周一为 0）、`total` / `group_total` / `share`、全群排名 `rank` / `ranked_total`、`top_month` / `top_hour`、`top_tags`、`submitters`、`groups`、`first_ts` / `last_ts`、`captions`，并附该年度表情回应与引用评论汇总 `reactions`（与 `statistics.reactions` 同形状、无 trend）。`insights/annual_image` 改为纯 JS 生成的 1080×1500 竖版 SVG 海报（`data:image/svg+xml;base64,…`，文件名 `annual-<year>.svg`）：纸感底色 `#FBF5ED`、墨黑 `#111111`、荧光 lime `#D0E516`，含年份标题、核心数字卡、12 个月柱状、24 小时分布、Top5 投稿人、年度之最、代表语录与统计区间页脚；零依赖，不引入 canvas / Pillow。管理页年度报告 section 由 `bridge.js` 恢复可见（此前因「等待服务端渲染」被隐藏），页面与样式未改。新增 `tests/annual.test.mjs`（3 群 × 20 条跨年数据 + 回应/评论，逐字段断言、跨年边界、无数据年全 0、SVG 结构与转义、管理 API 端到端）。本版没有新增配置项，`cordis.patch.yml` 保持不变。

v0.13.0：管理页 API 全量对齐。从 AstrBot 版 `main.py` 与移植页 `script.js` 反推页面真正调用的端点（56 个端点 / 58 个请求方法组合），与 DSH 兼容层逐个对齐，补齐了原先缺失的 6 个端点：`semantic/run`、`semantic/progress`、`semantic/reset`（语义任务，DSH 无向量模型→兼容占位）、`identity/cluster_merge`（形近昵称变体合并到同一人物，真实写库）、`identity/cleanup`（整理旧别名，按无别名表的实际情况返回计数）、`insights/annual_image`（年度长图，返回占位 SVG）。`identity/clusters` 由空列表升级为真实的 OCR 昵称变体聚类，`insights/annual` 返回完整 AstrBot 形状的年度报告数据（统计值为 0 并标注 `unsupported`）。所有无法真实实现的端点都不报错，而是在 JSON 响应里带 `unsupported: [...]` 与 `reason` 字段。新增 `tests/coverage.test.mjs`：直接解析 `script.js` 的 `EP` 表与全部 `apiGet/apiPost` 调用点，逐端点断言 HTTP 200 / JSON / `ok !== false` / 无 "not ported" 回退，覆盖由页面自身驱动，页面以后新增调用点而兼容层没跟上时测试会直接失败。本版没有新增配置项，`cordis.patch.yml` 保持不变。

v0.12.0：同步 AstrBot 版 v3.1.0 的「表情回应 / 引用评论」采集与统计图表——新增 `sent_quote` / `quote_reaction` / `quote_comment` 三张表（schema v8），`statistics` 响应新增向后兼容的 `reactions` 子对象，管理页新增表情回应总量、情绪分布、热门回应语录、回应者与评论者排行、回应趋势图。QQ 通道在原有 OneBot v11 HTTP 基础上新增正向 WebSocket（默认 `ws://127.0.0.1:3001`，自动从 SnowLuma `wsServers` 发现，token 可用 `channel.wsToken` 覆盖）以接收 `group_msg_emoji_like` 通知；WS 不可用时静默降级，不影响其它功能。Host 工具 + 配置 + QQ 采集/回发 + 管理页七个模块（语录库 / 统计 / 数据可视化 / 回收站 / 人物 / 专题合集 / 协作维护，AstrBot 管理页整页 iframe 移植）。QQ 通道复用 SnowLuma / qq-bridge 所使用的 OneBot v11 HTTP 网关（同一传输层），不打包、不复制 qq-bridge 的代码。管理页当前接通「语录库」（浏览、检索、删除/移动、限制级、归属、群设置）、「统计」、「数据可视化」（热力图/日历/人物时间线）、「回收站」（删除进回收站、恢复、彻底删除）、「人物」（按 QQ 归属聚合、合并/拆分、待确认名单）、「专题合集」（新建/编辑/删除合集、加入/移除语录，群内用 /合集 随机看图）；协作维护已接通（本地维护成员、邀请令牌与操作记录；DSH 单机版不提供外网协作页，邀请链接里的入口地址需要你自己填写）。年度报告当时需要服务端图片渲染，暂未开放（v0.14.0 已用纯 JS 生成 SVG 长图补齐，见上）。管理页右下角还有一块「DSH 快捷操作」面板：立即采集、随机抽一条、发送到群，并可直接保存自动采集开关与采集间隔（需要 QQ 通道在线）。

## 更新约定 / Release policy

本插件与 AstrBot 版《语录收集器》是同一功能的双端实现（DSH 版为 Node/Cordis 插件，AstrBot 版为 Python 插件）。自 v0.19.0 起遵守以下约定：

- **功能同步**：任何面向用户的功能变更（新增端点 / 页面能力 / 数据表语义 / 采集行为 / 已知限制调整）都应在 AstrBot 版与 DSH 版**同时实现**，两端页面代码保持一致（仅保留载体差异，如 DSH 的 `bridge.js` 注入与 AstrBot 的 `api/` 前缀）。
- **各自发版**：DSH 版按 `0.x.0` 递增并发布到 npm / GitHub Release；AstrBot 版按 `3.x.0` 递增并在插件仓库打 tag、部署到服务器。版本号不同步编号，但每次发版的变更内容成对出现。
- **文档对齐**：两端 README / CHANGELOG 对同一功能的描述、字段名与限制说明保持一致；候选门槛等共享规则两端使用同一阈值。
- **验证底线**：DSH 版改动需 `npm test` 全绿并重装验证；AstrBot 版改动需 `python -m py_compile` + 页面 `node --check` + 服务器只读抽样，部署后确认路由数与无 Traceback。

## 安装 / Install

需要安装了 `tools` 服务的 DSH（本机 DSH NEXT 已验证），运行时 Node 内置 `node:sqlite`，无需编译原生依赖。

**QQ 通道是可选的 / The QQ channel is optional**：不配置 SnowLuma / OneBot v11 网关时，语录库、`quote` 工具与管理页全部可用，只是不自动采集、不发送。只有在需要从 QQ 采集或回发图片时，才需要「首次使用」里的三步配置。

```bash
# 从 npm 安装（推荐）
dsh plugin --profile web add dsh-quote-archive

# 或通过 DSH 插件管理器安装本地源码包
# plugin_manager install_bundle target=/absolute/path/to/dsh-quote-archive
```

npm 包：https://www.npmjs.com/package/dsh-quote-archive

安装后工具表中会出现 `quote` 工具，侧栏会出现「语录库」入口（Web GUI 需要加载浏览器半，即 `client.js`；若热重载提示 HMR 事务冲突，重启一次 DSH 即可）。点开入口加载的是原 AstrBot 版管理页（iframe），需要 Web GUI 的 `webServer` 路由可用；无 `webServer` 的无头组合只加载工具半。

## 首次使用 / First run

让「语录库」连上 QQ 只需三步（不需要手抄 access token）：

1. 启动 SnowLuma（或任何兼容 OneBot v11 的网关），确认它的 OneBot HTTP 服务在运行（默认 `http://127.0.0.1:3000`）；
2. 刷新 DSH 界面 → 侧栏「语录库」→ 右下角「DSH 快捷操作」卡片 → 点「检测通道」；
3. 检测到账号后会自动启用并保存到本地，之后即可用「立即采集」「随机一条」「发送到群」。

插件按以下顺序自动发现通道：

1. 插件配置里显式填写的 `channel.httpUrl` / `channel.accessToken`；
2. qq-bridge 的 `config.json`：`~/.qq-bridge/config.json`、`%APPDATA%\qq-bridge\config.json`、`%USERPROFILE%\qq-bridge\config.json`，或 `channel.qqBridgeConfig` 显式指定的路径；插件读取其中的 `snowluma.httpUrl` / `snowluma.accessToken`；
3. SnowLuma 账号配置 `config/onebot_<QQ号>.json` 的 `networks.httpServers`（HTTP 地址与 token）和 `networks.wsServers`（表情回应通知用的正向 WS 地址与 token）：来自 `channel.snowlumaHome`、环境变量 `SNOWLUMA_HOME`、默认的 `~/SnowLuma` / `%USERPROFILE%\SnowLuma`，以及 Windows 各盘符根目录和其下 `mission`、`tools` 目录里的 `SnowLuma`；
4. 默认 `http://127.0.0.1:3000`。

自动找不到时（例如 SnowLuma 放在非常规目录），在快捷面板左侧输入 SnowLuma 目录（含 `config/onebot_<QQ号>.json`）后重试「检测通道」，插件会把该目录与探测结果保存到 `channel.json`。

检测结果只显示通道来源；access token 不会返回给浏览器。启用后配置保存在 `<DSH_HOME>/storages/quote-archive/channel.json`（仅本地）。把 `channel.enabled` 设为 `false` 会关闭通道；默认 `"auto"` 表示按需探测。

## 配置 / Configuration

`cordis.patch.yml` 的默认配置：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `dbPath` | 空 | SQLite 文件绝对路径。留空时使用 `<DSH_HOME>/storages/quote-archive/quotes.db`，`DSH_HOME` 未设置时回退到 `~/.dsh`。 |
| `channel.enabled` | `"auto"` | 三态：`"auto"`（默认，按需自动发现并探测）、`true`（强制启用）、`false`（关闭；`channel`/`sync`/`send` 返回配置提示，其余动作完全离线可用）。 |
| `channel.httpUrl` | 空 | 留空时自动发现 SnowLuma/qq-bridge 的 OneBot HTTP 地址。 |
| `channel.accessToken` | 空 | OneBot HTTP access token（SnowLuma `accessToken`）。 |
| `channel.wsUrl` | 空 | 正向 WebSocket 地址，用于接收 `group_msg_emoji_like` 表情回应通知。留空时优先用 SnowLuma `networks.wsServers` 发现到的地址，否则按 `httpUrl` 端口 +1 推导（默认 `ws://127.0.0.1:3001/`）。 |
| `channel.wsToken` | 空 | WS access token；留空时用 SnowLuma `wsServers` 的 token，再回退到 `channel.accessToken`。SnowLuma 的 HTTP 与 WS token 可以不同。 |
| `channel.driver` | `"auto"` | 出站传输：`"auto"`（默认，优先 OneBot 网关，不可用时用 dsh-im）、`"onebot"`、`"im"`。dsh-im 是可选插件，未安装时 `auto` 停留在 OneBot。 |
| `channel.imPlatform` | 空 | dsh-im 目标平台（adapter 的 `platform`，例如 `qq`）。与 `imChatId` 同时填写才启用 im 发送。 |
| `channel.imChatId` | 空 | dsh-im 目标会话 id（adapter 的 `chatId`，例如群号）。 |
| `channel.qqBridgeConfig` | 空 | 可选：指向 qq-bridge 的 `config.json`，自动读取 `snowluma.httpUrl` / `snowluma.accessToken`。 |
| `channel.groups` | `[]` | 目标群号列表；`sync` 默认同步这些群，`send` 默认发往第一个群。 |
| `channel.autoCollect` | `false` | 后台定时采集开关（需要 `enabled` 与 `groups` 同时配置）。 |
| `channel.pollIntervalSec` | `300` | 后台采集间隔，60–86400 秒。 |
| `channel.maxMessagesPerSync` | `50` | 每次每群扫描的最近消息数，1–200。 |
| `channel.maxImageBytes` | `10485760` | 单张语录图片大小上限（字节）。 |
| `channel.timeoutMs` | `15000` | 单次 OneBot HTTP 请求超时。 |

## QQ 接入 / QQ channel

DSH 版与 AstrBot 版共用同一思路：QQ 连接交给上游，本插件只做语录域能力。推荐链路：

```text
QQ → SnowLuma（OneBot v11 网关，默认 http://127.0.0.1:3000）
        ├─ qq-bridge（可选，把 QQ 消息接给 DSH agent 对话）
        └─ dsh-quote-archive（本插件，用同一 HTTP 网关采集图片语录 / 回发语录图）
```

只需要本插件的语录能力时，启动 SnowLuma 并拿到它的 HTTP 地址与 access token 即可，不必安装 qq-bridge。若已经用 qq-bridge 接入了 DSH，则把 `channel.qqBridgeConfig` 指向它的 `config.json` 就能复用同一份 SnowLuma 端点配置。

> 许可说明：qq-bridge 使用 PolyForm-Noncommercial-1.0.0，本插件不打包、不复制其代码，仅调用其同样依赖的 OneBot v11 HTTP 接口。

## IM 通道 / dsh-im bridge

[dsh-im](https://www.npmjs.com/package/dsh-im) 是另一个 DSH 插件，提供 `ctx.im` 服务：把 agent 的对话 / 通知经已注册的 channel adapter（飞书、Telegram、mock 等）发到用户绑定的会话，并负责审批、命令与通知。本插件把它当作**可选**的出站 / 入站通道，装上就用、卸了不影响：

```bash
# 可选：安装 dsh-im（本插件不依赖它，不装也能用 QQ 通道）
# plugin_manager install_bundle target=dsh-im
```

- **出站**：`channel.driver` 为 `"im"`，或为 `"auto"` 且 OneBot 网关不可达时，语录图片先写入 `<archive>/im-outbox/`（保留 24 小时后清理），再以 `attachments:[{kind:'image', path}]` 调 `ctx.im.send({platform, chatId}, …)`；文本消息直接发 `{text}`。目标会话**必须**用 `channel.imPlatform` + `channel.imChatId` 显式绑定（dsh-im 1.0.x 没有默认会话，也不能寻址任意 QQ 群）。
- **入站**：宿主启用 dsh-im 时，插件通过 `ctx.inject(['im'])` 可选注入并订阅 `im/message` / `im/dispatch`（兼容旧命名 `im/im/dispatch`）；只有 payload 带回复目标（`replyTo` / `quoteId`）且该 message_id 命中 `sent_quote` 时，才记录一条引用评论（`source: "im"`）。dsh-im 1.0.x 实际发出的 `im/dispatch` 不带回复目标，因此当前很少触发——这是面向接口的前瞻兼容，不是完整入站通道。
- **降级**：没装 dsh-im 时该注入永不解析，插件不会 import 它、不会报错、不会刷日志，发送仍走 OneBot（未启用就返回配置提示）。
- **边界**：图片能否在目标会话里显示成图片取决于具体 adapter；QQ 群历史采集、群列表、表情回应通知仍只经 OneBot / SnowLuma。
- **依赖**：dsh-im 只作为可选 peer 使用，`package.json` 的 `dependencies` 保持为空。

## 管理页 / Management page

侧栏「语录库」打开的是 AstrBot 版《语录收集器》的管理页整页移植：`web/manage/` 里的 `index.html`、`script.js`、`style.css` 保持原样，仅新增 `bridge.js` 把 `window.AstrBotPluginPage` 桥接对象适配到本插件的 Node 兼容 API，因此页面逻辑和管理交互与 AstrBot 版一致。页面在 iframe 里运行，样式和脚本与 DSH 外壳完全隔离。

已接通（基于本地图片语录库）：

- 语录库：群列表与总数/体积、分页、关键词搜索、按群筛选、图片灯箱、限制级标记；
- 统计：总量 / 群排行 / 语录趋势，以及表情回应与引用评论图表（回应总数、情绪分布、热门回应语录、回应者与评论者排行、近 30 天趋势，v0.12.0）；
- 数据可视化：时段热力图 / 发帖日历 / 人物时间线，以及年度报告——选定人物与年份后计算年度统计并生成 1080×1500 年度长图（SVG，可预览可下载，v0.14.0）；
- 操作：删除选中、移动到其他群、整群删除、设置归属、设置限制级；
- 群设置：mode / coldown / 自动标签 / 语义 / 回收站等字段的读写（存在 `group_settings` 表）；
- 人物：按 QQ 归属聚合、合并/拆分、待确认名单、形近昵称变体聚类与合并，以及**俗名（别名）候选的确认/拒绝/学习**与**昵称整理**（头衔/括号/表情统一归并，v0.15.0）；候选只有「出现 ≥ 2 次且置信度 ≥ 0.80」才进入待确认队列（v0.19.0）；每张人物卡片与人物详情都有「星图」入口，用手写 Canvas 画出该人物的俗名 / 群昵称放射状关系图，并列出全部俗名与曾用名（v0.18.0 → v0.19.0 调整）；
- 人物筛选来自本地发言人列表；语义化面板可查看索引进度、启动/取消/清空语义索引，语录库顶部勾选「语义检索」后用自然语言描述检索（本地 BM25，v0.16.0）；发送队列、标签队列仍返回占位状态。
- API 覆盖：页面 `script.js` 里出现的全部端点（56 个 / 58 个请求方法组合）都由兼容层应答，没有 "not ported" 回退；`tests/coverage.test.mjs` 直接解析页面源码做覆盖断言（详见下文「管理页 API 对齐」）。

### 管理页 API 对齐 / Admin API parity

兼容层从 AstrBot 版 `main.py` 的 `/quote_collocter/*` 路由反推页面契约，再以本地 SQLite 能力实现。按实现程度分三类：

- **真实实现**：语录库（列表 / 搜索 / 图片 / 缩略图批取 / **`mode=semantic` 语义检索**）、统计（含 `reactions` 子对象）、数据可视化（热力图 / 日历 / 人物时间线）、回收站（删除 / 恢复 / 彻底删除）、人物（聚合 / 合并 / 拆分 / 待确认名单 / **形近昵称变体聚类与合并** / **俗名别名候选确认、拒绝与本地规则学习** / **昵称整理 `identity/cleanup`** / **`quotes/bind_name` 绑定并记住昵称** / **关系星图 `identity/star_map` 与 `identity/star_index`**）、**年度报告（`insights/annual` 真实年度统计 + `insights/annual_image` 纯 JS 生成的 SVG 长图）**、**语义索引（`semantic/status|run|progress|reset`，本地 BM25 增量构建）**、专题合集、协作维护（成员 / 令牌 / 操作记录与撤销）、设置读写。
- **兼容占位**：发送队列 / 标签队列 / 人物定时同步、`identity/match|sync|avatars`、`quotes/auto_subject` 等依赖远端成员库或视觉模型的能力。
- 占位端点返回页面可消费的零值结构，不会 404 / 500，也不会抛异常；当前没有端点再带 `unsupported` 标记（早期版本用过该标记，现已随真实实现逐个移除）。

验证方式：`tests/coverage.test.mjs` 解析 `web/manage/script.js` 的 `EP` 表与 `apiGet/apiPost` 调用点，对每个请求组合断言 `200 + JSON + ok !== false + 非 not ported`，再用临时库对七个模块做功能冒烟；`node tests/coverage.test.mjs` 单独运行即可。

协作维护模块说明：DSH 版是单机实现——维护成员、邀请令牌与操作记录都只写入本地 SQLite；「邀请链接」只是记录令牌并拼接你在「保存入口」里填写的协作页外网地址，本插件不会启动外网协作服务。

路由（均只允许回环地址访问；Web GUI 由 Electron 渲染进程携带原生会话 token 访问，普通浏览器直连会收到宿主门禁的 403）：

- `/quote-archive/ui`：静态页面，只服务 `index.html`、`script.js`、`style.css`、`bridge.js` 四个白名单文件；
- `/quote-archive/admin-api`：AstrBot 兼容 JSON API（overview / quotes / quotes-search / image / images-batch / settings / 删除 / 移动 / 归属 / 限制级 / 绑定等）。
- `/quote-archive/list`、`/quote-archive/image`：给旧 JSON 客户端的只读接口（保留，页面本身不用）。
- 以上路由都不在 `/api` 下：Web 载体的 connection 服务独占 `/api` 前缀做 RPC，插件路由必须另起命名空间。

页面只读写本机 SQLite 与图片目录，不访问网络。

## 人物关系星图 / People star map

「人物」模块里的星图把一个人物的多种称呼画在一张放射图上，用来直观回答「这个名字到底指谁、他还被叫过什么」。

- **入口**：人物列表每张卡片的「星图」按钮、人物详情标题旁的「关系星图」，或模块顶部「人物星图」按钮（会带上当前选中的人物）。弹窗右上角可切换人物、重载数据、重置视图。
- **构图规则**：中心节点是该人物（标签取已确认别名 → 最新群昵称 → `QQ <uid>`，并与人物列表显示名一致）；外圈节点只有两类——`alias` 俗名（`person_alias` 表，标注 manual / learned / merge 来源与置信度）与 `nickname` 群昵称变体（`quotes.subject_name`，按归一化 `alias_key` 合并并累计次数）。v0.19.0 起**不再显示投稿人（speaker）关联**：没有 `weak` 节点、没有虚线、`stats` 里也没有 `weak` 计数。所有边只连向中心：不跨人物、别名之间也没有边。别名置信度直接作为边权，昵称边权按 `log(1+count)` 归一化到 0.2–1。
- **完整名单**：`star_map` 返回的 `person.aliases` 是该人物**全部**已记录俗名（含来源、置信度、群），`person.names` 是语录里出现过的**全部**曾用名（归一化合并计数、去掉与俗名重复者）；`max_nodes` 默认 240，节点上限内不再截断名字。右侧详情面板改为可滚动列表，分「俗名」「曾用名（出现 N 次）」两组，点行可在星图上高亮对应节点；人物卡片新增「俗名」按钮、人物详情新增可展开的「俗名 / 曾用名」列表（数据来自 `identity/list` 的 `alias_count` / `name_count` 与 `identity/detail` 的 `aliases` / `names`）。
- **交互**：hover 高亮节点与相邻边并显示 tooltip（类型 / 来源 / 群 / 次数 / 置信度）；点击别名节点会在右侧列表里定位并高亮，并可「在别名列表里管理」跳回候选列表；拖拽平移、滚轮以鼠标为锚缩放（0.4×–3×）；节点多时按多环排布、标签最多显示 12 个（长名截断）；空数据、无别名、未知人物都会给出提示而不会报错。
- **API**：`GET /quote-archive/admin-api/identity/star_map?person_id=<person_id|user_id>&group_id=<群号>&max_nodes=<n>` → `{ok, person:{person_id,target_user_id,display_name,groups,total,aliases:[{name,source,confidence,group_id}],names:[{name,count,group_id,groups}]}, nodes:[{id,label,kind,group_id,count,confidence,source}], edges:[{from,to,weight,kind}], stats:{aliases,nicknames,groups,quotes,last_updated}}`；`GET .../identity/star_index?group_id=&limit=` → `{ok,total,items:[{person_id,target_user_id,display_name,aliases,nicknames,quotes,groups,last_seen}]}`。两个端点都是只读的，未知人物返回 `{ok:false,error:"person not found"}`。
- **实现**：构图逻辑在 `lib/star.js`（零依赖，直接读 SQLite），页面绘制在 `web/manage/script.js` 里用手写 Canvas 2D 完成，没有引入任何图表库；`tests/star.test.mjs` 覆盖节点 / 边结构、去重、合并人物、群过滤与管理 API，`tests/coverage.test.mjs` 把两个新端点纳入页面契约遍历。

## 表情回应 / 引用评论 / 统计图表

v0.12.0 起，管理页「统计」模块除了原有总量、群排行与语录趋势，还会显示一块「表情回应与引用评论」区域：回应总次数、引用评论总数、情绪分布环图（喜欢 / 欢乐 / 赞 / 心动 / 惊讶 / 热烈 / 伤感 / 生气 / 其他）、热门回应语录条形图、回应者与评论者排行、被引用最多的语录，以及近 30 天的回应 / 评论双线趋势图。数据来自新增的三张表，全部在本地 SQLite，零外部依赖。

采集链路（都需要 QQ 通道在线，即 SnowLuma / OneBot v11 可用）：

1. **发送回填**：每次通过 `quote` 工具的 `send` 动作或管理页「发送到群」发图时，插件保留 OneBot 响应里的 `message_id`，把「消息 ID → 群号 → 图片文件名」写入 `sent_quote`；这是后续把表情回应、引用评论关联回具体语录图片的唯一依据。
2. **表情回应**：插件用 Node 24 内置的全局 `WebSocket` 连接 SnowLuma 的正向 WS（自动发现 `wsServers`，或 `channel.wsUrl` 显式指定，token 用 `channel.wsToken`；断线按指数退避重连）。收到 `post_type: "notice"`、`notice_type: "group_msg_emoji_like"` 的通知时，按 `message_id` 命中的 `sent_quote` 记录回应者的 `emoji` 与情绪；`is_add: false` 表示取消回应，会删除对应行。`likes` 兼容数组与单个对象，`emoji_id` 兼容码点数字（如 `128077` → 👍）与 emoji 字符，FE0F 变体选择符会被归一，因此 ❤️ / ❤ 视为同一个表情。自己给自己点表情会被忽略。
3. **引用评论**：后台定时采集（或「立即采集」）扫描群历史消息时，若某条消息带 `reply` 段且被回复的 `message_id` 命中 `sent_quote`，就把它当作对该语录的引用评论，记录评论者与纯文本内容（`source: "reply"`）。图片采集逻辑不变。

已知限制 / Known limitations：

- **AI 召回多图只关联第一张**：一次发送多张语录图时，`send` 只保留返回的第一个 `message_id`，其它图片的回应/评论无法关联；
- **历史无法回填**：`sent_quote` 只记录插件启用之后发出的语录，插件安装前发出的老消息即使被回应也不会统计；
- **WS 依赖 SnowLuma**：表情回应依赖 SnowLuma 的正向 WebSocket（默认端口 3001）。qq-bridge 或其它网关若未开 WS、或 token 与 HTTP 不同且未配置 `channel.wsToken`，则回应采集静默失效（其它功能不受影响）；WS 不可用时插件不会重试报错刷屏，只是没有新回应数据；
- **评论去重窗口 30 秒**：同一用户对同一语录 30 秒内重复的相同文本回复只记一条，跨 30 秒的重复回复会分别计数（按真实评论次数统计）；
- **表情文本依赖 OneBot 实现**：不同 QQ 实现上报的 `emoji_id` 可能是码点、emoji 字符或平台专属 ID，未知 ID 归入「其他」情绪，不会丢失计数。

## 工具用法 / Tool actions

工具名 `quote`，参数 `action` 必填，其余按需：

```json
{"action": "collect", "group": "1031430106", "speaker": "小明", "content": "这个需求我熟", "messageId": "123456", "tag": "搞笑,经典"}
{"action": "recall", "group": "1031430106"}
{"action": "search", "query": "摆烂", "group": "1031430106", "limit": 10}
{"action": "list", "limit": 10, "offset": 0}
{"action": "groups"}
{"action": "stats"}
{"action": "channel"}
{"action": "sync", "group": "1031430106", "limit": 50, "download": true}
{"action": "send", "group": "1031430106", "tag": "经典", "caption": "今日份语录"}
```

- `collect`：收录一条语录；`messageId` 相同的消息只会写入一次（去重），`tag` 支持逗号分隔多个。
- `recall`：按群 / 发言人 / 标签过滤后随机抽一条。
- `search`：`query` 按内容子串匹配，可叠加群 / 发言人 / 标签过滤。
- `list`：按时间倒序分页列出，`limit` 1–50，`offset` 跳过条数。
- `groups`：列出已有群及其语录数。
- `stats`：总数、群数、发言人数、标签数，附各群语录数与高产发言者。
- `channel`：探测 QQ 通道是否可用（返回连接状态、登录账号、目标群、最近一次自动采集结果）。
- `sync`：从目标群拉取最近的图片消息入库，图片落盘、按 `message_id` 去重，可传 `download: false` 只记文字。
- `send`：按发言人 / 标签随机抽一条语录发到目标群；有图片时发图片（可带 `caption`），否则发文字。发送成功会记住 OneBot 返回的 `message_id`（写入 `sent_quote`），之后该消息收到的表情回应 / 引用评论才能关联回这张语录。

失败时返回 `{ "ok": false, "error": "..." }`，不会抛异常。

## DSH 快捷操作 / Quick actions

管理页右下角常驻一块 DSH 快捷操作面板（由 `web/manage/bridge.js` 注入，AstrBot 原页面没有这几个动作）：

- **立即采集**：对当前选中的群调用 `quote` 的采集链路（OneBot `get_group_msg_history` → 下载图片 → 去重入库），完成后显示新增条数；
- **随机一条**：从当前群的图片语录里随机抽一张并预览；
- **发送到群**：把刚抽到的语录（原图 + 可选附言）通过已配置的 QQ 通道发回选中的群；
- **自动采集**：勾选「自动采集」并填写间隔（秒，最小 60）后点「保存」，宿主会定时对选中的群执行上面的采集链路（重启后仍生效）。

面板状态每 30 秒刷新一次；QQ 通道未启用或离线时按钮会提示原因。自动采集设置在 `channel.json` 里持久化，token 不会回传给浏览器。对应的宿主接口在 `/quote-archive/admin-api/dsh/{status,random,send,sync,collect}` 路由下（仅回环可访问）。

## 数据结构 / Data model

`meta`（键值）、`groups`、`quotes`（`message_id` UNIQUE 去重，`created_at` 为 Unix 秒，`image_path` 为图片相对路径，`source` 标记来源 `local` / `qq`；schema v3 起还有 `restricted`、`rating`、`subject_user`、`subject_name` 四个管理页字段）、`tags`、`quote_tags`（多对多）、`group_settings`（管理页的群级设置 JSON）、`trash`（回收站：被删除图片的元数据 JSON 与删除时间，schema v4）、`sent_quote`（已发送语录的 `message_id`、群号与图片文件名，schema v8，保留 120 天）、`quote_reaction`（表情回应：群/文件名/用户/emoji/情绪，`UNIQUE(group_id, filename, user_id, emoji)` 保证同一用户对同一图同一表情只计一次，schema v8）、`quote_comment`（引用评论：群/文件名/用户/内容/来源，schema v8）、`person_alias`（人物俗名：群 / 归一化 `alias_key` / 别名 / 目标用户 / 人物 / 来源 manual|learned|merge / 置信度，`UNIQUE(group_id, alias_key, target_user_id)`，schema v9）、`alias_candidate`（别名候选：别名、证据、出现次数、置信度、状态 pending|confirmed|rejected，`UNIQUE(group_id, alias_key, target_user_id, status)`，schema v9；v0.19.0 起只有 `occurrences >= 2 AND confidence >= 0.80` 的候选会进入待确认列表）、`semantic_doc`（语义索引文档：`quote_id` 主键、群、长度、文本签名与全文，schema v10）、`semantic_term`（倒排索引：`term` + `quote_id` + `tf`，主键 `(term, quote_id)`，schema v10）、`semantic_meta`（语义索引版本等元信息，主键 `(group_id, key)`，schema v10）。数据库默认启用 WAL、外键与 5s busy timeout；旧库启动时自动 ALTER 补列并建新表（迁移幂等）。

图片存放在 `<DSH_HOME>/storages/quote-archive/images/<群号>/<message_id>.<扩展名>`，数据库里只保存相对路径；删除的图片移到同目录下的 `.trash/<群号>/`，彻底删除时清理。

## 路线图 / Roadmap

- v0.1：Host 工具 + SQLite 存储（P0，已完成）
- v0.2：OneBot v11 / SnowLuma 通道，QQ 群图片语录采集与回发（已完成）
- v0.3：侧栏「语录库」页面（React 版，已被 v0.4 替换）
- v0.4：AstrBot 管理页整页 iframe 移植（已完成，先接语录库模块）
- v0.5：管理页接通知统计、数据可视化、回收站；删除改为进回收站，支持恢复与彻底删除
- v0.6：管理页接通人物模块（归属聚合、合并/拆分、待确认名单）（已完成）
- v0.7：管理页接通专题合集模块（新建/编辑/删除、加入/移除语录）；统计面板的周报设置保存到本地 meta（不推送）（已完成）
- v0.8：管理页右下角「DSH 快捷操作」面板——立即采集、随机一条、发送到群（需 QQ 通道在线）（已完成）
- v0.9：管理页接通协作维护（本地维护成员、邀请令牌、操作记录与撤销；邀请链接需自行填写协作入口地址）（已完成）
- v0.10：首次使用自动发现 SnowLuma / qq-bridge 通道，快捷面板「检测通道」一键启用（已完成）
- v0.11：快捷面板保存自动采集开关与采集间隔，宿主热重启定时器（已完成）
- v0.12：同步 AstrBot v3.1.0——表情回应（WS 通知）、引用评论采集、统计页回应图表（已完成）
- v0.13：管理页 API 全量对齐——补齐 6 个缺失端点、人物变体聚类真实化、占位端点统一 `unsupported` 标记、页面驱动式端点覆盖测试（已完成）
- v0.14：真实年度统计（`insights/annual`：月份 / 小时 / 星期分布、全群排名、Top 标签与投稿人、年度回应汇总）与纯 JS 生成的 1080×1500 年度报告长图（`insights/annual_image`，SVG data URL，可下载），年度报告 section 在管理页恢复可见（已完成）
- v0.15：人物俗名别名真实化——schema v9 的 `person_alias` / `alias_candidate`、别名候选确认/拒绝/本地规则学习、显示名统一走别名优先级、`identity/cleanup` 昵称整理与 `quotes/bind_name` 真实绑定（已完成）
- v0.16：语义检索真实化——schema v10 的 `semantic_doc` / `semantic_term` / `semantic_meta`、零依赖本地 BM25 增量索引、`semantic/status|run|progress|reset` 真实实现、页面「语义检索」模式可用（已完成）
- v0.17：可选 dsh-im（`ctx.im`）通道——`lib/transport.js` 传输层与 `onebot` / `im` 两个 driver、`channel.driver` 三态、im 发图（outbox 附件）/ 发文本、入站回复评论（best effort）、无 dsh-im 时静默降级（已完成）
- v0.18：人物关系星图——`lib/star.js` 每人物独立组网（俗名 / 群昵称 / 投稿人）、`identity/star_map` 与 `identity/star_index` 只读端点、管理页手写 Canvas 星图（hover / tooltip / 拖拽 / 缩放）（已完成）
- v0.19（当前）：星图去投稿人关联（无 `weak` 节点）、俗名与曾用名全量列出（星图右侧可滚动列表 + 人物卡片/详情可展开列表）、俗名候选门槛收紧为「出现 ≥ 2 次且置信度 ≥ 0.80」、README 增加双端同步发布约定（已完成）
- 后续：标签编辑、周报
- 发布：DSH 插件市场（P4）

## 开发 / Development

```bash
node --check index.js
node --check lib/store.js
node --check lib/reactions.js
node --check lib/alias.js
node --check lib/annual.js
node --check lib/semantic.js
node --check lib/transport.js
node --check lib/star.js
node --check lib/onebot.js
node --check lib/collect.js
node --check lib/webapi.js
node --check lib/manage.js
node --check client.js
node --check web/manage/bridge.js
node tests/smoke.mjs       # 存储层冒烟
node tests/apply.mjs       # 插件注册 / 工具调用冒烟（伪 ctx）
node tests/onebot.test.mjs # OneBot HTTP 客户端 + 正向 WS 客户端（假 fetch / 假 WebSocket）
node tests/reactions.test.mjs # 表情回应 / 引用评论 / 统计（临时库 + schema 迁移幂等）
node tests/collect.test.mjs# 群采集与去重（假通道 + 临时库）
node tests/webapi.test.mjs  # 宿主 JSON / 图片路由（回环围栏、分页、路径越界）
node tests/manage.test.mjs # AstrBot 兼容 API 与静态管理页（分页/图片/设置/删除/统计 reactions/越界）
node tests/im.test.mjs   # 可选 dsh-im 传输：driver 选择 / im 发图与发文本 / 入站评论 / 静默降级 / dsh/send 走 transport
node tests/alias.test.mjs  # 人物俗名：schema 幂等 / 别名 CRUD / 候选确认拒绝 / 本地规则 learn / 显示名生效 / cleanup
node tests/annual.test.mjs # 年度统计（月份/小时/星期、排名、跨年边界、无数据年）+ SVG 长图 + 管理 API
node tests/semantic.test.mjs # 本地 BM25 语义检索：分词 / 排序 / 增量索引 / run→progress / reset / 群隔离 / 页面契约
node tests/star.test.mjs   # 人物关系星图：节点/边结构、别名与昵称去重、合并人物、群过滤、管理 API、页面静态断言
node tests/coverage.test.mjs # 端点覆盖（解析页面 EP + 调用点）+ 七个页面模块功能冒烟
```

以上全部由 `npm test` 串行执行。

插件采用零外部依赖：宿主半只 import `node:*` 内置模块与全局 `fetch`，浏览器半只 `require('react')`，因此从本地目录安装（pnpm link）也能直接解析。

## 许可 / License

MIT © 2026 enderdag。

例外：`web/manage/` 下的 `index.html`、`script.js`、`style.css` 复制自同作者的 AstrBot 插件 [astrbot_plugin_quote_collocter](https://github.com/EnderDAG/astrbot_plugin_quote_collocter)（AGPL-3.0），这三份文件继续以 AGPL-3.0 分发，详见 `web/manage/NOTICE.md`；本插件的其余代码仍为 MIT。
