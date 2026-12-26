[English](../en/design-v2-universal.md) | **简体中文** | [Français](../fr/design-v2-universal.md) | [Русский](../ru/design-v2-universal.md) | [日本語](../ja/design-v2-universal.md) | [한국어](../ko/design-v2-universal.md)

# 小推车 Wheelbarrow v2 架构与开发文档（通用抗更新版 · v1.0.0）

> **项目名**：**小推车 / Wheelbarrow**（npm：**`wheelbarrowforall`**，GitHub：`MUXIAO-27/wheelbarrowforall`，当前正式发布版本：**`v1.0.0`**）  
> **版本演进**：本文在 [design-v1-dsh-antigravity.md](../archive/design-v1-dsh-antigravity.md)（历史归档）的基础上重构，核心目标为：**双端零假设（任意 Harness A ↔ 任意 Harness B）、洋葱分层抗更新、最小先验高保真、默认 Brotli q6 无损压缩存储、三层黑名单隐私 + 合规安检门 ②/④、一步 `setup` + 22:00 确定性日报（含磁盘占用）、四轨导出**。  
> **实现状态说明**：M1–M3 全部核心能力以及 v0.4.0–v1.0.0 全部特性——默认 Brotli q6 无损压缩（`trajectory.atif.jsonl.br`、`blobs/*.br`）、`sync_events` 收拢 `stream.atif-e.jsonl`、`tool_catalogs` 工具清单去重、SQLite WAL 自动 checkpoint、MCP 启动自动无损压缩与 `wheelbarrow compact` / `wheelbarrow_compact`、导出 `--gzip` 与安全 `--trim-shell-logs`、**13 个 `wheelbarrow_*` MCP 工具**（Stdio + Streamable HTTP，内置零侵入 5 分钟同步与 22:00 自动日报）、合规安检门 ②④、6 语全量文档——均已在 **`v1.0.0`** 实现；社区解析器自动子进程调用与 M4 Local Eval Replay 仍属 Roadmap。  
> **说明**：仓库内许可证检查仅针对**本项目依赖与引入的开源组件**（避免非 OSI/Rider 传染）；关于作者个人立场与项目命名故事请分别参阅 [MANIFESTO.md](./MANIFESTO.md) 与 [NAMESTORY.md](./NAMESTORY.md)。

---

## 1. 核心演进与四大设计原则

相比 v1（绑定 DSH Cordis 原生插件 + 内置 `1.5x` 权重先验），当前 `v1.0.0` 架构严格落地四条硬原则：

1. **双端零假设（Harness-Agnostic A & B）**
   - **Harness A（消费端）**：不绑定单一宿主的预览期插件 API，统一以 **`MCP Server (Stdio / Streamable HTTP) + 标准 SKILL.md + CLI`** 三位一体接入任意宿主（DSH、Antigravity、Claude Code、Codex CLI、OpenCode、Cursor 等）。
   - **目标协议映射**：采用声明式 **`TargetProfile`**（YAML/JSON 配置 + 8 个通用语义原语 + `mcp.call` 透传），通过 `wheelbarrow profile init` 可在可写的 `<dataDir>/profiles/` 目录生成草稿（带路径穿越白名单校验）。
2. **洋葱分层抗更新架构**
   - **越往内越稳固**：ATIF v2.0 + SQLite WAL + SHA-256 Blob Store + 脱敏 + Shadow Snapshot（`git` / `native-cas`）+ 开放协议（OpenAI/Anthropic HTTP 代理、OTLP、MCP）。
   - **越往外越轻薄（故障隔离）**：各家私有磁盘日志解析器、社区解析器桥接层。任何单个外层 Adapter 抛错只记录告警并标记该适配器 `status: 'error'`，绝不拖垮其余来源和内核。
3. **最小先验原则（Minimal-Prior Fidelity）**
   - **无任何写死的采样权重**（移除了 v1 的 `1.5x` `RECOVERY_FIX` 先验），也不将 `USER_CANCELED` 强制判定为负面样本。
   - Wheelbarrow 只做：**客观事实提取 + 尽力脱敏 + 可选的确定性死循环清洗 + 客观状态标注**（`had_tool_error`、`error_resolved_later`、`user_interrupted`、`final_verifier_status`、`acceptance_status`）。
