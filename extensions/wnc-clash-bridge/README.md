# White Night City · Clash Bridge（Chrome 扩展）

用于将 **Chrome 浏览器** 与本地 **White Night City (`http://127.0.0.1:4321`) + Clash Verge / Mihomo** 实时联动：

- **工具栏角标实时变色**：绿 `DIR`（直连）、蓝 `PRX`（代理）、橙 `GLB`（全局模式提醒）、灰 `OFF`（离线）。
- **弹窗一键控场**：实时同步 Clash 路由模式（`Rule / Global / Direct`）与策略组节点切换。
- **按当前网页毫秒热切直连 / 代理**：支持选择根域名（`*.example.com`）或精确主机名，一键设为 `强制直连 / 强制走代理 / 跟随默认规则`，自动热重载 Mihomo `RULE-SET`（兼容 TUN 模式）并同步到 Studio Network 监控面板。

## 安装步骤（30 秒完成）

1. 在 Clash Verge Rev 中打开「订阅」→ 右键当前订阅 →「**全局扩展脚本**」，粘贴 White Night City（`http://127.0.0.1:4321/#studio/network/monitor` →「规则审计与策略脚本」）生成的最新版 `Script.js`，保存并重载订阅一次（启用 `wnc_direct` / `wnc_proxy` 动态规则集）。
2. 在 Chrome 地址栏打开 `chrome://extensions/`，开启右上角 **开发者模式**。
3. 点击左上角 **加载已解压的扩展程序**，选择本目录：`E:\Binich\White Night City\extensions\wnc-clash-bridge`，并将扩展图标固定到工具栏即可。
