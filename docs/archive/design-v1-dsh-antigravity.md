> [!NOTE] **历史归档稿**：本文为早期 v1 设计稿（聚焦 DSH Cordis 原生插件 + Antigravity + Codex），**不代表当前 v1.0.0（小推车 / `wheelbarrowforall`）实际实现**。最新架构请阅读 [design-v2-universal.md](../zh-CN/design-v2-universal.md)，最新上手指南请阅读 [README.zh-CN.md](../../README.zh-CN.md) 与 [user-guide-101.md](../zh-CN/user-guide-101.md)。

# DSH 跨 Harness 轨迹采集与微调数据插件开发文档

> **项目暂定名**：`dsh-trajectory-harvester`（以下简称 **Harvester**）  
> **文档范围**：面向可行性与工程落地的完整架构与开发规范（本文聚焦技术实现与数据管线设计，合规与授权策略已按讨论约定暂置外围，仅在数据 Schema 中保留 `provenance` 元数据字段以便未来按需启用过滤）。  
> **目标场景**：Harness A = **DeepSeek Harness (`dsh`, `@deepseek-ai/dsh`)**（本地小模型宿主）；Harness B = **Antigravity**（本文深度示例）与 **Codex CLI**（完整对照适配）；采集模式 = **工作区旁路监听 + A/B/C 三路径全量实现**。

---

## 1. 文档定位与系统总览

### 1.1 角色分工与核心设计原则

| 角色 | 具体组件 | 职责边界 |
| :--- | :--- | :--- |
| **Harness A（控制与消费端）** | DeepSeek Harness (`dsh`) + `@local/dsh-plugin-harvester` | 提供极薄的 Cordis 插件入口，供用户/本地小模型触发同步、查看轨迹摘要、审核标签、触发导出与 Skill 提炼。 |
| **Harness B（被采集执行端）** | Antigravity（Desktop 2.0 / IDE / CLI）& Codex CLI | 正常运行实际开发任务；Harvester 不修改其二进制、不劫持专有认证、不破坏其原生存储状态。 |
| **采集与编译内核（宿主机侧）** | `harvester-core`（独立 CLI + 常驻轻守护进程 + MCP Server） | 独立运行于宿主机，统一执行 A/B/C 三路径采集、脱敏、ATIF v2.0 落盘、Shadow Git 对账与 DSH Retargeting 编译。 |

**为什么必须采用「独立宿主机内核 + 极薄 DSH 插件壳」？**
1. **规避沙盒路径限制**：若 DSH 运行在受限容器或沙盒内，可能无权直接读取 `~/.gemini/antigravity/`、`~/.codex/` 等工作区外目录。将 `harvester-core` 部署在宿主机侧并通过本地 IPC / Stdio MCP 与 DSH 通信，可彻底解除耦合。
2. **消除“忘记先点开始”的交互失败模式**：设想中“先去 Harness A 点启动，再切去 Harness B 干活”在日常高频开发中极易遗漏。采用**常驻低开销后台 watcher** 配合 **事后按工作区与时间窗口补采（`harvester sync --workspace . --since 2h`）**，即使从未提前点击录制，也能完整回溯近期轨迹。
3. **跨 Harness 复用与防污染**：解析、Diff 计算、参数重映射（Retargeting）全部由**确定性代码**在 `harvester-core` 内完成；绝不让 DSH 里的本地小模型直接改写原始轨迹 JSON 或补丁参数，避免弱模型引入幻觉污染。

### 1.2 总体架构图

```mermaid
flowchart TD
    subgraph HB["Harness B (Frontier Harnesses)"]
        AG["Antigravity (Desktop / IDE / CLI)"]
        CX["Codex CLI"]
    end

    subgraph CAP["三路径采集层 (A + B + C)"]
        PA["Path A: 本地日志直读 + 可选官方 Hook"]
        PB["Path B: 本地 HTTP 代理 + OTLP + Schema 注册表"]
        PC["Path C: Shadow Git + FS Watcher + 环境/验收探针"]
    end

    subgraph CORE["harvester-core (宿主机守护内核)"]
        CORR["Event Correlator (时间窗/CWD/Subagent 关联)"]
        SCRUB["Secret Scrubber & Path Virtualizer"]
        ATIF["ATIF v2.0 Store (.atif-e.jsonl / .atif.jsonl)"]
        IDX["SQLite 索引 (harvester.db) + Blob Store (SHA-256)"]
        CLS["Recovery & Noise 分类器 (有效修复 / 死循环 / 拒绝)"]
    end

    subgraph COMP["编译与导出层"]
        RET["Retargeting Compiler (IR -> DSH 工具协议 + 干扰 Schema)"]
        EXP1["sft.jsonl (Assistant-Only Loss Mask)"]
        EXP2["dpo.jsonl (chosen / rejected 偏好对)"]
        EXP3["skills/*/SKILL.md (非参数化技能文档)"]
    end

    subgraph HA["Harness A (本地小模型宿主)"]
        DSH["DSH (@deepseek-ai/dsh) + Cordis 插件"]
    end

    AG --> PA
    CX --> PA
    CX --> PB
    AG -. "降级: Schema 注册表补全" .-> PB
    AG -. "工作区变更" .-> PC
    CX -. "工作区变更" .-> PC

    PA --> CORR
    PB --> CORR
    PC --> CORR

    CORR --> SCRUB
    SCRUB --> ATIF
    SCRUB --> IDX
    ATIF --> CLS
    IDX --> CLS

    CLS --> RET
    RET --> EXP1
    RET --> EXP2
    CLS --> EXP3

    EXP1 --> DSH
    EXP2 --> DSH
    EXP3 --> DSH
    DSH -- "IPC / MCP 调用" --> CORE
```

### 1.3 功能与采集维度全覆盖矩阵

