[English](../en/user-guide-101.md) | **简体中文** | [Français](../fr/user-guide-101.md) | [Русский](../ru/user-guide-101.md) | [日本語](../ja/user-guide-101.md) | [한국어](../ko/user-guide-101.md)

# 小推车 Wheelbarrow 极简使用手册（v1.0.0 · 大一新生版）

> 想完全不敲命令行？直接看根目录 [README.zh-CN.md](../../README.zh-CN.md) 的**《零命令行：傻瓜式提示词速查卡》**。  
> 这份手册里的每一条命令都**严格对应当前 `v1.0.0`（`wheelbarrowforall`）真实代码**，命令名已统一为 `wheelbarrow`（快捷别名 `wb`）。  
> 提示：`v1.0.0` 默认启用 **Brotli q6 无损压缩存储**（轨迹 `.jsonl.br` + `blobs/*.br` + `tool_catalogs` 去重 + `sync_events` 收拢碎文件 + 自动清理 SQLite WAL），MCP 启动时自动无损压缩旧数据且每晚 22:00 日报内置**磁盘占用面板**；MCP 工具共 **13 个 `wheelbarrow_*` 工具**（含 `wheelbarrow_compact`）。

---

## 1. 30 秒搞懂它是干嘛的

你可以把它当成一个**纯本地的“自动学习助理”**（绝不自动往任何云端上传数据）：
- 你平时照常用 **Antigravity / Codex CLI / Claude Code** 写代码、修 bug、跑测试；
- 它可以按需帮你把本地会话捞出来（或开着 `watch` 实时拍桌面快照），自动给密钥打码、虚拟化本机路径、剥离思维链、消解回退重复步骤、删掉死循环噪音；
- 导出时一次性生成 **4 份现成文件**：万能底片、微调题库、错题对比本、工作区技能便签。

---

## 2. 三步上手（Node.js >= 22.5）

### 第 1 步：安装 / 构建并初始化

你可以直接从 GitHub 一键全局安装 **`wheelbarrowforall`**，也可以从源码构建（Windows PowerShell 可直接用 `.\wheelbarrow.cmd`，不受 `npm.ps1` 限制；如遇 `npm.ps1` 被拦截，可用 `& 'C:\Program Files\nodejs\npm.cmd'`）：

```powershell
# 方式 1：从 GitHub Release 预构建包一键全局安装（推荐，免 git、免编译）
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz
wheelbarrow init

# 方式 2：从源码仓库构建（零运行时依赖）
npm install
npm run build
.\wheelbarrow.cmd init
```

> **如实说明**：`wheelbarrow init` 只建目录不启后台进程。默认数据目录为 Windows：`%LOCALAPPDATA%\wheelbarrow`、macOS/Linux：`~/.local/share/wheelbarrow`（若存在旧版 `%LOCALAPPDATA%\trajectory-harvester` 也会在 `wheelbarrow status` 里给出提示，并自动兼容 `HARVESTER_DATA_DIR` 与现有 `harvester.db`）。想一步开启后台监听与每晚 22:00 日报，直接运行 `wheelbarrow setup --host dsh --workspace .`（关闭命令会在第 3 步明确打印：`wheelbarrow daemon stop` / `wheelbarrow daemon uninstall` / `wheelbarrow schedule off` / `wheelbarrow pause --for 2h`）。

### 第 2 步：接入你装本地小模型的工具（Harness A）

```powershell
# 交互式选择（在终端里会让你输入 1~6 选择工具）
wheelbarrow connect

# 或者直接指定（先加 --dry-run 预览，不改任何文件）
wheelbarrow connect --host dsh --dry-run
wheelbarrow connect --host antigravity
wheelbarrow connect --host opencode
wheelbarrow connect --host codex
```

不同工具会自动匹配各自的真实配置格式（**写入前会自动生成 `.bak` 备份**）：
- **DSH**：自动识别本机 `~/.dsh/profiles/desktop/cordis.patch.yml` 或 `web/cordis.patch.yml`（可用 `--dsh-profile` 指定），追加 `@deepseek-ai/dsh-mcp-client` stdio 配置，幂等不重复
- **OpenCode**：合并写入 `~/.config/opencode/opencode.json`（`mcp.*.type: "local"` 数组命令格式）
- **Codex CLI**：逐行解析并安全更新 `~/.codex/config.toml`（`[mcp_servers.wheelbarrow]` 与 `.env` 分段更新，连跑多次也不会写坏）
- **Antigravity / Claude Code / Cursor**：合并写入 `mcpServers` 并安装 `SKILL.md`（传入 `--workspace .` 时，DSH / OpenCode / Codex 也会同步在工作区写入 `.agents/skills/wheelbarrow/SKILL.md`）

