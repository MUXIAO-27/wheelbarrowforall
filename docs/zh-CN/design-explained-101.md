[English](../en/design-explained-101.md) | **简体中文** | [Français](../fr/design-explained-101.md) | [Русский](../ru/design-explained-101.md) | [日本語](../ja/design-explained-101.md) | [한국어](../ko/design-explained-101.md)

# 小推车 Wheelbarrow 设计讲解（v1.0.0 · 大一新生版）

> **这份文档怎么读？**  
> 如果你刚上大一，会写基础代码、知道“文件”“命令行”“Git 存档”是什么概念，但没听过 MCP、OTLP、ATIF、Shadow Snapshot、TargetProfile、Roundtrip、SFT、DPO、Loss Mask、Brotli 这些词——**这篇就是专门为你写的**。  
> 本文严格对应当前 **`v1.0.0`（`wheelbarrowforall`）真实代码**，用生活比喻讲透每一个模块“是什么、为什么这么设计、怎么工作”。如果想直接复制提示词免命令行使用，请看根目录 [README.zh-CN.md](../../README.zh-CN.md)；如果想看命令行上手指南，请看 [user-guide-101.md](./user-guide-101.md)。

---

## 1. 全局比喻：我们到底造了一台什么“机器”？

想象你请了一位**三星大厨（强模型，Harness B：Antigravity / Codex CLI / Claude Code）**做菜，身边跟着一位**学徒（本地小模型，Harness A：DSH / OpenCode 等）**。

`wheelbarrow`（小推车，`wheelbarrowforall`）不是“录一段视频丢给学徒看”，而是一台**纯本地的“通用教材加工机”**：
1. 用 **4 层洋葱结构**把大厨干活的过程、环境、报错和你的最终修改记录下来；
2. 尽力打码密钥与个人隐私（PII + 自定义敏感词表）、识别仓库开源协议、擦掉你的电脑真实路径、丢掉不透明的草稿纸思维链；
3. **不乱塞主观先验**（不强行加 `1.5x` 权重、不把“你点取消”算成 AI 犯错），只客观记录事实；
4. 把大厨的菜谱**准确翻译**成任意学徒听得懂的格式，并在内存里**0 次调用大模型试炒一遍**；
5. 最后导出 **4 份现成文件**：万能底片、练习题库、错题对比本、墙上便签；并且支持 **一步 `setup`**（轻量后台监听 + 每晚 22:00 确定性盘点日报）。

```mermaid
flowchart LR
    B["大厨 (Harness B: Antigravity / Codex / Claude Code)"] --> CAP["三路采集 (A 日志 / B 协议 / C 快照)"]
    CAP --> CORE["稳固内核 (脱敏 / ATIF v2.0 / Brotli q6 / SQLite WAL)"]
    CORE --> COMP["翻译器 (TargetProfile + 0-LLM Roundtrip)"]
    COMP --> OUT["4 轨教材 (ATIF / SFT / DPO / SKILL.md)"]
    OUT --> A["任意学徒 (Harness A: MCP 13 工具 / CLI)"]
```

---

## 2. 为什么做成“洋葱分层”和“独立工具”，不直接塞进某个宿主里？

- **比喻**：监控摄像头和整理台应该放在**公共走廊**里，而不是塞进某个学徒睡觉的小隔间；而且**越往里越结实（十年不用改），越往外越轻薄（坏了就换小转接头）**。
- **如果不这么设计会怎样？**
  1. **宿主沙盒限制**：学徒常被限制在当前项目目录，无权读取 `~/.gemini/antigravity/`、`~/.codex/` 或 `~/.claude/`。
  2. **绑死一家很快报废**：预览阶段的原生插件 API 隔几个月就改，而用 **MCP（13 个标准工具）+ `SKILL.md` + CLI** 对接任意 Harness A，换宿主不用重写核心。
  3. **单家日志改版不至于全盘崩溃**：每家私有日志解析器（Adapter）都被关在洋葱最外层并做了故障隔离——就算某家明天改了日志格式，只影响那一家，其余来源和 Path C 桌面快照照常工作。

---

## 3. 采集层 A / B / C：三路互补怎么配合？