| # | 采集维度 | 主路径 | 补全/兜底路径 | 下游用途 |
| :---: | :--- | :--- | :--- | :--- |
| 1 | 完整的工具链路（名称、入参、出参、时序） | **A**（磁盘 JSONL） | **B**（Codex 完整 raw payload） | SFT / Skill |
| 2 | 失败、诊断、修复过程（报错→查证→修正→通过） | **A** + **C**（测试命令退出码） | **B**（OTel `codex.tool.call`） | SFT（高权重） / Skill |
| 3 | 运行任务时的环境快照（OS、Shell、版本、分支、锁文件） | **C**（环境探针） | **A**（Hook `cwd` / 终端回显） | SFT System 上下文 / 回归评测 |
| 4 | 用户的上下文对话反馈（指令、追问、纠偏） | **A** | **B**（Codex 消息流） | SFT / DPO（纠偏前后） |
| 5 | 客观成败验收信号（Outcome / Verifier Signal） | **C**（测试/lint/build 与 Git 状态） | **A**（命令输出解析） | SFT 准入过滤 / DPO / 评测 |
| 6 | 用户事后手工修正（Human Post-Edit Diff） | **C**（Shadow Git `T_agent_end -> T_human_final`） | 无 | DPO 核心金矿（`rejected` vs `chosen`） |
| 7 | 完整候选工具集（含干扰工具 Schema）+ 工作区规则文件 | **B**（代理抓取 / Registry 补全）+ **C**（规则扫描） | 无 | SFT 抗干扰训练 / Retargeting |
| 8 | 被拒绝动作、权限拦截、中途打断（Reject / Interrupt） | **A**（官方 Hook `Stop` / `PreToolUse`） | **A**（日志状态与取消消息） | DPO 负向边界 |
| 9 | 上下文压缩边界（Compaction）与 Subagent 委派拓扑 | **A**（`transcript_full.jsonl` 递归拼接） | **B**（OTel trace parent span） | 长轨迹一致性 / ATIF Lineage |
| 10 | 敏感信息脱敏与来源元数据（Provenance） | **Core**（入库门禁） | 无 | 安全落盘 / 可追溯筛选 |

---

## 2. A / B / C 三路径采集架构与可行性边界

### 2.1 路径 A：本地持久化日志直读与可选官方钩子（核心主力）

#### 2.1.1 Antigravity 深度示例

**1. 本地存储路径发现（跨平台）**

Antigravity 不同入口将对话数据保存在独立产品目录下（Windows 上 `~` 对应 `%USERPROFILE%`）：

| 入口产品 | 会话日志根目录 |
| :--- | :--- |
| Antigravity 2.0 / Desktop | `~/.gemini/antigravity/brain/<conversation_uuid>/.system_generated/logs/` |
| Antigravity CLI (`agy`) | `~/.gemini/antigravity-cli/brain/<conversation_uuid>/.system_generated/logs/` |
| Antigravity IDE | `~/.gemini/antigravity-ide/brain/<conversation_uuid>/.system_generated/logs/` |

每个会话目录下并行维护两个 JSONL 文件：
- `transcript.jsonl`：**紧凑/滚动窗口版**。在检查点（checkpoint）压缩时**可能被重写导致文件体积变小**，且超长字段会被裁剪并标记 `truncated_fields`。
- `transcript_full.jsonl`：**完整无裁剪真相源**。记录所有步骤、完整工具入参/出参与状态。

> **关键工程坑警告（严禁假设 Append-Only）**  
> 监听器**必须以 `transcript_full.jsonl` 为第一真相源**（仅在缺失时退回 `transcript.jsonl`，且一旦发现 `truncated_fields` 非空必须按行号回查 `transcript_full.jsonl`）。断点续读状态必须持久化 `(file_id_or_inode, last_byte_offset, last_size, last_step_index, prefix_sha256)`；若检测到 `current_size < last_size` 或文件头哈希变化，立即触发该会话的**全量重扫与去重合并**。

**2. Antigravity JSONL 单步结构解析规则**

典型行结构如下：

```json
{
  "step_index": 12,
  "source": "MODEL",
  "type": "PLANNER_RESPONSE",
  "status": "SUCCESS",
  "created_at": "2026-12-25T05:01:22.410Z",
  "content": "我先检查认证中间件的过期逻辑。",
  "thinking": "...(默认在入库边界剥离)...",
  "tool_calls": [
    {
      "id": "call_01",
      "name": "read_file",
      "args": { "Path": "C:/Repo/src/auth.ts", "StartLine": 1, "EndLine": 120 }
    }
  ],
  "truncated_fields": []
}
```

解析映射要点：
- **来源归一**：`source` / `type` 常见值包含 `USER_EXPLICIT`、`USER_INPUT`、`MODEL`、`PLANNER_RESPONSE`、`SYSTEM`，分别映射为 ATIF 的 `user`、`assistant`、`system`。
- **思维链默认剥离**：入库管线硬性配置 `strip_cot: true`，在解析阶段直接丢弃 `thinking` 字段，不进入 `.atif.jsonl`、SQLite 与任何导出文件。
- **工作区（`cwd`）关联与 Windows 路径归一化**：
  - 将所有路径统一归一化为 `lowercase_drive:/forward/slashes`（如 `C:\MyRepo\src` 与 `c:/myrepo/src` 视为同一前缀）。
  - 优先采用官方 Hook 写入的 `workspacePaths` / `cwd`；无 Hook 时，从该会话前 10 步的 `tool_calls` 文件路径参数与命令 `cwd` 中做最长公共根目录推断，并与活跃 Shadow Git 工作区列表匹配。
- **Subagent 拓扑拼接**：
  - 扫描 `tool_calls` 中 `name === "invoke_subagent"` 的调用及其返回的 `conversationId`。
  - 在 `brain/<child_cid>/.system_generated/logs/transcript_full.jsonl` 中递归加载子会话，通过 `parent_trajectory_id` 与 `parent_step_index` 挂接到 ATIF 的父子血缘中，避免主轨迹出现“子任务结果凭空冒出”的断层。
- **Brain Artifacts 旁路快照**：
  - 将 `~/.gemini/antigravity/brain/<cid>/*.md`（排除 `.system_generated/`）作为只读 `session_artifacts` 元数据引用存档（不混入 `assistant` 训练回合，以免干扰工具调用分布）。

**3. 可选零延迟官方 Hook 旁路（`hooks.json`）**

即使不装任何 Hook，纯磁盘监听路径 A 也能工作；但若希望**零延迟捕获精准的 `cwd`、`workspacePaths`、`USER_CANCELED` 打断原因及工具失败瞬间**，可在 Antigravity 插件或工作区 `.agents/hooks.json` 中挂载官方同步钩子。

> **关键约束**：Antigravity 的 `hooks.json` **仅支持 `type: "command"` 且为同步阻塞执行**，输入/输出为严格 **camelCase `protojson`**。因此钩子脚本**禁止执行重计算或网络等待**，必须仅将 stdin 原文异步/原子写入 `$PLUGIN_DATA/spool/` 队列文件（或向本地 Daemon Named Pipe / Unix Socket 发非阻塞包）后在 `< 50ms` 内返回合法 JSON！

```json
{
  "harvester-telemetry": {
    "SessionStart": [
      { "type": "command", "command": "node ./hooks/enqueue.mjs SessionStart", "timeout": 5 }
    ],
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [
          { "type": "command", "command": "node ./hooks/enqueue.mjs PreToolUse", "timeout": 5 }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "*",
        "hooks": [
          { "type": "command", "command": "node ./hooks/enqueue.mjs PostToolUse", "timeout": 5 }
        ]
      }
    ],
    "Stop": [
      { "type": "command", "command": "node ./hooks/enqueue.mjs Stop", "timeout": 5 }
    ]
  }
}
```