> **安全保护**：如果原有的 JSON 配置文件里带有注释或尾逗号（JSONC），`connect` 会**主动报错拒绝覆盖**，避免误删你原有的其他 MCP 配置。遇到这种情况按 `--dry-run` 打印的内容手动粘进去即可。

### 第 3 步（可选）：开启路径 B 本地代理 / OTel 接收器

想抓到 **Codex CLI / Aider / Claude Code（API 模式）** 最完整的工具说明书与耗时指标：

```powershell
# 查看/写入配置（Codex 会先备份 .bak，再安全写入 [otel] 相关段）
wheelbarrow proxy enable codex --dry-run

# 启动本地回环代理 + OTLP 接收器（仅监听 127.0.0.1，抓到的数据脱敏后自动写入 SQLite）
wheelbarrow proxy start --upstream https://api.openai.com --port 18432 --otel-port 4318
```

- 如果你用的是带路径前缀的中转网关（例如 `https://proxy.example.com/openai/v1`），`v1.0.0` 会自动保留 `/openai/v1` 前缀，不会拼丢路径导致 404。
- 代理内置内存环形缓冲，长时间开着也不会无限涨内存；超过捕获上限的压缩响应不会写入二进制乱码；入库时也会加载自定义敏感词表 `redact-words.txt`。

---

## 3. 平时怎么用？

### 方式 A：边干活边自动拍快照（推荐，可自动生成 DPO 对比教材）

开一个终端在项目根目录跑：

```powershell
wheelbarrow watch --workspace .
```

它会安静记录：`T0`（开工）→ `T_step`（每次保存）→ `T_agent_end`（静默 10 秒后自动拍快照并串行同步验收）→ `T_human_final`（检测到你 `git commit` 后自动计算人工后改 Diff 并生成 DPO 偏好对）。
- 连续干多个任务时，第 2 个任务会自动锚定第 1 个任务结束时的快照，不会把上次改动算进来。
- 按 `Ctrl+C` 退出时，会等当前正在执行的同步安全落库后再关闭数据库。

### 方式 B：干完活事后一键捞回并导出

```powershell
# 1. 从本机各工具日志捞回过去 24 小时的工作记录
wheelbarrow sync --workspace . --since 24h

# 如果想忽略游标强制重新解析（升级后或怀疑漏采时使用）
wheelbarrow sync --workspace . --since 7d --force

# 2. 看看抓到了什么（加 --verified 只看已验收通过的，--include-private 包含私密记录）
wheelbarrow list --workspace .

# 3. 查看某条记录的脱敏详情
wheelbarrow inspect <trajectory_id> --json

# 4. 导出 4 份文件（不加 --out 时默认输出到 <dataDir>/exports/<时间戳>/；可加 --gzip 与 --trim-shell-logs）
wheelbarrow export --workspace . --profile dsh --out ./exports/latest --gzip
```

### 方式 C：直接在 Harness A 里通过 MCP 调用（共 13 个工具）

接好 MCP 后，你可以在 DSH / Antigravity / Codex / Claude Code 里直接让 AI 调用（**只要 MCP 在运行，默认内置每 5 分钟本地补采 + 每晚 22:00 自动出日报 + 启动自动无损压缩旧数据**，完全不碰系统计划任务；想关掉自动日报可传 `scope: "in_process"`）：

