# BoardLab

[English](README.md) | **简体中文**

BoardLab 是一套面向物理开发板的共享硬件实验室管理平台。它让人类工程师与 AI 编程 Agent 共用同一套开发板租约锁、FIFO 等待队列、串口输入闸门、内存启动流水线与审计日志，避免多人或多 Agent 在共享实验台上发生并发复位、串口输入串扰或无记录刷机。

BoardLab 由四个核心部分组成：

- **`boardd`**：后台守护进程，基于 SQLite 统一管理开发板资产、租约锁、等待队列、独立进程模块与操作历史；
- **`boards`**：命令行客户端（同时提供 TypeScript 客户端库 `boardlab/client`）；
- **Web 界面**：由 `boardd` 提供的实时网页，支持板卡控制、内嵌串口终端、按租约折叠的使用记录、硬件扫描与模块管理；
- **MCP 服务与 Agent Skill**：内置 Model Context Protocol 服务端（支持 `stdio` 与 Streamable HTTP），自动托管会话级租约生命周期，并附带 [Claude Code Skill](skills/boards/SKILL.md)。

## 目录

- [核心特性](#核心特性)
- [系统架构](#系统架构)
- [环境要求](#环境要求)
- [快速开始](#快速开始)
- [使用指南](#使用指南)
  - [Web 界面](#web-界面)
  - [命令行客户端](#命令行客户端)
  - [AI Agent 与 MCP 接入](#ai-agent-与-mcp-接入)
- [核心概念](#核心概念)
  - [槽位、板子与芯片](#槽位板子与芯片)
  - [租约锁、排队与抢锁](#租约锁排队与抢锁)
  - [串口输入闸门](#串口输入闸门)
  - [内存启动与模块固件](#内存启动与模块固件)
  - [一键硬件扫描](#一键硬件扫描)
  - [手动控制槽位](#手动控制槽位)
- [模块系统](#模块系统)
- [远程开发板](#远程开发板)
- [配置参考](#配置参考)
- [版本更新](#版本更新)
- [安全模型](#安全模型)
- [开发指南](#开发指南)
- [参与贡献](#参与贡献)
- [开源许可](#开源许可)

## 核心特性

- **统一的租约锁与排队** — 每块开发板一把锁，Web 界面、CLI 与 MCP Agent 全局共享。板子繁忙时支持先来先得（FIFO）排队，前序持有人放锁后自动移交并通知下一位等待者。
- **串口输入闸门** — 所有人随时可只读查看实时串口输出与历史回滚，而串口写入由当前启用的 `console-backend` 模块按闸门令牌严格限制为持锁人。
- **内存启动与 Fastboot 控制** — 支持复位、进入 Boot ROM / `fastboot` 下载模式、校验 SHA-256 后按序向内存加载多阶段引导镜像（`FSBL`、`U-Boot/OpenSBI`、内核 FIT）直接启动，或使用 `fastboot` 刷写分区。
- **无损一键扫描** — 通过双次探测隔离法自动关联物理串口、USB 下载口与控制器槽位，向 RAM 加载探测固件读取 K3 板卡型号，并以改动建议（Proposal）形式交由人工确认后入库。
- **纯进程外模块生态** — 电源与复位控制（`lab.power@1`）、串口后端（`console-backend`）、默认引导固件（`lab.firmware@1`）、硬件扫描（`lab.scan@1`）与对等互联（`external-boards`）均作为独立 JSON-RPC 2.0 进程模块运行，核心守护进程零内置厂商驱动。
- **对等节点互联** — 支持在多个 BoardLab 实例之间点对点共享开发板，锁规则、实时串口与启动/刷写命令与本机 USB 开发板完全一致。
- **原生 AI Agent 支持** — 内置 MCP 服务（`boards mcp` 与 `/mcp`），会话自动托管租约令牌、断开时自动放锁并退出排队、动态暴露已启用模块的 `mod_*` 工具，并在协议层禁止冒用人类身份。
- **持锁安全的自更新** — 内置 `stable`（正式版本标签）与 `preview`（跟踪 `main` 分支）双更新通道；只要任意板卡持锁或正在扫描，系统即拒绝重启升级。

## 系统架构

```text
  Web 界面 ───────┐
  boards CLI ─────┼──► boardd ──┬──► 模块进程 (JSON-RPC) ──► 电源控制（lab.power@1：Home Assistant、脚本等）
  MCP Agents ─────┘   (SQLite、 │                           串口后端（console-backend：带输入闸门的串口守护进程）
                       租约锁、 │                           固件与扫描探针（lab.firmware@1、lab.scan@1）
                       等待队列、│                           节点对等互联（external-boards：remote-peer）
                       审计记录) └──► 本机 sysfs 与 fastboot ► USB/串口拓扑枚举与 USB 下载口
```

`boardd` 是与具体厂商解耦的协调内核：在本机它仅直接访问 `sysfs` USB/串口拓扑枚举与 `fastboot`，所有电源复位控制、串口守护进程、引导/探测固件以及跨机共享均由进程外模块提供。所有改变硬件状态的操作都必须经过 `boardd` 校验租约锁并写入审计记录。

## 环境要求

- **操作系统**：Linux（依赖 `/dev/serial/by-path` 与 `sysfs` USB 拓扑进行确定性端口绑定）
- **运行环境**：Node.js `>= 24`，`pnpm` `11`
- **宿主机工具**：`PATH` 中已安装 `fastboot`（Android Platform Tools）
- **本机实验台硬件** *（仅连接远程对等节点时无需配置）*：
  - 由已安装 `lab.power@1` 控制模块驱动的复位/下载模式控制器（如 Home Assistant 或槽位脚本，见[手动控制槽位](#手动控制槽位)）
  - 连接开发板的 USB 转串口线，由已安装的 `console-backend` 模块托管（如 `console-serial-mux`，若系统已有 `serial-mux` 则直接复用，否则自动安装到用户态独立虚拟环境）

## 快速开始

### 1. 构建并启动 `boardd`

```sh
pnpm install
pnpm run build

# 将 CLI 链接到 PATH（请确保 ~/.local/bin 已加入 PATH）
mkdir -p ~/.local/bin
ln -sf "$PWD/dist/cli.js" ~/.local/bin/boards

# 启动守护进程（默认监听 http://127.0.0.1:38127/）
boards serve
```

### 2. 配置模块与发现开发板

在浏览器打开 `http://127.0.0.1:38127/`：

1. 进入 **模块** 页面，从模块市场安装并启用所需模块——本机实验台通常启用 `console-serial-mux`、`control-home-assistant`（或 `control-custom-slots`）、`firmware-default` 与 `tools-scan`。
2. 在 **模块 → 已安装** 中点击对应的电源控制模块卡片打开右侧配置面板（例如在 `control-home-assistant` 中填写地址与令牌并执行「发现槽位」，或在 `control-custom-slots` 中添加脚本槽位）。
3. 进入 **扫描** 页面探测槽位，核对发现的开发板建议后点击登记。

也可以通过命令行安装模块、登记手动槽位并执行扫描：

```sh
boards module market --refresh
boards module install console-serial-mux --source official
boards module install control-custom-slots --source official
boards slot set 1 --module control-custom-slots --reset-script ./reset.sh
boards scan --yes
boards proposals apply --all
boards list
```

<details>
<summary>使用 <code>systemd --user</code> 常驻运行 <code>boardd</code></summary>

创建 `~/.config/systemd/user/boardd.service`（请将路径替换为实际检出目录）：

```ini
[Unit]
Description=BoardLab Daemon (boardd)
After=network.target

[Service]
Type=simple
WorkingDirectory=/path/to/boardlab
ExecStart=/usr/bin/env node /path/to/boardlab/dist/cli.js serve
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
```

启用并启动服务：

```sh
systemctl --user daemon-reload
systemctl --user enable --now boardd.service
```

</details>

#### 在同一台主机上运行第二个实例

如果要在常规实例之外再运行一套独立的 BoardLab（例如管理另一组板子），给第二个 `boardd` 指定单独的 `--port` 和 `--state-dir`。槽位、锁、模块和历史都保存在状态目录里，因此两个实例互不共享。它们也不知道对方的锁：同一块板子以及它的串口和控制槽位，只能登记在其中一个实例里。

`~/.config/systemd/user/boardd-second.service` 示例，发布在 `https://lab.example/second/`：

```ini
[Unit]
Description=BoardLab Daemon (boardd, second instance)
After=network.target

[Service]
Type=simple
WorkingDirectory=/path/to/boardlab
ExecStart=/usr/bin/env node /path/to/boardlab/dist/cli.js serve --port 38128 --state-dir %h/.local/state/boardlab-second --origin https://lab.example --base-path /second
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
```

不经过反向代理时，去掉 `--origin` 和 `--base-path`。需要反向代理时，按[通过反向代理发布](#通过反向代理发布)配置，换成本实例的端口和路径。

命令行通过状态目录连接这个实例：`boards list --state-dir ~/.local/state/boardlab-second`。

## 使用指南

### Web 界面

`boardd` 默认在 `http://127.0.0.1:38127/` 提供网页端：

- **板子** — 按本地槽位、远端对等节点与空槽位分组展示板卡状态。点击任意开发板可在右侧抽屉面板（`概览` / `控制台` / `日志` / `连接`）中拿锁、排队、复位、进入下载模式、上传镜像执行内存启动或 `fastboot` 刷写，以及直接操作带锁保护的实时串口终端。有在线串口的板子在未启用模块控制台视图时使用内置实时串口终端。`日志` 页签显示可搜索的最近串口输出。
- **历史** — 按「单次板卡使用（租约从拿锁到放锁）」折叠展示期间发生的复位、内存启动、刷写与串口输入次数，同时记录配置变更、扫描与模块事件，可结合搜索和记录类型、板卡、操作者、失败状态筛选，也可继续加载较早的记录。
- **导航** — 顶栏链接到各个分区。窄屏时链接另起一行，放不下的收进 **更多**。Hash 链接支持书签与浏览器前进后退。
- **模块扩展视图** — 已启用模块可向导航注入独立工作台，例如多板同屏的 **控制台**（`console-serial-mux`）、**扫描**（`tools-scan`）与 **远程互联**（`remote-peer`）。
- **模块** — 按名称、说明或契约搜索已安装模块和模块市场、同步多源模块市场、添加自定义源、链接本地开发目录，并在模块详情面板中配置模块参数、自定义脚本槽位或替换内置固件文件。
- **设置** — 切换 BoardLab 的 `stable` / `preview` 更新通道、执行安全升级，以及配置模块源后台定时同步。BoardLab 更新检查和模块源手动同步分别执行并显示结果。
- **模块扩展视图** — 已启用模块可向侧栏注入独立工作台，例如多板同屏的 **控制台**（`console-serial-mux`）、**扫描**（`tools-scan`）与 **远程互联**（`remote-peer`）。
- **模块** — 按名称、说明或契约搜索已安装模块和模块市场、同步模块源、添加自定义源、链接本地开发目录，并在模块详情面板中配置模块参数、自定义脚本槽位或替换内置固件文件。
- **设置** — 切换 BoardLab 的 `stable` / `preview` 更新通道、执行安全升级，以及配置模块源后台定时同步。BoardLab 更新检查和模块源手动同步分别执行并显示结果。
- **身份与外观** — 点击右上角用户菜单可设置当前浏览器的显示名称（用于区分拿锁与排队身份），以及切换浅色、深色或跟随系统主题。
- **待回答的模块请求** — 已启用模块声明 `module.request-answer@1` 并向人发起请求时，页面顶部会显示谁在提问（通过模块提问的 Agent，或模块本身）、提示语和可选回答；最先到期的两条直接显示，其余收在按钮后面，过长的提示语只显示几行并可展开。人可以直接选择、填写文本或取消；Agent 不能代为回答。

### 命令行客户端

| 命令 | 说明 |
| --- | --- |
| `boards list` / `boards show <板子>` | 列出板卡、芯片、槽位与锁状态；查看单板详情与最近操作记录 |
| `boards lock <板子> --for <用途> [--wait]` | 获取开发板锁；`--wait` 会在被占用时排队等待直至拿到锁 |
| `boards queue <板子> --for <用途>` | 加入 FIFO 等待队列，轮到时自动获得锁 |
| `boards unqueue <板子>` / `boards unlock <板子>` | 退出等待队列；释放当前持有的锁 |
| `boards steal <板子> --reason <原因>` | 强制抢夺他人持有的锁 *（仅限人类用户，强制记录原因与审计事件）* |
| `boards reset <板子>` / `boards fastboot <板子>` | 触发硬件复位，或重启进入 Boot ROM / `fastboot` 下载模式 |
| `boards fastboot <板子>[.<die>] <子命令>` | 执行 `status`、`getvar <变量>`、`erase <分区>` 或 `reboot [bootloader]` |
| `boards console <板子>[.<die>]` | 实时跟随串口输出（只读，`Ctrl-C` 退出） |
| `boards send <板子>[.<die>] <文本> [--wait <正则>]` | 向串口发送输入，可选等待匹配指定正则的输出 |
| `boards log <板子>[.<die>] [--lines N]` | 读取最近的串口历史输出 |
| `boards firmware` / `boards stage <板子>[.<die>] <固件名>` | 列出已启用模块提供的固件；将单个固件加载到芯片内存 |
| `boards boot <板子>[.<die>] <固件名\|文件>...` | 按顺序将引导文件与内核加载到内存并启动（不写闪存） |
| `boards flash <板子>[.<die>] <分区> <文件> [--reboot]` | 使用 `fastboot` 刷写分区（本地与远端开发板通用） |
| `boards slot set <n> --module <模块ID> [...]` | 新建或修改由控制模块管理的槽位（`boards slot remove <n>` 删除） |
| `boards scan` / `boards proposals [apply\|reject]` | 扫描槽位发现板卡；查看、应用或忽略改动建议 |
| `boards module <子命令>` | `list`、`sources`、`market`、`install`、`link`、`import`、`reload`、`uninstall` |
| `boards requests [list]` | 列出等待人回答的模块请求 |
| `boards requests answer <id> [回答] [--choice <序号\|选项>]` / `boards requests cancel <id>` | 回答或取消待处理的模块请求 *（仅限人类用户）* |
| `boards updates [--check]` / `boards upgrade` | 检查 BoardLab 与模块可用更新；在全部无锁时升级 `boardd` |
| `boards mcp` / `boards mcp config` | 启动 MCP `stdio` 桥接服务；打印客户端接入配置 |
| `boards remove <板子>` / `boards export` | 移除已登记板卡；将当前板卡清单导出为 TOML |
| `boards serve` | 启动 `boardd` 守护进程 |

运行 `boards help` 查看完整参数说明；任意命令均可追加 `--json` 获取机器可读的 JSON 输出。

### AI Agent 与 MCP 接入

`boardd` 原生内置 MCP 服务端，同时支持 `stdio` 与 Streamable HTTP 两种传输方式。打印现成的客户端接入配置：

```sh
boards mcp config
```

- **`stdio` 模式**：`boards mcp`（每个 Agent 会话启动一个轻量桥接进程，经本地 Unix Socket 连接 `boardd`）。
- **Streamable HTTP 模式**：`http://127.0.0.1:38127/mcp`。

针对 AI Agent 的关键机制与安全约束（详见 [src/server/mcp/AGENTS.md](src/server/mcp/AGENTS.md)）：

- **动态工具与只读资源** — 自动暴露内置 `board_*`、`boardlab_*` 工具与已启用模块动态注册的 `mod_*` 工具，并提供 `boardlab://state`、`boardlab://updates`、`boardlab://firmware`、`boardlab://boards/{name}/log` 等只读资源。
- **非人类身份隔离** — MCP 会话始终以 agent 身份 `agent:<主人>:<客户端>/<会话>` 行事，从不是人：请求的 `user:*` 持有人会被替换为生成的 agent 持有人，`boards mcp --as user:*` 直接拒绝，从协议层杜绝 Agent 调用抢锁（`steal`）等仅限人工的操作。
- **会话级租约托管与自动回收** — `board_lock` 成功后，租约令牌由会话在服务端自动保管，后续工具调用无需手动传参。当会话断开、关闭或过期时，`boardd` 会自动释放该会话持有的全部锁并撤销其排队（不自动复位开发板）。
- **受限等待时长** — `board_lock` 开启 `wait: true` 时最长等待 1 小时，超时自动退出队列并返回明确错误。

若使用 Claude Code，建议同时安装仓库内置的 Skill 以引导规范工作流：

```sh
mkdir -p ~/.claude/skills
ln -sf "$PWD/skills/boards" ~/.claude/skills/boards
```

## 核心概念

### 槽位、板子与芯片

- **槽位（Slot）** — 由某个已启用 `lab.power@1` 控制模块管理的一路电源/复位通道（`slot.module`），保存一组键值配置（`slot.config`）：以 `reset` 开头的非空键表示支持复位，以 `fastboot` 开头的非空键表示支持进入下载模式。带有 `discover` 动作的模块（如 `control-home-assistant`）会自动发现并同步槽位；不含 `discover` 的模块使用[手动控制槽位](#手动控制槽位)。
- **板子（Board）** — 占用一个槽位，板上可包含一颗或多颗芯片。由于复位会影响整块板卡，租约锁统一加在整块板上。
- **芯片（Chip / `die`）** — 每颗芯片拥有独立的串口，以及可选的 USB 下载口物理路径（如 `3-2.3`）。多芯片板卡以 `<板名>.<die>` 寻址单颗芯片（例如 `evb.die0`）。串口统一按 `/dev/serial/by-path/...` 登记而非 `by-id`，从而保证无序列号的串口转接头也不会重名；扫描时会自动跳过属于复位控制器本身的 Espressif USB 串口。

板卡数据仅来自确认应用的扫描结果或显式登记，保存在状态目录内权限为 `600` 的 SQLite 数据库中，支持通过 `boards export` 导出为 TOML。

### 租约锁、排队与抢锁

| 操作类型 | 是否需要持锁 |
| --- | --- |
| 查看状态、实时读取串口输出、查看串口回滚日志与操作历史 | 否 |
| 串口输入、硬件复位、进入下载模式、内存启动、刷写分区 | 是 |

- **持有人标识** — 人是 `user:<名字>`，agent 是 `agent:<主人>:<客户端>/<会话>`；来自其他 BoardLab 主机的持有人以 `@<来源>` 结尾。调用方可以省略主人（`agent:codex/s1`）；旧写法 `claude:<id>`、`codex:<id>`、`mcp:<id>`、`dsh:<id>`、`workspace:<id>` 仍然可用，等同于 `agent:<主人>:claude/<id>` 等。详见 [docs/identity.md](docs/identity.md)。
- **无硬性超时** — 租约锁不设固定倒计时，一直维持到持有人主动放锁（或 MCP 会话结束）或被人工抢锁为止。
- **哈希租约凭证** — 拿锁时签发随机凭证并在数据库中仅保存其 SHA-256 哈希；Agent CLI 调用写操作时须携带凭证，重复拿锁会轮换新凭证并使旧凭证即刻失效。
- **FIFO 队列移交** — 板卡被占用时可排队（`boards queue` 或 `boards lock --wait`）；当前持有人放锁时，锁自动移交给队首等待者并发送通知。
- **仅限人工抢锁** — 只有 `user:*` 身份可执行 `boards steal <板子> --reason <原因>`，必须填写原因，系统会写入审计记录、通知原持有人，并保持原有排队顺序不变。
- **重启持久化** — 锁与等待队列均持久化在 SQLite 中，`boardd` 重启后不丢失。

### 串口输入闸门

板卡持锁期间，`boardd` 会通知当前启用的 `console-backend` 模块为该板所有芯片的串口开启输入闸门：

- 所有人仍可无阻碍地查看实时串口输出与历史日志；
- 经由 `boardd` 的输入（网页控制台、`boards send`、MCP `board_send`）由服务端自动附带闸门令牌；
- 直接通过底层串口守护进程客户端输入时须传入 `boards lock` 打印的闸门令牌，未带令牌的输入会被拦截并提示当前持锁人；
- 板卡无锁时串口完全放开。若当前串口后端不支持输入闸门，拿锁仍会成功，但界面与审计记录会明确标记「闸门未生效」。串口守护进程或 `boardd` 重启后会自动按当前锁状态恢复闸门。

### 内存启动与模块固件

`boards boot <板子>[.<die>] <文件>...` 通过芯片下载口按顺序将多阶段引导镜像加载到内存执行：

1. 先持锁并执行 `boards fastboot <板子>` 让板卡进入下载模式。
2. 对每个镜像（通常依次为 `FSBL`、`U-Boot/OpenSBI` 与内核 FIT 镜像 `Image.itb`），`boardd` 先计算并记录 SHA-256，执行 `fastboot stage` 与 `fastboot continue`，并等待 USB 下载口重新枚举就绪后再加载下一阶段。
3. 参数既可以是本地绝对路径，也可以是已启用模块提供的固件名称。当已启用固件模块提供了匹配当前芯片架构的 `fsbl` 与 `u-boot-opensbi` 时，只传入内核镜像即可自动前置加载这两个引导阶段。

内存启动全程只写 RAM，不刷写闪存，也不改动板载持久配置。

仓库本身不带固件。固件名由已启用的模块以模块文件的形式提供；停用的模块，它的固件既不会列出也不会被使用：

| 固件名称 | 模块 | 用途 |
| --- | --- | --- |
| `minor-board-info` | `tools-scan` | 一键扫描专用探测固件，加载到 RAM 后通过串口读取 K3 板卡型号 |
| `fsbl`、`u-boot-opensbi` | `firmware-default` | 仅替换内核做内存启动时使用的第一、第二阶段引导固件 |

每个固件都可以在 **模块** 页面对应模块的详情里替换，也可以恢复为模块自带的版本。

### 一键硬件扫描

一键扫描用于自动建立控制器槽位、物理串口与 USB 下载口的对应关系：

1. **前置保护** — 扫描前须确认，且需启用 `lab.scan@1` 扫描模块与 `console-backend` 串口模块；只要实验室中有**任意**一块板卡处于持锁状态即拒绝启动。开始扫描时一次性锁住目标范围内的全部板卡，并为每个物理串口启动干净的临时串口监听会话。
2. **双次探测关联** — 对每个槽位连续触发两次下载模式。由于进入 Boot ROM 下载模式的板卡只打印一次启动横幅便保持静默，已扫过的槽位不会干扰后续槽位。两次均有响应的串口以及新枚举出现的 USB 下载口即归入该槽位。
3. **型号识别** — 对 K3 Boot ROM 下载口（USB `361c:1001`），向内存加载 `minor-board-info` 并从对应串口解析板卡型号。仅支持复位的自定义槽位改为连续两次复位探测（每次复位前等待所有串口静默），应用结果时由用户指定板名。
4. **改动建议与恢复** — 扫描结束前会将所有触碰过的槽位复位回正常系统。发现的新板、换板或端口迁移连同原始串口片段与 USB 变化证据一并保存为改动建议，经人工确认应用后才写入数据库。扫描绝不擦写闪存或持久配置。

### 手动控制槽位

任何未声明 `discover` 自动发现动作的 `lab.power@1` 控制模块（例如用于智能插座、PDU 或本地继电器脚本的 `control-custom-slots`）都会在 **模块** 详情抽屉中提供手动槽位编辑器，也可通过命令行配置：

```sh
boards slot set 10 \
  --module control-custom-slots \
  --reset-script ./scripts/plug-cycle.sh \
  --fastboot-script ./scripts/enter-fastboot.sh \
  --label "bench-plug-1"

# 也可为任意控制模块传入通用键值配置：
boards slot set 11 --module my-power-mod --config resetOutlet=pdu-3 --config-file fastbootCmd=./fb.txt

boards slot remove 10
```

- 槽位能力由 `config` 键名统一推导：存在任意以 `reset` 开头的非空键即可复位，存在任意以 `fastboot` 开头的非空键即可进入下载模式（否则仅支持复位）。
- 使用 `control-custom-slots` 时，脚本以运行 `boardd` 的系统用户身份执行（识别 `#!` 解释器，默认使用 `bash`），注入环境变量 `BOARDS_SLOT`、`BOARDS_ACTION`（`reset` 或 `fastboot`）与 `BOARDS_BOARD`，超时时间为 2 分钟。

## 模块系统

硬件适配与扩展工作台以独立子进程形式运行，由 `boardd` 通过 `stdin/stdout` JSON-RPC 2.0 统一托管。模块可从模块源（Registry）在线安装、从 `.tgz` 归档导入，或在本地开发时直接软链挂载。

| 分类 | 职责与官方模块（`boardlab-hub`） |
| --- | --- |
| `console` | 串口后端与网页终端工作台（`console-serial-mux`） |
| `control` | 电源、复位与下载模式控制驱动（`control-home-assistant`、`control-custom-slots`） |
| `firmware` | 支持界面替换文件的默认引导固件包（`firmware-default`） |
| `tools` | 硬件发现与实验台辅助工具（`tools-scan`） |
| `remote` | 多 BoardLab 节点间的点对点远程共享（`remote-peer`） |

模块可在 `manifest.json` 中声明配置表单、可替换资源文件、自定义动作、侧栏导航页、板卡控制台视图以及动态 MCP 工具（`mod_*`）。声明了 `console-backend` 能力的模块之间、或具有相同 `exclusiveGroup` 的模块之间互斥，其余模块均可同时启用。

模块的侧栏页面从宿主页面获得主题、当前用户和部署路径，请参阅 [模块宿主上下文](docs/modules.md)（英文）。

```sh
boards module market --refresh
boards module install console-serial-mux --source official
boards module link /path/to/my-module
```

## 远程开发板

安装并启用声明了 `external-boards` 能力的模块（如官方 `remote-peer` 模块）后，多个 BoardLab 实例可直接点对点互联：节点既可以按令牌权限选择性地向对端共享本机槽位，也可以将远端节点共享的开发板挂载到本地列表，端到端转发租约校验、FIFO 排队、实时串口流、`fastboot` 刷写与内存启动操作，CLI、Web 界面与 MCP 工具用法与本机板卡完全一致。

## 配置参考

| 命令行参数 | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `--state-dir <目录>` | `BOARDS_STATE_DIR` | `~/.local/state/troy-boards` | SQLite 数据库、Unix Socket、模块数据与已安装模块目录 |
| `--port <端口>` | — | `38127` | Web 界面、HTTP API 与 `/mcp` 监听端口 |
| `--host <地址,...>` | `BOARDS_HOSTS` | *（仅 `127.0.0.1`）* | 除 `127.0.0.1` 外额外监听的网卡地址（例如 Tailscale 地址） |
| `--origin <URL>` | — | — | `boardd` 前面反向代理的公开来源（例如 `https://lab.example`），其主机名可出现在 `Host` 与 `Origin` 请求头中；设置后所有 HTTP 监听地址上的 `/mcp` 都需要 `BOARDS_MCP_TOKEN` |
| `--base-path <路径>` | — | *（无）* | 反向代理发布 BoardLab 所用的 URL 前缀（例如 `/lab`），`/` 表示没有前缀；设置后所有 HTTP 监听地址上的 `/mcp` 都需要 `BOARDS_MCP_TOKEN` |
| `--frontend <模块 ID>` | — | *（内置页面）* | `/` 打开的页面：用已启用模块提供的前端代替内置页面；访问时可用 `?frontend=<ID>` 临时换一个 |
| `--as <持有人>` | `BOARDS_HOLDER` | `user:$USER` | CLI 调用者的锁持有人标识，例如 `agent:codex/s1`（主人默认是 `$USER`）；`boards mcp` 会按会话规则单独推导 |
| — | `BOARDS_MCP_TOKEN` | — | 在非回环地址上开放 `/mcp` 时必须配置的 Bearer 访问令牌；设置了 `--origin` 或 `--base-path` 时，所有 HTTP 监听地址都需要它 |
| — | `BOARDS_MODULES_DIR` | — | 本地模块目录（如 `boardlab-hub` 检出路径），直接加载并在官方源离线时作后备 |
| — | `BOARDS_OFFICIAL_REGISTRY_URL` | *（官方模块源）* | 覆盖内置 `official` 模块源的 `registry.json` 地址 |

### 通过反向代理发布

用 `--origin` 和 `--base-path` 可以让同一台机器上的反向代理发布 BoardLab，例如发布在 `https://lab.example/lab/`：

```sh
BOARDS_MCP_TOKEN=<token> boards serve --origin https://lab.example --base-path /lab
```

```nginx
location /lab/ {
    proxy_pass http://127.0.0.1:38127;   # 不带 URI，/lab 前缀原样转发
    proxy_http_version 1.1;
    proxy_set_header Connection '';
    proxy_buffering off;                 # 保证 server-sent events（/api/events、串口、/mcp）实时推送
    proxy_read_timeout 1h;
}
```

- 网页本身没有登录：能打开网页的人都以运行 `boardd` 的系统用户身份操作。必须由反向代理限制访问（身份认证、客户端证书或私有网络）。
- 所有请求都由代理从回环地址转发进来，`Host` 也常被改写，`boardd` 无法区分外部请求和本机请求。因此设置了 `--origin` 或 `--base-path` 后，所有 HTTP 监听地址上的 `/mcp` 都需要 `BOARDS_MCP_TOKEN`（未配置时返回 `404`）。本机的 Agent 继续使用 `boards mcp`（经 Unix Socket 的 stdio），不需要令牌。
- `boards mcp config --base-path /lab` 打印带前缀的 HTTP 接入地址。

## 版本更新

BoardLab 支持双通道自更新，可在 Web 界面 **设置** 页或命令行中检查与切换：

- **`stable`（稳定版）** — 跟踪正式发布的 `vX.Y.Z` 版本标签。
- **`preview`（预览版）** — 跟踪 `main` 分支最新提交。

```sh
boards updates --check
boards upgrade --channel preview
```

升级会检出目标 Tag 或 `main`，执行 `pnpm install --frozen-lockfile` 与 `pnpm run build`；`boardd` 由 `systemd` 托管时随后自行退出，由服务管理器启动新构建（服务单元需设置 `Restart=always`）。只要有任何板卡处于持锁状态或正在执行扫描，`boardd` 就拒绝升级；构建期间若有人拿锁，新构建会留待手动重启后生效。`boards updates` 也会列出已安装模块的新版本，可用 `boards module install` 安装。

备份状态目录、确认实验室空闲、手动回退到早先的 Tag 以及发布模块源，请参阅 [更新、备份与回退](docs/migration.md)（英文）。

## 安全模型

- **默认仅监听回环地址** — Web 界面与 HTTP API 默认只绑定 `127.0.0.1`。由于任何能访问网页的人都以运行 `boardd` 的本机系统用户身份执行操作（包括编辑自定义槽位 Shell 脚本），通过 `--host` / `BOARDS_HOSTS` 添加的额外监听地址只应开放给受信任的私有网络（如个人 Tailnet）。不在监听白名单内的 `Host` 请求头与跨站写请求一律拒绝。
- **远程 MCP 强制鉴权** — `/mcp` 在本地回环与 Unix Socket 上默认可用；在其他监听地址上，未配置 `BOARDS_MCP_TOKEN` 时直接返回 `404`，配置后客户端必须携带 `Authorization: Bearer <token>`。在反向代理后（设置了 `--origin` 或 `--base-path`），代理会把外部请求转发到回环地址，因此回环地址也按其他地址处理，只有 Unix Socket 不需要令牌。
- **反向代理** — 网页本身没有登录；通过反向代理发布时，必须由代理限制谁能访问。
- **本地套接口与数据库权限** — CLI 通过状态目录内权限为 `0600` 的 Unix Domain Socket 访问 `boardd`，SQLite 状态库文件权限同样限制为 `0600`。
- **凭据只写不回显** — 模块配置中声明为 `type: "password"` 的字段（如控制器访问令牌）以及模块源访问令牌均为只写存储，绝不出现在接口响应、前端页面、日志或审计记录中。
- **防误操作与系统权限边界** — 租约锁与串口输入闸门用于防止人与 Agent 之间的并发误操作，而非操作系统级的权限隔离边界；同一系统用户下的其他本地进程始终可以绕过 `boardd` 直接访问硬件设备。

## 开发指南

```sh
pnpm install
pnpm run typecheck      # TypeScript 严格类型检查 (tsc --noEmit)
pnpm run build          # 构建服务端、CLI、客户端库与前端资源到 dist/
pnpm test               # 基于模拟硬件环境运行 Vitest 测试套件
pnpm run preview        # 使用模拟硬件与预置数据启动 Web 界面预览（用于前端开发验证）
```

> **硬件安全提示**：自动化测试与 `pnpm run preview` 全程使用内存模拟硬件（模拟电源模块、串口后端、USB `sysfs` 与 `fastboot`），切勿将测试指向真实的物理实验室。

### 目录结构

| 路径 | 说明 |
| --- | --- |
| `src/contracts/` | 版本化能力契约（`lab.*@1`）与输入 Schema 校验器 |
| `src/kernel/` | 与具体厂商无关的目标注册表、运行记录与契约路由器 |
| `src/server/` | `boardd` 服务端：核心业务逻辑、SQLite 存储、HTTP/SSE 接口、本机 USB/fastboot 硬件、MCP 服务（`mcp/`）与模块管理器（`modules/`） |
| `src/cli/` | `boards` 命令行客户端 |
| `src/shared/` | 前后端与外部调用方共享的类型定义（`boardlab/types`）及客户端 SDK（`boardlab/client`） |
| `src/ui/` | React Web 前端（`app/` 外壳、公共组件 `components/`、按业务划分的 `features/` 与基于设计令牌的 `styles/`） |
| `skills/boards/` | 供 Claude Code 使用的开发板操作规范 Skill |
| `tests/` | 基于模拟硬件的单元与集成测试 |

每个源码目录都有自己的 `AGENTS.md`，写明这一层的规范；全仓库的基本规范见根目录的 [AGENTS.md](AGENTS.md)。

`boardd` 直接运行检出目录下 `dist/` 中的构建产物，执行 `pnpm run build` 会改变下次启动时运行的代码；仅在所有板卡均未持锁时才可重启线上 `boardd` 服务。

## 参与贡献

提交改动前请先阅读 [AGENTS.md](AGENTS.md)，其中的仓库规范对人类开发者与 AI Agent 同样适用：

- 所有改动都以合并请求的形式提交到上游。BoardLab 不接受下游补丁：不要只在部署的检出、它的 `dist/` 或已安装的模块里做本地改动。
- 所有改动均在独立分支上开发，不在 `main` 分支直接提交。
- 保持提交干净、原子且各自独立可工作，按功能模块组织；同一分支上引入代码的修复应在合并前折叠（squash/fixup）回对应提交。
- 每个提交信息末尾须附上你本人的 DCO 签名行（`git commit -s`），不要添加 AI 署名行（如 `Co-Authored-By`）。
- 提交前请完整运行 `pnpm run typecheck`、`pnpm run build` 与 `pnpm test` 并确保通过。GitHub Actions 会在每个拉取请求上运行同样的检查。
- 操作真实开发板前必须先拿锁，用完及时放锁；未经实验室所有者允许，切勿在真实实验室上执行硬件扫描。

## 开源许可

BoardLab 基于 [MIT 许可证](LICENSE) 开源发布。