4. **四轨导出（4-Track Export）**
   - 除 `sft.jsonl`、`dpo.jsonl`、`skills/<slug>/SKILL.md` 外，**始终可导出 Track 0：`cleaned.atif.jsonl`**（脱敏、剥离 CoT、去除本机真实路径 `workspace_root_real`、零先验权重），随时可按新 `TargetProfile` 重新编译。

### 1.1 四层洋葱架构图

```mermaid
flowchart TD
    subgraph L3["Layer 3: 可热插拔 Harness B 专项优化外环 (易变层)"]
        A1["Tier 1 专项: Antigravity / Codex CLI / Claude Code"]
        A2["Tier 2 扩展规划: OpenCode / Cline / Gemini CLI / Aider / Windsurf"]
        A3["社区桥接: Direct ATIF Import + MIT 解析器探测 (实验性)"]
    end

    subgraph L1["Layer 1: 通用低维护采集层 (开放标准 + 零假设)"]
        PC["Path C: 双后端 Shadow Snapshot (git / native-cas) + FS Watcher + 环境探针"]
        PB["Path B: 127.0.0.1 HTTP 反向代理 + OTLP/HTTP Collector"]
        DI["Direct Ingest: wheelbarrow ingest --atif"]
    end

    subgraph L0["Layer 0: 稳固内核 wheelbarrowforall core (零运行时依赖)"]
        CORR["快照关联 & 步骤归一化 (normalizeStepIndices)"]
        SCRUB["SecretScrubber / PathVirtualizer / 合规安检门 ②④"]
        STORE["ATIF v2.0 + Brotli q6 + SQLite WAL + 去重 Blobs"]
        CLN["最小先验清洗器 (客观打标 + 可选死循环裁剪)"]
    end

    subgraph L2["Layer 2: 任意 Harness A 接入与编译层"]
        RET["声明式 TargetProfile 编译器 (8 原语 + mcp.call)"]
        RT["0-LLM Roundtrip 校验器 (重放翻译后且未报错的编辑)"]
        IFACE["MCP Server (13 工具, Stdio / HTTP) + SKILL.md + CLI"]
        EXP["四轨导出: cleaned.atif / sft / dpo / skills"]
    end

    A1 --> CORR
    A2 --> CORR
    A3 --> CORR
    PC --> CORR
    PB --> CORR
    DI --> CORR

    CORR --> SCRUB
    SCRUB --> STORE
    STORE --> CLN
    CLN --> RET
    RET --> RT
    RT --> EXP
    CLN --> EXP
    EXP --> IFACE
```

---

## 2. 洋葱外层：Adapter 实现与许可证门禁

### 2.1 当前已实现的 Tier 1 Adapter 与规划清单

| 分级 | Harness B | 当前状态 | 核心实现策略与避坑机制（v1.0.0） |
| :---: | :--- | :---: | :--- |
| **Tier 1** | **Antigravity** | ✅ 已实现 | 优先读取 `transcript_full.jsonl`（为空时回退 `transcript.jsonl`）；按文件头指纹与大小检测缩容/重写；**`resolveTranscriptRewinds()` 自动消解回退/重试造成的重复 `step_index` 分支**，统一输出连续 `0..N-1` 索引并同步 `childRefs.parentStepIndex`；跳过穿插的 `SYSTEM_MESSAGE` 配对工具结果；Path B 降级为静态 Schema 目录 + MCP 配置扫描（`registry_enrichment`，严禁 TLS MITM）；**仅删除本次实际产出轨迹对应的 `spool/` 文件** |
| **Tier 1** | **Codex CLI** | ✅ 已实现 | 解析 `~/.codex/sessions` 与 `archived_sessions` 下的 `rollout-*.jsonl`；严格拆分连续多轮工具调用（防止坍缩成单个 assistant step）；工具返回后的 `assistant` 总结文本另起新 step 保持时序；支持子目录工作区匹配；Path B 可通过 `proxy enable codex` 注入 `[otel]` 配置（带 `.bak` 备份） |
| **Tier 1** | **Claude Code** | ✅ 已实现 | 解析 `~/.claude/projects/` 下 JSONL；合并共享同一 `message.id` 的流式行；兼容 `MultiEdit` 小写 `edits` 数组（`old_string`/`new_string`）；支持子目录工作区匹配；自动拼接 `subagents/`；文件超过 25 天时发出接近 **30 天自动清理** 告警 |
| **Bridge** | **Direct ATIF / 社区解析器** | ✅ 导入已实现 / 子进程实验性 | 支持 `wheelbarrow ingest --atif <file>`（强制 `strip_cot: true` 并归一化 `step_index`）；探测 `PATH` 上的 MIT 解析器并给出导出导入提示；自动子进程桥接属 Roadmap |
| **Tier 2** | **Cursor / OpenCode / Cline / Gemini CLI / Aider / Windsurf** | 📋 规划中（可先走 Path B/C） | 凡支持 `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` 的工具均可直接经由 Path B 代理 + Path C 快照无损采集 |