### 3.1 路径 A：翻看大厨的“工作流水账”（本地日志 Adapter）
- **是什么**：直接读取 Antigravity 的 `transcript_full.jsonl`、Codex CLI 的 `rollout-*.jsonl`、Claude Code 的 `projects/*.jsonl`。
- **关键避坑设计（都是踩过真实坑才加的！）**：
  - **为什么优先读 `transcript_full.jsonl`？** 因为压缩摘要版 `transcript.jsonl` 写满会变小。
  - **什么是“回退消解”（`resolveTranscriptRewinds`）？** Antigravity 在重试或回退时，会在日志末尾**重写一段相同 `step_index` 的新分支**（比如从第 36 步退回第 21 步重新写）。如果不消解，直接插数据库会撞主键报错！小推车会自动丢掉被覆盖的旧分支，再重新编成连续唯一的 `0, 1, 2...`。
  - **子帮厨账本拼接**：把 `invoke_subagent` / `subagents/` 的子会话挂回主会话下面，不然桌上的菜像凭空冒出来的。
  - **延迟提交游标 + 坏库自动自愈**：读完文件后，**只有全部记录都成功写进 SQLite，才保存“读到哪了”的游标**。万一旧版本曾留下“记录说有 118 步、明细表里只有 8 行”的残缺数据，下次普通 `sync` 会自动发现并绕过游标重修好它。
  - **Codex / Claude Code 细节**：Codex 严格拆开连续多轮工具调用、保持工具返回后总结文本的顺序；Claude Code 合并同一 `message.id` 的流式碎片、兼容 `MultiEdit` 小写 `edits`，并在日志接近 30 天自动清理前发出提醒。

### 3.2 路径 B：开放协议“录音总机”（回环代理 + OTLP）
- **是什么**：针对 Codex CLI、Aider、Claude Code（API 模式）等允许自定义接口地址的工具，在自己电脑的 `127.0.0.1` 上开一个透明中转站和 OTLP 遥测接收器。
- **为什么需要它？** 磁盘日志有时不会记录“当时桌上一共摆了哪 15 把工具”。把没选中的工具说明书（Distractor Schemas）也一起抓下来，小模型才能练出“挑对工具”的能力。
- **安全细节**：只监听本机回环地址，防止 SSRF 乱转发，保留中转网关的 `/openai/v1` 等路径前缀，内存用定长环形缓冲防止泄漏，遇到截断的压缩包直接跳过解压不存乱码。对于走专有通道的 Antigravity，**绝不破解偷听**，只做静态工具清单 + MCP 配置补全。

### 3.3 路径 C：口袋里的第二本“桌面拍照本”（双后端 Shadow Snapshot）
- **是什么**：给你开工前（`T0`）、每次保存（`T_step`）、AI 交卷（`T_agent_end`）、你最终 `git commit`（`T_human_final`）各拍一张代码快照，全部隔离存放在 `<dataDir>/shadows/` 里，**绝不碰你原项目的 `.git/`**。
- **没有装 `git` 也能用**：本机有 `git` 时走隔离 Git 索引（安全支持中文/空格文件名和 `.gitignore` `**` 规则）；没装 `git` 时自动切换成纯 Node 的 `native-cas` 文件内容指纹快照。
- **一步启动与双层定时机制（MCP 内置 + 可选系统任务）**：只要运行 `wheelbarrow-mcp`，进程**默认内置**每 5 分钟本地补采、启动自动无损压缩旧数据（Brotli q6）和每晚 22:00 自动日报（含磁盘占用，不碰系统计划任务，绝不上传）；如果希望彻底关掉 DSH/编辑器后依然后台运行，小推车提供 `wheelbarrow setup`（以及对话里的 `wheelbarrow_daemon` 和 `wheelbarrow_schedule`），第 3 步一定明确给出 `daemon stop`、`daemon uninstall`、`schedule off`、`pause --for 2h` 四条关闭命令。Windows 系统任务使用无黑框 `.vbs` 启动器且保留自定义数据目录。
- **防误判**：纯问答、一个字没改的会话不会再被误标成 `COMMITTED_AS_IS`；连续做多个任务时，第 2 个任务会接住第 1 个任务结束时的快照，不会串台。

