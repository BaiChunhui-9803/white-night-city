# Experiment Console

从 [Laboratory → Experiments & servers → Experiment Console](http://127.0.0.1:4321/#laboratory/records/servers) 进入。上部按服务器切换资源和运行记录。任务列表以任务名称为入口，远端调度器或登记的 SSH worker 执行派发。白夜城保存任务类型、说明、服务器偏好和项目关联。

## 登记服务器

在 **Server resources → Add server** 选择 CPU 或 GPU，并填写名称、固定 ID、SSH 地址与账号。购买的 Linux CPU 服务器只要能通过 SSH 登录且有 `python3`，就可以先把两个 worker 路径留空，采集 CPU、内存和主目录磁盘数据。选择下方的服务器标签可切换读数。安装 worker 并填写路径后，用 **Dispatch priority** 为新任务设置默认选机顺序，也可在每条任务的登记表里调整。

### 密码登录

在服务器供应商的控制台登录后运行 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub -E sha256`，核对并复制 `SHA256:…`。回到 Add server 选择 **Password**，填入主机指纹和 SSH 登录密码。连接时先核对主机指纹，随后才发送密码。Windows DPAPI 用当前账户保护密码，SQLite 只保存服务器设置和一个凭据引用。选择登记的服务器并点击 **View password** 可以显示密码，字段在 30 秒后、隐藏标签页或关闭窗口时清空。服务仅在本机预览中提供这些操作。

### 密钥登录和已有配置

也可以使用 **OpenSSH key**，把本机生成密钥对的公钥加入服务器用户的 `~/.ssh/authorized_keys`。先通过供应商控制台核对指纹，再从本机用 `ssh` 登录一次，建立 `known_hosts` 信任。登记时可在 **SSH identity** 中为该服务器选择 `~/.ssh` 下的独立密钥，或让 OpenSSH 按本机配置和代理选取身份。已有的 `local-content/experiment-console.json` 继续读取。设置 `WNC_CONTENT_DIR` 时，配置放在对应目录。已有的 `directory` 和 `python` 字段会为原调度台生成 `gpu` 条目，并共用原调度台的快照和归档库。

```json
{
  "directory": "D:/path/to/smacv2/tools/experiment_console",
  "python": "python",
  "servers": [
    {
      "id": "cpu-research",
      "label": "CPU Research",
      "device": "cpu",
      "type": "ssh",
      "host": "research-cpu",
      "worker": "/home/research/experiment-ssh-worker.py",
      "config": "/home/research/experiment-worker.json"
    }
  ]
}
```

`host` 使用已有的 OpenSSH 别名和认证。新 Linux 服务器放置项目中的 `scripts/experiment-ssh-worker.py`，并为它准备一个服务器侧 JSON 配置和已安装的训练入口。示例中的路径要换成该服务器的实际绝对路径。同一台服务器使用固定 ID，新增服务器使用新的 ID。

```json
{
  "directory": "/home/research/experiment-runs",
  "device": "cpu",
  "slots": 1,
  "recipes": {
    "mappo": {
      "argv": ["/opt/research-venv/bin/python", "/home/research/run_mappo.py"],
      "maps": ["3s5z", "MMM"],
      "modes": ["train"]
    }
  }
}
```

worker 用 Python 标准库运行，启动 `argv` 时直接传参数。训练入口从 `WNC_EXPERIMENT_SPEC` 指向的 JSON 读取任务配置，从 `WNC_EXPERIMENT_DEVICE` 得到设备类型。CPU 任务的 `CUDA_VISIBLE_DEVICES` 为空。训练入口可向 `WNC_EXPERIMENT_PROGRESS` 指向的 JSON 写入 `steps`、`checkpoint`、`phase` 与 `resumed`，让控制台显示进度和续跑来源。设备选为 GPU 时，worker 通过 `nvidia-smi` 检查可用卡，并按服务器侧登记的槽位约束派发。可按实际机器设置 `maxCpuPercent`、`minMemoryGiB` 和 `minDiskGiB`。

## 任务类型

**Register a task** 先填写任务名称和类型，可添加说明和项目关联。**General task** 可以直接保存为计划。配置了相应 worker 后，在任务卡片使用 **Choose dispatch servers** 排队。**SMAC training and qualification** 会展开地图、算法、种子和步数，并通过原有格式提交。

为 SSH worker 增加新的启动入口时，可在服务器配置的 `tasks` 下声明类型与字段。下面是数据检查类型的示例，`argv` 使用该服务器实际安装的检查脚本。

```json
{
  "tasks": {
    "dataset-check": {
      "label": "Dataset check",
      "argv": ["/opt/research-venv/bin/python", "/home/research/check_dataset.py"],
      "fields": [
        {"key": "dataset", "label": "Dataset", "type": "text", "required": true},
        {"key": "samples", "label": "Sample limit", "type": "integer", "min": 1, "max": 1000},
        {"key": "summary", "label": "Write summary", "type": "boolean"}
      ]
    }
  }
}
```

字段支持 `text`、`integer`、`number`、`boolean` 和带 `choices` 的 `choice`。`fields` 可以为空。若要派发 **General task**，可登记 `general` 启动入口，直接使用任务名和说明。刷新后，worker 公布的类型会出现在登记表单里。同一类型 ID 在各服务器上使用相同含义和字段。

通用任务的 `WNC_EXPERIMENT_SPEC` 包含 `id`、`title`、`taskType`、`notes` 和 `parameters`。训练入口可在进度 JSON 中写入 `completed`、`total`、`unit` 和 `phase`。已有 SMAC 任务继续读取原先的地图、算法、种子和步数格式。

## 派发、记录与时间轴

- **Register a task** 中可按顺序勾选支持该类型的服务器，用箭头调整优先级。只勾选 GPU 时，CPU 服务器不参与派发。一台忙碌或不支持任务时会依序检查下一台。结果未确认时，请求保留在原 worker，后续用相同 ID 核对或重试。
- **Refresh status** 手动检查当前选中的服务器。每台服务器独立保存采样时间和刷新策略，默认选中并可见时每分钟检查，后台每小时检查。**Agency** 的 GPU 和 CPU 条目可分别设置热、冷间隔和开关。过期或断线会保留最后读数。等待派发时，调度器会按偏好获取候选服务器的有效样本。
- **Dispatch** 使用本地 Codex 和 Antigravity 记录里的完整任务 ID 关联会话和问答，沿用会话标题及原文。靠近登记时间且有确认信息的记录标为「派发回执」，后续查询中的匹配标为「会话提及」。待关联记录按原任务名列出。可在组名右侧打开 **Organize group** 补充实验目的或关联 Codex / Antigravity 会话链接，或用单条记录的 **Move to group** 调整关联。新任务可在登记时指定分组。
- 展开实验组可查看按时间排列的记录和本组的 **Dispatch timeline**。甘特图包含已归档记录，用北京时间显示派发、运行、完成、中断和有记录的续跑。悬停或聚焦色段可查看时间。断线时运行色段截至最后一次采样。
- 在登记表单关联 Laboratory 仓库和 Panel。已有任务通过 **Link project** 补充关联，记录详情里的 **Repository** 和 **Panel** 链接定位到对应入口。
- 旧共享队列继续遵循原有暂停、恢复与取消规则。归档只整理展示记录，执行仍由对应服务器管理。公开静态版提供房间入口，操作通过本机预览提供。