> **统一契约**：所有 Adapter 实现 `SourceAdapter`（`name`、`tier`、`detect()`、`sync()`），支持 `isWorkspaceExcluded` 检查（跳过黑名单或非目标 `--workspace` 时绝不推进游标，防止跨工作区吞游标）。

### 2.2 社区解析器白名单与零依赖许可证门禁

| 仓库 / 规范 | 许可证 | 策略 | 说明 |
| :--- | :--- | :---: | :--- |
| **`harbor-framework` / ATIF v2.0** | Apache-2.0 | ✅ 核心标准采纳 | `.atif.jsonl`、`stream.atif-e.jsonl` 与 16 KiB 内联预览 + SHA-256 Blob 外置规范 |
| **`majiayu000/agent-sessions`** | MIT | ✅ 白名单允许桥接 | 可选外部解析器；截断 JSONL 尾部容错理念 |
| **`x0c/seshkit`** | MIT | ✅ 白名单允许桥接 | 可选外部解析器 |
| **`grapeot/ai_session_export`** | MIT | ✅ 白名单允许桥接 | 可选外部解析器 |
| **`sybil-solutions/skill-distill`** | MIT | ✅ 概念借鉴 | `SKILL.md` 提取思路 |
| **`Dicklesworthstone/coding_agent_session_search` (CASS)** | MIT + 非 OSI Rider | ❌ **代码级硬阻断** | 在 `community-bridge` 与 `scripts/check-licenses.ts` 中显式拉黑 |

**CI 许可证门禁**：不引入第三方 `license-checker` 或 `cargo-deny`，而是由仓库自带的零依赖脚本 [scripts/check-licenses.ts](../../scripts/check-licenses.ts)（运行命令：`npm run license-check`，即 `node dist/scripts/check-licenses.js`）扫描 `package.json`、`node_modules/` 与源码目录，白名单仅放行 `MIT`、`Apache-2.0`、`BSD-2-Clause`、`BSD-3-Clause`、`ISC`。

---

## 3. 核心数据模型、存储可靠性与自愈机制

### 3.1 真实 `v1.0.0` 数据 Schema（对齐 `packages/core/src/types.ts`）

