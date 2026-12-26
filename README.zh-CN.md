[English](./README.md) | **简体中文** | [Français](./README.fr.md) | [Русский](./README.ru.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md)

# 小推车 Wheelbarrow（`wheelbarrowforall`）

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js >= 22.5](https://img.shields.io/badge/node-%3E%3D22.5.0-brightgreen.svg)](./package.json)
[![Version 1.0.0](https://img.shields.io/badge/version-1.0.0-blue.svg)](./CHANGELOG.md)
[![CI](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml/badge.svg)](https://github.com/MUXIAO-27/wheelbarrowforall/actions/workflows/ci.yml)

**纯本地、双端通用的 AI 编程轨迹采集器与数据集打包工具**：把你在 **Antigravity / Codex CLI / Claude Code** 里和强模型协作的过程，用“小推车”安全拉回本地，**默认 Brotli q6 无损压缩存储**，经过脱敏与合规安检后，一键导出 **4 份现成文件**：`cleaned.atif.jsonl`、`sft.jsonl`、`dpo.jsonl`、`skills/*/SKILL.md`（支持 `--gzip` 出 `.jsonl.gz` 与安全 `--trim-shell-logs`）。

> **零运行时依赖**：完全基于 Node.js 内置模块运行（`node:sqlite`、`node:http`、`node:zlib`、`node:crypto`、`node:fs`）。  
> **100% 本地运行，永不上传**：所有采集、脱敏、日报和导出都在你的电脑上完成，不会把任何对话或代码发送到远端服务器。  
> **为什么叫“小推车”？** 阅读 [NAMESTORY.md](./docs/zh-CN/NAMESTORY.md) · **作者立场宣言：** [MANIFESTO.md](./docs/zh-CN/MANIFESTO.md) · **开源协议：** [MIT License](./LICENSE)

---

## 安装（`wheelbarrowforall`）

```bash
# 从 GitHub Release 预构建包一键全局安装（免 git、免编译；装完获得 `wheelbarrow`、`wb`、`wheelbarrowforall`、`wheelbarrow-mcp` 命令）
npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz

# 或者免全局安装直接运行
npx https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz --help
```

*（环境要求：**Node.js `>= 22.5.0`**。平滑兼容旧版 `@muxiao/wheelbarrow` 与 `trajectory-harvester` 数据目录。）*

---

## 零命令行：傻瓜式提示词速查卡（直接复制发给 AI 就行！）

如果你**不想碰黑色命令行窗口**，装好并接入你的 Harness A（DSH / Antigravity / Claude Code / Codex CLI / OpenCode / Cursor）后，直接把下面这句话复制粘贴进对话框就能控制小推车：

| 你想干嘛 | 直接复制发给 AI 的一句话 |
| :--- | :--- |
| **一步安装并开启** | `帮我通过 "npm install -g https://github.com/MUXIAO-27/wheelbarrowforall/releases/download/v1.0.0/wheelbarrowforall-1.0.0.tgz" 在本机全局安装，执行 "wheelbarrow setup --host <你的工具名> --workspace ."，同时告诉我以后怎么随时关闭后台监听和晚上 10 点的自动日报。` |
| **看小推车状态** | `帮我查一下小推车现在的运行状态：收了多少条记录、后台监听开着吗、每晚 10 点的日报开着吗、占了多少磁盘空间？` |
| **手动收车同步** | `用小推车把过去 24 小时在这个项目里的工作记录同步进来。` |
| **升级后强制重扫** | `用小推车对过去 7 天执行一次强制同步（force: true），看看有没有警告。` |
| **保密某个项目** | `这个项目是保密的，用小推车把它加入黑名单，并生成 .wheelbarrow-private 标记文件。` |
| **临时闭眼 2 小时** | `接下来 2 小时我要处理私事，让小推车先暂停采集 2 小时。` |
| **隐藏某一条记录** | `把轨迹 <trajectory_id> 在小推车里标成私密（private），绝对不要导出。` |
| **屏蔽公司名/客户代号** | `把 "某公司保密代号" 加进小推车的自定义敏感词表（redact-words.txt）。` |
| **立刻出一份日报** | `帮我用小推车生成今天的盘点日报，总结今天抓到的会话数、仓库开源协议分布、磁盘占用和适配器状态。` |
| **一键无损压缩旧数据** | `用小推车执行一次无损压缩（wheelbarrow_compact），告诉我压完省了多少 MB、少了多少个碎文件。` |
| **开关每晚 10 点日报** | `帮我打开（或关闭）小推车每天晚上 22:00 的自动盘点日报。` |
| **安全导出（只要宽松开源）** | `用小推车帮我把已验证通过、且仓库是宽松开源协议（MIT/Apache 等）的记录导出给 DSH（可加上 gzip: true），先给我看合规检查摘要。` |
| **安全清理旧数据** | `帮我预览小推车里 30 天前的旧数据怎么清理，先别真删，等我确认后再删。` |

---

## 一步启动（命令行方式）

```powershell
# 如果已通过 GitHub Release 预构建包全局安装：
wheelbarrow setup --host dsh --workspace .

# 源码构建方式（零运行时依赖）：
npm install
npm run build
.\wheelbarrow.cmd setup --host dsh --workspace .
```

### 第 3 步透明说明：随时怎么关闭？

运行 `setup` 时，**第 3 步一定会把下面这些关闭命令清清楚楚打印出来**（也可以在 `setup` 时加 `--no-daemon`、`--no-schedule` 或 `--dry-run` 预览）：

```powershell
# 立刻停止正在运行的后台监听进程
wheelbarrow daemon stop

# 取消后台监听开机自启（Task Scheduler / LaunchAgent / systemd --user）
wheelbarrow daemon uninstall

# 关闭每晚 22:00 自动盘点日报
wheelbarrow schedule off

# 临时暂停采集（到点自动恢复）
wheelbarrow pause --for 2h
```

> **双层默认开启说明**：只要接入并运行 `wheelbarrow-mcp`，进程**默认内置**零侵入的**每 5 分钟本地补采 + 启动自动无损压缩 + 每晚 22:00 自动出日报**（完全不改 Windows 计划任务，绝不上传）。只有当你希望“彻底关掉 DSH/编辑器后依然后台运行”时，才需要执行 `wheelbarrow setup` / `wheelbarrow schedule on` / `wheelbarrow daemon install` 装系统级任务。

---

## 合规与法律风险安检门（安检门 ② + ④ + 三层隐私黑名单）

1. **安检门 ②：自动识别仓库代码许可证（`detectRepoLicense`）**
   - 自动扫描项目根目录的 `package.json`（含 `SEE LICENSE IN <file>`）、`Cargo.toml`、`pyproject.toml` 以及 `LICENSE` / `COPYING`（支持 SPDX `OR`/`AND`/`WITH` 表达式），给每条轨迹贴上 `repo_license` 与分类。
   - 导出时加上 **`--license-policy permissive-only`**，只放行宽松开源协议仓库。
2. **安检门 ④：PII 隐私脱敏 + 自定义敏感词表 + 导出前红灯拦截**
   - 零依赖内置脱敏器自动遮罩：API Key、GitHub/AWS/Stripe/Slack/HF/Google Token、私钥、JWT、带密码 URL、邮箱、**真实日历 + GB 11643-1999 校验的中国身份证号**、**IIN + Luhn 校验的银行卡号**、手机号（保护十六进制 Git SHA）、RFC1918 内网 IP，以及 `<dataDir>/redact-words.txt` 自定义词（`wheelbarrow redact add|remove|list`）。
   - 导出落盘前做结构化复洗与红灯拦截（`COMPLIANCE_BLOCKED`），除非显式加 `--allow-flagged` 放行。
   - 若本机 `PATH` 装有开源安全扫描工具（`gitleaks`、`scancode`、`licensee`），会在报告里非阻塞提示可用状态。
3. **三层黑名单隐私防线**
   - 项目级：在任意**父目录**放 `.wheelbarrow-private`（兼容旧版 `.harvester-private`）或运行 `wheelbarrow ignore . --marker`。
   - 时间级：`wheelbarrow pause --for 2h` / `resume`。
   - 单条级：`wheelbarrow mark <id> --private`（重同步也不会被冲掉），DPO 导出采用白名单合并防止私密记录漏出，还支持 `wheelbarrow export --review` 逐条确认。

---

## 默认无损压缩与省空间机制（Brotli q6，免命令行）

无需手动操作，小推车默认就会把本地数据压到最小且 **100% 零信息损失**：
- **轨迹与大文件透明压缩**：新写入的轨迹默认存为 **Brotli q6**（`trajectory.atif.jsonl.br`），超过 16 KiB 的大文件块同样存为 `blobs/sha256/<ab>/<hash>.br`（哈希仍按原文计算，完全兼容旧数据）；MCP 启动时会自动识别并无损迁移旧版未压缩数据（也可随时调用 `wheelbarrow_compact` 或 `wheelbarrow compact`）。
- **收拢碎文件 + 工具清单去重 + 自动清理 WAL**：不再生成 266 个碎小的 `stream.atif-e.jsonl`（同步记录统一进 SQLite `sync_events` 表）；重复的 `candidate_tools` 工具说明书统一存进 `tool_catalogs` 去重；每次同步与退出自动执行 `PRAGMA wal_checkpoint(TRUNCATE)` 防止临时日志膨胀。
- **可选导出瘦身**：导出时加 `--gzip`（MCP 传 `gzip: true`）可直接生成训练框架直读的 `.jsonl.gz`；加 `--trim-shell-logs`（`trimShellLogs: true`）**只**修剪超长命令行刷屏输出，绝不删减 `read_file` / `edit_file` 的源代码。
- **磁盘占用可视化**：`wheelbarrow status` 与每晚 22:00 日报都会自动统计总占用 MB、文件数、压缩/未压缩比例和 SQLite+WAL 大小。

---

## MCP 工具列表（共 13 个）

`wheelbarrow-mcp` 默认走 Stdio，也支持 `--http --port 18433` 启动回环 Streamable HTTP（带 `Origin` 校验与 5 MiB 上限）：

| 工具名 | 用途 |
| :--- | :--- |
| `wheelbarrow_status` | 查看版本、数据目录、快照后端、磁盘占用统计、暂停/监听/定时日报/`mcpRuntime` 状态、适配器健康度 |
| `wheelbarrow_sync` | 增量同步或强制重扫（`force: true`）本地 Harness B 日志并关联快照 |
| `wheelbarrow_list` | 列出已采集会话（含 `repo_license`、验收状态、隐私标签） |
| `wheelbarrow_inspect` | 查看脱敏摘要与可选分页步骤（`includeSteps: true`） |
| `wheelbarrow_mark` | 把单条轨迹标记为 `private` 或 `exportable` |
| `wheelbarrow_privacy` | 黑名单忽略/恢复/列表、定时暂停/恢复、添加/删除/查看自定义敏感词 |
| `wheelbarrow_export` | 四轨导出（支持安检门 ② `licensePolicy`、安检门 ④ 拦截、`gzip` 与 `trimShellLogs`） |
| `wheelbarrow_report` | 立刻生成今日日报 `<dataDir>/reports/YYYY-MM-DD.md`（含磁盘占用面板） |
| `wheelbarrow_schedule` | 开启/关闭/查看每晚 22:00 本地日报（支持 `scope: "in_process" \| "os"`、`dryRun`） |
| `wheelbarrow_daemon` | 开启/停止/安装/卸载/查看本地后台监听守护进程（支持 `dryRun`） |
| `wheelbarrow_compact` | 一键无损压缩旧数据（Brotli q6、工具清单去重、清理碎文件与 SQLite WAL） |
| `wheelbarrow_purge` | 清理旧数据或指定工作区数据（不传 `confirm: true` 只做预览不真删） |
| `wheelbarrow_profile_init` | 在 `<dataDir>/profiles/` 生成自定义协议映射 YAML 草稿 |

---

## 文档（6 种语言）与开发校验

```powershell
npm run typecheck
npm run build
npm run license-check
npm test
npm run test:dist
npm pack --dry-run
```

| 文档 | 说明 |
| :--- | :--- |
| [NAMESTORY.md](./docs/zh-CN/NAMESTORY.md) | 为什么叫“小推车”？（1948 淮海战役典故，[6 语版本](./docs/zh-CN/NAMESTORY.md)） |
| [MANIFESTO.md](./docs/zh-CN/MANIFESTO.md) | 作者立场宣言（非法律约束，不修改 MIT 授权，[6 语版本](./docs/zh-CN/MANIFESTO.md)） |
| [docs/zh-CN/user-guide-101.md](./docs/zh-CN/user-guide-101.md) | 大一新生极简使用手册（`v1.0.0`） |
| [docs/zh-CN/design-v2-universal.md](./docs/zh-CN/design-v2-universal.md) | 通用洋葱架构与工程开发规范（`v1.0.0`） |
| [docs/zh-CN/design-explained-101.md](./docs/zh-CN/design-explained-101.md) | 模块设计通俗讲解（`v1.0.0`） |

## 许可证、立场声明与免责声明

本项目软件在法律上采用纯标准 **[MIT License](./LICENSE)** 开源许可（© 2026 MUXIAO），详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。  
关于作者不具法律约束力的个人立场宣言，见 [MANIFESTO.md](./docs/zh-CN/MANIFESTO.md)；关于项目命名故事，见 [NAMESTORY.md](./docs/zh-CN/NAMESTORY.md)。  
本项目为独立开源项目，与 Google（Antigravity / Gemini）、OpenAI（Codex CLI）、Anthropic（Claude Code）、DeepSeek（DeepSeek Harness / DSH）、OpenCode、Cursor 无任何关联或官方背书关系。
