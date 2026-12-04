# White Night City / 白夜城

当前版本为 **0.22.0**。支持桌面和手机的英文个人主页。Game City 的西区有 7 处科研入口，东区有 6 处个人入口，Dispatch 位于中央广场。可以操控小猫探索街区，也可以用 Index 直达各模块。

## 本地运行

使用 Node.js 24 LTS 和 npm。

```sh
npm ci
npm run dev
```

默认地址：http://127.0.0.1:4321/

```sh
npm test
npm run check
npm run build
npm run preview
```

`dist/` 是静态构建产物，包含页面、楼栋 JSON 和照片墙引用的图片。首次启动会在 `local-content/` 初始化 SQLite。数据库和照片随这个目录一起备份。

## 外部访问

无独立域名时，可在腾讯云 EdgeOne Makers 导入 GitHub 的 `main` 分支。选择 Node.js 24.11.0，使用 `npm ci` 安装、`npm run build` 构建，发布目录为 `dist`。Makers 分配项目子域名，中国大陆网络需通过控制台生成有效期 3 小时的预览链接。需要持续分享时可绑定自己的域名，或使用 Cloudflare Pages 的 `*.pages.dev` 地址并从目标网络验证访问。 [Makers 构建配置](https://pages.edgeone.ai/zh/document/build-guide) · [Makers 域名规则](https://pages.edgeone.ai/zh/document/domain-overview) · [Cloudflare Pages 的 Astro 指南](https://developers.cloudflare.com/pages/framework-guides/deploy-an-astro-site/)

公开版从 Git 检出直接构建。它展示城市、公开记录和可在浏览器中游玩的 Companion。本机的考勤、Codex 与 Antigravity 会话、Skills、训记和计划数据由环回地址上的开发工作台读取。把本机照片或记录发布到公开版时，使用专门准备的公开内容目录。

## 设计与模块

楼名默认使用 Cinzel，界面与等宽文字默认使用 IBM Plex Mono。本地的 **Settings → Design fonts** 可分别调节各类文字的字体，用边框标出当前场景的文字，**This view only** 可筛选这些设置。中文可独立选择系统字族。试选结果保存在当前浏览器。**Settings → Building layout** 可以为每栋楼设置施工状态和层数，新增层预留一个房间，已有楼层和房间保留。

照片墙在 **Cabinet → Places → City walks**，也可在同栋楼的其他照片墙房间查看。**Settings → Photo studio** 用于上传照片、日期和配文。

楼栋、楼层、房间和照片的关系见 [内容模型](docs/content-model.md)。

[Dispatch](http://127.0.0.1:4321/#dispatch) 提供 Activity、月度日程工作台和训记训练月历。Activity 上方是 GitHub 贡献日历和本地 Git 状态，下方是 Codex 与 Antigravity 用量统计（支持汇总或按 Agent 筛选）。Agent 统计默认使用 [Biweekly Calendar](http://127.0.0.1:4321/#studio/services/biweekly) 中的当前双周。数据定义与同步方式见 [Dispatch 数据与操作](docs/dispatch.md)。

[Laboratory → Experiments & servers → Experiments & code](http://127.0.0.1:4321/#laboratory/records/archive) 将 GitHub 仓库与实验面板放在同一个工作区。目录默认显示 Active，点击仓库名可打开站内展板或独立实验网站。[MM4 状态编码展板](http://127.0.0.1:4321/experiment-panels/hrl-imcbs-state-encoding/) 也有独立入口。

[Laboratory → Experiments & servers → Experiment Console](http://127.0.0.1:4321/#laboratory/records/servers) 以任务为入口，支持普通计划、SMAC 训练和 worker 自定义类型。可按偏好派发到服务器、关联仓库与 Panel，并查看派发时间轴和归档。 [本机配置与操作](docs/experiment-console.md)

本地开发版的 **Studio → Agent skills → Skills Workshop** 连接本机 Codex 与 Antigravity 的 Skill 文件库。可以按 Agent 筛选、搜索、读取、创建、保存、归档和恢复 Skill。开发预览自动采集两个 Agent 的活动，矩形树图显示频次，日志可追溯到会话与回合。统计口径见 [Skills Workshop 数据与用法](docs/skills-workshop.md)。

**Studio → Site services → Agency** 集中设置本地自动刷新的开关和间隔，显示训记、GitHub、Codex、Antigravity 和已接入实验服务器的最近检查状态。

## 城市与房间

Game City 使用 Phaser 3 渲染俯视街区。Map 在总览和跟随视角之间切换，右上角的小地图标出当前位置。手机竖屏总览可以轻触地图上下的楼名，让猫走到相应入口。

| 科研 / Research | 生活 / After Hours |
| --- | --- |
| Researcher / 学术身份 | Observer / 个人简介 |
| Observatory / 研究方向 | Journal / 生活日志 |
| Library / 论文成果 | Bookshelf / 个人阅读 |
| Laboratory / 实验与科研项目 | Cabinet / 个人见闻 |
| Notebook / 科研笔记 | Studio / Skills 与私人创作 |
| Network / 学术资料与联系 | Outpost / 个人联系 |
| Manuscript / 论文规划与写作 | |

地图使用虚线标注待建地块，施工中的楼栋带有警示条。地下房间也显示各自的施工状态。

真实履历、研究方向、论文和兴趣尚未提供，保留为可编辑的空位，不编造个人成果。白夜城本身属于个人创作。

## 城市操作

- 使用 WASD 或方向键操控小猫。点击或触摸街面可寻路，选择楼栋可前往门口。
- 到门口后按 E 或点击 **Enter building** 进入。楼内可点击楼层、房间门或按 ↑ / ↓ 导航楼层。
- **Map** 或 O 在城市总览和角色跟随视角之间切换。
- M 或顶部 **Index** 展开模块入口，可直接打开已有楼栋及页面。
- Esc：在室内返回上一级。在街上关闭索引、取消路线或打开设置。
- 室内顶部的 City 返回入口附近。Refresh building contents 重新请求楼内数据。
- 顶栏的楼名和面包屑可以直接回到楼栋或上一层。**Settings → Layout → Interior sidebar** 可调整楼层导航宽度。Photo studio 和 Building layout 的返回链接会打开进入管理页之前的场景。
- 照片墙可滚动。两条及以上记录时，可使用上一条、下一条和播放。
- Ambient motion 调整环境动画和相机过渡，同时尊重系统的减少动态效果偏好。
- TEXT INDEX：直接阅读全部内容。没有 JavaScript 时，各楼栋链接仍可进入文字索引。

## 场景与楼内数据

移动角色和打开楼栋各有独立操作。选择目标或靠近入口时预取楼栋数据，进入时复用这份请求。请求失败时可重试或打开文字索引。

缓存有效期为五分钟。预取和进入合并同一份正在进行的请求。浏览器禁用会话存储时仍可正常访问。构建时依据内容计算 SHA-256 指纹，内容更新会自动隔离旧缓存。慢预取也不能覆盖较新的手动刷新结果。

楼栋及其楼层、房间从 `/records/<id>.json` 按需获取，照片在对应房间中加载。独立文字索引在构建时生成。

## 主要文件

- `src/data/world.ts`：初始化数据库时使用的楼栋和原有档案。
- `src/db/`：SQLite 表结构、内容读写、版本指纹和图片读取。
- `src/lib/street-map.ts`：楼栋坐标、门口位置、通行区域和寻路。
- `src/components/CityScene.astro`：游戏画布、小地图和可访问的楼栋入口列表。
- `src/scripts/city-game.ts`、`city-street-art.ts`：Phaser 场景、碰撞、角色操控、相机和地图绘制。
- `src/scripts/record-store.ts`：请求、预取、缓存、超时和刷新竞态处理。
- `src/scripts/ui.ts`：访问状态、键盘、房间、索引和暂停菜单。
- `src/scripts/render-record.ts`：使用 DOM 文本节点生成房间内容。
- `src/pages/records/[id].json.ts`：楼栋数据，包含楼层与房间。
- `src/scripts/interior.ts`：室内导航、照片墙和时间轴播放。
- `src/styles/city-game.css`、`city.css`：地图界面、侧栏和场景过渡。
- `src/pages/reading.astro`：可直接阅读的完整文字页。

## 验证与版本管理

`npm test` 检查所有楼栋入口的寻路、道路通行、请求合并、内存与会话缓存、过期重取、版本失效、失败重试、存储受限及刷新竞态。`npm run check` 和 `npm run build` 检查类型及静态构建。交互流程另在浏览器实际操作验证。

新增文字可使用已有字体变量。需要单独预览的新角色在 `src/data/typography.ts` 登记，并在 `src/styles/world.css` 定义默认字体。高亮从当前加载的 CSS 读取。`npm test` 校验样式中的字体可在设计面板中找到。

主分支为 `main`，依赖锁文件随代码提交。`work/`、构建产物、环境变量不进入 Git。

- `v0.1.0`：初版二维小城。
- `v0.2.0`：英文双相场景与游戏界面。
- `v0.3.0`：独立科研 / 生活模块与三维轮盘。
- `v0.4.0`：反相弧线轮盘检查点。
- `v0.5.0`：常夜城市、小猫寻路入室与实际内容加载。
- `v0.6.0`：斜切双区、大标题、字体试选、室内导航与 SQLite 照片墙。
- `v0.7.0`：夜景舞台顶光、本机 Codex Skills Workshop 与活动图。
- `v0.7.1`：楼栋常驻铭牌、Cinzel 标题、独立的界面与等宽字体。
- `v0.8.0`：铭牌字体试选、施工外观、可配置的地下剖面和层间导航。
- `v0.9.0`：Dispatch 大屏、Codex 太阳图、多视图日程、训记读取，以及楼层和门洞状态。
- `v0.10.0`：Skills 自动采集、矩形树图、会话证据日志与训记执行回执。
- `v0.12.0`：固定楼名和界面字体，扩展独立的字体预览控制。
- `v0.13.0`：按场景标出字体，增加 Codex 最近活跃、训练月历和 Git 热力图。
- `v0.14.0`：扩展排版选择，支持查看每日训练动作，并在 Laboratory 复用提交热力图。
- `v0.14.1`：两处热力图沿用 GitHub 个人主页的逐日贡献数据。
- `v0.15.0`：日历、四象限、事项列表和归档共用一个月度日程工作台。
- `v0.15.1`：月历标出跨月事项，四象限、四列清单和归档覆盖全部日期。
- `v0.16.0`：GitHub 贡献日历和 Codex 统计合并到 Activity。
- `v0.17.0`：Agency 统一管理本地刷新策略，训记自动间隔改为一小时。
- `v0.17.1`：Dispatch 为 Git 日历保留布局，Agency 移到 Studio 的 Services 楼层。
- `v0.18.0`：完善全站悬停和折叠过渡，加入白夜双语标题和霓虹点阵，调整室内导航与管理页返回。

旧视觉保留在 Git 标签中。私钥、API Key 和私人材料不放入本仓库。

## 最初参考

- https://nortrom1213.github.io/
- https://nortrom1213.github.io/xu-town/

仅参考以场景组织个人内容的思路。图形、文案和实现重新制作，不沿用参考作者的身份、研究主题或素材。