```typescript
export interface HarvesterTrajectoryV2 {
  schema_version: 'atif-v2.0+harvester-2.1';
  trajectory_id: string;
  session_id: string;
  started_at: string;
  updated_at: string;
  privacy: 'exportable' | 'private';
  lineage: {
    parent_trajectory_id?: string;
    parent_step_index?: number;
    relation: 'root' | 'subagent' | 'retry' | 'fork';
  };
  provenance: {
    source_harness: string;
    source_harness_version?: string;
    source_model?: string;
    adapter_used: string;
    capture_paths: Array<'A' | 'B' | 'C' | 'DIRECT'>;
    path_b_mode: 'http_proxy' | 'otel' | 'registry_enrichment' | 'none';
    strip_cot: true;
  };
  environment: {
    workspace_id: string;
    workspace_root_virtual: string;      // 如 /workspace/repo
    workspace_root_real?: string;        // 仅本地使用；Track 0 导出前强制剔除
    os: string;
    arch: string;
    shell: string;
    git_branch?: string;
    git_head_sha?: string;
    git_dirty_at_start: boolean;
    runtime_versions: Record<string, string>;
    lockfile_hashes: Record<string, string>;
    repo_license?: string;
    repo_license_category?: 'permissive' | 'weak-copyleft' | 'copyleft' | 'proprietary_or_unknown';
  };
  workspace_rules: Array<{ path: string; sha256: string; content_preview: string; blob_ref?: string }>;
  candidate_tools: CandidateToolSchema[];
  candidate_tools_ref?: string;          // 落盘去重引用（指向 SQLite tool_catalogs）
  git_snapshots: {
    t0_tree?: string;
    t_agent_end_tree?: string;
    t_human_final_tree?: string;
    agent_diff_blob?: string;
    human_post_edit_diff_blob?: string;
    final_diff_blob?: string;            // diff(T0, T_human_final)，作为 DPO chosen
    overlap_ratio?: number;
    acceptance_status: 'COMMITTED_AS_IS' | 'COMMITTED_WITH_EDITS' | 'REVERTED' | 'ABANDONED' | 'UNCOMMITTED';
  };
  observed_signals: {
    final_verifier_status: 'VERIFIED_PASS' | 'VERIFIED_FAIL' | 'UNVERIFIED';
    had_tool_error: boolean;
    error_resolved_later: boolean;
    user_interrupted: boolean;
    dead_loop_spans: Array<{ start_step: number; end_step: number; reason: string; pruned: boolean }>;
    verification_events: Array<{
      step_index: number;
      category: 'test' | 'lint' | 'typecheck' | 'build';
      command: string;
      exit_code: number;
      error_fingerprint?: string;
    }>;
  };
  steps: HarvesterStepV2[];
  artifacts?: Array<{ path: string; sha256: string; preview: string }>;
  warnings?: string[];
}
```

### 3.2 最小先验清洗规则

| 现象 | v1.0.0 处理方式 |
| :--- | :--- |
| 报错后修复并验证通过 | 仅客观标记 `had_tool_error: true`、`error_resolved_later: true`、`final_verifier_status: 'VERIFIED_PASS'`，**无默认权重** |
| `USER_CANCELED` 等控制事件 | 仅记录 `control_event: { kind, raw_reason }` 与 `user_interrupted: true`，**默认不进入 DPO 负样本** |
| 机械死循环 | `detectDeadLoops()` 检测：① 连续 ≥ 3 次相同工具、参数 token 相似度 ≥ 0.95 且错误指纹一致的失败调用；② `shadow_tree_after` 出现 A→B→A→B 振荡。导出时由 `pruneDeadLoops`（默认 `true`）控制是否在 SFT 中裁剪 |
| 人类提交前顺手修改 | 计算 `agentDiff`、`humanPostEditDiff`、`finalDiff` 与 `overlap_ratio`；零改动会话（`agentDiff.changedFiles.length === 0`）直接保持 `UNCOMMITTED`，不会误标 `COMMITTED_AS_IS` |

### 3.3 存储可靠性、Brotli q6 无损压缩、事务顺序与自动自愈

