# White Night City / 白夜城

当前版本：**0.3 / Celestial Orbit**。英文、桌面优先的个人主页，以可拖曳的三维椭圆轮盘连接十二份独立内容：白天是科研中的我，黑夜是生活中的我。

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

`dist/` 为静态构建产物。本项目目前只在本地运行，没有配置远程 Git 仓库或云端部署。

## 昼夜模块

两侧是十二份独立记录，并非同一批内容的两套配色。

| 白天 / Research · 烛柱 | 黑夜 / After Hours · 月相 |
| --- | --- |
| Research profile / 学术身份 | Personal profile / 生活中的我 |
| Research directions / 研究方向 | Life journal / 生活日志 |
| Publications / 论文成果 | Reading & thoughts / 个人阅读 |
| Experiments & code / 实验与科研项目 | Interests & curiosities / 兴趣收藏 |
| Research notes / 科研笔记 | Personal creations / 私人创作 |
| Academic links / 学术资料与联络 | Personal connections / 生活中的联系 |

真实履历、研究方向、论文和具体兴趣尚未提供，保留为可编辑的空位。白夜城本身记录在夜侧的 Personal creations 中，不作为科研成果。

## 桌面操作

- 拖曳轮盘旋转；松手后按速度惯性滑行，再吸附到最前端位置。
- 在轮盘范围内滚动鼠标滚轮或触控板进行滑动。
- 左右方向键、A / D：前后切换轮盘位置。
- 点击非当前元素：转到前端；点击当前元素或按 E：打开对应档案。
- T：转到对侧半圈，同时切换昼夜与对应身份内容。
- M 或左侧 INDEX 按钮：展开 / 收起全部模块索引。侧栏默认关闭，按昼夜分组。
- Esc：关闭档案、关闭侧栏，或打开暂停菜单。
- 暂停菜单可返回标题界面、调整动态效果、直接打开档案。
- TEXT INDEX：独立文字索引，也可在不启用 JavaScript 时浏览。

本轮优先处理电脑端，手机轮盘的交互与布局适配留待后续版本。

## 主要文件

- `src/data/world.ts`：十二模块内容、昼夜归属、公开身份和联系方式。
- `src/components/CelestialOrbit.astro`：轮盘结构与三维摆放。
- `src/lib/orbit-art.ts`：六种月相与六种烛柱高度的原创 SVG。
- `src/lib/orbit-math.ts`：角度、半圈归属、最短路径、阻尼和吸附计算。
- `src/scripts/orbit-controller.ts`：鼠标、滚轮、惯性、动画与选择状态。
- `src/components/ModuleSidebar.astro`：默认收起的左右分组索引。
- `src/scripts/ui.ts`：昼夜联动、档案、键盘、侧栏和暂停菜单。
- `src/styles/orbit.css`：桌面轮盘、景深与侧栏视觉。
- `src/styles/world.css`、`src/lib/world-art.ts`：双相环境与档案视觉。
- `src/pages/reading.astro`：按科研 / 生活分组的完整文字页。

数据顺序为前六项黑夜、后六项白天。若增删位置，需同步更新轮盘数学常量及视觉元素；测试会检查模块唯一性与半圈归属。

## 实现说明

使用 CSS perspective / preserve-3d 构成实际三维轨道，月球与烛柱保持朝向观察者。前后位置、缩放与遮挡由三维变换实时计算。月相由光照边界绘制，烛柱高低只作为模块的视觉符号，不代表成果数量。

手势松手后使用按时间计算的指数阻尼，并对最近位置吸附。停止后不保持空转的逐帧循环。减少动态效果设置会保存在浏览器中，并尊重系统偏好；此时取消松手惯性和过渡，保留直接操作。

全部场景为本地 SVG / CSS，没有远程图片、字体、3D 引擎或模型接口。

## 版本管理

主分支为 `main`，依赖锁文件随代码提交。`work/`、构建产物、环境变量不进入 Git。

- `v0.1.0`：初版二维小城。
- `v0.2.0`：英文双相场景和游戏式界面检查点。
- `v0.3.0`：十二个独立模块、昼夜椭圆轮盘与收起式索引。

```sh
git status
git log --oneline
git show v0.2.0:README.md
```

后续改动从 `main` 建立独立分支，检查后合并。私钥、API Key 和私人材料不放入本仓库。

## 最初参考

- https://nortrom1213.github.io/
- https://nortrom1213.github.io/xu-town/

仅参考以场景组织个人内容的思路。图像、文案和实现重新制作，不沿用参考作者的身份、研究主题或资产。
