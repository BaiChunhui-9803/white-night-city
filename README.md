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

## 参考范围

- https://nortrom1213.github.io/
- https://nortrom1213.github.io/xu-town/

借鉴“通过小城地标浏览个人内容”和“可切换经典阅读入口”的组织方式。城市插画、界面、文案和代码重新制作，不沿用游戏角色生成、PCG 研究主题或第三方资产。

## 版本管理

主分支为 `main`。每个可检查的实现阶段提交一个清晰的本地版本；依赖锁文件跟随提交。`work/`、构建产物和环境变量不进入 Git。暂未配置远程仓库。