- **默认 Brotli q6 无损压缩（零 CLI）**：轨迹默认原子写入 `trajectory.atif.jsonl.br`，大文件块默认写入 `blobs/sha256/<ab>/<hash>.br`（SHA-256 仍基于原文计算以保持引用不变）。`readTextAuto()` 无缝读取 `.br` / `.gz` / 旧版 `.jsonl`；`BlobStore.get()` / `has()` 同时兼容 `.br` 与旧版未压缩文件。
- **碎文件收拢与去重**：同步事件写入 SQLite `sync_events` 表（不再生成海量 `stream.atif-e.jsonl`）；重复的 `candidate_tools` 压缩去重存入 SQLite `tool_catalogs` 表并在 `getTrajectory()` 时无感回填。
- **SQLite WAL + 事务先行**：`HarvesterStore` 启用 `journal_mode = WAL` 与 `busy_timeout = 5000`，每次同步后与 `close()` 时自动执行 `PRAGMA wal_checkpoint(TRUNCATE)`。`saveTrajectory()` 先调用 `normalizeStepIndices()`，接着在 `BEGIN ... COMMIT` 事务内写入 `sessions` / `steps` / `outcomes` / `tool_catalogs`，**仅在 `COMMIT` 成功后**才原子写入 `.jsonl.br` 并清理旧版 `.jsonl` / `stream.atif-e.jsonl`。
- **延迟游标提交 & 残缺旧库自愈**：`syncWorkspace()` 将 `setCursor()` 暂存入 `pendingCursors`，全部成功落库后才提交；`hasInconsistentSessions()` 发现旧库不一致时自动绕过游标自愈重同步。
- **自动压缩与 GC 回收**：MCP 启动时检测到未压缩旧轨迹/blobs/stream 文件或 WAL > 2 MiB 会自动串行执行 `compactStorage()`（也可手动运行 `wheelbarrow compact` / `wheelbarrow_compact`）。`garbageCollectBlobs()` 与 `garbageCollectShadowCas()` 均通过 `readTextAuto()` 扫描 `.br` 轨迹，且 `garbageCollectBlobs()` 剥离 `.br` 后缀匹配引用哈希，并配套 `garbageCollectToolCatalogs()`。
- **UTF-8 安全 Blob 截断**：`BlobStore.inlineOrBlob()` 超过 16 KiB 时回退到合法 UTF-8 字符边界切分预览，防止中文多字节截断乱码。

---

## 4. 采集层关键工程细节

### 4.1 Path C：双后端非侵入 Shadow Snapshot（`packages/shadow-git`）
- **双后端自动切换**：本机存在 `git` 时使用隔离的 `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE`（每次抓拍前重置索引防幻影文件，写入使用 `git add -f --pathspec-from-file=- --pathspec-file-nul` 防 Windows 32KB 限制，读取使用 `git ls-tree -r -z --name-only` + 分块 `git cat-file --batch` 安全处理中文/空格路径）；本机无 `git` 时无缝回退纯 Node `native-cas`。**永远不修改原仓库 `.git/`**。
- **`.gitignore` 与强制忽略**：支持 `**` globstar（占位符保护替换），强制排除 `.env`、`.env.*`、`*.pem`、`*.key`、`*.p12`、`*.pfx`、`*.jks`、`id_rsa*`、`id_ed25519*`、`.npmrc`、`.pypirc`、`.netrc`、`credentials.json`、`*secret*.json`、`.wheelbarrow-private` / `.harvester-private` 与二进制文件（>5 MiB 也跳过）。
- **多会话快照关联**：`correlateSnapshotsAndEvaluate()` 优先选择开工时刻前最新的 `T0` / `T_agent_end` / `T_human_final` 作为基线，且 `T_human_final` 仅绑定到下一次 `T_agent_end` 之前的首个提交快照，避免连续开发多个任务时串台。
- **安全退出**：`wheelbarrow watch` 串行化异步 `syncWorkspace` 队列并捕获异常，收到 `SIGINT` 时等待在途同步结束后再关闭数据库。`wheelbarrow daemon` 支持自动发现活跃工作区、`daemon.stop` 优雅退出标志、Windows 无黑框 `.vbs` 启动器（保留 `--data-dir` / `WHEELBARROW_DATA_DIR`）、macOS XML 转义与 Linux systemd 引号转义及单实例 PID 锁。

### 4.2 Path B：回环反向代理与 OTLP Collector（`packages/proxy-otel`）
- **严格回环 + SSRF 防护**：仅允许绑定 `127.0.0.1` / `localhost` / `::1`；拒绝 `//host` 或含 `://` 的请求路径，并强制校验目标 `origin === upstreamUrl.origin`。
- **Base Path 保留**：正确拼接 `--upstream` 的路径前缀（例如 `https://proxy.example.com/openai/v1` + `/chat/completions` → `/openai/v1/chat/completions`）。
- **协议与压缩处理**：覆盖 OpenAI Chat Completions、OpenAI `/v1/responses`、Anthropic Messages + SSE，支持 `gzip` / `deflate` / `br` 解压；当响应超限触发 `truncated_capture` 且带压缩编码时，放弃解压以避免将二进制片段存为 UTF-8 乱码。
- **资源上限**：请求体/捕获体字节上限，413 响应立即 `req.destroy()`；内置环形缓冲（代理默认保留 200 条、OTLP 默认保留 500 条），避免长驻内存泄漏。所有抓包数据脱敏后持久化至 SQLite。

