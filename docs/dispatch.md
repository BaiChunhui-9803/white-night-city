# Dispatch 数据与操作

从光暗交界处进入 [Dispatch](http://127.0.0.1:4321/#dispatch)。本地开发预览打开完整大屏。公开静态构建展示楼栋与大屏简介。

默认日期按 Asia/Shanghai 计算。Agent 日期栏用 `‹` 和 `›` 切换共享日历的相邻双周，中间的 **Current biweekly period** 返回当前期，右侧可按 **All agents / Codex / Antigravity** 筛选。手填范围以开始日所属的周期为切换基准。训练和日程各自按自然月浏览。

## Agent 指标（Codex & Antigravity）

**Activity** 第一行左侧是考勤，右侧是 GitHub 贡献日历和本地 Git 状态，下方是 Agent 使用统计（默认汇总 Codex 与 Antigravity，可单选查看）。首行会为加载中的数据保留空间。Agent 日期筛选和考勤日期各自独立。 [打开 Activity](http://127.0.0.1:4321/?view=activity#dispatch)

本地预览服务按 Agency 所设间隔分别检查已保存的 Codex 会话（`~/.codex/sessions` 与 `archived_sessions`）和 Antigravity 会话（`~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` 与 `conversation_summaries.db`），自动覆盖日历中的当前双周，默认一小时。Activity 可见时读取已保存的结果。**Sync agents**（或单选后的 **Sync Codex / Sync Antigravity**）会立即检查所选日期内新增和变化的文件，区间扩大时也会补扫。会话和回合 ID 用于去重。标题取本机索引的任务名并清理链接与凭据。数据库保存汇总字段，原始会话文本留在本地日志中。

- 时间累计已完成或中断的主回合，跨日期边界按选定区间截取。同一时间并行的不同任务可能重叠。
- 问答量按同时具有用户输入和最终回复的已完成主回合计数。
- Token 使用已保存的回合用量：Codex 优先取回合累计值，旧格式用消费增量补充；Antigravity 按每步 `PLANNER_RESPONSE` 的 `input_tokens + cache_read_tokens + output_tokens` 累计。已索引的关联子任务用量可合并到主任务。数值是日志中的逻辑 token 总量，计费另看账户用量。

太阳图内圈以红、黄、蓝显示个人课题、Side projects（副业）和杂项，外圈是具体任务。点击图例可放大一个类别的构成。在 **Tasks and categories** 可以更正 Category 1，并区分每个会话的 Codex / Antigravity 来源。两个指定示例分别归为副业和杂项，其余任务以本机任务名和工作目录提示初分。改过的分类优先于后续自动初分。

**Work-weighted focus** 与太阳图使用同一日期范围。用时按回合与上下班区间的实际重叠拆分，问答按完成时刻归类，Token 按本地日志保存的用量时刻归类。每项分别以该指标在所选日期内的总量为分母，上班乘 0.8，下班乘 0.2，按有数据的指标等权平均，最后归一化为百分比。

**Personal directions** 显示共享日历的当前双周。灰色为未分配活动，方向占比与 Work-weighted focus 使用同一加权口径。考勤暂时不可用时，采用未加权的活动占比并标明口径。点进度条可管理本期可用的方向，右侧可按期查阅并复用往期方向。会话按会话 ID 保存标签，跨期继续生效。移出本期方向只影响新分配时的选项。从下方拖动会话到上方的方向，即时保存。**Tasks and categories** 同样可以为会话选一个个人方向。点会话名展开该期间最近 5 条完整 Q&A，**Show 5 more** 继续读取（Codex 读取 rollout 日志，Antigravity 优先读取 `transcript_full.jsonl` 并回退到 `transcript.jsonl`）。文字按需从本机日志读取，常见凭据会做遮盖。

**Work hours and Agent timeline** 按北京时间对齐考勤和 Agent 用时。工作日以成对打卡的实际起止作为上班区间，午间、傍晚、夜间间隔及缺少完整打卡对的时段计为下班。周六、周日和日历中的中国大陆法定节假日、连休日期整天计为下班，周末调休也按下班处理。悬停或用键盘聚焦色段可查看对应会话名和起止时间。同一时段内有多条会话时会一起显示。用时合计仍按原太阳图的回合口径累计。

**Last active** 取当前数据库为该会话保存的最近事件。用时、问答和 Token 仍按选定区间汇总。色带以约 1 小时、1 天、7 天、30 天和 365 天作锚点，较新偏暖，较旧偏冷，鼠标悬停可查看北京时间。

检查覆盖本机已落盘且格式可识别的会话。页面上会标记触及文件、读取量或单条记录上限的扫描。尚未落盘的记录会在后续检查中读取。云端会话需要有可读取的本地日志才能纳入。 [转录边界](https://learn.chatgpt.com/docs/hooks#common-input-fields)

## 双周日历

在 **Period timeline** 上使用滚轮可围绕指针所在日期缩放，也可使用 `−` 和 `+`。放大到每日刻度时，标尺下方显示倾斜的星期缩写。拖动时间轴可浏览，拖动分界线可预览新的日期。

[Studio → Site services → Biweekly Calendar](http://127.0.0.1:4321/#studio/services/biweekly) 以 2026 年 11 月 2 日为起算点，默认每期连续两个自然周。上海时间跨入下一期时，日历会自动补出后续周期，当前视图跟随新一期。移动并保存一条分界线会同时改变前一期的截止和后一期的开始。方向表按周期 ID 保存，日期改变后仍属于原周期。历史可按已有 Codex 记录和成长账本重新汇总。功能启用前没有方向快照的周期会从保存的会话和其标签列出可复用的方向。

## 考勤

**Day** 显示指定日期的六个打卡时段。**Week** 以周一至周日为列，以早、中、晚和单日合计为行。上午最多计 5 小时，下午最多计 3 小时 30 分钟，晚上无上限，缺少任一端打卡时无法计算该段时长。**Month** 按自然月汇总，并可从周表或月历打开单日详情。月统计接口未返回可用记录时，月视图根据个人逐日记录汇总并注明来源。**Refresh attendance** 会更新考勤和加权统计，切换视图时可复用五分钟内的结果。

本地服务优先从加密本地库 `local-content/auth.sqlite` 读取考勤凭据（密钥存放在 Git 忽略的 `local-content/.auth-key`），未配置时回退到环境变量或 `.env.development.local` 中的 `WNC_ATTENDANCE_TOKEN` 和 `WNC_ATTENDANCE_SECRET`。在 [Studio → Site services → Authorization](http://127.0.0.1:4321/#studio/services/authorization) 可查看当前 Token 状态、到期时间与最近更新时间，加密保存 `https://iollab.maisblog.cn/` 账号密码，并通过**人工输入验证码登录**或手动粘贴 `X-Token` / `X-Secret` 更新凭据；若考勤接口在响应头返回新的 `x-token` / `x-secret`，本地服务也会自动刷新落库。考勤凭据仅由本地服务发送给考勤接口，浏览器只收到当前账号的日期、打卡时间和状态。公开静态站点不包含考勤与授权接口。

## 日程和训练

Agenda 的月份选择器用于浏览左侧日历。显示范围内跨到上月或下月的日期及事项用灰色区分。右侧四象限和下方四列始终显示全部未归档计划，包含未排期和已完成事项。**Archived** 可展开查看全部归档。点击日历日期可在指定日期新建计划，**New plan** 默认使用今天。各视图中的事项均可点击编辑，完成的计划仍可重开。四象限和 Plans 的倒计时沿用 Codex 活跃度的时间色阶。距离越近，色条越满、越暖。有起止时间的计划先显示距开始，进入时段后显示距结束。只有日期的计划在北京时间当天结束时到期。 [打开 Agenda](http://127.0.0.1:4321/?view=agenda#dispatch)

**Sync Xunji** 用训练读取接口补齐所选月份的记录。历史日期在所设刷新间隔内复用缓存。Agency 开启训记自动同步后，本地服务按设置检查当天，训练页打开时读取缓存。先前已开启的浏览器选项会迁移到 Agency，时长使用新默认值。

训练页以月历显示训练名称和时长，顶部统计当月总训练、健身和游泳时长。单次时长用起止时间计算，缺失起止时刻时使用训记提供的时长。相邻月已有缓存的训练以淡色显示。 [Dispatch → Training](http://127.0.0.1:4321/?view=training#dispatch)

点击日期后，月历下方列出该日的训练动作、分组重量与次数，以及接口返回的有氧时长、距离、热量或心率摘要。动作随现有同步缓存。旧的汇总缓存会在首查该日时补齐详情。同一天再次打开时直接读取本地缓存。完整训练接口还可提供已记录的热身、未完成组、实际休息、RPE、备注和心率趋势。官方计划、饮食、身体数据有各自的查询入口。

## Git

Git 热力图读取 BaiChunhui-9803 的 GitHub 公开贡献日历，沿用 GitHub 返回的日期、贡献数和色阶。自动刷新按 Agency 设置执行，**Refresh Git** 会手动检查。读取失败时会标记最近一次成功的缓存时间。日历下方显示本地分支、上游比较、已跟踪的变动文件和未跟踪的文件。上游比较基于本机已获取的引用。 [Dispatch → Activity](http://127.0.0.1:4321/?view=activity#dispatch) · [GitHub 贡献规则](https://docs.github.com/en/account-and-profile/reference/profile-contributions-reference)

本地预览的 Laboratory → Experiments & servers → Experiments & code 在仓库目录前显示同一份热力图。 [打开 Laboratory](http://127.0.0.1:4321/#laboratory/records/archive)

按仓库或作者筛选需要独立的提交视图。PR、Issue 和评审的逐条详情可通过 GitHub 授权连接读取。

本地 Skill 中保存脱敏的说明和接口格式。服务器使用训练专属凭据，优先读取环境变量 `XUNJI_TRAINING_KEY`，也可读 Git 忽略的 `local-content/xunji-training.key`。训练页入口能直达已安装的训记 Skill。

## Agency

在 After Hours 的 **Studio → Site services → Agency** 设置各服务的自动开关和间隔，包括已接入实验服务器的状态采样。本地预览服务运行时统一触发采集，浏览器页面可以关闭。面板显示上次检查的结果及下一次预计检查时间。设置、最近运行状态、贡献日历和提交快照保存在 `local-content/refresh.sqlite`。GitHub 提交任务定期更新 Active 仓库，其他仓库可展开历史并手动刷新。 [打开 Agency](http://127.0.0.1:4321/#studio/services/agency)

## 本地表

| 表 | 内容 |
| --- | --- |
| `codex_tasks` | 会话对应任务、标题、默认与人工类别 |
| `codex_turns` | 回合起止、问答标志、token 和关联任务 |
| `codex_directions` / `codex_direction_assignments` | 个人方向的名称与颜色，每个会话最多关联一个方向 |
| `biweekly_boundaries` | 手动调整的共享分界线 |
| `codex_period_directions` | 每期曾选用的个人方向和名称、颜色记录 |
| `dispatch_sync` | 最近一次日志扫描范围说明 |
| `agenda_items` | 日程、日期、时间、备注、优先级、完成与归档状态 |
| `training_days` / `training_items` | 成功缓存的训练日期及其标准化训练记录 |

这些表位于 `local-content/dispatch.sqlite`。本地 API 只提供给环回地址上的开发预览。备份时保存数据库，并将凭据留在支持本地保密存储的位置。
