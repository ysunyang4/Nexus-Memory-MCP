<p align="right"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a></p>

# Nexus Memory MCP

> 🧠 **给 MCP 客户端用的分层记忆与会话交接服务，数据存在本地 SQLite 文件里**
> 当前版本：**1.0.2** · [Nexus](https://github.com/ysunyang4/Nexus) 生态中的独立项目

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
* 🛡️ **敏感信息脱敏（基于规则匹配，尽力而为）**：记忆和交接包写入前，`redactSensitiveTokens` 会遮盖符合以下模式的文本。不符合模式的内容会原样保存，所以不要主动存密钥。
  * 以 `sk-` 开头的 API Key
  * Nexus 令牌（`lb_…`、`lbr_…`）
  * GitHub 令牌（`ghp_`、`gho_`、`ghu_`、`ghs_`、`ghr_`、`github_pat_`）
  * `Bearer …`、JWT、AWS Access Key ID
  * PEM 私钥块
  * 连接串里的密码（`scheme://user:password@host`）和 `password=` / `secret=` / `token=` 赋值
* 🗂️ **作用域**：`GLOBAL`（跨项目偏好）、`PROJECT`（项目规则与架构）、`SESSION`、`TASK`。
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

也可以从 [Releases](https://github.com/ysunyang4/Nexus-Memory-MCP/releases) 下载 `nexus-memory-mcp-1.0.2.zip`。压缩包里有构建好的 `dist/`，但不含依赖，解压后在文件夹里运行 `pnpm install --prod`。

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
      ]
    }
  }
}
```

Windows 上路径请用正斜杠或转义反斜杠，例如 `C:/tools/Nexus-Memory-MCP/dist/index.js`。

### 2. Cursor / VS Code / Antigravity

在 MCP 设置里添加：
* **Name**：`nexus-memory`
* **Type**：`command (stdio)`
* **Command**：`node <path-to-Nexus-Memory-MCP>/dist/index.js`

不能启动本地 stdio 服务的网页聊天应用无法直接使用。

---

## 工具与资源

| 工具 / 资源 | 说明 | 主要参数 |
| :--- | :--- | :--- |
| `nexus_memory_bootstrap` | 会话开始时加载高重要性 `GLOBAL` 与 `PROJECT` 记忆摘要，默认上限 700 tokens | `scopeId`, `minImportance`, `maxTokens` |
| `nexus_memory_set` | 写入或更新记忆，自动脱敏并返回回执（`created`/`updated`/`unchanged`, `redacted`） | `key`, `content`, `scope`（`GLOBAL`/`PROJECT`/`SESSION`/`TASK`）, `type`, `importance`, `tags` |
| `nexus_memory_get` | 按 `id` 或 `key` + `scope` 精确读取一条记忆 | `id`, `key`, `scope`, `scopeId` |
| `nexus_memory_search` / `nexus_memory_recall` | 关键词检索，只返回匹配的记忆，按查询覆盖度、重要性、时间排序 | `query`, `scope`, `tags`, `minImportance`, `limit` |
| `nexus_memory_list` | 列出活跃记忆，可按作用域过滤 | `scope`, `scopeId`, `limit` |
| `nexus_session_handoff` | 把当前会话打包成压缩交接包（上限 800 tokens），生成 8 字符句柄 | `title`, `summary`, `keyDecisions`, `activeFiles`, `pendingTasks` |
| `nexus_session_resume` | 用句柄（或读取 `.nexus/session_handle.txt`）恢复交接包 | `handle`, `releaseAfterRead` |
| `nexus_memory_consolidate` | 合并重复记忆、统一标签、归档过时记录 | `scope`, `scopeId` |
| `nexus://memory/bootstrap` *（资源）* | 高重要性 `GLOBAL` 与 `PROJECT` 记忆的 Markdown 摘要 | — |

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
   Nexus会话交接句柄: nx-3c8f1e90（用户鉴权重构完成）。请调用 nexus_session_resume 加载上下文并接续工作。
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

* **单元与集成测试**：Vitest 18 项全部通过。覆盖上面列出的每类脱敏模式、写入回执、分作用域增删改查、关键词排序、启动摘要与交接包的 token 上限（含中文内容）、交接包过期与释放。
* **stdio 端到端**（2026 年 12 月 1 日，Linux，Node.js 22，pnpm 10 与 12）：用 MCP SDK 客户端启动 `dist/index.js`，列出 9 个工具，依次执行写入（含一个被脱敏的密钥）、检索、启动摘要、交接和恢复。
* **维护者尚未测试**：在干净机器上按上面的 Claude Desktop、Cursor、VS Code 配置实测，以及 Windows 和 macOS。

---

## 致谢

Thanks to the [LINUX DO](https://linux.do/) community for its welcoming space for technical discussion and support for open-source sharing.

---

## 许可证

本项目基于 [Apache-2.0 License](LICENSE) 开源。
它是独立于 Nexus（AGPL-3.0）和 WebAgent（GPL-3.0）的项目，各仓库分别适用自己的许可证。
