# White Night City / 白夜城

当前版本为 **0.7.1 / Skills Workshop**。英文、桌面优先的个人主页。左侧六栋楼用于科研，右侧六栋楼用于个人内容。小猫带访客进楼，随后可按楼层和房间访问内容。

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

标题使用 Cinzel。本地的 **Settings → Design fonts** 可以分别试换界面正文和等宽字体，默认是 Geist 与 IBM Plex Mono，选项记在当前浏览器中。**Settings → Photo studio** 可为「个人见闻」的房间上传照片、日期和配文。表单只在开发服务中开放。

楼栋、楼层、房间和照片的关系见 [内容模型](docs/content-model.md)。

本地开发版的 **The Studio → Skills → Skills Workshop** 连接本机 Codex 的 Skill 文件库。可以搜索、读取、创建、保存、归档和恢复 Skill，也可以同步已保存的本机活动记录。统计口径见 [Skills Workshop 数据与用法](docs/skills-workshop.md)。

## 城市与房间

主场景是一片连续夜景。顶灯从画面中间斜照左侧，光束边缘形成明暗过渡。标题与楼房随照明改变颜色，夜空的星光和窗灯继续缓慢变化。

| 科研 / Research | 生活 / After Hours |
| --- | --- |
| The Researcher / 学术身份 | The Observer / 个人简介 |
| The Observatory / 研究方向 | The Journal / 生活日志 |
| The Library / 论文成果 | The Bookshelf / 个人阅读 |
| The Laboratory / 实验与科研项目 | The Cabinet / 个人见闻 |
| The Notebook / 科研笔记 | The Studio / Skills 与私人创作 |
| The Network / 学术资料与联系 | The Outpost / 个人联系 |

真实履历、研究方向、论文和兴趣尚未提供，保留为可编辑的空位，不编造个人成果。白夜城本身属于个人创作。

场景使用原创 SVG / CSS，字体随项目本地提供。

## 桌面操作

- 点击楼栋：小猫跑到门口，内容准备好后过渡到楼内大厅。点击楼层，选房间。
- 楼栋外立面常驻名称。悬浮或用键盘聚焦时预取对应内容。
- 左右方向键、A / D：选择楼栋；E：访问当前房间。
- 连续点击其他楼栋：从小猫当前位置改道，只允许最后一次选择打开房间。
- M 或左侧 INDEX：展开 / 收起全部模块索引，默认关闭。
- Esc：在室内返回上一级。在街上关闭索引、取消路线或打开设置。
- 室内顶部的 City 返回街道，小猫从门口出来。Refresh building contents 重新请求楼内数据。
- 照片墙可滚动。两条及以上记录时，可使用上一条、下一条和播放。
- Ambient motion：关闭环境和行走动画；同时尊重系统的减少动态效果偏好。
- TEXT INDEX：直接阅读全部内容。没有 JavaScript 时，各楼栋链接仍可进入文字索引。

本轮主要处理电脑端，不包含新的手机端地图适配。

## 小猫与实际加载

点击楼栋后，并行开始寻路动画和房间请求；动画对应真实的访问状态，而不是假进度条。

| 状态 | 小猫与界面 | 数据行为 |
| --- | --- | --- |
| 前往房间 | 沿街跑动、目标门灯点亮 | 立即请求内容，或复用已预取的结果 |
| 等待 | 在目标门口停留 | 请求尚未完成时继续等待，最多 12 秒超时 |
| 入室 | 缩小淡出到门内，显现楼内大厅 | 只展示对应楼栋的楼层和房间 |
| 再次访问 | 仍保留短暂的真实行走路线 | 优先复用内存 / 会话缓存 |
| 刷新楼栋 | 保持当前位置 | 绕过应用缓存及浏览器 HTTP 缓存发起请求 |
| 加载失败 | 停在门口，提供重试和文字索引入口 | 失败响应不写入缓存 |
| 取消或改道 | 停止旧路线或转向新楼栋 | 旧请求即使较晚完成，也不能打开旧房间 |

缓存有效期为五分钟。悬浮和点击合并同一份正在进行的请求，避免重复请求；浏览器禁用会话存储时仍可正常访问。构建时依据内容计算 SHA-256 指纹，内容更新会自动隔离旧缓存。慢预取也不能覆盖较新的手动刷新结果。

楼栋及其楼层、房间从 `/records/<id>.json` 按需获取，照片在对应房间中加载。独立文字索引在构建时生成。

## 主要文件

- `src/data/world.ts`：初始化数据库时使用的楼栋和原有档案。
- `src/db/`：SQLite 表结构、内容读写、版本指纹和图片读取。
- `src/lib/city-layout.ts`：楼栋坐标、门口位置、街道寻路与路径采样。
- `src/lib/night-city-art.ts`：原创夜城、建筑、窗灯和星空 SVG。
- `src/components/CityScene.astro`、`CityCat.astro`：场景分层和小猫形状。
- `src/scripts/cat-controller.ts`：跑动、转向、改道、入室和离开。
- `src/scripts/record-store.ts`：请求、预取、缓存、超时和刷新竞态处理。
- `src/scripts/ui.ts`：访问状态、键盘、房间、索引和暂停菜单。
- `src/scripts/render-record.ts`：使用 DOM 文本节点生成房间内容。
- `src/pages/records/[id].json.ts`：楼栋数据，包含楼层与房间。
- `src/scripts/interior.ts`：室内导航、照片墙和时间轴播放。
- `src/styles/city.css`：夜城、环境变化、小猫和侧栏视觉。
- `src/pages/reading.astro`：可直接阅读的完整文字页。

## 验证与版本管理

`npm test` 检查街道寻路、拐角连续性、请求合并、内存与会话缓存、过期重取、版本失效、失败重试、存储受限及刷新竞态。`npm run check` 和 `npm run build` 检查类型及静态构建。交互流程另在浏览器实际操作验证。

主分支为 `main`，依赖锁文件随代码提交。`work/`、构建产物、环境变量不进入 Git。

- `v0.1.0`：初版二维小城。
- `v0.2.0`：英文双相场景与游戏界面。
- `v0.3.0`：独立科研 / 生活模块与三维轮盘。
- `v0.4.0`：反相弧线轮盘检查点。
- `v0.5.0`：常夜城市、小猫寻路入室与实际内容加载。
- `v0.6.0`：斜切双区、大标题、字体试选、室内导航与 SQLite 照片墙。
- `v0.7.0`：夜景舞台顶光、本机 Codex Skills Workshop 与活动图。
- `v0.7.1`：楼栋常驻铭牌、Cinzel 标题、独立的界面与等宽字体。

旧视觉保留在 Git 标签中。私钥、API Key 和私人材料不放入本仓库。

## 最初参考

- https://nortrom1213.github.io/
- https://nortrom1213.github.io/xu-town/

仅参考以场景组织个人内容的思路。图形、文案和实现重新制作，不沿用参考作者的身份、研究主题或素材。