---

## 4. 核心仓库：ATIF v2.0 + Brotli q6 无损压缩 + SQLite WAL + 去重 Blob Store

- **ATIF v2.0**：统一“国际货币”。不管来自哪家工具，入库先换成同一种格式，后面的清洗、翻译、导出就只需要认识它。
- **为什么默认用 Brotli q6 无损压缩，而不是粗暴删内容？**
  - 实测 266 条真实会话里，**81% 的输出体积都是 `read_file` 读出来的源代码**。如果粗暴截断中间只留头尾，小模型“没见过代码却被迫背答案”，反而会被教出幻觉！
  - 而 **Brotli q6** 拥有几 MB 级的记忆窗口和内置词典，**零信息损失**就能把 24.5 MB 的文本压小 3.5~5 倍，解压只要 0.06 秒！
- **收拢碎文件 + 工具去重 + 自动清理临时日志**：
  - 同步事件改写进 SQLite `sync_events` 表，不再产生几百个 `stream.atif-e.jsonl` 碎文件；
  - 每条会话重复的工具说明书统一存进 `tool_catalogs` 表去重引用；
  - 每次同步结束和退出时自动执行 `PRAGMA wal_checkpoint(TRUNCATE)`，防止 SQLite WAL 临时文件无限膨胀。
- **SQLite WAL（先事务提交，后原子写 `.jsonl.br`）**：先用事务把数据库写稳，确认 `COMMIT` 成功后再原子写入 `trajectory.atif.jsonl.br`，彻底杜绝“半条记录 + 脏文件”。
- **UTF-8 安全的 Blob Store（透明 Brotli 压缩）**：超过 **16 KiB** 的超大返回按**原文** SHA-256 指纹压缩存入 `blobs/sha256/<ab>/<hash>.br`；预览切分遇汉字边界会自动回退，不产生乱码。
- **导出侧可选 `--gzip` 与 `--trim-shell-logs`**：训练框架（HuggingFace / LLaMA-Factory）可以直接读 `.jsonl.gz`，所以导出侧用 `gzip`；`--trim-shell-logs` **只**修剪超长命令行刷屏输出，绝不动源代码。

---

## 5. 最小先验清洗器：为什么“不加主观权重”反而更好？

早期 v1 稿子曾设想给“报错后修好”硬编码 **`1.5x` 权重**，并把“用户点取消”当作反面教材——但仔细想想，这些都是**拍脑袋的主观先验**：
- 你中途点取消，可能只是突然想到更好的需求、或者赶时间关机，并不是 AI 做错了；
- 你在下游训练时想不想给某些样本加权，应该由你自己决定，而不是让采集工具偷偷写死。

所以 **`v1.0.0` 彻底改成了“最小先验”**：
- 如实记录 `had_tool_error`、`error_resolved_later`、`final_verifier_status`、`user_interrupted`、`acceptance_status`；
- 只提供**可开关的确定性死循环清洗**（比如连续 ≥ 3 次几乎相同的调用且报错指纹一模一样，或文件在 A/B 之间反复横跳），而且 Track 0 依然保留审计信息。

---

## 6. `TargetProfile` 翻译器与 0-LLM Roundtrip 校验

### 为什么必须翻译？
不同工具的“手脚名字”不一样：Antigravity 叫 `edit_file`（参数 `Target` / `Replacement`），DSH 叫 `edit`（参数 `old_str` / `new_str`）。小模型脑容量有限，直接喂别家的记录会学错工具名。

我们的解法是：**先归到 8 个通用语义动作**（`fs.read`、`fs.write`、`fs.edit`、`fs.search_text`、`fs.glob`、`shell.exec`、`web.search`、`agent.delegate`，外加 `mcp.call` 透传），**再按声明式 `TargetProfile` YAML/JSON 表格翻译成任意目标工具的语法**。换新工具只需填一份新表格（存在可写的 `<dataDir>/profiles/` 里），不用改源码。

