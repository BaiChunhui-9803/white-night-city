# 成长陪伴宠物调研

| 产品 | 已有设计 | 白夜城采用的思路 |
| --- | --- | --- |
| Finch | 完成自我照顾活动可帮助宠物成长并获得奖励，快速签到给宠物补充探索能量，探索结束后宠物会分享见闻。 | 让已有的真实日程直接推动成长，并用每日问候增加亲密度。 [开发商的应用说明](https://apps.apple.com/us/app/finch-self-care-pet/id1528595748) |
| Habitica | 完成现实任务获得经验与道具，孵化后的宠物可以通过喂养成长为坐骑。 | 在勾选完成时立即结算奖励，记录奖励来源，一项计划只记一次。 [开发商的应用说明](https://apps.apple.com/us/app/habitica-gamified-taskmanager/id994882113) · [官方 iOS 仓库 FAQ](https://github.com/HabitRPG/habitica-ios/issues/157) |
| Original Tamagotchi | 角色从蛋开始成长，喂养与玩耍等照料过程影响最终成年的形态。 | 用幼年、少年和成年三个形态表现长期积累，给玩家一个看得见的成长节点。 [Bandai 官方介绍](https://tamagotchi-official.com/us/series/original/news/01_166/) |
| VPet-Simulator | 桌宠能接受投喂和其他互动，动画按动作与状态区分，支持持续停留在桌面。 | 用短暂的耳朵、尾巴和呼吸动作表现陪伴。一次问候有反应，继续互动只播放动作。 [官方代码库](https://github.com/LorisYounger/VPet) · [开发商的 Steam 说明](https://store.steampowered.com/app/1920960/VPetSimulator/) |
| Spirit City: Lofi Sessions | 在房间内陪伴玩家，清单、专注计时和习惯工具与 XP 相连，进度可解锁装饰和精灵线索。 | 给宠物一间独立的房间，保持陪伴场景和今日计划进度的并列展示。 [开发商的 Steam 说明](https://store.steampowered.com/app/2113850/Spirit_City_Lofi_Sessions/) |
| Pou | 照料、游戏和升级共同推进成长，成长过程会开放新的服装和房间壁纸。 | 让等级变化同步到形态和房间的光色，使成长在属性表之外也能被看到。 [开发商的应用说明](https://apps.apple.com/us/app/pou/id575154654) |

## 白夜城的首版规则

陪伴房间位于 **After Hours → Outpost → Companion & connections → Companion**，从城市点击 Outpost 可直达。默认是一只名叫 Moth 的白猫，名字可修改。房间使用 Phaser 3 渲染像素地图。点击或轻触地板可移动，聚焦地图后也可用方向键。小猫用朝向和步态帧表现移动，招呼会切换姿势。成长区用同一刻度的三根柱显示 Focus、Momentum 和 Bond，等级条列出到下一等级还需的 XP。

| 行动 | 成长反馈 |
| --- | --- |
| 首次完成一条 Dispatch 计划 | +6 XP、+2 Focus、+1 Momentum。重要计划额外 +2 Focus，紧急计划额外 +1 Momentum。 |
| 清空当日计划 | 安排了至少一项计划且全部完成时，额外 +5 XP、+2 Momentum。同一个北京时间日期只发放一次。 |
| 每天首次问候 | +2 XP、+3 Bond。随后的问候可以继续互动。 |

每项计划的奖励按计划 ID 去重。首次启用时补记当天已经完成的排期项。全日完成奖励和问候奖励按北京时间日期去重。经验升级门槛从 20 XP 开始，每级增加 8 XP，第 3 级进入少年期，第 8 级进入成年期。成长值持续累积。

计划完成和对应成长事件在同一个 SQLite 事务里保存。已有档案、属性和成长日志可在本地预览中查询。成长日志中的 Growth by period 可打开共享日历，查看各期 XP、Focus、Momentum 和 Bond 的累计值。公开静态版可以在当前浏览器保存名字和每日问候记录。
