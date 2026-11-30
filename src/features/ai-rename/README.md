# AI 重命名（`ai-rename`）

提供单条聊天的 AI 智能命名（侧栏右键/「…」菜单首项与 `/` 菜单）及项目级「批量 AI 重命名」，通过本机官方 Codex CLI 调用 Luna 生成标题并由原生接口后台保存。

## 交互与隐私契约

- **唯一外发路径**：仅在用户主动触发后，将当前本地聊天的用户消息与每条助手最终回复首句经本机官方 Codex CLI（`exec --ephemeral -m gpt-6-luna -s read-only`，最低推理档 `low`）发往模型，不读 commentary/reasoning/工具输出，不将聊天正文落盘日志或状态。
- **后台读取**：单条与批量都按聊天 ID 优先读取当前会话日志；旧聊天的日志不存在时，改从 Codex 本地分页历史只读提取消息，不必先打开聊天。日志存在但无法校验时，不用旧历史代替；两处都读不到可用用户消息时保留原名，不调用模型。
- **命名与保存**：CLI 用 JSON Schema 约束返回结构；标题统一为 `类型：描述`（全角冒号，`feat`/`bug`/`ui`/`docs`/`refactor`/`chore`，总长 ≤ 24 字符）。校验失败时在同一超时预算内重新生成一次，仅发送相同的会话摘录，不带上次模型输出；只通过 Codex App Server `thread/name/set` 保存合规标题，再以 `thread/read` 复核。
- **统一进度**：每个窗口的单条和项目批量入口都可追加到同一份进度；每条确认可处理的聊天只计入一次，累计完成数不重置。成功、跳过和失败都计作已处理，等新增请求核实且所有任务处理完后才显示汇总。不同窗口的进度各自显示，共享最多 3 路处理名额。
- **批量范围**：仅处理当前侧栏分组下未删除、未归档且标题不含「：」的本地会话（含工作树会话）；运行和保存前再次核对，防止覆盖。无法确认的聊天或项目单独提示，不计入完成进度。运行状态只记录合计，不记录具体聊天；结束或超时后清理短时子进程，不触碰现用 Codex。

## 模块与验证

- `ui/`：`ai-rename.ts`、`ai-rename.css`
- `host/`：`ai-rename.cjs`、`rename-queue.cjs`、`title-output.schema.json`、`rename-child.cjs`、`session-transcript.cjs`、`thread-title-api.cjs`
- 校验命令：`ai-rename`、`multi-window`