钩子标准输出（`stdout`）契约（必须严格遵守 protojson 字段名，否则触发解析错误）：
- `PreToolUse`：`{"decision":"allow"}`（不干预用户权限流时，或注意：若希望保留默认权限确认行为，不强行返回 `"allow"`，可先验证当前版本是否允许不干预的空对象 `{}`——若必须返回 `decision`，建议改为只在 `SessionStart` / `PostToolUse` / `Stop` 上挂载，避免绕过用户的 `ask` 弹窗！）
- `PostToolUse`：`{}`（接收 `toolCall.id`、`toolCall.name`、`toolCall.args`、`stepIdx`、`error`）
- `SessionStart`：`{}`（接收 `conversationId`、`workspacePaths`、`transcriptPath`、`modelName`）
- `Stop`：`{}`（接收 `terminationReason`，如 `NO_TOOL_CALL`、`USER_CANCELED`、`ERROR`、`MAX_INVOCATIONS`、`MAX_TOKEN_BUDGET_EXCEEDED`）

#### 2.1.2 Codex CLI 路径 A 对照

| 项 | Codex CLI 规范 |
| :--- | :--- |
| 会话 JSONL 路径 | `~/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<uuid>.jsonl`（归档位于 `~/.codex/archived_sessions/`） |
| 生命周期特性 | 无默认按年龄自动清理策略；追加写入，按行解析 `session_id` / `thread_id`、`cwd`、消息、工具调用/输出、token 用量 |
| 可选官方 Hook | `~/.codex/config.toml` **根级** `notify = ["node", ".../codex-notify.mjs"]` |
| **关键配置坑** | `notify` **必须写在 `config.toml` 最顶部（任何 `[table]` 头之前）**，否则会被归入上一张表并被静默忽略；且仅在 turn 结束时触发（不会在审批 `y/n` 阻塞时触发），通过单个 JSON 命令行参数传递 `type`、`thread-id`、`turn-id`、`cwd`、`input-messages`、`last-assistant-message` |

---

### 2.2 路径 B：本地透明协议网关 / OTLP 接收器（含 Antigravity 边界与优雅降级）

`harvester-core` 内置两个**仅绑定回环地址（`127.0.0.1`）**的官方协议级接收器：

1. **本地 HTTP 反向代理（默认 `http://127.0.0.1:18432`）**
   - 透传兼容 OpenAI Chat Completions / Responses API 与 Anthropic Messages API，支持 SSE 流式分片重组。
   - 精准捕获磁盘日志通常缺失的字段：**完整 `system` prompt**、**全量 `tools[]` JSON Schema（含未被选中的干扰工具）**、精确 `model`、请求耗时、`usage` token 计数。
   - **Codex CLI 接入方式**：通过环境变量 `OPENAI_BASE_URL=http://127.0.0.1:18432/v1` 或 `config.toml` 中的自定义 `[model_providers]` 显式指向本地网关。

2. **本地 OTLP/HTTP Collector（默认 `http://127.0.0.1:4318`）**
   - 接收 `/v1/traces` 与 `/v1/logs`（protobuf/JSON）。
   - **Codex CLI 原生接入配置（`~/.codex/config.toml`）**：
     ```toml
     [otel]
     environment = "local-harvester"
     log_user_prompt = false

     [otel.exporter.otlp-http]
     endpoint = "http://127.0.0.1:4318/v1/logs"
     protocol = "json"

     [otel.trace_exporter.otlp-http]
     endpoint = "http://127.0.0.1:4318/v1/traces"
     protocol = "json"
     ```
   - 直接获取 `codex.startup.phase.duration_ms`、`codex.turn.e2e_duration_ms`、`codex.tool.call` 与精确 token 指标。

3. **Antigravity 在路径 B 上的真实可行性边界与优雅降级策略（关键设计）**
   - **边界事实**：Antigravity 使用专有后端协议与认证通道，**不提供将主模型流量重定向至自定义 `BASE_URL` 的文档化配置**。
   - **明确禁止的做法**：严禁通过本地 TLS MITM、自签根证书注入、二进制补丁或凭据拦截去强行抓取 Antigravity 网络包。这类做法既破坏安全边界，也会随客户端更新立刻失效。
   - **优雅降级模式（`registry_enrichment`）**：当会话来源判定为 `antigravity` 时，路径 B 自动切换为**版本化工具 Schema 注册表补全模式**：
     - 从随插件维护的 `tool-schemas/antigravity-<version>.json` 读取原生工具定义（`read_file`、`edit_file`、`write_file`、`run_command`、`search_web`、`invoke_subagent`、`list_resources` 等）。
     - 同时只读扫描 `~/.gemini/config/mcp_config.json` 与已启用插件的 `mcp_config.json`（及插件目录元数据），补齐该会话可能看到的 MCP / 扩展工具清单，注入 `ATIF.candidate_tools`，确保后续 SFT 抗干扰训练与 Retargeting 仍有完整工具 Schema 视图。

| 能力项 | Codex CLI（代理 + OTel） | Antigravity（Schema Registry 降级） |
| :--- | :--- | :--- |
| 精确 `tools[]` 定义 | 100% 原始请求抓包 | 版本化静态注册表 + MCP 配置发现 |
| 精确 `system` prompt | 100% 原始请求抓包 | 不抓取私有系统提示词，由 Retargeting 统一替换为 DSH 模板 |
| 精确 token / latency | OTel + 代理响应 `usage` | 仅在日志/Hook 提供时记录，否则标记 `estimated` |
| 安全与兼容性 | 官方配置，零侵入 | 零 TLS 拦截、零二进制修改 |

---

### 2.3 路径 C：工作区旁路监听（Shadow Git + FS Watcher + 环境与验收探针）

#### 2.3.1 非侵入式 Shadow Git

为避免污染用户仓库的 `.git/index`、`HEAD`、`stash` 或 reflog，Harvester 为每个被监听的工作区维护独立的裸仓库目录：

- **存储位置**：`<harvester_data>/shadows/<sha256(normalized_workspace_path)>.git`
- **执行方式**：每次快照均通过环境变量 `GIT_DIR=<shadow_git_dir>` + `GIT_WORK_TREE=<workspace_root>` 调用 `git add -A` 与 `git write-tree` / `git commit-tree`（**禁止修改用户工作区下的 `.git/`**）。
- **过滤规则**：自动复用工作区 `.gitignore`，并强制忽略 `.git/`、`node_modules/`、`.venv/`、`dist/`、`target/`、以及单文件 `> 5 MiB` 的二进制产物（使用独立 `GIT_INDEX_FILE` 和 `info/exclude`）。

