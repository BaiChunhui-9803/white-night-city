# 白夜城内容模型

这座城的层级是 **楼栋 → 楼层 → 房间 → 时间轴条目 → 照片**。每一层的父项可以有多份子项，SQLite 外键保存归属。

| 数据表 | 场景中的对应元素 | 维护内容 |
| --- | --- | --- |
| `buildings` | 地图上的地块或楼栋和地下剖面 | 楼栋 ID、科研或个人分类、名称、说明、档案、顺序、施工状态和显示层数 |
| `floors` | 楼内的楼层选择 | 所属楼栋、层数、名称、说明、施工状态 |
| `rooms` | 楼层中的门和房间 | 所在楼层、顺序、名称、展示类型、施工状态 |
| `timeline_entries` | 照片墙上的时间轴条目 | 所属房间、日期、标题和正文 |
| `photos` | 一条时间轴条目中的照片 | 所属条目、文件名、图像类型、替代文字和顺序 |

## 第一个示例

个人见闻在 Cabinet。Places 有 City walks 和 Further afield，Discoveries 有 Small things 和 Exhibitions，Milestones 有 Firsts。各房间都有自己独立的照片墙。楼层名称用于说明其中的功能，房门展示对应房间的施工状态。

公开地址的第一段使用楼名的小写形式。例如 `/#cabinet/places/city-walks` 可直达 Cabinet 的 Places 层和 City walks 房间。楼栋路径集中在 `src/data/building-addresses.ts`。旧地址也会打开原位置，进入后会显示当前路径。SQLite 和地图坐标使用稳定的楼栋 ID，移动楼栋时在 `src/lib/city-layout.ts` 调整坐标。

Studio 的 Agent skills 层有 Skills Workshop；Site services 层提供 Agency、Biweekly Calendar、Route Catalogue 与 Authorization。城市库只记录房间位置和展示方式。Skill 文件由 Codex 和 Antigravity 的本机目录提供，活动与归档索引保存在独立的 `skills.sqlite`（参见 [Skills Workshop 数据与用法](skills-workshop.md)）；本地加密凭据与考勤 Token 状态保存在独立的 `auth.sqlite`（配合 `local-content/.auth-key` 加密存储，不进入静态构建）。

本地 `/studio/layout/` 可调整施工状态和显示层数。层数至少覆盖数据库已有的楼层。额外楼层显示预留的房间入口，可减少这些额外层而不动原有内容。

Dispatch 的布局为 `board`，从地图直接打开大屏，无楼层记录。私有数据在独立的 `dispatch.sqlite` 中，见 [Dispatch 数据与操作](dispatch.md)。