---

## 5. 声明式 `TargetProfile` 与 0-LLM Roundtrip 校验

### 5.1 8 大语义原语 + `mcp.call`
`fs.read`、`fs.write`、`fs.edit`、`fs.search_text`、`fs.glob`、`shell.exec`、`web.search`、`agent.delegate`（另加 `mcp.call` 通过 `mcp_name_template` 透传，兼容 `{{server}}`/`{server}` 与 `{{tool}}`/`{tool}`）。

### 5.2 `TargetProfile` 加载与 YAML 子集解析
- 优先搜索顺序：`<dataDir>/profiles/` → 指定目录 → 内置 `profiles/`（`dsh.yaml`、`opencode.yaml`、`antigravity.yaml`）。
- 零依赖 `parseSimpleYaml()` 支持引号感知的 `#` 注释剥离与动态缩进层级；同时支持 `.json` 格式 Profile。
- `renderSystemPrompt()` 对 `{{os}}`、`{{shell}}`、`{{workspace_rules}}` 使用函数式 `.replace`，防止 `AGENTS.md` 中的 `$&`/`$$` 被正则替换误解析。

### 5.3 0-LLM 确定性 Roundtrip 校验
- 直接重放**翻译后的 `mappedArgs`**（确保能抓出配置错误的 `TargetProfile` 模板）。
- **跳过 `action.is_error === true` 的失败调用**：真实开发中的“第一次 `edit` 失败 → 看报错修正 → 第二次成功”黄金样本会正常通过校验，不会被误杀。
- 当 Roundtrip 校验返回 `FAILED` 时，**仅将该轨迹移出 Track 1（`sft.jsonl`）**，不阻断 Track 2（`dpo.jsonl`）。

---

## 6. 三层黑名单隐私与宿主配置安全

1. **工作区级黑名单**：`isWorkspaceExcluded()` 从当前目录一路向上遍历至文件系统根目录，任意祖先目录命中 `ignored_workspaces` 表或存在 `.wheelbarrow-private`（兼容旧版 `.harvester-private`）文件即排除采集（且不推进游标）。
2. **全局定时暂停**：`wheelbarrow pause --for 2h` 写入过期时间戳，到期后自动恢复采集。
3. **单条轨迹级隐私**：`wheelbarrow mark <id> --private` / `wheelbarrow_mark` 写入 SQLite 与磁盘 `.jsonl.br`；重同步时会保留既有 `private` 状态；`wheelbarrow export --review` 支持导出前逐条确认；Track 2 合并存量 `dpo_pairs` 采用**白名单制**（仅允许属于本次选中、非 `private` 且通过验证过滤的轨迹）。
4. **写入 Blob 前脱敏 + 导出前结构化复洗**：`SecretScrubber`（正则 + 熵值 + GB 11643-1999 真实日期校验身份证 + Luhn/IIN 校验银行卡 + 字母数字边界保护十六进制 Git SHA + 自定义敏感词表 `redact-words.txt`）与 `PathVirtualizer`（兼容 JSON 双反斜杠 `\\` 且校验路径结尾边界）在 `blobs.inlineOrBlob()` **之前**执行；导出前在 `JSON.stringify` **之前**仅对内容文本字段复洗，并执行 `scanComplianceFlags` 红灯拦截（`COMPLIANCE_BLOCKED`）。
5. **合规安检门 ②（License）**：`detectRepoLicense()` 支持 `package.json`（含 `SEE LICENSE IN <file>`）、`Cargo.toml`、`pyproject.toml`、`LICENSE`/`COPYING` 以及双许可证 SPDX 表达式（`OR`/`AND`/`WITH`）；无 `--workspace` 的全量同步也会逐条识别仓库协议。
6. **宿主配置安全写入**：所有 `connect` / `proxy enable` 目标写入前生成 `.bak` 备份；DSH YAML 路径转义单引号；Codex `config.toml` 采用逐行解析的 `upsertTomlSection()`；JSON 宿主遇含注释/尾逗号的 JSONC 文件直接报错中止，拒绝静默清空；传入 `--workspace` 时统一写入 `.agents/skills/wheelbarrow/SKILL.md`。

