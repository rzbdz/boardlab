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
  - [自定义脚本槽位](#自定义脚本槽位)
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
- **串口输入闸门** — 所有人随时可只读查看实时串口输出与历史回滚，而串口写入在 `serial-mux` 层按闸门令牌严格限制为当前持锁人。
- **内存启动与 Fastboot 控制** — 支持复位、进入 Boot ROM / `fastboot` 下载模式、校验 SHA-256 后按序向内存加载多阶段引导镜像（`FSBL`、`U-Boot/OpenSBI`、内核 FIT）直接启动，或使用 `fastboot` 刷写分区。
- **无损一键扫描** — 通过双次探测隔离法自动关联物理串口、USB 下载口与控制器槽位，向 RAM 加载探测固件读取 K3 板卡型号，并以改动建议（Proposal）形式交由人工确认后入库。
- **进程外模块生态** — 电源与复位控制（Home Assistant、自定义脚本）、串口工作台、默认引导固件、硬件扫描与对等互联均作为独立 JSON-RPC 2.0 进程模块运行，支持多源市场安装或本地目录链接。
- **对等互联与远程实验室** — 支持在多个 BoardLab 实例之间点对点共享开发板，或接入 SpacemiT BMC 集群与 Firefly aBMC 机架，操作体验和锁规则与本机 USB 开发板完全一致。
- **原生 AI Agent 支持** — 内置 MCP 服务（`boards mcp` 与 `/mcp`），会话自动托管租约令牌、断开时自动放锁并退出排队、动态暴露已启用模块的 `mod_*` 工具，并在协议层禁止冒用人类身份。
- **持锁安全的自更新** — 内置 `stable`（正式版本标签）与 `preview`（跟踪 `main` 分支）双更新通道；只要任意板卡持锁或正在扫描，系统即拒绝重启升级。

## 系统架构

```text
  Web 界面 ───────┐
  boards CLI ─────┼──► boardd ──┬──► 模块进程 (JSON-RPC) ──► Home Assistant（复位 / 下载模式）
  MCP Agents ─────┘   (SQLite、 │                           serial-mux（带输入闸门的串口）
                       租约锁、 │                           自定义脚本（智能插座 / GPIO）
                       等待队列、│                           remote-peer（BoardLab 节点互联）
                       审计记录) ├──► fastboot ────────────► 本机 USB 下载口
                                └──► 远程实验室驱动 ───────► 外部 BMC 接口与 SSH 跳板机
```

`boardd` 是唯一的协调中心：它只通过 Home Assistant、`serial-mux`（或自定义槽位脚本）和 `fastboot` 接触本机硬件，只通过实验室自身接口与 SSH 跳板机接触远程集群板卡。所有改变硬件状态的操作都必须经过 `boardd` 校验租约锁并写入审计记录。

## 环境要求

- **操作系统**：Linux（依赖 `/dev/serial/by-path` 与 `sysfs` USB 拓扑进行确定性端口绑定）
- **运行环境**：Node.js `>= 24`，`pnpm` `11`
- **宿主机工具**：`PATH` 中已安装 `fastboot`（Android Platform Tools）
- **本机实验台硬件** *（仅连接远程节点或远程实验室时无需配置）*：
  - 接入 Home Assistant 的复位/下载模式控制器，或每个槽位对应的控制脚本（见[自定义脚本槽位](#自定义脚本槽位)）
  - 连接开发板的 USB 转串口线
  - `serial-mux`（若系统已安装则直接复用，否则由 `console-serial-mux` 模块自动安装到用户态独立虚拟环境）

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
2. 在 **模块 → 已安装** 中点击 **Home Assistant 电源控制** 卡片打开右侧配置面板，填写 Home Assistant 服务地址与个人长期访问令牌并保存，受权槽位会自动同步。
3. 进入 **扫描** 页面探测槽位，核对发现的开发板建议后点击登记。

以上步骤同样可以通过命令行完成：

```sh
echo "$HA_TOKEN" | boards ha set http://homeassistant.local:8123 --token-stdin
boards scan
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
Restart=on-failure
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

## 使用指南

### Web 界面

`boardd` 默认在 `http://127.0.0.1:38127/` 提供网页端：

- **板子** — 按本地槽位、远程实验室与空槽位分组展示板卡状态。点击任意开发板可在右侧抽屉面板（`概览` / `控制台` / `连接`）中拿锁、排队、复位、进入下载模式、上传镜像执行内存启动或 `fastboot` 刷写，以及直接操作带锁保护的实时串口终端。
- **历史** — 按「单次板卡使用（租约从拿锁到放锁）」折叠展示期间发生的复位、内存启动、刷写与串口输入次数，同时记录配置变更、扫描与模块事件，支持按故障、板卡与操作者筛选。
- **模块扩展视图** — 已启用模块可向侧栏注入独立工作台，例如多板同屏的 **控制台**（`console-serial-mux`）、**扫描**（`tools-scan`）与 **远程互联**（`remote-peer`）。
- **模块** — 管理已安装模块、同步多源模块市场、添加自定义源、链接本地开发目录，并在模块详情面板中配置模块参数、自定义脚本槽位或替换内置固件文件。
- **设置** — 切换 BoardLab 的 `stable` / `preview` 更新通道、执行安全升级，以及配置模块源后台定时同步。
- **身份与外观** — 点击右上角用户菜单可设置当前浏览器的显示名称（用于区分拿锁与排队身份），以及切换浅色、深色或跟随系统主题。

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
| `boards ha set <url> [--token-stdin]` / `boards ha test` | 配置并验证 Home Assistant 连接，自动同步受权控制器槽位 |
| `boards slot set <n> --reset-script <文件> [...]` | 新建或修改自定义脚本槽位（`boards slot remove <n>` 删除） |
| `boards scan` / `boards proposals [apply\|reject]` | 扫描槽位发现板卡；查看、应用或忽略改动建议 |
| `boards module <子命令>` | `list`、`sources`、`market`、`install`、`link`、`import`、`reload`、`uninstall` |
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
- **非人类身份隔离** — MCP 会话的持有人固定为 `claude:<会话>`、`dsh:...`、`workspace:...`、`agent:...` 或 `mcp:...`，严禁使用 `user:*` 身份，从协议层杜绝 Agent 调用抢锁（`steal`）等仅限人工的操作。
- **会话级租约托管与自动回收** — `board_lock` 成功后，租约令牌由会话在服务端自动保管，后续工具调用无需手动传参。当会话断开、关闭或过期时，`boardd` 会自动释放该会话持有的全部锁并撤销其排队（不自动复位开发板）。
- **受限等待时长** — `board_lock` 开启 `wait: true` 时最长等待 1 小时，超时自动退出队列并返回明确错误。

若使用 Claude Code，建议同时安装仓库内置的 Skill 以引导规范工作流：

```sh
mkdir -p ~/.claude/skills
ln -sf "$PWD/skills/boards" ~/.claude/skills/boards
```

## 核心概念

### 槽位、板子与芯片

- **槽位（Slot）** — 复位控制器上的一路通道，包含复位动作及可选的下载模式（`fastboot`）动作。控制器槽位从 Home Assistant 中形如 `switch.*board_<N>_reset` 与 `button.*board_<N>_fastboot_mode` 的实体自动归并发现；非控制器硬件可使用[自定义脚本槽位](#自定义脚本槽位)。
- **板子（Board）** — 占用一个槽位，板上可包含一颗或多颗芯片。由于复位会影响整块板卡，租约锁统一加在整块板上。
- **芯片（Chip / `die`）** — 每颗芯片拥有独立的串口，以及可选的 USB 下载口物理路径（如 `3-2.3`）。多芯片板卡以 `<板名>.<die>` 寻址单颗芯片（例如 `evb.die0`）。串口统一按 `/dev/serial/by-path/...` 登记而非 `by-id`，从而保证无序列号的串口转接头也不会重名；扫描时会自动跳过属于复位控制器本身的 Espressif USB 串口。

板卡数据仅来自确认应用的扫描结果或显式登记，保存在状态目录内权限为 `600` 的 SQLite 数据库中，支持通过 `boards export` 导出为 TOML。

### 租约锁、排队与抢锁

| 操作类型 | 是否需要持锁 |
| --- | --- |
| 查看状态、实时读取串口输出、查看串口回滚日志与操作历史 | 否 |
| 串口输入、硬件复位、进入下载模式、内存启动、刷写分区 | 是 |

- **持有人标识** — 格式为 `user:<名字>`、`claude:<会话>`、`dsh:<对话>`、`workspace:<项目>/<成员>`、`agent:<id>` 或 `mcp:<客户端>-<会话>`。
- **无硬性超时** — 租约锁不设固定倒计时，一直维持到持有人主动放锁（或 MCP 会话结束）或被人工抢锁为止。
- **哈希租约凭证** — 拿锁时签发随机凭证并在数据库中仅保存其 SHA-256 哈希；Agent CLI 调用写操作时须携带凭证，重复拿锁会轮换新凭证并使旧凭证即刻失效。
- **FIFO 队列移交** — 板卡被占用时可排队（`boards queue` 或 `boards lock --wait`）；当前持有人放锁时，锁自动移交给队首等待者并发送通知。
- **仅限人工抢锁** — 只有 `user:*` 身份可执行 `boards steal <板子> --reason <原因>`，必须填写原因，系统会写入审计记录、通知原持有人，并保持原有排队顺序不变。
- **重启持久化** — 锁与等待队列均持久化在 SQLite 中，`boardd` 重启后不丢失。

### 串口输入闸门

板卡持锁期间，`boardd` 会为该板所有芯片的串口开启 `serial-mux` 输入闸门：

- 所有人仍可无阻碍地查看实时串口输出与历史日志；
- 经由 `boardd` 的输入（网页控制台、`boards send`、MCP `board_send`）由服务端自动附带闸门令牌；
- 直接在终端使用 `smtty` 输入时须传入 `--token <令牌>`（或环境变量 `SERIAL_MUX_TOKEN`，令牌在 `boards lock` 时打印），未带令牌的输入会被拦截并提示当前持锁人；
- 板卡无锁时串口完全放开。若宿主机上的旧版 `serial-mux` 不支持 `input-gate`，拿锁仍会成功，但界面与审计记录会明确标记「闸门未生效」。`serial-mux` 或 `boardd` 重启后会自动按当前锁状态恢复闸门。

### 内存启动与模块固件

`boards boot <板子>[.<die>] <文件>...` 通过芯片下载口按顺序将多阶段引导镜像加载到内存执行：

1. 先持锁并执行 `boards fastboot <板子>` 让板卡进入下载模式。
2. 对每个镜像（通常依次为 `FSBL`、`U-Boot/OpenSBI` 与内核 FIT 镜像 `Image.itb`），`boardd` 先计算并记录 SHA-256，执行 `fastboot stage` 与 `fastboot continue`，并等待 USB 下载口重新枚举就绪后再加载下一阶段。
3. 参数既可以是本地绝对路径，也可以是已启用模块提供的固件名称。启用 `firmware-default` 模块后，只传入内核镜像即可自动前置加载默认的 `fsbl` 与 `u-boot-opensbi`。

内存启动全程只写 RAM，不刷写闪存，也不改动板载持久配置。

仓库本身不带固件。固件名由已启用的模块以模块文件的形式提供；停用的模块，它的固件既不会列出也不会被使用：

| 固件名称 | 模块 | 用途 |
| --- | --- | --- |
| `minor-board-info` | `tools-scan` | 一键扫描专用探测固件，加载到 RAM 后通过串口读取 K3 板卡型号 |
| `fsbl`、`u-boot-opensbi` | `firmware-default` | 仅替换内核做内存启动时使用的第一、第二阶段引导固件 |

每个固件都可以在 **模块** 页面对应模块的详情里替换，也可以恢复为模块自带的版本。

### 一键硬件扫描

一键扫描用于自动建立控制器槽位、物理串口与 USB 下载口的对应关系：

1. **前置保护** — 扫描前须确认；只要实验室中有**任意**一块板卡处于持锁状态即拒绝启动。开始扫描时一次性锁住目标范围内的全部板卡，并为每个物理串口启动干净的临时 `serial-mux` 守护进程。
2. **双次探测关联** — 对每个槽位连续触发两次下载模式。由于进入 Boot ROM 下载模式的板卡只打印一次启动横幅便保持静默，已扫过的槽位不会干扰后续槽位。两次均有响应的串口以及新枚举出现的 USB 下载口即归入该槽位。
3. **型号识别** — 对 K3 Boot ROM 下载口（USB `361c:1001`），向内存加载 `minor-board-info` 并从对应串口解析板卡型号。仅支持复位的自定义槽位改为连续两次复位探测（每次复位前等待所有串口静默），应用结果时由用户指定板名。
4. **改动建议与恢复** — 扫描结束前会将所有触碰过的槽位复位回正常系统。发现的新板、换板或端口迁移连同原始串口片段与 USB 变化证据一并保存为改动建议，经人工确认应用后才写入数据库。扫描绝不擦写闪存或持久配置。

### 自定义脚本槽位

对于不受 Home Assistant 控制器管理的开发板（例如接在智能插座、PDU 或本地继电器上靠断电重启的板卡），可在 `control-custom-slots` 模块面板中或通过命令行登记自定义脚本槽位：

```sh
boards slot set 10 \
  --reset-script ./scripts/plug-cycle.sh \
  --fastboot-script ./scripts/enter-fastboot.sh \
  --label "bench-plug-1"

boards slot remove 10
```

- 脚本在 `boardd` 所在主机上以运行 `boardd` 的系统用户身份执行（首行有 `#!` 时按指定解释器执行，否则默认使用 `bash`），并通过环境变量 `BOARDS_SLOT`、`BOARDS_ACTION`（`reset` 或 `fastboot`）和 `BOARDS_BOARD` 传入上下文。
- 未配置 `--fastboot-script` 的槽位仅支持复位，调用 `fastboot` 会直接报错拒绝。
- 脚本运行超过 2 分钟会连同整个子进程组一并终止；退出码非 0 视为失败，末尾输出会记入操作历史。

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

```sh
boards module market --refresh
boards module install console-serial-mux --source official
boards module link /path/to/my-module
```

### 添加部署方模块源

自定义模块源保存在实例的状态数据库中，和内置 `official` 源并存。部署时通过 HTTP API 添加或更新源，不需要改 BoardLab 默认配置，也不需要重启服务。将下面的地址替换为部署方提供 `registry.json` 的 HTTPS URL；若要可重复部署，可在请求中指定固定 `id`，再次执行会更新同一源。

```sh
curl -fsS -X POST 'http://127.0.0.1:38127/api/modules/sources' \
  -H 'Content-Type: application/json' \
  --data '{"id":"deployment-hub","name":"Deployment module hub","url":"https://modules.example.org/registry.json","enabled":true}'
curl -fsS -X POST 'http://127.0.0.1:38127/api/modules/sources/sync' \
  -H 'Content-Type: application/json' --data '{"id":"deployment-hub"}'
curl -fsS 'http://127.0.0.1:38127/api/modules/sources'
curl -fsS 'http://127.0.0.1:38127/api/modules/market?refresh=1'
```

反向代理或非默认监听地址下，应将示例 URL 换成该实例可访问的 API 地址，并保留实际部署要求的 base path。添加源只写入实例状态，不会覆盖或改写内置 `official` 源；模块包安装时会按 registry 中的 SHA-256 校验归档。

## 远程开发板

BoardLab 支持两种跨机开发板接入方式，拿锁、串口、内存启动与刷写命令均与本机开发板完全一致：

### 对等节点互联（`remote-peer` 模块）

安装并启用 `remote-peer` 模块后，多个 BoardLab 实例可直接点对点互联：节点既可以选择性地向对端共享本机开发板，也可以将远端节点共享的开发板挂载到本地列表，端到端转发租约校验、串口流与电源/下载操作。

### 外部实验室集群

`boardd` 同时内置了面向第三方机架集群管理系统的远程驱动（通过 `/api/labs` 接口配置，启用后在 **板子** 页面展示为独立分组标签）：

| 集群类型 | 复位与下载模式 | 串口终端 | 内存启动与 Fastboot |
| --- | --- | --- | --- |
| **SpacemiT BMC 集群** | BMC HTTP 接口（Basic 认证） | BMC WebSocket 实时流 | 经 SSH 在集群主机上执行 `fastboot` |
| **Firefly aBMC 机架** | 经 `ssh -W` 转发访问 aBMC 接口 | 经 `ssh -W` 转发访问 aBMC WebTTY | 经 SSH 在 aBMC 主机上执行 `fastboot` |

- 外部集群板卡登记为 `<实验室>-<设备名>`，支持按通配模式（如 `sub0-*`）批量筛选或按设备名 / IP 手动固定。
- SSH 连接复用运行 `boardd` 用户的密钥与 `~/.ssh/config`（`BatchMode`）；启动镜像按 SHA-256 缓存在跳板机的 `~/.cache/troy-boards/files/` 下，校验通过后使用，闲置满 3 天自动清理。
- **注意**：外部实验室集群的串口没有本机 `serial-mux` 输入闸门，任何可直接登录实验室后台的人都能输入；BoardLab 的锁仅约束经由 `boardd` 发起的操作。

## 配置参考

| 命令行参数 | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `--state-dir <目录>` | `BOARDS_STATE_DIR` | `~/.local/state/troy-boards` | SQLite 数据库、Unix Socket、SSH 复用套接口与已安装模块目录 |
| `--port <端口>` | — | `38127` | Web 界面、HTTP API 与 `/mcp` 监听端口 |
| `--host <地址,...>` | `BOARDS_HOSTS` | *（仅 `127.0.0.1`）* | 除 `127.0.0.1` 外额外监听的网卡地址（例如 Tailscale 地址） |
| `--as <持有人>` | `BOARDS_HOLDER` | `user:$USER` | CLI 调用者的锁持有人标识（`boards mcp` 会按会话规则单独推导） |
| — | `BOARDS_MCP_TOKEN` | — | 在非回环地址上开放 `/mcp` 时必须配置的 Bearer 访问令牌 |
| — | `BOARDS_MODULES_DIR` | — | 本地模块目录（如 `boardlab-hub` 检出路径），直接加载并在官方源离线时作后备 |
| — | `BOARDS_OFFICIAL_REGISTRY_URL` | *（官方模块源）* | 覆盖内置 `official` 模块源的 `registry.json` 地址 |
| — | `SERIAL_MUX_HOME` | `~/.serial-mux` | `serial-mux` 守护进程运行目录 |

## 版本更新

BoardLab 支持双通道自更新，可在 Web 界面 **设置** 页或命令行中检查与切换：

- **`stable`（稳定版）** — 跟踪正式发布的 `vX.Y.Z` 版本标签。
- **`preview`（预览版）** — 跟踪 `main` 分支最新提交。

```sh
boards updates --check
boards upgrade --channel preview
```

执行升级会自动拉取目标版本、安装依赖、重新构建 `dist/` 并在 `systemd` 托管下重启 `boardd`。为保护正在进行的调试现场，只要有任何板卡处于持锁状态或正在执行扫描，`boardd` 均拒绝升级重启。已安装模块的可用更新也会一并列出。

## 安全模型

- **默认仅监听回环地址** — Web 界面与 HTTP API 默认只绑定 `127.0.0.1`。由于任何能访问网页的人都以运行 `boardd` 的本机系统用户身份执行操作（包括编辑自定义槽位 Shell 脚本），通过 `--host` / `BOARDS_HOSTS` 添加的额外监听地址只应开放给受信任的私有网络（如个人 Tailnet）。不在监听白名单内的 `Host` 请求头与跨站写请求一律拒绝。
- **远程 MCP 强制鉴权** — `/mcp` 在本地回环与 Unix Socket 上默认可用；在其他监听地址上，未配置 `BOARDS_MCP_TOKEN` 时直接返回 `404`，配置后客户端必须携带 `Authorization: Bearer <token>`。
- **本地套接口与数据库权限** — CLI 通过状态目录内权限为 `0600` 的 Unix Domain Socket 访问 `boardd`，SQLite 状态库文件权限同样限制为 `0600`。
- **凭据只写不回显** — Home Assistant 令牌、模块源访问令牌与远程实验室密码均为只写存储，绝不出现在接口响应、前端页面、日志或审计记录中。
- **硬件触发至多一次** — Home Assistant 服务调用每次新建连接，仅在底层 TCP 连接尚未建立、请求确定未送达时才重试；连接一旦建立绝不重发，防止单次复位触发两次按键。
- **防误操作与系统权限边界** — 租约锁与串口输入闸门用于防止人与 Agent 之间的并发误操作，而非操作系统级的权限隔离边界；同一系统用户下的其他本地进程始终可以绕过 `boardd` 直接访问硬件设备。

## 开发指南

```sh
pnpm install
pnpm run typecheck      # TypeScript 严格类型检查 (tsc --noEmit)
pnpm run build          # 构建服务端、CLI、客户端库与前端资源到 dist/
pnpm test               # 基于模拟硬件环境运行 Vitest 测试套件
pnpm run preview        # 使用模拟硬件与预置数据启动 Web 界面预览（用于前端开发验证）
```

> **硬件安全提示**：自动化测试与 `pnpm run preview` 全程使用内存模拟硬件（模拟 Home Assistant、`serial-mux`、USB `sysfs` 与 `fastboot`），切勿将测试指向真实的物理实验室。

### 目录结构

| 路径 | 说明 |
| --- | --- |
| `src/server/` | `boardd` 服务端：核心业务逻辑、SQLite 存储、HTTP/SSE 接口、MCP 服务（`mcp/`）、模块管理器（`modules/`）与远程实验室驱动 |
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
