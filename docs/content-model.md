# 白夜城内容模型

这座城的层级是 **楼栋 → 楼层 → 房间 → 时间轴条目 → 照片**。每一层的父项可以有多份子项，SQLite 外键保存归属。

| 数据表 | 场景中的对应元素 | 维护内容 |
| --- | --- | --- |
| `buildings` | 地图上的楼栋和进入后的大厅 | 楼栋 ID、科研或个人分类、名称、说明、档案、顺序 |
| `floors` | 楼内的楼层选择 | 所属楼栋、层数、名称、说明 |
| `rooms` | 楼层中的门和房间 | 所在楼层、顺序、名称、展示类型 |
| `timeline_entries` | 照片墙上的时间轴条目 | 所属房间、日期、标题和正文 |
| `photos` | 一条时间轴条目中的照片 | 所属条目、文件名、图像类型、替代文字和顺序 |

## 第一个示例

个人见闻采用现有楼栋 The Cabinet。Places 层有 City walks 和 Further afield 两个房间，Discoveries 层有 Small things 和 Exhibitions，Milestones 层有 Firsts。各房间都有自己独立的照片墙。其余楼栋已接入同一模型，先用 Records 层及 Archive 房间承载既有内容。

场景内地址由稳定的标识组成。例如 `/#interests/places/city-walks` 可直达 The Cabinet、Places 层和 City walks 房间。更改显示名称不会影响路径。楼栋数据库 ID 同时与 `src/lib/city-layout.ts` 中的街道、门口坐标配对；移动楼栋时在地图配置里调整它的坐标。

The Studio 还包含 Skills 层与 Skills Workshop 房间。城市库只记录它的位置和展示方式。Skill 文件仍由 Codex 的本机目录提供，活动与归档索引保存在独立的 `skills.sqlite`。参见 [Skills Workshop 数据与用法](skills-workshop.md)。

## 本地维护和发布

Node.js 24 提供 SQLite。首次运行脚本或启动网站时，项目会以当前配置创建 `local-content/city.sqlite`，后续启动会读取数据库。表结构在 `src/db/schema.ts`，初始化数据和读取逻辑在 `src/db/content.ts`。

打开本地 **Settings → Photo studio** 选房间，填写日期、标题、配文和图片。每条可上传一到三张 JPEG、PNG 或 WebP，单张上限 8 MB。原图保存在 `local-content/photos/`，数据库记录关联与顺序。现阶段录入表单维护照片条目；楼栋、楼层和房间信息由 SQLite 管理，房间数量可继续扩展。

备份时，同时保存 SQLite 文件与照片目录。把网站做成静态构建时，Astro 从 SQLite 读取公开内容，并把楼栋 JSON 和被引用的图片写进 `dist/`。腾讯云上的 Caddy 可以直接提供这些静态文件。如果以后要在网页上持续更新内容，可再部署带登录的写入接口；多编辑者同时维护时，可迁移到托管数据库并将图片存入对象存储。
