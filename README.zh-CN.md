<p align="right"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a></p>

# Nexus Memory MCP

> 🧠 **给 MCP 客户端用的分层记忆与会话交接服务，数据存在本地 SQLite 文件里**
> 当前版本：**1.0.3** · [Nexus](https://github.com/ysunyang4/Nexus) 生态中的独立项目

[![MCP Compatible](https://img.shields.io/badge/MCP-Compatible-blue.svg)](https://modelcontextprotocol.io)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-green.svg)](LICENSE)
[![Built with SQLite](https://img.shields.io/badge/Storage-SQLite_WAL-orange.svg)](https://sqlite.org)

---

## 为什么做 Nexus Memory MCP？

1. **记忆没有分层**：很多智能体把偏好、项目规则和任务笔记混在同一份记忆里，难以在不同会话或模型之间交接。
2. **记忆存在哪里**：记忆存放在本地 SQLite 文件中。加载到会话里的记忆会发送给该客户端所用的模型。

Nexus Memory MCP 改编自 Nexus 的记忆与会话交接模块（`IntelligenceStore`、`MemoryRuntime`、`SessionHandoffManager`），打包成一个轻量的独立 stdio MCP 服务器。

## 功能

* 🔒 **本地存储**：SQLite（WAL 模式），路径 `~/.nexus/nexus-memory.db`。服务本身不依赖任何云服务。客户端从这里读出的内容会发给该客户端的模型。
* 🛡️ **敏感信息脱敏（基于规则匹配，尽力而为）**：记忆（键、内容和标签）和交接包写入前，`redactSensitiveTokens` 会遮盖符合以下模式的文本。不符合模式的内容会原样保存，所以不要主动存密钥。
  * 以 `sk-` 开头的 API Key；Stripe 密钥（`sk_live_`、`sk_test_`、`rk_live_`、`rk_test_`）；Google API Key（`AIza…`）；Slack 令牌（`xoxa-`、`xoxb-`、`xoxp-`、`xoxr-`、`xoxs-`）
  * Nexus 令牌（`lb_…`、`lbr_…`，仅限独立单词）
  * GitHub 令牌（`ghp_`、`gho_`、`ghu_`、`ghs_`、`ghr_`、`github_pat_`）
  * `Bearer …`、JWT、AWS Access Key ID
  * PEM 私钥块
  * 连接串里的密码（`scheme://user:password@host`）
  * 键名以 `password`、`passwd`、`pwd`、`secret`、`token`、`api_key`/`apikey`、`secret_key`、`access_key`、`private_key`、`client_secret` 结尾的值，支持 JSON（`"password": "…"`）、YAML（`password: …`）和 `.env`（`OPENAI_API_KEY=…`、`GITHUB_TOKEN=…`）写法。YAML 不带引号的值至少 4 个字符才会被遮盖；像 `secret: keep it short` 这样的普通句子也会被遮盖。
* 🗂️ **作用域**：`GLOBAL`（跨项目偏好）、`PROJECT`（项目规则与架构）、`SESSION`、`TASK`。见下文“PROJECT 作用域如何确定”。
* 🔍 **关键词检索，不是语义检索**：按拉丁词和中日韩双字切分，依次按查询覆盖度、重要性、时间排序。搜“包管理器”找不到只写了“pnpm”的记忆。
* 🔄 **会话交接**：一个阶段结束时，客户端生成带 8 字符句柄（如 `nx-a1b2c3d4`）的交接包。在同一台电脑上、接入了同一个服务的另一个 MCP 客户端里，发一行唤醒词即可恢复压缩后的上下文：总结、关键决策、活跃文件和待办。交接包上限 800 tokens，不是完整对话。
* ⚡ **确定性压缩，上限 800 tokens**：不调用 LLM，按“原始上下文、列表项、总结”的顺序压缩。会话启动摘要默认上限 700 tokens（`maxTokens`）。token 数是估算（中日韩字符约 1 字 1 token，其余约 4 字符 1 token），模型自己的分词器算出来可能略有出入。

---

## 快速开始

需要 Node.js 22 或更高（`better-sqlite3` 的要求）和 pnpm 10 或更高。

```bash
git clone https://github.com/ysunyang4/Nexus-Memory-MCP.git
cd Nexus-Memory-MCP
pnpm install && pnpm run build
```

也可以从 [Releases](https://github.com/ysunyang4/Nexus-Memory-MCP/releases) 下载 `nexus-memory-mcp-1.0.3.zip`。压缩包里有构建好的 `dist/`，但不含依赖，解压后在文件夹里运行 `pnpm install --prod`。

> ⚠️ **npm 上同名的 `nexus-memory-mcp` 不是本项目。** 未加作用域的 npm 包 `nexus-memory-mcp`（以及 `npx nexus-memory-mcp`）与本项目**无关**，是别人写的远程记忆 API 客户端。本项目没有发布到 npm，请从本仓库或 GitHub Releases 安装。本项目的包名是 `@ysunyang4/nexus-memory-mcp`，安装后的命令仍叫 `nexus-memory-mcp`。

### 1. Claude Desktop

打开 Claude Desktop 配置文件：
* **Windows**：`%APPDATA%\Claude\claude_desktop_config.json`
* **macOS**：`~/Library/Application Support/Claude/claude_desktop_config.json`

在 `mcpServers` 中添加：

```json
{
  "mcpServers": {
    "nexus-memory": {
      "command": "node",
      "args": [
        "<path-to-Nexus-Memory-MCP>/dist/index.js"
      ],
      "cwd": "<path-to-your-project>"
    }
  }
}
```

Windows 上路径请用正斜杠或转义反斜杠，例如 `C:/tools/Nexus-Memory-MCP/dist/index.js`。

`cwd` 决定默认的 `PROJECT` 作用域（见下文）。不设的话，Claude Desktop 可能在 `/` 或自己的安装目录启动服务，所有对话会共用同一个“项目”。如果你在 Claude Desktop 里切换多个项目，可以不写 `cwd`，改为让模型传 `scopeId`（例如项目路径）。

### 2. Cursor / VS Code / Antigravity

在 MCP 设置里添加：
* **Name**：`nexus-memory`
* **Type**：`command (stdio)`
* **Command**：`node <path-to-Nexus-Memory-MCP>/dist/index.js`

不能启动本地 stdio 服务的网页聊天应用无法直接使用。

### PROJECT 作用域如何确定

`PROJECT`、`SESSION`、`TASK` 记忆都属于某个作用域 ID。工具调用没传 `scopeId` 时，服务按以下顺序取默认值：

1. 客户端通过 MCP `roots` 报告的第一个 `file://` 根目录（支持 roots 的客户端通常会发送当前打开的工作区；有多个根目录时只用第一个）；
2. 否则用服务的工作目录（客户端配置里的 `cwd`，或客户端启动它时所在的目录）。

`nexus_memory_set`、`get`、`search`/`recall`（指定了 `scope` 时）、`list`（指定了 `scope` 时）、`delete`、`consolidate` 和 `bootstrap` 都遵循同一规则，所以在一个项目里存的记忆，不会被另一个项目的 `PROJECT` 检索返回。显式传 `scopeId` 时总以它为准。不指定 `scope` 的检索或列表会覆盖所有作用域和项目。`nexus_memory_bootstrap` 会在 `scopeSource` 里注明用的是哪种来源（`roots`、`cwd` 或 `argument`）。

roots 支持只用 MCP SDK 客户端测过（见“验证”），尚未在 Claude Desktop、Cursor、VS Code 中实测。

---

## 工具与资源

| 工具 / 资源 | 说明 | 主要参数 |
| :--- | :--- | :--- |
| `nexus_memory_bootstrap` | 会话开始时加载高重要性 `GLOBAL` 与 `PROJECT` 记忆摘要，默认上限 700 tokens | `scopeId`, `minImportance`（默认 7）, `maxTokens`（默认 700） |
| `nexus_memory_set` | 写入或更新记忆，自动脱敏并返回回执（`created`/`updated`/`unchanged`, `redacted`） | `key`, `content`, `scope`（`GLOBAL`/`PROJECT`/`SESSION`/`TASK`，默认 `PROJECT`）, `scopeId`, `type`（`FACT`/`DECISION`/`PREFERENCE`/`CONSTRAINT`/`ARCHITECTURE`）, `importance`（1–10）, `confidence`（0.1–1）, `tags` |
| `nexus_memory_get` | 按 `id` 或 `key` + `scope` 精确读取一条记忆 | `id`, `key`, `scope`, `scopeId` |
| `nexus_memory_search` / `nexus_memory_recall` | 关键词检索，只返回匹配的记忆，按查询覆盖度、重要性、时间排序。`tags` 是过滤条件：只返回至少带有其中一个标签的记忆 | `query`, `scope`, `scopeId`, `type`, `tags`, `minImportance`, `limit`（默认 10，最多 50） |
| `nexus_memory_list` | 列出活跃记忆，可按作用域过滤 | `scope`, `scopeId`, `limit`（默认 50，最多 100） |
| `nexus_memory_delete` | 按 `id` 永久删除一条记忆，或删除某作用域内该 `key` 的所有记录（含已归档） | `id`, `key`, `scope`, `scopeId` |
| `nexus_session_handoff` | 把当前会话打包成压缩交接包（上限 800 tokens），生成 8 字符句柄 | `title`, `summary`, `keyDecisions`, `activeFiles`, `pendingTasks`, `rawContext`（最多 5000 字符，超预算时最先丢弃）, `ttlHours`（1–168，默认 24） |
| `nexus_session_resume` | 用句柄恢复交接包。不传句柄时，依次使用：本项目最近一个未释放的句柄（存在 SQLite 中）、`.nexus/session_handle.txt`、本机最近创建的句柄 | `handle`, `releaseAfterRead`（默认 `true`） |
| `nexus_memory_consolidate` | 合并重复记忆、统一标签、归档过时记录 | `scope`, `scopeId` |
| `nexus://memory/bootstrap` *（资源）* | 高重要性 `GLOBAL` 与 `PROJECT` 记忆的 Markdown 摘要 | — |

### 服务会写入的文件

* 数据库：`~/.nexus/nexus-memory.db`（以及 `-wal` / `-shm` 文件）。可以设置环境变量 `NEXUS_MEMORY_DB`（例如在客户端配置的 `env` 里）改用其他路径。
* `<项目>/.nexus/session_handle.txt` 和 `<项目>/.nexus/history/`：项目目录（MCP 根目录或 `cwd`）可写时，顺便保存一份最近的交接句柄。建议把 `.nexus/` 加进项目的 `.gitignore`。

---

## 删除记忆 / 重置

* **删除一条记忆**：让模型调用 `nexus_memory_delete`，传记忆 `id`，或 `key` + `scope`（+ `scopeId`）。记录会从 SQLite 中删除，而不只是归档。
* **全部重置**：先关闭 MCP 客户端（确保服务没在运行），再删除数据库文件及其 `-wal` / `-shm` 文件：默认是 `~/.nexus/nexus-memory.db*`（Windows 上在 `%USERPROFILE%\.nexus\`），如果设置了 `NEXUS_MEMORY_DB` 则是该路径。也可以删除各项目里的 `.nexus/` 文件夹。
* 已经加载进对话的记忆已发送给该客户端的模型；在这里删除不会清除客户端里的聊天记录。

---

## 💡 典型使用场景示例

### 场景一：让 AI 在新会话里读到项目规范

在对话中直接告诉 AI：
> “记住我们项目统一使用 Fastify 框架，所有物理文件访问必须走 Canonical Path 校验，这属于架构约束。”

AI 会调用 `nexus_memory_set`：
```json
{
  "key": "canonical_path_requirement",
  "content": "All physical filesystem operations must be verified by Canonical Path resolver to prevent symlink traversal.",
  "type": "CONSTRAINT",
  "scope": "PROJECT",
  "importance": 10,
  "tags": ["security", "filesystem", "architecture"]
}
```
下次新开对话时，AI 可以通过 `nexus_memory_bootstrap` 或 `nexus_memory_recall` 读到这条记忆。是否遵守仍取决于模型本身。

---

### 场景二：跨客户端交接（Claude Desktop → Cursor）

1. **在 Claude 中打下里程碑**：
   > “我们今天的开发完成了用户鉴权重构。请帮我执行会话交接。”
   
   AI 调用 `nexus_session_handoff` 返回：
   ```text
   Nexus handoff handle: nx-3c8f1e90 (用户鉴权重构完成). Call nexus_session_resume to load the context and continue.
   ```

2. **在同一台电脑上、同样接入了本服务的 Cursor 新窗口中**：
   把这一句话发给新的 AI。它会调用 `nexus_session_resume(handle="nx-3c8f1e90")`，拿到压缩后的上下文：
   * 工作总结（整个交接包上限 800 tokens）
   * 关键决策列表（如“选用 RS256 签名”）
   * 已修改核心文件（`src/auth/token.ts`, `src/auth/jwt.ts`）
   * 下一步待办（“编写单元测试并更新 Swagger 文档”）
   
   这是压缩后的交接包，不是完整对话记录；超出上限的内容会被截短。

---

## 验证

```bash
pnpm test
```

* **单元与集成测试**（1.0.3）：2 个测试文件共 46 项通过、0 项失败（Vitest 5）。覆盖上面列出的每类脱敏模式（含 JSON、YAML、`.env` 写法和一些不是密钥的相似文本）、键与标签脱敏、写入回执、分作用域增删改查、检索与列表的默认作用域隔离、标签过滤、删除、关键词排序、启动摘要与交接包的 token 上限（含中文内容）、交接包过期与释放，以及项目目录不可写时不传句柄的恢复。
* **stdio 端到端**（2026 年 12 月 2 日，Linux，Node.js 22，pnpm 12）：用 MCP SDK 客户端启动 `dist/index.js`，列出 10 个工具，依次执行写入、读取、检索（作用域与标签过滤）、删除、交接和恢复；另一个报告了 `file://` 根目录的客户端验证了 `PROJECT` 记忆会归到该根目录。
* **维护者尚未测试**：在干净机器上按上面的 Claude Desktop、Cursor、VS Code 配置实测、这些客户端的 MCP roots，以及 Windows 和 macOS。

---

## 致谢

Thanks to the [LINUX DO](https://linux.do/) community for its welcoming space for technical discussion and support for open-source sharing.

---

## 许可证

本项目基于 [Apache-2.0 License](LICENSE) 开源。
它是独立于 Nexus（AGPL-3.0）和 WebAgent（GPL-3.0）的项目，各仓库分别适用自己的许可证。