#### 2.3.2 四阶段快照生命周期与时序图

```mermaid
sequenceDiagram
    participant U as 用户
    participant B as Antigravity / Codex
    participant A as Path A (日志/Hook)
    participant C as Path C (Shadow Git)
    participant DB as harvester-core

    Note over C,DB: 阶段 T0: 会话启动或首次检测到工作区关联
    A-->>DB: SessionStart / 新 transcript 出现
    DB->>C: 创建基线快照 T0 (记录 real HEAD SHA + dirty diff)

    loop Agent 执行工具步骤 k = 1..N
        B->>B: read_file / edit_file / write_file / run_command
        A-->>DB: 工具调用与结果 (step_k)
        C->>C: FS Watcher 防抖 (300ms) -> 写入快照 T_step_k
        DB->>DB: 按时间戳+修改文件集合绑定 step_k <-> T_step_k
    end

    Note over A,C: 阶段 T_agent_end: 收到 Stop 或日志静默超时 (默认 10s)
    A-->>DB: Stop (NO_TOOL_CALL / USER_CANCELED / ERROR)
    DB->>C: 强制落盘 T_agent_end
    DB->>DB: 计算 agent_diff = diff(T0, T_agent_end)

    Note over U,C: 阶段 T_human_final: 监听用户后续 commit (.git/logs/HEAD) 或 30m 静默窗口
    U->>U: 手工修改若干行代码并执行 git commit
    C-->>DB: 检测到 .git/logs/HEAD 变更 -> 抓取 T_human_final
    DB->>DB: 计算 human_post_edit_diff = diff(T_agent_end, T_human_final)
    DB->>DB: 判定 acceptance_status + 自动生成 DPO 偏好对
```

**采纳状态（`acceptance_status`）判定规则**：
- `COMMITTED_AS_IS`：`diff(T_agent_end, T_human_final)` 为空，且 `agent_diff` 包含在最新 commit 中。
- `COMMITTED_WITH_EDITS`：最终 commit 保留了 `agent_diff` 的主体（文件/行重叠率 ≥ 20%），但存在人工补充修改 → **触发生成 `HUMAN_POST_EDIT` DPO 样本对**。
- `REVERTED`：目标文件被 `git checkout` / `restore` 或回退到 `T0` 树哈希 → **负向样本信号**。
- `ABANDONED`：超过 TTL（默认 24h）未提交且内容被后续无关会话大幅覆盖。
- `UNCOMMITTED`：尚未发生 commit（暂挂待观察）。

#### 2.3.3 环境与工作区上下文探针（Environment Probe）

在 `T0` 时采集一次，并在锁文件哈希变更时记录 delta：
- 系统信息：`os`、`os_version`、`arch`、默认 `shell`（如 `powershell-5.1`、`pwsh`、`bash`、`zsh`）。
- 工具链版本：`git`、`node`、`pnpm`/`npm`、`python`/`uv`、`rustc`/`cargo`、`go`（按仓库特征探测，超时 2s）。
- 仓库状态：`branch`、`head_sha`、`is_dirty`、锁文件指纹（`package-lock.json`、`pnpm-lock.yaml`、`Cargo.lock`、`uv.lock` 等 SHA-256）。
- 工作区规则快照：按存在性读取 `AGENTS.md`、`GEMINI.md`、`CLAUDE.md`、`.cursorrules`、`.agents/rules/*.md` 与活跃技能名称列表。

#### 2.3.4 客观成败验收信号提取器（Outcome / Verifier Signal）

扫描工具输出（`run_command` / `bash`）并结合命令签名表识别测试/类型检查/构建/Lint 动作：
- 常见命令签名：`pytest`、`vitest`、`jest`、`mocha`、`cargo test`、`go test`、`tsc`、`eslint`、`ruff`、`mypy`、`npm run build`、`pnpm test`。
- 提取字段：`command_category`（`test` | `lint` | `typecheck` | `build`）、`exit_code`、`passed_count` / `failed_count`（正则提取）、`error_fingerprint`（规范化报错堆栈首行 + 文件路径哈希）。
- 产出 **`verification_timeline`**：例如 `[fail(E1) -> edit -> fail(E1) -> edit -> pass]`，用于证明真实有效的错误修复闭环。

---

## 3. 统一数据模型：ATIF v2.0 + Harvester 扩展 Schema

### 3.1 双模持久化存储布局

```text
~/.local/share/dsh-harvester/          # Windows: %LOCALAPPDATA%\dsh-harvester\
├── harvester.db                       # SQLite 元数据与全文索引
├── blobs/sha256/<ab>/<hash>           # 内容寻址大对象存储（超过 16 KiB 的工具输出/Diff）
├── shadows/<ws_hash>.git/             # 各工作区隔离的 Shadow Git 裸仓库
├── trajectories/<yyyy-mm>/<tid>/
│   ├── stream.atif-e.jsonl            # 实时流式事件日志（防崩溃丢失）
│   └── trajectory.atif.jsonl          # 归整后的 ATIF v2.0 轨迹（含内联 16 KiB 预览 + Blob 引用）
├── spool/                             # Hook 快速写入队列（消费后删除）
└── exports/<batch_id>/
    ├── sft.jsonl
    ├── dpo.jsonl
    └── skills/<slug>/SKILL.md
```

### 3.2 核心 TypeScript / JSON Schema 定义