| 工具名 | 作用 |
| :--- | :--- |
| `wheelbarrow_status` | 查看版本、快照后端（`git` / `native-cas`）、磁盘占用、暂停/监听/定时日报/`mcpRuntime` 状态、适配器健康度 |
| `wheelbarrow_sync` | 增量同步日志并关联快照（支持 `force: true` 忽略游标重扫） |
| `wheelbarrow_list` | 列出已采集轨迹、状态标签与 `repo_license`（支持 `onlyVerified`、`includePrivate`） |
| `wheelbarrow_inspect` | 查看单条脱敏摘要（支持 `includeSteps: true` 分页读步骤） |
| `wheelbarrow_mark` | 把某条轨迹标为 `private` 或 `exportable` |
| `wheelbarrow_privacy` | 黑名单忽略/恢复/列表、定时暂停/恢复、添加/删除/查看自定义敏感词（`redact-words.txt`） |
| `wheelbarrow_export` | 按 `TargetProfile` 导出 4 轨文件（支持 `licensePolicy`、`allowFlagged`、`gzip`、`trimShellLogs`） |
| `wheelbarrow_report` | 生成今日或指定日期的本地日报 `<dataDir>/reports/YYYY-MM-DD.md`（含磁盘占用面板） |
| `wheelbarrow_schedule` | 开启/关闭/查看每晚 22:00 本地日报（支持 `scope: "in_process" \| "os"`，Windows 系统任务使用无黑框 `.vbs` 启动器） |
| `wheelbarrow_daemon` | 开启/停止/安装/卸载/查看本地后台监听守护进程（支持 `dryRun`） |
| `wheelbarrow_compact` | 一键无损压缩旧数据（Brotli q6、工具清单去重、清理碎文件与 SQLite WAL） |
| `wheelbarrow_purge` | 清理旧数据或指定工作区数据（不传 `confirm: true` 只做预览不真删） |
| `wheelbarrow_profile_init` | 在 `<dataDir>/profiles/` 生成自定义协议映射 YAML 草稿 |

如果需要以 HTTP 方式挂载 MCP，可运行（仅绑定本地回环地址，内置 `Origin` 校验和 5 MiB 请求体上限）：

```powershell
wheelbarrow-mcp --http --port 18433
```

---

## 4. 其他实用命令

```powershell
# 手动拍一张快照
wheelbarrow snapshot --workspace . --phase T0

# 直接导入标准 ATIF v2.0 JSONL 文件（免适配器）
wheelbarrow ingest --atif ./my-session.atif.jsonl --workspace .

# 查看 Codex / Claude Code / Aider 代理环境变量提示
wheelbarrow proxy env claude-code

# 生成自定义 TargetProfile 模板（写入可写的 <dataDir>/profiles/）
wheelbarrow profile init my-agent --shell bash

# 手动触发一次无损压缩与空间清理
wheelbarrow compact
```

---

## 5. 三层傻瓜式隐私防线（黑名单制：默认全采，想保密随时挡住）

| 你遇到的情况 | 敲这一句就行 |
| :--- | :--- |
| 某个项目（含它下面所有子目录）绝对保密 | `wheelbarrow ignore . --marker`（写入黑名单并生成 `.wheelbarrow-private` 空文件） |
| 以后不保密了，恢复采集 | `wheelbarrow unignore .` |
| 看看哪些项目被拉黑了 | `wheelbarrow ignored` |
| 临时要聊点私事，先闭眼 2 小时（到点自动恢复！） | `wheelbarrow pause --for 2h` |
| 提前恢复采集 | `wheelbarrow resume` |
| 某一条历史记录不想被导出（重同步也不会被覆盖！） | `wheelbarrow mark <轨迹ID> --private`（恢复用 `--exportable`） |
| 导出前想亲自逐条审核勾选 | `wheelbarrow export --workspace . --review` |
| 屏蔽/移除公司名或客户代号 | `wheelbarrow redact add "某公司代号"` / `remove "某公司代号"` / `list` |
| 彻底删除某个项目数据并清理无用缓存块 / 快照对象 | `wheelbarrow purge --workspace .` |
| 删除 30 天前的数据并自动回收无用缓存 | `wheelbarrow purge --older-than 30d` |

> **防漏保障**：即使你只导出部分记录（`--review` 或取消勾选），同工作区里被排除或标为 `private` 的历史 DPO 对比对也**绝不会**混进导出的 `dpo.jsonl`。

---

## 6. 导出的 4 份文件怎么用？

