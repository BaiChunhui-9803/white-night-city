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

个人见闻在 Cabinet。B01 Places 有 City walks 和 Further afield，B02 Discoveries 有 Small things 和 Exhibitions，B03 Milestones 有 Firsts。各房间都有自己独立的照片墙。其余楼栋已接入同一模型，先用 Records 层及 Archive 房间承载既有内容。

场景内地址由稳定的标识组成。例如 `/#interests/places/city-walks` 可直达 Cabinet 的 B01 Places 层和 City walks 房间。更改显示名称不会影响路径。楼栋数据库 ID 同时与 `src/lib/city-layout.ts` 中的街道、门口坐标配对；移动楼栋时在地图配置里调整它的坐标。

Studio 的 B02 Skills 有 Skills Workshop。城市库只记录它的位置和展示方式。Skill 文件仍由 Codex 的本机目录提供，活动与归档索引保存在独立的 `skills.sqlite`。参见 [Skills Workshop 数据与用法](skills-workshop.md)。

本地 `/studio/layout/` 可调整施工状态和显示层数。层数至少覆盖数据库已有的楼层。额外楼层显示预留的房间入口，可减少这些额外层而不动原有内容。

Dispatch 的布局为 `board`，从地图直接打开大屏，无楼层记录。私有数据在独立的 `dispatch.sqlite` 中，见 [Dispatch 数据与操作](dispatch.md)。

After Hours 的 **Outpost → B01 Records → Companion** 是宠物陪伴房间。Dispatch 计划完成时，`dispatch.sqlite` 在同一事务写入 `companion_growth`。宠物档案在 `companion_profile`，每日问候和日程奖励分别有独立的去重键。 [调研及成长规则](companion-research.md)

Laboratory 的 B01 **Experiments & code** 左侧按最近推送排列仓库，默认打开 Active。点击仓库名可在右侧查看实验面板，点击分界线可切换为面板全宽或恢复目录。仓库链接在项目名下方。原 Panel 房间链接会跳转到 Experiments & code。

**Refresh** 会立即检查仓库目录，自动检查间隔由 Agency 设置，默认一小时。Active 仓库的最近五次提交由本地服务定时更新，展开 **Repository activity** 时可以查看和手动刷新。用每个项目的 **Edit sections** 可同时选择 Pinned、Active 和 Archived。

**Bulk edit** 可勾选多个仓库，或使用 **Select shown** 选中当前筛选结果。批量操作支持添加、移除和统一设置分区。切换筛选会保留已选仓库，计数会显示当前筛选之外的选中项。

公开仓库快照与分区分别保存在内容目录的 `github-repositories.json` 和 `repository-sections.json`。公开页面读取公开数据，分区使用最近一次构建的配置。本地预览可用 Git Credential Manager 或 `WNC_GITHUB_TOKEN` 查询已登记的私有仓库，时间保存在独立的 `github-registered-repositories.json`。把小写的仓库全名与本机检出路径登记在 `laboratory-checkouts.json` 后，可以并排查看 GitHub 推送时间和本地 HEAD 提交时间。私有元数据和本地路径由本机读取接口管理。

新增站内展板时，在 `src/data/experiment-panels.ts` 登记编号、仓库、标题、发布日期和简介，并把对应的 HTML 放在 `src/experiment-panels/boards/<id>.html`。Astro 会生成 `/experiment-panels/<id>/`。现有 MM4 展板包含投影、近邻排序、单位位置、重建等势线和配对胜率。

独立实验网站在 `externalExperimentSites` 登记仓库、面板链接和是否允许嵌入。HEX Research Games 由自己的站点维护实验数据和交互，Laboratory 嵌入已有实验入口并提供独立打开的链接。受站点策略限制的面板可以只提供链接。

## 本地维护和发布

Node.js 24 提供 SQLite。首次运行脚本或启动网站时，项目会以当前配置创建 `local-content/city.sqlite`，后续启动会读取数据库。表结构在 `src/db/schema.ts`，初始化数据和读取逻辑在 `src/db/content.ts`。

打开本地 **Settings → Photo studio** 选房间，填写日期、标题、配文和图片。每条可上传一到三张 JPEG、PNG 或 WebP，单张上限 8 MB。原图保存在 `local-content/photos/`，数据库记录关联与顺序。现阶段录入表单维护照片条目；楼栋、楼层和房间信息由 SQLite 管理，房间数量可继续扩展。

备份时，同时保存 SQLite 文件与照片目录。把网站做成静态构建时，Astro 从 SQLite 读取公开内容，并把楼栋 JSON 和被引用的图片写进 `dist/`。腾讯云上的 Caddy 可以直接提供这些静态文件。如果以后要在网页上持续更新内容，可再部署带登录的写入接口；多编辑者同时维护时，可迁移到托管数据库并将图片存入对象存储。
