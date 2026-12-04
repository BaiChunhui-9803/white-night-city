# Skills Workshop

本地运行 `npm run dev` 后，进入 [Studio → Agent skills → Skills Workshop](http://127.0.0.1:4321/#studio/skills/codex)（`#studio/skills/antigravity` 指向同一工作坊）。Library 同时读取本机 Codex 和 Antigravity 的 Skill 文件库，可按 **All agents / Codex / Antigravity** 筛选。新建 Skill 可选择保存到当前用户的 `.agents/skills`（Codex）或 `~/.gemini/config/skills`（Antigravity 全局），读写也覆盖 Codex 主目录下普通的 `skills`。Codex 内置、Antigravity 内置（`~/.gemini/antigravity/builtin/skills`）、Antigravity 插件目录（`~/.gemini/config/plugins/*/skills`）和当前项目的 Skill 可查看。系统包、跨目录的符号链接、云端 Skill 和插件缓存在这版的文件管理范围之外。[Codex 官方 Skill 目录](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)

编辑器处理 `SKILL.md`，新建模板包括必要的 YAML 名称和描述。保存前会检查文件是否被其他软件修改。Archive 将整套 Skill 目录移出扫描范围，附件和脚本一起保留。Restore 会尝试移回原目录，遇到同名目录会提示冲突。

## 任务、分类与关系

[Tasks](http://127.0.0.1:4321/?skills=tasks#studio/skills/codex) 是工作坊的默认入口，优先选择 Codex 来源。常用任务卡与本地关键词搜索提供技能顺序、所需材料和交付要求。选择 DyIM / SC2BA 后会带入项目总控。工作目录、材料、任务要求和生成的调用指令都可以调整，复制后交给 Codex 使用。

分类树覆盖本地技能库，并预置 18 项学术科研技能。逻辑能力下列出不同来源文件，科研集合的 Codex 副本默认优先。同名的其他副本可核对归集、选择首选来源或拆分管理。Library 继续提供原文件编辑与归档操作。

局部关系图区分场景路由、协作、依赖和可替代关系。已有科研总控中的明确引用用于初始化关系，其余引用形成候选。关系附有来源文件、行号与修订依据，来源更新后可以重新核对，也可以手动维护关系。

“保存组织方式”将分类、副本偏好、关系和任务路径保存在 `local-content/skills.sqlite`。“同步总控路由”提供同步前后预览，写入可编辑 Codex 总控的专用区块与 `references/wnc-skill-routes.md`，并检查文件及组织版本。原内容备份在 `local-content/skill-route-backups/`。Activity 的使用证据继续保存在原有记录中。

## 日志和矩形树图

[Activity](http://127.0.0.1:4321/?skills=activity#studio/skills/codex) 有矩形树图和分页明细，支持按 Agent（All agents / Codex / Antigravity）切换。点击矩形按 Skill 筛选明细。每行显示北京时间、Agent 标识、会话链接、回合 ID 和证据。历史来源缺失时，会把只能追溯到日期的记录标出来。

| 证据 | 口径 |
| --- | --- |
| Skill file read | Codex 成功的结构化读取、Antigravity `read_file` 读取，或经命令路径和实际输出互相印证的 PowerShell 读取 |
| Attached skill | 会话中已保存的结构化 Skill 附件。文本里提到名字不会计数 |
| Verified execution | 受控工作流的实际执行回执。训记记录读取结果，自发自收邮件记录客户端确认的发送成功 |

同一个 Skill 在同一回合可以有多条证据。矩形树图在当前来源和日期范围内按 Agent、Skill 与回合合并。没有会话回合的受控执行各计一次。用 Evidence 切到 Verified executions 可单独查看真实执行回执。

## 自动采集

开发预览按 Agency 设置分别扫描本机 Codex 主目录的 `sessions` / `archived_sessions` 以及 Antigravity 数据目录的 `brain/<conversation-id>/.system_generated/logs/transcript.jsonl`，默认每 30 秒一次。活动页可见时每 15 秒读取本地统计并刷新显示。关闭浏览器标签不会停止开发服务器中的采集。手动同步仍可用。升级后首次扫描会重新读取最近 30 天的日志，补全旧记录的时间和会话，并恢复能确认的漏记。 [打开 Agency](http://127.0.0.1:4321/#studio/services/agency)

如果主要在终端工作，可以用 `npm run skills:collect -- --watch` 同时运行 Codex 与 Antigravity 采集器，按 Ctrl+C 结束。只扫一次用 `npm run skills:collect`。两种采集用相同的 SQLite 记录和增量位置。旧记录的日期和计数保留，只有原始事件可读时补充细节。

PowerShell 采集支持 `Get-Content -Raw -Encoding utf8`。同一批命令后续步骤失败时，首条读取的路径和输出开头的 Skill 元数据一致，仍可记录该读取。采集规则升级后会重新核验旧版本的增量位置。在 `local-content/skills.sqlite` 里按 `provider`（`codex` / `antigravity`）保存时间、Skill、证据来源、会话／回合标识和去重信息。原始提示词、会话正文、命令输出和凭据均留在原处。这些数据和接口只在本地开发预览中使用。

符合条件的 Enterprise / Edu 工作区的 ChatGPT Desktop 提供官方聚合 Skill activity。公开的 App Server 支持传入结构化 Skill，Hooks 提供回合和工具生命周期事件；当前使用的本地接口没有可依赖的逐次 Skill 执行通知。直接注入而未保存证据、未保存的会话和云端会话都可能看不到。增加可核验的实际执行覆盖率，需要在可控技能的执行入口写回执。 [官方用量说明](https://help.openai.com/en/articles/20001478-reviewing-work-and-codex-usage-and-using-personal-analytics-in-chatgpt-desktop) · [App Server](https://learn.chatgpt.com/docs/app-server#skills) · [Hooks](https://learn.chatgpt.com/docs/hooks)

## 训记验证

Dispatch 的 Xunji 同步在发出实际训练读取请求后写回执，命中缓存而没有请求时跳过执行计数。在本地项目内运行 `npm run skills:check-xunji` 可验证当天的只读接口。脚本使用现有本地训练凭据，并在能读到当前 Codex（`CODEX_THREAD_ID`）或 Antigravity（`ANTIGRAVITY_CONVERSATION_ID`）回合时关联会话和回合。Activity 可验证接口回执和文件读取证据是否归为同一次。

## 邮件回执

用户级 `email-to-self` 由 Library 自动发现。邮件客户端确认发送后，Skill 在项目目录运行 `node scripts/record-email-to-self.mjs --sent`。回执保存记录时间、成功结果和可关联的 Codex 或 Antigravity 会话及回合。邮件地址、主题、正文和附件留在邮件客户端。