| 文件 | 通俗是什么 | 怎么用 |
| :--- | :--- | :--- |
| **`cleaned.atif.jsonl`** | 干净、脱敏、去掉了真实本机路径和思维链的**万能底片** | 长期存档。以后换新工具随时从它重新编译，不用重采 |
| **`sft.jsonl`** | 翻译到目标工具协议的**练习题库**（默认 OpenAI 格式，可选 `--sft-format sharegpt`） | 喂给 LLaMA-Factory / Unsloth / Axolotl 微调，记得只对 `assistant` 回合算 loss |
| **`dpo.jsonl`** | **错题对比本**（`rejected` = AI 全量改动 Diff，`chosen` = 你顺手修改提交后的完整终态 Diff） | 默认仅基于客观人工后改生成；`USER_CANCELED` 等事件默认绝不当错题 |
| **`skills/<项目名>/SKILL.md`** | **按项目分开生成**的技能便签 | 不用显卡，直接放进你的 AI 工具 `skills/` 目录立刻生效 |

导出参数小贴士：
- 默认只导出已验证（测试通过或已提交）的轨迹；想连未验证的也导，加 `--include-unverified`。
- 默认剪掉确定性死循环步骤；想保留原始循环，加 `--no-prune-loops`。
- 想让导出的 JSONL 更小且能被 HuggingFace/LLaMA-Factory 直接读取，加 `--gzip`（生成 `.jsonl.gz`）。
- 想删减刷屏的命令行输出但不动代码文件（`read_file` / `edit_file` 100% 保留），加 `--trim-shell-logs`。
- 只有真正想尝试实验性负样本时，才需要显式加 `--dpo-include-loops` 或 `--dpo-include-interrupts`。

---

## 7. 常见问题 FAQ

**Q1：忘记先开 `watch` 了怎么办？**  
只要原工具（Antigravity / Codex / Claude Code）还把会话存在硬盘里，敲 `wheelbarrow sync --workspace . --since 7d` 就能补采；只是没有 `T0/T_agent_end` 快照时，Roundtrip 校验会标记为 `SKIPPED_NO_SNAPSHOT`，不会生成人工后改 DPO 对。

**Q2：它会弄乱我的 Git 提交记录吗？中文文件名和 `**` 忽略规则正常吗？**  
绝对不会碰你的原仓库 `.git/`。无论电脑装没装 `git`，快照都隔离在 `<dataDir>/shadows/` 里（没装 `git` 自动切换纯 Node 的 `native-cas` 后端）。已修复中文/空格文件名和 `.gitignore` `**` 规则，`.env`、`*.pem`、`*.key` 等敏感文件会被强制忽略；纯问答、没改文件的会话也不会被误标成 `COMMITTED_AS_IS`。

**Q3：之前用旧版同步过一次，数据库里留了残缺记录怎么办？**  
直接升级到 **`v1.0.0`** 后再跑一次普通 `sync`（或在 DSH 里调用 `wheelbarrow_sync`）即可。系统会自动检测 `step_count` 与 `steps` 行数不一致的旧记录，**自动绕过游标触发自愈重同步**；你也可以手动加上 `--force` / `force: true` 强制全量重解析。

**Q4：Antigravity 长会话中途发生回退或重试，会不会报 `UNIQUE constraint` 错误？**  
不会。内置的回退分支消解（`resolveTranscriptRewinds`）和核心层兜底重编号（`normalizeStepIndices`）会自动保留最新分支并生成连续唯一的 `0..N-1` 步骤编号。

**Q5：脱敏能保证 100% 绝对不会漏掉密码吗？**  
**不能 100% 保证**（任何自动规则都只能做到尽力拦截 best-effort）。我们已经在写入大文件 blob 之前做了脱敏与路径虚拟化（包括 JSON 转义的 `\\` 双反斜杠路径），并按 UTF-8 字符边界安全截断中文预览，但导出或分享前仍建议用 `inspect` 或 `export --review` 复核一遍。

**Q6：我中途点取消了，它会不会当成 AI 犯错？**  
不会。它只如实记录一条 `USER_CANCELED` 事实事件，默认不会把它塞进 DPO 负样本。

**Q7：以后我想换成新的本地小模型工具怎么办？**  
敲 `wheelbarrow profile init my-agent`，改一下生成的 YAML 映射表（支持引号内 `#`、任意一致缩进，也支持 JSON 格式；保存在可写的 `<dataDir>/profiles/` 目录），然后重新 `export --profile my-agent` 即可。
