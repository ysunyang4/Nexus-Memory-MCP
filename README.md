<p align="right"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a></p>

# Nexus Memory MCP

> 🧠 **Scoped memory and session handoff for MCP clients, stored in a local SQLite file**
> Current version: **1.0.2** · A standalone project in the [Nexus](https://github.com/ysunyang4/Nexus) ecosystem

[![MCP Compatible](https://img.shields.io/badge/MCP-Compatible-blue.svg)](https://modelcontextprotocol.io)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-green.svg)](LICENSE)
[![Built with SQLite](https://img.shields.io/badge/Storage-SQLite_WAL-orange.svg)](https://sqlite.org)

---

## Why Nexus Memory MCP?

1. **Memory without scopes**: many agents keep one flat memory for everything, so preferences, project rules and task notes mix together and are hard to hand from one session or model to the next.
2. **Where memory lives**: memory is stored in a local SQLite file. Memory you load into a session is sent to the model that client uses.

Nexus Memory MCP is adapted from the memory and session-handoff modules of Nexus (`IntelligenceStore`, `MemoryRuntime`, `SessionHandoffManager`) and packaged as a small standalone stdio MCP server.

## Features

* 🔒 **Local storage**: SQLite (WAL mode) at `~/.nexus/nexus-memory.db`. The server has no cloud service of its own. Anything a client loads from it goes to that client's model.
* 🛡️ **Secret redaction (pattern-based, best-effort)**: before a memory or handoff is stored, `redactSensitiveTokens` masks text that matches these patterns. Anything that does not match a pattern is stored as written, so do not save secrets on purpose.
  * API keys starting with `sk-`
  * Nexus tokens (`lb_…`, `lbr_…`)
  * GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`)
  * `Bearer …` values, JWTs and AWS access key IDs
  * PEM private key blocks
  * Passwords in connection URIs (`scheme://user:password@host`) and `password=` / `secret=` / `token=` assignments
* 🗂️ **Scopes**: `GLOBAL` (cross-project preferences), `PROJECT` (project rules and architecture), `SESSION` and `TASK`.
* 🔍 **Keyword search, not semantic**: Latin words and CJK bigrams, ranked by query coverage, then importance and recency. A query for "package manager" will not find a memory that only says "pnpm".
* 🔄 **Session handoff**: at the end of a milestone, the client creates a handoff with an 8-character handle (`nx-a1b2c3d4`). In another MCP client connected to the same server on the same machine, a one-line wake prompt restores the compacted context: summary, key decisions, active files and pending tasks. It is a compacted bundle capped at 800 tokens, not the full conversation.
* ⚡ **Deterministic compaction, capped at 800 tokens**: handoffs are shrunk without calling an LLM. Raw context goes first, then list items, then the summary. The session bootstrap digest is capped at 700 tokens by default (`maxTokens`). Token counts are estimates (about 1 token per CJK character and 4 characters per token otherwise), so a model's own tokenizer may count a little differently.

---

## Quickstart

Requires Node.js 22 or later (needed by `better-sqlite3`) and pnpm 10 or later.

```bash
git clone https://github.com/ysunyang4/Nexus-Memory-MCP.git
cd Nexus-Memory-MCP
pnpm install && pnpm run build
```

Or download `nexus-memory-mcp-1.0.2.zip` from the [Releases](https://github.com/ysunyang4/Nexus-Memory-MCP/releases) page. It contains the built `dist/` but no dependencies, so run `pnpm install --prod` in the unzipped folder.

### 1. Claude Desktop

Edit your Claude Desktop config:
* **Windows**: `%APPDATA%\Claude\claude_desktop_config.json`
* **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`

Add to `mcpServers`:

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

On Windows, write the path with forward slashes or escaped backslashes, for example `C:/tools/Nexus-Memory-MCP/dist/index.js`.

### 2. Cursor / VS Code / Antigravity

In your MCP settings:
* **Name**: `nexus-memory`
* **Type**: `command (stdio)`
* **Command**: `node <path-to-Nexus-Memory-MCP>/dist/index.js`

Web chat apps that cannot start a local stdio server cannot use it directly.

---

## Tools and resource

| Tool / Resource | Description | Key Parameters |
| :--- | :--- | :--- |
| `nexus_memory_bootstrap` | Load a digest of high-importance `GLOBAL` and `PROJECT` memories at session start, up to 700 tokens by default | `scopeId`, `minImportance`, `maxTokens` |
| `nexus_memory_set` | Save or update a scoped memory with redaction and a write receipt (`created`/`updated`/`unchanged`, `redacted`) | `key`, `content`, `scope` (`GLOBAL`/`PROJECT`/`SESSION`/`TASK`), `type`, `importance`, `tags` |
| `nexus_memory_get` | Exact lookup of one active memory by `id` or `key` + `scope` | `id`, `key`, `scope`, `scopeId` |
| `nexus_memory_search` / `nexus_memory_recall` | Keyword search; only matching memories are returned, ranked by query coverage, then importance and recency | `query`, `scope`, `tags`, `minImportance`, `limit` |
| `nexus_memory_list` | List active memories, optionally by scope | `scope`, `scopeId`, `limit` |
| `nexus_session_handoff` | Package the current session into a compacted bundle (capped at 800 tokens) with an 8-character handle | `title`, `summary`, `keyDecisions`, `activeFiles`, `pendingTasks` |
| `nexus_session_resume` | Restore a handoff by handle (or read `.nexus/session_handle.txt`) | `handle`, `releaseAfterRead` |
| `nexus_memory_consolidate` | Merge duplicate memories, unify tags and archive superseded records | `scope`, `scopeId` |
| `nexus://memory/bootstrap` *(Resource)* | Markdown digest of high-importance `GLOBAL` and `PROJECT` memories | — |

---

## Verification

```bash
pnpm test
```

* **Unit and integration tests**: 18 passed with Vitest. They cover redaction for each pattern family listed above, write receipts, scoped CRUD, keyword ranking, the bootstrap and handoff token caps (including CJK text), handoff expiry and release.
* **End to end over stdio** (December 1, 2026, Linux, Node.js 22, pnpm 10 and 12): an MCP SDK client started `dist/index.js`, listed the 9 tools, then ran set (with a key that was redacted), search, bootstrap, handoff and resume.
* **Not yet tested by the maintainer**: the Claude Desktop, Cursor and VS Code configs above on a clean machine, and Windows or macOS.

---

## Acknowledgements

Thanks to the [LINUX DO](https://linux.do/) community for its welcoming space for technical discussion and support for open-source sharing.

---

## License

Licensed under the [Apache-2.0 License](LICENSE).
This is a separate project from Nexus (AGPL-3.0) and WebAgent (GPL-3.0); each repository has its own license.