---

## 7. Harness A 挂载协议与四轨导出

### 7.1 13 个 `wheelbarrow_*` MCP 工具（Stdio + Streamable HTTP）
`wheelbarrow-mcp --http` 仅绑定回环地址，提供 `GET /healthz` 与 `POST /mcp`，校验 `Origin` 头（非回环返回 403）并设 5 MiB 请求体上限（超限设 `aborted` 标志返回 413，防 `ERR_HTTP_HEADERS_SENT`）。默认在进程内启动**每 5 分钟本地补采 + 每晚 22:00 自动日报检查器 + 启动自动无损压缩**（零系统侵入，可用 `WHEELBARROW_DISABLE_AUTO_SYNC=1` / `WHEELBARROW_DISABLE_AUTO_REPORT=1` / `WHEELBARROW_DISABLE_AUTO_COMPACT=1` 关闭）。

| 工具名 | 参数与用途 |
| :--- | :--- |
| `wheelbarrow_status` | 版本、数据目录、后端、磁盘占用 `storage`、暂停/监听/定时日报/`mcpRuntime` 状态、适配器健康度 |
| `wheelbarrow_sync` | `workspacePath?`, `since?`, `sources?`, `force?` — 增量同步/强制重扫与快照关联 |
| `wheelbarrow_list` | `workspacePath?`, `onlyVerified?`, `includePrivate?`, `limit?` — 查询会话与 `repo_license` |
| `wheelbarrow_inspect` | `trajectoryId`, `includeSteps?`, `stepStart?`, `stepLimit?` — 脱敏摘要与分页步骤 |
| `wheelbarrow_mark` | `trajectoryId`, `privacy` (`private` \| `exportable`) — 标记单条隐私 |
| `wheelbarrow_privacy` | `ignore` / `unignore` / `list_ignored` / `pause` / `resume` / `add_redact_word` / `remove_redact_word` / `list_redact_words` |
| `wheelbarrow_export` | 四轨导出（含 Gate ② `licensePolicy`、Gate ④ `allowFlagged`、`gzip`、`trimShellLogs`） |
| `wheelbarrow_report` | `date?`, `syncFirst?`, `workspacePath?` — 生成 `<dataDir>/reports/YYYY-MM-DD.md`（含磁盘占用） |
| `wheelbarrow_schedule` | `action` (`status` \| `on` \| `off`), `scope?` (`os` \| `in_process`), `time?`, `dryRun?` — 管理每晚 22:00 日报 |
| `wheelbarrow_daemon` | `action` (`status` \| `start` \| `stop` \| `install` \| `uninstall`), `dryRun?` — 管理本地后台监听守护进程 |
| `wheelbarrow_compact` | 无损压缩本地存储（Brotli q6、工具清单去重、清理碎文件与 WAL） |
| `wheelbarrow_purge` | `workspacePath?`, `olderThanDays?`, `confirm?` — 不传 `confirm: true` 仅返回预览 |
| `wheelbarrow_profile_init` | `profileId`, `targetShell?` — 在 `<dataDir>/profiles/` 生成配置草稿 |

**`wheelbarrow connect` 宿主目标路径**：
- `dsh`：自动检测 `~/.dsh/profiles/desktop/cordis.patch.yml` / `web/cordis.patch.yml`（可通过 `--dsh-profile` 显式指定）
- `opencode`：`~/.config/opencode/opencode.json`
- `codex`：`~/.codex/config.toml`
- `antigravity`：`~/.gemini/config/mcp_config.json`（同步安装全局 `SKILL.md`）
- `claude-code`：`~/.claude.json`
- `cursor`：`~/.cursor/mcp.json`

### 7.2 四轨导出规范

