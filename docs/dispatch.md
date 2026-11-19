# Dispatch 数据与操作

从光暗交界处进入 [Dispatch](http://127.0.0.1:4321/#dispatch)。本地开发预览打开完整大屏。公开静态构建展示楼栋与大屏简介。

默认日期按 Asia/Shanghai 计算。Codex 从上周一到本周日，起止日期可自选。训练和日程各自按自然月浏览。

## Codex 指标

**Activity** 第一行左侧是考勤，右侧是 GitHub 贡献日历和本地 Git 状态，下方是 Codex 使用统计。首行会为加载中的数据保留空间。Codex 日期筛选和考勤日期各自独立。 [打开 Activity](http://127.0.0.1:4321/?view=activity#dispatch)

Activity 可见时按 Agency 所设间隔检查本机已保存的 Codex 会话文件，默认一小时。首次打开时，如果当前区间尚未检查或上次检查已满所选间隔，会立即检查。**Sync Codex** 可随时手动检查。两种方式识别新增、变化和区间扩大后需要补扫的文件。会话和回合 ID 用于去重。标题取本机索引的任务名并清理链接与凭据。数据库保存汇总字段，原始会话文本留在本地日志中。

- 时间累计已完成或中断的主回合，跨日期边界按选定区间截取。同一时间并行的不同任务可能重叠。
- 问答量按同时具有用户输入和最终回复的已完成主回合计数。
- Token 使用已保存的回合用量，优先取回合累计值，旧格式用消费增量补充。已索引的关联子任务用量可合并到主任务。数值是日志中的逻辑 token 总量，计费另看账户用量。

太阳图内圈是个人课题、mini-game 开发和杂项，外圈是具体任务。点击图例可放大一个类别的构成。在 **Tasks and categories** 可以更正任务分类。两个指定示例分别归为 mini-game 开发和杂项，其余任务以本机任务名和工作目录提示初分。改过的分类优先于后续自动初分。

**Last active** 取当前数据库为该会话保存的最近事件。用时、问答和 Token 仍按选定区间汇总。色带以约 1 小时、1 天、7 天、30 天和 365 天作锚点，较新偏暖，较旧偏冷，鼠标悬停可查看北京时间。

检查覆盖本机已落盘且格式可识别的会话。页面上会标记触及文件、读取量或单条记录上限的扫描。尚未落盘的记录会在后续检查中读取。云端会话需要有可读取的本地日志才能纳入。 [转录边界](https://learn.chatgpt.com/docs/hooks#common-input-fields)

## 考勤

**Day** 显示指定日期的六个打卡时段。**Week** 按周一至周日显示每天的打卡时间。**Month** 按自然月汇总，并可从周表或月历打开单日详情。月统计接口未返回可用记录时，月视图根据个人逐日记录汇总并注明来源。**Refresh attendance** 立即读取当前视图，切换视图时可复用五分钟内的结果。

本地服务从环境变量或 Git 忽略的项目文件 `.env.development.local` 读取 `WNC_ATTENDANCE_TOKEN` 和 `WNC_ATTENDANCE_SECRET`。考勤凭据由本地服务发送给考勤接口，浏览器只收到当前账号的日期、打卡时间和状态。公开静态站点不包含考勤接口。

## 日程和训练

Agenda 的月份选择器用于浏览左侧日历。显示范围内跨到上月或下月的日期及事项用灰色区分。右侧四象限和下方四列始终显示全部未归档计划，包含未排期和已完成事项。**Archived** 可展开查看全部归档。点击日历日期可在指定日期新建计划，**New plan** 默认使用今天。各视图中的事项均可点击编辑，完成的计划仍可重开。 [打开 Agenda](http://127.0.0.1:4321/?view=agenda#dispatch)

**Sync Xunji** 用训练读取接口补齐所选月份的记录。历史日期在所设刷新间隔内复用缓存。训练页的自动同步由 Agency 管理，默认每小时检查当天。先前已开启的浏览器选项会迁移到 Agency，时长使用新默认值。

训练页以月历显示训练名称和时长，顶部统计当月总训练、健身和游泳时长。单次时长用起止时间计算，缺失起止时刻时使用训记提供的时长。相邻月已有缓存的训练以淡色显示。 [Dispatch → Training](http://127.0.0.1:4321/?view=training#dispatch)

点击日期后，月历下方列出该日的训练动作、分组重量与次数，以及接口返回的有氧时长、距离、热量或心率摘要。动作随现有同步缓存。旧的汇总缓存会在首查该日时补齐详情。同一天再次打开时直接读取本地缓存。完整训练接口还可提供已记录的热身、未完成组、实际休息、RPE、备注和心率趋势。官方计划、饮食、身体数据有各自的查询入口。

## Git

Git 热力图读取 BaiChunhui-9803 的 GitHub 公开贡献日历，沿用 GitHub 返回的日期、贡献数和色阶。自动刷新按 Agency 设置执行，**Refresh Git** 会手动检查。读取失败时会标记最近一次成功的缓存时间。日历下方显示本地分支、上游比较、已跟踪的变动文件和未跟踪的文件。上游比较基于本机已获取的引用。 [Dispatch → Activity](http://127.0.0.1:4321/?view=activity#dispatch) · [GitHub 贡献规则](https://docs.github.com/en/account-and-profile/reference/profile-contributions-reference)

本地预览的 Laboratory → B01 Records → Experiments & code 在仓库目录前显示同一份热力图。 [打开 Laboratory](http://127.0.0.1:4321/#projects/records/archive)

按仓库或作者筛选需要独立的提交视图。PR、Issue 和评审的逐条详情可通过 GitHub 授权连接读取。

本地 Skill 中保存脱敏的说明和接口格式。服务器使用训练专属凭据，优先读取环境变量 `XUNJI_TRAINING_KEY`，也可读 Git 忽略的 `local-content/xunji-training.key`。训练页入口能直达已安装的训记 Skill。

## Agency

在 After Hours 的 **Studio → B03 Services → Agency** 设置各服务的自动开关和间隔。面板显示上次检查结果和北京时间，状态来自本地数据。手动同步和读取日期详情可按需使用。配置保存在 `local-content/refresh.sqlite`。面板管理本地预览的调度，页面内显示时钟、已缓存结果和状态的轮询独立运行。 [打开 Agency](http://127.0.0.1:4321/#creations/services/agency)

## 本地表

| 表 | 内容 |
| --- | --- |
| `codex_tasks` | 会话对应任务、标题、默认与人工类别 |
| `codex_turns` | 回合起止、问答标志、token 和关联任务 |
| `dispatch_sync` | 最近一次日志扫描范围说明 |
| `agenda_items` | 日程、日期、时间、备注、优先级、完成与归档状态 |
| `training_days` / `training_items` | 成功缓存的训练日期及其标准化训练记录 |

这些表位于 `local-content/dispatch.sqlite`。本地 API 只提供给环回地址上的开发预览。备份时保存数据库，并将凭据留在支持本地保密存储的位置。