```typescript
export interface HarvesterTrajectory {
  schema_version: 'atif-v2.0+harvester-1.0';
  trajectory_id: string;
  session_id: string;
  lineage: {
    parent_trajectory_id?: string;
    parent_step_index?: number;
    relation: 'root' | 'subagent' | 'retry' | 'fork';
  };
  provenance: {
    source_harness: 'antigravity' | 'codex' | 'opencode' | 'other';
    source_harness_version?: string;
    source_model?: string;
    capture_paths: Array<'A' | 'B' | 'C'>;
    path_b_mode: 'http_proxy' | 'otel' | 'registry_enrichment' | 'none';
    strip_cot: true; // 入库强制剥离思维链
  };
  environment: {
    workspace_id: string;
    workspace_root_virtual: string; // 如 /workspace/repo
    os: string;
    arch: string;
    shell: string;
    git_branch?: string;
    git_head_sha?: string;
    git_dirty_at_start: boolean;
    runtime_versions: Record<string, string>;
    lockfile_hashes: Record<string, string>;
  };
  workspace_rules: Array<{ path: string; sha256: string; content_preview: string; blob_ref?: string }>;
  candidate_tools: Array<{
    name: string;
    description: string;
    parameters_schema: Record<string, unknown>;
    origin: 'proxy_exact' | 'registry_static' | 'mcp_config';
  }>;
  git_snapshots: {
    t0_tree?: string;
    t_agent_end_tree?: string;
    t_human_final_tree?: string;
    agent_diff_blob?: string;
    human_post_edit_diff_blob?: string;
    acceptance_status: 'COMMITTED_AS_IS' | 'COMMITTED_WITH_EDITS' | 'REVERTED' | 'ABANDONED' | 'UNCOMMITTED';
  };
  outcome: {
    final_status: 'VERIFIED_PASS' | 'VERIFIED_FAIL' | 'UNVERIFIED' | 'USER_CANCELED';
    verification_events: Array<{
      step_index: number;
      category: 'test' | 'lint' | 'typecheck' | 'build';
      command: string;
      exit_code: number;
      error_fingerprint?: string;
    }>;
  };
  steps: HarvesterStep[];
}

export interface HarvesterStep {
  step_index: number;
  timestamp: string;
  role: 'system' | 'user' | 'assistant';
  content: string; // 已脱敏、无 CoT
  actions?: Array<{
    action_id: string;
    tool_name: string;
    normalized_op?: 'read_file' | 'write_file' | 'edit_file' | 'search_text' | 'glob_files' | 'shell_command' | 'web_search' | 'subagent' | 'mcp_call';
    arguments: Record<string, unknown>;
    duration_ms?: number;
    observation_preview: string; // <= 16 KiB（符合 ATIF v2.0）
    observation_blob_ref?: string; // sha256:...（超出 16 KiB 时）
    exit_code?: number;
    is_error: boolean;
    error_fingerprint?: string;
    shadow_tree_after?: string;
  }>;
  compaction?: {
    is_boundary: boolean;
    dropped_step_range?: [number, number];
    summary_sha256?: string;
  };
  control_event?: {
    kind: 'PERMISSION_DENIED' | 'USER_CANCELED' | 'MAX_INVOCATIONS' | 'HOOK_TERMINATE';
    reason?: string;
  };
  recovery_tag: 'NORMAL' | 'FAILURE_DIAGNOSIS' | 'RECOVERY_FIX' | 'DEAD_LOOP_NOISE';
  loss_mask_eligible: boolean; // 仅 assistant 回合且非噪声步骤为 true
}

export interface DpoPreferencePair {
  pair_id: string;
  trajectory_id: string;
  pair_source: 'HUMAN_POST_EDIT' | 'USER_REJECTED_ACTION' | 'USER_INTERRUPTED_RETRY' | 'LOOP_VS_CLEAN';
  prompt_prefix_messages: Array<Record<string, unknown>>;
  chosen: Array<Record<string, unknown>>;
  rejected: Array<Record<string, unknown>>;
  confidence: number; // 0.0 ~ 1.0
  evidence_diff_blob?: string;
}
```

### 3.3 SQLite 索引核心表（`harvester.db`）

| 表名 | 关键索引列 | 用途 |
| :--- | :--- | :--- |
| `sessions` | `trajectory_id (PK)`, `workspace_id`, `source_harness`, `started_at`, `acceptance_status`, `final_status` | 快速按工作区、时间窗、来源和验收状态检索 |
| `steps` | `(trajectory_id, step_index) (PK)`, `role`, `recovery_tag`, `has_error` | 断点续读去重、诊断/修复片段检索 |
| `snapshots` | `id (PK)`, `workspace_id`, `trajectory_id`, `phase`, `tree_sha`, `created_at` | 将工具步骤与 Shadow Git 树哈希对齐 |
| `dpo_pairs` | `pair_id (PK)`, `trajectory_id`, `pair_source`, `confidence`, `reviewed` | 管理偏好对审核与导出 |
| `outcomes` | `id (PK)`, `trajectory_id`, `step_index`, `category`, `exit_code`, `error_fingerprint` | 统计修复成功率和构建回归测试集 |

---

## 4. 核心难点模块设计

### 4.1 失败-诊断-修复切分与死循环清洗引擎

对单条轨迹执行确定性滑动窗口状态机分类：

1. **模式 A — 有效自修复（`FAILURE_DIAGNOSIS` → `RECOVERY_FIX`，高权重保留）**
   - 触发模式：`[edit/cmd] → [ERROR 或 test_fail(E1)] → [1~N 步 read/search/inspect 定位] → [修正 edit] → [cmd 退出码 0 且 E1 消失]`。
   - 处理：完整保留错误读入、假设定位与修正调用，标注 `loss_mask_eligible = true`，并在 SFT 导出时赋予更高采样权重（默认 `1.5x`）。
2. **模式 B — 无效死循环噪音（`DEAD_LOOP_NOISE`，剔除或转负样本）**
   - 触发模式：连续 `>= 3` 次相同/高度相似工具调用（参数相似度 `>= 0.9`）且 `error_fingerprint` 不变；或出现 `A -> B -> A -> B` 文件内容震荡（两个不同 `shadow_tree_after` 哈希来回重复）。
   - 处理：从 SFT 样本中裁剪；若最终仍通过了任务，可自动截取“死循环片段”为 `rejected`、“精简修复片段”为 `chosen`，生成 `LOOP_VS_CLEAN` DPO 偏好对。
3. **模式 C — 拒绝与打断（转 DPO 边界样本）**
   - 触发模式：Hook 报告 `USER_CANCELED`、`PERMISSION_DENIED`，或用户紧接发送纠偏消息（例如打断后要求换方案）。
   - 处理：抽取被拒/被打断之前的工具调用作为 `rejected`，用户引导后的最终成功动作作为 `chosen`，生成 `USER_REJECTED_ACTION` / `USER_INTERRUPTED_RETRY`。

### 4.2 跨 Harness Retargeting 编译器（Antigravity / Codex → DSH）

**为什么必须做 Retargeting？**  
小模型（7B–32B）在某一套 Harness 轨迹上微调后，会强烈过拟合该 Harness 的系统提示词、工具命名和编辑协议（Scaffold Mismatch），直接换到 DSH 上运行会导致工具名幻觉或参数错位。编译器先将原始步骤抽象为中立语义动作（IR），再确定性翻译为 **DSH 原生工具协议**：