| 轨道 | 文件 | 内容与默认规则 |
| :---: | :--- | :--- |
| **Track 0** | `cleaned.atif.jsonl`（可选 `.gz`） | 脱敏、无 CoT、剔除 `workspace_root_real`、零先验权重 |
| **Track 1** | `sft.jsonl`（可选 `.gz`） | OpenAI `messages` + `tools`（或 `--sft-format sharegpt`），保留 RetDist 工具清单，规范化相邻同角色回合，标注 `loss_mask_roles: ["assistant"]` |
| **Track 2** | `dpo.jsonl`（可选 `.gz`） | 默认仅 `HUMAN_POST_EDIT`（`rejected = diff(T0, T_agent_end)`，`chosen = diff(T0, T_human_final)`），按 `pair_id` 去重并严格白名单过滤 |
| **Track 3** | `skills/<workspace-slug>/SKILL.md` | **按工作区分组生成**已验证的测试/Lint/类型检查/构建命令与环境约定 |

---

## 8. 仓库目录结构与里程碑状态

```text
wheelbarrowforall/
├── packages/
│   ├── core/                 # ATIF v2.0 存储、SQLite WAL、Brotli q6、事务/自愈、脱敏、合规门禁 ②④
│   ├── shadow-git/           # 双后端 Shadow Snapshot (git / native-cas)、diff、env-probe、FS Watcher
│   ├── proxy-otel/           # 127.0.0.1 HTTP 代理 (base path / SSE / 解压 / 环形缓冲) & OTLP Collector
│   ├── retarget/             # YAML/JSON Profile 加载、8 原语编译器、0-LLM Roundtrip、四轨导出
│   └── mcp-cli/              # HarvesterEngine、CLI、daemon、scheduler、reporter、Stdio/HTTP MCP (13 工具)
├── adapters/
│   ├── antigravity/          # transcript_full.jsonl + rewind 消解 + subagent + 静态 Schema 降级
│   ├── codex/                # rollout-*.jsonl + 多轮拆分 + 工具后文本排序
│   ├── claude-code/          # message.id 合并 + MultiEdit + subagents + 30 天告警
│   └── community-bridge/     # Direct ATIF 导入 + MIT 白名单检测 (阻断 CASS)
├── profiles/                 # dsh.yaml / opencode.yaml / antigravity.yaml + catalogs/*.json
├── scripts/                  # clean-dist.mjs / check-licenses.ts / smoke-dist.ts
├── tests/                    # 6 组单元/集成/回归测试（31 条用例）
├── docs/
│   ├── zh-CN/ en/ fr/ ru/ ja/ ko/  # 6 语对称文档（MANIFESTO / NAMESTORY / 101 / design-v2 / explained）
│   └── archive/              # 历史归档：design-v1-dsh-antigravity.md
├── LICENSE                   # 纯标准 MIT License（© 2026 MUXIAO）
├── MANIFESTO.md              # 作者立场宣言（非法律约束，不修改 MIT 授权）
├── NAMESTORY.md              # 项目命名故事（1948 淮海战役小推车）
├── README*.md                # 6 语根目录 README
├── wheelbarrow.cmd           # Windows PowerShell 快捷启动脚本
└── package.json              # wheelbarrowforall v1.0.0, 0 runtime deps, engines >= 22.5.0
```

| 里程碑 | 核心交付 | 状态 |
| :--- | :--- | :---: |
| **M1（稳固内核 + Path C）** | `core` + `shadow-git` + 隐私黑名单 + 合规安检门 ②④ + Brotli q6 无损存储 + 许可证门禁 | ✅ 已完成（v1.0.0） |
| **M2（Path B + Tier 1 Adapter）** | `proxy-otel` + Antigravity/Codex/Claude Code Adapter + rewind 消解 + 延迟游标与自愈 | ✅ 已完成（v1.0.0） |
| **M3（TargetProfile + 四轨导出 + MCP + 6 语文档）** | `retarget` + 0-LLM Roundtrip + `--gzip` / `--trim-shell-logs` + 13 工具 Stdio/HTTP MCP + `setup` / `daemon` / `schedule` / `report` / `compact` + 6 语文档 | ✅ 已完成（v1.0.0） |
| **M4（可选增强与评测）** | 社区解析器自动子进程调用、Tier 2 扩展 Adapter、保留集 Test-Based Local Eval Replay | 📋 Roadmap |