Research 的 **Manuscript → Research planning → Research Roadmaps** 提供论文写作流程图。拖动节点调整排布，选中起点后用 **Connect nodes** 创建边。在节点的 **Add subdiagram** 添加子图，可原地展开编辑或用 **Open subdiagram** 进入独立画布。编辑器自动保存不完整的图，并以独立的 `roadmaps.sqlite` 记录图、类别、标签和历史版本。**Graph history** 查看整图版本，**Node history** 包含节点及其子图的变化。资源通过仓库、面板、会话或已索引 Q&A 的稳定 ID 保存。 [打开 Research Roadmaps](http://127.0.0.1:4321/#manuscript/planning/roadmaps)

在画布中，**Delete** 删除选中的节点或连线，**Ctrl+C / V / X** 复制、粘贴或剪切节点，**Ctrl+Z** 撤销当前编辑中的操作。复制模块会带上它的子图和子图内的连线。

**Grid size (px)** 调整网格间距。开启 **Snap to grid** 会对齐母图和子图的节点位置及宽高。选中节点后可拖右下角，或在检查器里输入宽度和高度。

After Hours 的 **Outpost → Companion & connections → Companion** 是宠物陪伴房间。Dispatch 计划完成时，`dispatch.sqlite` 在同一事务写入 `companion_growth`。宠物档案在 `companion_profile`，每日问候和日程奖励分别有独立的去重键。 [调研及成长规则](companion-research.md)

Laboratory 的 **Experiments & servers** 层有 **Experiments & code** 和 **Experiment Console**。Experiments & code 默认显示 Active，按活动排名展示最多三个仓库。All 按最近 GitHub 推送排列。点击仓库名可在右侧查看实验面板。中间分隔栏可左右拖动，两侧箭头逐级扩大对应区域，双击握柄可恢复均分。仓库链接在项目名下方。原 Panel 房间链接会跳转到 Experiments & code。

**Refresh** 会立即检查仓库目录，自动检查间隔由 Agency 设置，默认一小时。排名优先按最近活动分为 7 天内、30 天内和更早，再结合最近推送或本地提交的时间、近 30 天提交活跃天数与近 90 天的历史提交天数。服务按 Agency 设置收集候选仓库的最近 50 条提交用于排名，**Repository activity** 展示最近五条。**Edit sections** 管理 Pinned 和 Archived，归档仓库退出 Active。

仓库目录上方的 **Last 7 days** 按上海时间从左到右显示含今天在内的七个日期。每格显示星期和日号，周一用边线标出。柱高表示当天的提交数，颜色区分当前筛选结果中的仓库。点击某天可展开提交标题和时间。

绿色条统计同一个近七天窗口。接入本地检出的仓库按本地分支与当前 HEAD 去重计数。其他仓库使用保存的 GitHub 默认分支记录。样本不完整时用 `≥` 标记。红色条统计当前工作区与暂存区的待提交文件，包含未跟踪文件和冲突。总数按文件路径去重，忽略规则过滤掉的文件不计入。已提交但领先于上游的提交另行显示。两种横条分别按当前筛选列表中的最大值绘制。

本地仓库卡片的 **Commit & push** 先暂存 Git 可见的改动并创建本地提交，再推送当前检出分支。已有上游时推送到上游分支，首次推送会在 `origin` 创建同名分支并设置跟踪。干净的工作区直接推送已有提交。推送按 Git 的快进规则执行，完成后核对远端 SHA，并刷新待提交文件、提交历史和分支图。推送失败时，已创建的本地提交可以继续重试。**Refresh** 也会核对各本地检出的推送分支。

仓库卡片的 **Branches** 会标红有独有提交的本地分支数。展开后，主线和分支用走线呈现，红线与红色 `+N` 表示该分支还有 N 个提交未进入基准历史。主线锚点来自 Git 的共同祖先或已包含的分支头。GitHub 默认分支是远端比较基准。本地与远端基准分支的提交不同时，分别绘制两组走线。**Branch details** 可展开分支头、跟踪关系及 GitHub 对比链接。点击 **Refresh branches** 可重新核对本地与远端。

**Bulk edit** 可勾选多个仓库，或使用 **Select shown** 选中当前筛选结果。批量操作支持添加、移除和统一设置分区。切换筛选会保留已选仓库，计数会显示当前筛选之外的选中项。

公开仓库快照与手动分区保存在内容目录的 `github-repositories.json` 和 `repository-sections.json`。公开页面用公开推送计算 Active，Pinned 和 Archived 使用最近一次构建的配置。本地预览可用 Git Credential Manager 或 `WNC_GITHUB_TOKEN` 查询已登记的私有仓库，时间保存在独立的 `github-registered-repositories.json`。White Night City 自动读取当前项目的 Git 检出。其他已登记仓库可在 `laboratory-checkouts.json` 指定检出路径，校验远端后显示本地 HEAD 时间。私有元数据和本地路径由本机读取接口管理。

新增站内展板时，在 `src/data/experiment-panels.ts` 登记编号、仓库、标题、发布日期和简介，并把对应的 HTML 放在 `src/experiment-panels/boards/<id>.html`。Astro 会生成 `/experiment-panels/<id>/`。现有 MM4 展板包含投影、近邻排序、单位位置、重建等势线和配对胜率。

独立实验网站在 `externalExperimentSites` 登记仓库、面板链接和是否允许嵌入。HEX Research Games 由自己的站点维护实验数据和交互，Laboratory 嵌入已有实验入口并提供独立打开的链接。受站点策略限制的面板可以只提供链接。

## 本地维护和发布

Node.js 24 提供 SQLite。首次运行脚本或启动网站时，项目会以当前配置创建 `local-content/city.sqlite`，后续启动会读取数据库。表结构在 `src/db/schema.ts`，初始化数据和读取逻辑在 `src/db/content.ts`。

打开本地 **Settings → Photo studio** 选房间，填写日期、标题、配文和图片。每条可上传一到三张 JPEG、PNG 或 WebP，单张上限 8 MB。原图保存在 `local-content/photos/`，数据库记录关联与顺序。现阶段录入表单维护照片条目；楼栋、楼层和房间信息由 SQLite 管理，房间数量可继续扩展。

备份时，同时保存 SQLite 文件与照片目录。把网站做成静态构建时，Astro 从 SQLite 读取公开内容，并把楼栋 JSON 和被引用的图片写进 `dist/`。腾讯云上的 Caddy 可以直接提供这些静态文件。如果以后要在网页上持续更新内容，可再部署带登录的写入接口；多编辑者同时维护时，可迁移到托管数据库并将图片存入对象存储。
