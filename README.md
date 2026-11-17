# 白夜城 · White Night City

White Night / 白夜的个人主页。本地先行的静态网站，以原创二维城市插画组织简介、研究、项目、笔记、动态和链接。

## 本地开发

需要 Node.js 24 LTS 和 npm。

```sh
npm install
npm run dev
```

浏览器打开终端输出的本地地址，默认是 http://127.0.0.1:4321。

```sh
npm run check
npm run build
npm run preview
```

`dist/` 是静态构建产物，目前仅在本机开发，没有部署到云服务器。

## 内容编辑

首版以 White Night / 白夜为显示名。真实个人简介、研究方向、论文和联系方式尚未提供，相关位置保留诚实的待填写状态；不会使用参考作者的个人履历替代。

- `src/data/city.ts`：显示名、公开联系方式、六个街区的所有内容。填写 `profile.github` 或 `profile.email` 后，相应外部链接会自动出现。
- `src/lib/city-art.ts`：原创 SVG 城市地图、建筑和地标坐标。
- `src/styles/global.css`：布局、配色、昼夜模式、动画和手机适配。
- `src/pages/reading.astro`：完整的文字阅读页。
- `src/pages/notes/first-light.astro`：首篇建城手记，可作为后续文章页面的参考。

城市地标、目录和快捷入口共享同一份内容。地图链接在禁用 JavaScript 时仍可进入阅读页；开启 JavaScript 后会在当前页打开内容面板。昼夜偏好保存在浏览器本地。

## 已实现的交互

- 六个地标打开对应内容；支持 Esc、关闭按钮和面板外点击关闭。
- 城市目录、文字阅读模式与文章页面导航。
- 昼夜切换与刷新后保留偏好。
- 地图放大、缩小、复位，放大后可拖动浏览。
- 地标可通过键盘聚焦；支持减少动态效果的系统偏好。
- 复制街区地址，直接用 `/#about`、`/#research` 等地址打开对应内容。

## 参考范围

- https://nortrom1213.github.io/
- https://nortrom1213.github.io/xu-town/

借鉴“通过小城地标浏览个人内容”和“可切换经典阅读入口”的组织方式。城市插画、界面、文案和代码重新制作，不沿用游戏角色生成、PCG 研究主题或第三方资产。

## 版本管理

主分支为 `main`。每个可检查的实现阶段提交一个清晰的本地版本；依赖锁文件跟随提交。`work/`、构建产物和环境变量不进入 Git。暂未配置远程仓库。

```sh
git status
git log --oneline
```

首个可预览版本标记为 `v0.1.0`。后续修改优先从 `main` 创建独立分支，完成检查后再合并。
