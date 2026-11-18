# Skills Workshop

本地运行 `npm run dev` 后，进入 [Studio → B02 Skills → Skills Workshop](http://127.0.0.1:4321/#creations/skills/codex)。Library 直接读取本机 Codex 的 Skill 文件。新建 Skill 放到当前用户的 `.agents/skills`，读写也覆盖 Codex 主目录下普通的 `skills`。内置 Skill 和这个项目的 Skill 可查看。系统包、跨目录的符号链接、云端 Skill 和插件缓存在这版的文件管理范围之外。[Codex 官方 Skill 目录](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)

编辑器处理 `SKILL.md`，新建模板包括必要的 YAML 名称和描述。保存前会检查文件是否被其他软件修改。Archive 将整套 Skill 目录移出 Codex 扫描范围，附件和脚本一起保留。Restore 会尝试移回原目录，遇到同名目录会提示冲突。

## 活动图的统计口径

符合条件的 Enterprise / Edu 工作区可在 ChatGPT Desktop 的 **Settings → Usage & billing → Skill activity** 查看官方按 Skill 统计的调用次数。该功能的可用性取决于工作区与客户端。Codex App Server 的文档公开了 `skills/list` 和 Skill 启停配置方法，现有个人接入没有使用官方逐条调用数据。[官方用量说明](https://help.openai.com/en/articles/20001478-reviewing-work-and-codex-usage-and-using-personal-analytics-in-chatgpt-desktop) · [Codex App Server](https://learn.chatgpt.com/docs/app-server#skills)

本地面板的 **Activity → Sync local activity** 从 Codex 主目录的 `sessions` 与 `archived_sessions` 读取最近 30 天的本地会话记录。当前识别成功的结构化 `SKILL.md` 读取，按 Skill 与回合去重。打开过定义是一个可以观察到的信号。自动注入、未保存的会话、云端客户端和未记录结构化读取的工具都可能漏计。列表中出现 Skill 或用户提及其名称不参与计数。Codex 日志格式随版本变化，官方亦说明 transcript 不是稳定接口。[Codex Hooks 文档](https://learn.chatgpt.com/docs/hooks#hook-input-and-output)

本地 `local-content/skills.sqlite` 保存去重标识、来源、Skill 名称、日期、增量读取位置与归档索引。原始提示词、工具输出、会话正文和 API Key 不写入这份数据库。活动视图按当前机器的本地日期分组。统计与写入接口限定在环回地址开发服务，公开静态构建中该房间展示简介。

后续如果需要更完整的跨客户端统计，可以让可控的 Skill 或宿主在真正开始执行时写显式事件。把这类事件与文件读取证据分开显示。其他 Agent 客户端可以添加对应的 Skill 来源和事件适配，通过数据库的 provider 与 signal 区分统计口径。