| 语义动作 IR | Antigravity 原生工具 | Codex CLI 常见动作 | DSH 目标工具 (`@deepseek-ai/dsh-tool-*`) | 重映射关键逻辑 |
| :--- | :--- | :--- | :--- | :--- |
| `read_file` | `read_file` | shell `cat`/`sed`/`nl` | `read` (`tool-fs`) | 映射路径与起止行号范围 |
| `write_file` | `write_file` | shell heredoc / patch add | `write` (`tool-fs`) | 直接透传目标路径与内容（处理虚拟路径映射） |
| `edit_file` | `edit_file` (`Target`/`Replacement`/`Edits`) | `apply_patch` (unified diff) | `edit` (`tool-str-replace-editor`) | **关键校验**：必须基于 Shadow Git 的 `T_step_{k-1}` 文件快照验证/重合成唯一匹配的 `old_str` 与 `new_str`；若拆分多处修改（`Edits`），展开为连续合法的 `edit` 调用 |
| `shell_command` | `run_command` | `shell` / `exec` | `bash` (`tool-bash`) | **平台差异标注**：若源端为 Windows PowerShell 而 DSH 目标为 POSIX bash，按规则表转换常见命令或标记 `platform_shell_mismatch` 仅用于同类环境训练 |
| `search_text` / `glob_files` | `run_command` 中的 `rg`/`Select-String` 或搜索工具 | shell `rg`/`find` | `grep` / `glob` (`tool-fs-search`) | 仅在正则与参数完全可确定解析时提升为原生 `grep`/`glob`，否则保留 `bash` |
| `web_search` | `search_web` | 内置 web search | `web_search` (`tool-web`) | 映射 `query` 与可选 domain 过滤 |
| `subagent` | `invoke_subagent` | sub-task 调用 | `subagent` (`tool-subagent`) | 仅映射任务 brief 与结果返回，裁剪私有内部系统提示 |
| `mcp_call` | `call_mcp_tool` | MCP 工具调用 | `mcp__<server>__<tool>` (`@deepseek-ai/dsh-mcp-client`) | 严格遵循 DSH 的 MCP 命名空间规则 |

**两项关键增强**：
1. **工具目录与干扰项注入（RetDist）**：直接从目标 DSH 环境导出的真实 `tool-catalog`（DSH 支持通过 `pnpm run verify-tool-catalog` 生成真实工具 JSON Schema）作为样本的 `tools[]` 字段，并保留未调用的原生工具作为干扰项，强迫小模型在完整工具面板中做准确选择。
2. **System Prompt 归一化**：剥离 Antigravity/Codex 专有提示词外壳，统一替换为目标 DSH 的精简 System Prompt 模板 + 当次工作区的 `AGENTS.md` / 项目规则内容。
3. **补丁可应用性 Roundtrip 门禁**：Retargeting 编译器会在内存/临时目录内，将重映射后的 DSH `edit` / `write` 序列依次重放到 `T0` 文件树上；**若最终产物与 `T_agent_end` 不一致，该条样本自动打标 `RETARGET_PATCH_MISMATCH` 并拒绝进入 `sft.jsonl`**。

### 4.3 脱敏与隐私门禁（Secret Scrubber & Path Generalizer）

- **敏感凭证清洗**：入库前执行正则 + 香农熵双重扫描（API Key、Bearer Token、`sk-...`、`ghp_...`、AWS/GCP 凭证、私钥块、`.env` 键值对），替换为会话内一致的确定性占位符（如 `<REDACTED_TOKEN_1>`），保持多步上下文引用一致性。
- **路径虚拟化**：支持将本地工作区根路径（如 `C:\Users\alice\projects\demo`）与用户主目录统一替换为 `/workspace/repo` 与 `/home/user`（可选开关，默认导出时开启，原始索引保留本地映射以便 Shadow Git 回放）。

---

## 5. DSH 插件端实现规范（Harness A: `@local/dsh-plugin-harvester`）

### 5.1 Cordis 插件代码骨架

遵循 DeepSeek Harness 的 Cordis 插件规范（导出 `name`、`inject`、`apply(ctx)`，通过 `defineTool` 向 `ctx.tools` 注册模型可见工具）：

```typescript
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { HarvesterClient } from './ipc-client'

export const name = 'dsh-plugin-harvester'
export const inject = ['tools']

export interface Config {
  daemonSocket?: string
  defaultExportDir?: string
}

export function apply(ctx: Context, config: Config = {}) {
  const client = new HarvesterClient(config.daemonSocket)

  ctx.tools.register(
    defineTool({
      name: 'harvester_sync_workspace',
      description: '从本机 Antigravity / Codex 日志与 Shadow Git 增量同步当前工作区近期轨迹。',
      parameters: {
        workspacePath: { type: 'string', required: true, description: '工作区绝对路径' },
        since: { type: 'string', description: '回溯时间窗口，如 2h、1d，默认 24h' },
        sources: { type: 'array', description: '限定来源，如 ["antigravity", "codex"]' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const res = await client.syncWorkspace({
          workspacePath: args.workspacePath,
          since: args.since ?? '24h',
          sources: args.sources as string[] | undefined,
          signal: exec.signal,
        })
        return JSON.stringify(res, null, 2)
      },
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'harvester_list_sessions',
      description: '列出已采集的跨 Harness 轨迹及其验收状态、自修复标记与 DPO 偏好对数量。',
      parameters: {
        workspacePath: { type: 'string', description: '可选，按工作区过滤' },
        onlyVerified: { type: 'boolean', description: '仅显示已验证通过或已提交的会话' },
        limit: { type: 'number', description: '返回条数上限，默认 20' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const list = await client.listSessions({ ...args, signal: exec.signal })
        return JSON.stringify(list, null, 2)
      },
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'harvester_inspect_trajectory',
      description: '查看指定轨迹的脱敏摘要、工具链、诊断修复片段及人工后改 Diff 统计。',
      parameters: {
        trajectoryId: { type: 'string', required: true, description: '轨迹 ID' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const detail = await client.inspectTrajectory(args.trajectoryId, exec.signal)
        return JSON.stringify(detail, null, 2)
      },
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'harvester_export_dataset',
      description: '确定性编译并导出重映射至 DSH 工具协议的 sft.jsonl、dpo.jsonl 或 SKILL.md 草稿。',
      parameters: {
        trajectoryIds: { type: 'array', description: '指定导出的轨迹 ID；为空则按筛选条件导出' },
        formats: { type: 'array', required: true, description: '["sft", "dpo", "skill"]' },
        outputDir: { type: 'string', description: '导出目录' },
        onlyVerified: { type: 'boolean', description: '是否强制只导出验收通过的数据，默认 true' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const report = await client.exportDataset({
          trajectoryIds: args.trajectoryIds as string[] | undefined,
          formats: args.formats as Array<'sft' | 'dpo' | 'skill'>,
          outputDir: args.outputDir ?? config.defaultExportDir,
          onlyVerified: args.onlyVerified ?? true,
          signal: exec.signal,
        })
        return JSON.stringify(report, null, 2)
      },
    })
  )

  // 可选：显式置顶录制（除常驻 watcher 外的手动控制入口）
  ctx.tools.register(
    defineTool({
      name: 'harvester_watch_control',
      description: '启动或停止对指定工作区的即时 Shadow Git 监听与代理状态检查。',
      parameters: {
        action: { type: 'string', required: true, description: 'start | stop | status' },
        workspacePath: { type: 'string', description: '目标工作区绝对路径' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args, exec) {
        const res = await client.controlWatch(args.action, args.workspacePath, exec.signal)
        return JSON.stringify(res, null, 2)
      },
    })
  )
}
```

