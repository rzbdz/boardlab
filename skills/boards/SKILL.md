---
name: boards
description: 通过 BoardLab MCP（优先）或 boards CLI 操作实验室开发板：拿锁、复位、fastboot、看串口、发命令、内存启动或刷写内核/固件、以及调用已安装模块动态暴露的工具。要操作开发板、在板子上启动编好的内核、看板子串口输出或排查硬件连接时使用。
---

# 开发板（BoardLab）

所有本地、远程实验室与对等共享开发板都由本机 `boardd` 统一管理。人与 Agent 遵守同一套锁规则，**不要绕过 BoardLab 直接调用 `smtty`、`serial-mux`、`fastboot` 或 Home Assistant**。

## 优先使用 BoardLab MCP

- 工具列表与参数 schema 由 MCP 实时提供（内置 `board_*`、`boardlab_*` 与已启用模块动态注册的 `mod_*` 工具），直接按 MCP 返回的 schema 调用即可，无需记忆或硬编码 CLI 标志。
- 本 MCP 会话会自动托管租约 token：`board_lock` 成功后，后续控制、串口输入、启动与刷写工具都无需手动传递 token。
- 资源 `boardlab://state`、`boardlab://updates`、`boardlab://firmware`、`boardlab://boards/{name}/log` 可直接只读读取。
- 若当前环境尚未挂载 BoardLab MCP，可执行 `boards mcp config` 获取 stdio（`boards mcp`）或 Streamable HTTP（`http://127.0.0.1:38127/mcp`）配置；临时回退 CLI 时运行 `boards help` 查看当前命令。

## 核心规则

1. **先查后锁、用完必放**：先调用 `board_list` 确认板名、芯片（`die`）与占锁状态，不要猜 `/dev/ttyUSBn`；任何控制或写操作前必须 `board_lock` 并写清用途，结束（含中途失败）后必须 `board_unlock`。
2. **严禁越权抢锁**：锁被他人占用时只能只读查看（`board_list` / `board_show` / `board_log`）或排队；抢锁仅限人工操作，需要时请用户处理。排队默认用 `board_queue`，排上后告诉用户谁在用、用途和排在第几；用户要求等待时才用 `board_lock(wait=true)`，最多等 1 小时，超时自动退出队列。会话结束时，它持有的锁和排队会自动释放。
3. **跨位置统一操作**：本地槽位、远程实验室（`[实验室 ...]`）与对等共享（`[远端 ...]`）使用完全相同的工具；多芯片板传入 `die`（如 `die0`、`die1`）。
   - 远程实验室板子串口没有输入闸门，若看到非本人发出的输入或复位，立即停止并告知用户；用完先 `board_reset` 回到默认系统再放锁。
   - 仅支持复位的自定义槽位调用 fastboot 会报「只能复位」，不要擅自改动用户维护的槽位脚本。
4. **扫描与持久写入**：
   - `board_scan` 会复位槽位并重启串口进程，任意板子持锁时会被拒绝，不要为了扫描去释放他人的锁。
   - 持锁期间可进行烧录（`board_flash`）、擦除或 `saveenv` 等持久修改，但结论中必须写明具体改动、镜像来源与 sha256。
5. **留证据**：结论必须附上实际的 `board_log` 输出或 `board_show` 状态，不要凭记忆判断「已启动」。
6. **版本提醒**：若工具返回中包含 `updateNotice`，在合适时机简短提示用户可升级 BoardLab 或模块（详情见 `boardlab_updates`）。

要在板子上启动编好的内核、FSBL 或 U-Boot/OpenSBI（含 FIT 打包、冒烟 initramfs、byy 产物核对、fastboot 内存启动或 TFTP/PXE 约定），先读 [boot.md](boot.md)。