### 0-LLM Roundtrip 校验到底干了什么？
它**完全不调用大模型，也不要求任务有唯一答案**。它只做一件事：
> 拿出开工前的代码（`T0`），把翻译后的 `write`/`edit` 指令**用纯代码在内存里硬执行一遍**，看看最终文件是不是跟当年 AI 交卷时（`T_agent_end`）一模一样。

- **为什么必须跳过原本就失败的操作（`is_error: true`）？**  
  模型真实干活时经常第一次 `edit` 找错行报错，看了报错第二次才改对。如果重放器把第一次注定失败的操作也硬跑一遍，就会把最珍贵的“纠错样本”误杀！小推车只重放成功的编辑，完美保留“失败→诊断→修复”过程。
- **失败了怎么办？** 只丢掉这条轨迹的 Track 1（SFT 练习题），不连坐丢掉 Track 2（DPO 对比本）。

---

## 7. 脱敏、三层黑名单隐私与配置安全

- **写大文件前先打码**：密钥（API Key、JWT、私钥、带密码 URL 等）和真实本机路径（连 JSON 里双反斜杠 `\\` 也认得出，且不会误伤同名前缀兄弟目录 `repo-other`）在写入 Blob **之前**就完成替换。脱敏是 best-effort（尽力拦截），导出前建议配合 `--review` 复核。
- **安检门 ②（代码开源协议识别）与安检门 ④（隐私脱敏 + 红灯拦截）**：
  - 每次同步都会自动识别每个项目的代码协议（支持 `package.json` 包括 `SEE LICENSE IN`、`Cargo.toml`、`pyproject.toml`、`LICENSE`/`COPYING` 以及双协议 `MIT OR Apache-2.0`），导出时加 `--license-policy permissive-only` 就只放行宽松开源项目。
  - 导出落盘前会在 `JSON.stringify` **之前**对内容字段做结构化复洗（绝不弄坏 JSON 结构，也不会误伤 Git Commit 哈希），检查密钥、真实日历日期校验的中国身份证、非全零 Luhn 银行卡、手机号、邮箱、内网 IP 与自定义敏感词（`wheelbarrow redact add/remove/list`）；一旦仍有高危项未处理就亮红灯拦截（`COMPLIANCE_BLOCKED`）。
- **三层黑名单（默认全采，想保密随时挡）**：
  1. 项目级：`ignore . --marker` 或在任意**父目录**放 `.wheelbarrow-private`（兼容旧版 `.harvester-private`），其下子目录自动全部排除；
  2. 时间级：`pause --for 2h`，到点自动恢复；
  3. 单条级：`mark <id> --private`（重同步也不会被冲掉），导出 DPO 时使用**白名单合并**，保证被排除或私密的历史记录绝不漏出。
- **不写坏宿主配置文件**：`connect` 和 `proxy enable` 都会先生成 `.bak` 备份；Codex TOML 逐行替换节头保证幂等；遇带注释的 JSONC 文件直接报错拒绝覆盖。

---

## 8. 4 轨输出：各有什么用？

1. **`cleaned.atif.jsonl`（万能底片）**：干净、无思维链、去掉了真实本机路径、零先验权重，永久存档备用。
2. **`sft.jsonl`（练习题库）**：默认 OpenAI `messages` + `tools`（可选 ShareGPT）。微调时记住 **Assistant-Only Loss Masking**——就像批改开卷考试，只给学生自己写的回答和动作（`assistant`）打分，**不要让模型死背题目（`user`）和大段工具返回日志（`tool`）**。
3. **`dpo.jsonl`（错题对比本）**：默认只用客观确定性最高的“人工顺手后改”（`rejected` = AI 全量改动 Diff，`chosen` = 你修改提交后的完整终态 Diff），不把用户取消等模糊事件塞进负样本。
4. **`skills/<项目名>/SKILL.md`（墙上便签）**：按项目分开汇总已验证通过的测试/构建/检查命令，不用显卡、挂上去立刻生效。

> **关于“期末模拟考”（Local Eval Replay）**：用留出的任务集让微调后的小模型重做并跑测试对比涨分，属于计划中的下一阶段（**M4 Roadmap**），当前 `v1.0.0` 尚未内置自动评测器。