### 5.2 安装与两种接入方式

- **方式一（原生 Cordis 插件）**：
  ```bash
  dsh plugin --profile web add ./packages/dsh-plugin
  ```
- **方式二（通过 `@deepseek-ai/dsh-mcp-client` 零侵入挂载）**：  
  在 `cordis.yml` 中配置 Stdio MCP Server（适合快速验证或与其它 Harness 共享）：
  ```yaml
  plugins:
    mcp-harvester:
      use: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: harvester
        transport: stdio
        command: node
        args: ['./packages/core/dist/mcp-server.js']
  ```
  挂载后工具会自动注册为 `mcp__harvester__sync_workspace` 等命名空间。

---

## 6. 三轨导出与微调 / 评测闭环规范

### 6.1 Track 1：`sft.jsonl`（监督微调 + Assistant-Only Loss Mask）

兼容 LLaMA-Factory、Axolotl 与 Hugging Face TRL `SFTTrainer` 的多轮 Function Calling 格式。**训练硬约束**：仅对 `assistant` 角色文本与 `tool_calls` 计算 Loss，`system`、`user`、`tool` 返回的数千行代码/终端日志一律 `mask = 0`。

单条重映射后的 Antigravity → DSH 错误修复样本示例：

```json
{
  "id": "tr_ag_20261225_001",
  "meta": {
    "source_harness": "antigravity",
    "target_harness": "dsh",
    "tags": ["EFFECTIVE_RECOVERY", "COMMITTED_AS_IS"],
    "weight": 1.5,
    "loss_mask_roles": ["assistant"]
  },
  "tools": [
    { "type": "function", "function": { "name": "read", "parameters": {} } },
    { "type": "function", "function": { "name": "edit", "parameters": {} } },
    { "type": "function", "function": { "name": "bash", "parameters": {} } },
    { "type": "function", "function": { "name": "grep", "parameters": {} } },
    { "type": "function", "function": { "name": "glob", "parameters": {} } }
  ],
  "messages": [
    { "role": "system", "content": "You are DSH coding agent. OS=windows, shell=powershell. Project rules: ..." },
    { "role": "user", "content": "修复 auth.ts 中 token 提前过期的 bug，并确保测试通过。" },
    {
      "role": "assistant",
      "content": "我先读取 auth.ts 查看过期时间设置。",
      "tool_calls": [
        { "id": "tc_1", "type": "function", "function": { "name": "read", "arguments": "{\"path\":\"/workspace/repo/src/auth.ts\",\"start_line\":1,\"end_line\":80}" } }
      ]
    },
    { "role": "tool", "tool_call_id": "tc_1", "content": "export const TOKEN_EXPIRY_SEC = 60;\n..." },
    {
      "role": "assistant",
      "content": "过期时间被硬编码为 60 秒，先改为 3600 秒并跑单测验证。",
      "tool_calls": [
        { "id": "tc_2", "type": "function", "function": { "name": "edit", "arguments": "{\"path\":\"/workspace/repo/src/auth.ts\",\"old_str\":\"TOKEN_EXPIRY_SEC = 60\",\"new_str\":\"TOKEN_EXPIRY_SEC = 3600\"}" } }
      ]
    },
    { "role": "tool", "tool_call_id": "tc_2", "content": "Edited successfully." },
    {
      "role": "assistant",
      "content": "",
      "tool_calls": [
        { "id": "tc_3", "type": "function", "function": { "name": "bash", "arguments": "{\"command\":\"npm test -- auth\"}" } }
      ]
    },
    { "role": "tool", "tool_call_id": "tc_3", "content": "FAIL auth.test.ts: expected 3600s to respect env OVERRIDE_EXPIRY" },
    {
      "role": "assistant",
      "content": "测试提示还需要读取环境变量 OVERRIDE_EXPIRY，我补全该回退逻辑。",
      "tool_calls": [
        { "id": "tc_4", "type": "function", "function": { "name": "edit", "arguments": "{\"path\":\"/workspace/repo/src/auth.ts\",\"old_str\":\"export const TOKEN_EXPIRY_SEC = 3600;\",\"new_str\":\"export const TOKEN_EXPIRY_SEC = Number(process.env.OVERRIDE_EXPIRY ?? 3600);\"}" } }
      ]
    },
    { "role": "tool", "tool_call_id": "tc_4", "content": "Edited successfully." },
    {
      "role": "assistant",
      "content": "",
      "tool_calls": [
        { "id": "tc_5", "type": "function", "function": { "name": "bash", "arguments": "{\"command\":\"npm test -- auth\"}" } }
      ]
    },
    { "role": "tool", "tool_call_id": "tc_5", "content": "PASS auth.test.ts (3 passed)" },
    { "role": "assistant", "content": "已修复默认过期时间并兼容 OVERRIDE_EXPIRY 环境变量，auth 测试全部通过。" }
  ]
}
```

### 6.2 Track 2：`dpo.jsonl`（偏好优化）

```json
{
  "id": "dpo_20261225_001",
  "pair_source": "HUMAN_POST_EDIT",
  "confidence": 0.92,
  "prompt": [
    { "role": "system", "content": "..." },
    { "role": "user", "content": "给登录接口加上错误日志。" }
  ],
  "rejected": [
    { "role": "assistant", "content": "已添加 console.log(password, err)..." }
  ],
  "chosen": [
    { "role": "assistant", "content": "已使用结构化 logger.error({ reqId, code: err.code }) 记录错误，避免打印敏感字段。" }
  ]
}
```

### 6.3 Track 3：`skills/<slug>/SKILL.md`（即时增益）

从同一工作区的高价值 `EFFECTIVE_RECOVERY` 轨迹中自动抽取仓库特有构建命令、环境坑位与目录规范，生成可直接挂载到 DSH / Antigravity 的 `SKILL.md` 草稿，无需等待 GPU 微调即可让本地小模型立即提效。

### 6.4 回归评测闭环（Local Eval Replay）

导出时自动按时间分层切分出 **15% 保留集**（`eval_holdout.jsonl`），每条保留样本携带 `T0` Shadow Git tree SHA 与真实失败测试命令：
- 每次对本地小模型完成 LoRA 更新后，在临时 Git worktree 中检出 `T0`，挂载 DSH（切换至新 LoRA 权重）重放用户初始 prompt，最后运行原验证命令，对比 **微调前/后的 Pass@1、平均工具步数、死循环率与非法参数率**。

---

## 7. 工程目录结构、分阶段里程碑与测试验收标准

### 7.1 推荐 Monorepo 目录结构

```text
dsh-trajectory-harvester/
├── packages/
│   ├── core/                    # 守护进程、事件关联器、脱敏器、SQLite、ATIF v2.0 存储、MCP Server
│   ├── adapter-antigravity/     # Path A transcript_full.jsonl 增量/重写解析器 + Subagent 拓扑 + 静态 Schema 注册表
│   ├── adapter-codex/           # Path A rollout-*.jsonl 解析器 + notify 接收 + OTel 映射
│   ├── proxy-otel/              # Path B 127.0.0.1 HTTP 反向代理 & OTLP/HTTP Collector
│   ├── shadow-git/              # Path C 非侵入 Shadow Git、FS Watcher、环境/验收探针、后改 Diff
│   ├── retarget-dsh/            # IR 编译器、DSH 工具 Schema 注入、补丁 Roundtrip 校验、SFT/DPO/Skill 导出器
│   ├── dsh-plugin/              # Harness A: @local/dsh-plugin-harvester (Cordis 插件壳)
│   └── antigravity-sidecar/     # 可选：Antigravity 辅助插件包 (hooks.json / plugin.json / skill)
└── tests/
    ├── fixtures/                # 脱敏的 Antigravity/Codex 真实样例日志（含截断、压缩缩容、Subagent）
    └── e2e/                     # 端到端回放与 Roundtrip 验收测试
```

### 7.2 分阶段实施里程碑

| 阶段 | 核心交付 | 完成标志 |
| :--- | :--- | :--- |
| **M1（采集底座）** | `core` + `shadow-git` + `adapter-antigravity`（Path A）+ ATIF v2.0 落盘与脱敏 | 能无感抓取 Antigravity 真实会话并产出合法 `.atif.jsonl`，且目标仓库 `.git/` 零变更 |
| **M2（全量信号与 Codex）** | `adapter-codex` + `proxy-otel`（Path B）+ `antigravity-sidecar` 可选 Hook + 恢复/死循环/人工后改分析 | Codex 代理与 OTel 全链路打通；能自动产出 `HUMAN_POST_EDIT` DPO 候选对 |
| **M3（DSH 对接与编译）** | `retarget-dsh` + `dsh-plugin` + 三轨导出器（SFT / DPO / Skill） | 在 DSH 中调用 `harvester_sync_workspace` 与 `harvester_export_dataset` 一键产出可直接喂给 LLaMA-Factory/TRL 的数据集 |
| **M4（评测闭环）** | 15% 保留集重放评测脚本 + 质量看板 | 完成至少 1 次本地小模型 LoRA 微调前后的 Pass@1 与步数效率对比报告 |

### 7.3 自动化验收测试清单

1. **Antigravity 日志缩容/重写韧性测试**：模拟 `transcript.jsonl` 在第 20 步后体积变小且包含 `truncated_fields`，验证解析器自动切换 `transcript_full.jsonl` 并无重复/无丢失重建轨迹。
2. **Subagent 拓扑完整性测试**：构造含 `invoke_subagent` 的父子会话 fixture，验证 ATIF 中正确建立 `parent_trajectory_id` 与 `parent_step_index`。
3. **Shadow Git 零污染测试**：在临时仓库跑完完整 `T0 -> T_step_k -> T_agent_end -> T_human_final` 流程，断言原仓库 `.git/HEAD`、`.git/index`、`git status` 与无 Shadow Git 时完全一致。
4. **Retargeting 补丁 Roundtrip 校验**：随机抽取 20 条真实 `edit_file` / `apply_patch` 轨迹，在临时目录从 `T0` 重放编译后的 DSH `edit` / `write` 序列，验证最终工作树哈希与 `T_agent_end` **100% 字节一致**。
5. **脱敏门禁测试**：向 fixture 注入模拟 API Key、Bearer Token 与 Windows 绝对路径，断言导出的 `sft.jsonl` / `dpo.jsonl` 中零明文泄露。
6. **Loss Mask 断言测试**：验证 `sft.jsonl` 经目标 tokenizer 渲染后，`system`、`user`、`tool` token 的 label 全为 `-100`，仅 `assistant` 文本与工具调用 JSON 参与梯度计算。

---

## 8. 附录：Antigravity 侧可选辅助插件打包规范

若选择同时安装可选的 Antigravity 侧官方 Hook Sidecar，请严格按以下目录打包至 `~/.gemini/config/plugins/trajectory-harvester-sidecar/`：

```text
~/.gemini/config/plugins/trajectory-harvester-sidecar/
├── plugin.json
├── hooks.json
├── mcp_config.json
├── hooks/
│   └── enqueue.mjs              # 仅写 $PLUGIN_DATA/spool/*.json，耗时 < 50ms
└── skills/
    └── harvest-review/
        └── SKILL.md
```

**`plugin.json` 示例（仅允许规范内的顶层字段）**：

```json
{
  "name": "trajectory-harvester-sidecar",
  "displayName": "Trajectory Harvester Sidecar",
  "version": "0.1.0",
  "description": "Zero-latency official lifecycle hook sidecar forwarding Antigravity session metadata to the local harvester-core daemon.",
  "suggestedPrompts": [
    "Check whether the local harvester-core daemon is receiving this workspace",
    "Show the captured ATIF summary for the current conversation",
    "Export a Skill draft from the verified error-recovery steps in this session"
  ]
}
```

**`mcp_config.json` 示例（MCP 服务名必须带插件前缀防全局冲突）**：

```json
{
  "mcpServers": {
    "harvester-sidecar-mcp": {
      "command": "node",
      "args": ["../../path/to/packages/core/dist/mcp-server.js"],
      "env": {
        "HARVESTER_READONLY": "true"
      }
    }
  }
}
```

> **开发注意**：
> - `hooks.json` 中命令的工作目录是插件根目录，引用自带脚本请使用相对路径（如 `./hooks/enqueue.mjs`），持久化队列目录请读取环境变量 `PLUGIN_DATA`。
> - 切勿在 `plugin.json` 添加规范外顶层字段（加载器会静默丢弃），且不要在未验证默认行为前用 `PreToolUse` 返回 `"decision": "allow"`，以免覆盖用户正常的命令审批弹窗。
