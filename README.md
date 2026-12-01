<p align="right"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a></p>

# Nexus Memory MCP

> 🧠 **Local-First Persistent Memory & Cross-Model Session Handoff MCP Server (part of the [Nexus](https://github.com/ysunyang4/Nexus) ecosystem)**  
> *Model-agnostic, locally stored, scoped memory*

[![MCP Compatible](https://img.shields.io/badge/MCP-Compatible-blue.svg)](https://modelcontextprotocol.io)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-green.svg)](LICENSE)
[![Built with SQLite](https://img.shields.io/badge/Storage-SQLite_WAL-orange.svg)](https://sqlite.org)

---

## 🌟 Why Nexus Memory MCP?

Today, AI agents suffer from two primary memory challenges:
1. **Memory without scopes**: many agents keep one flat memory for everything, so preferences, project rules and task notes mix together and are hard to hand from one session or model to the next.
2. **Memory you can keep on your own machine**: some setups store memory in a hosted service; this one keeps the memory store in a local SQLite file.

**Nexus Memory MCP** extracts the **`IntelligenceStore` + `MemoryRuntime` + `SessionHandoffManager`** from the core Nexus architecture into a lightweight, standalone MCP server:

* 🔒 **Local Storage**: Memory is stored in SQLite (WAL mode) at `~/.nexus/nexus-memory.db`, with no cloud service of its own. Memories you load into a session are sent to whichever model that client uses.
* 🛡️ **Secret Redaction**: Built-in `redactSensitiveTokens` masks API keys (`sk-...`), Nexus tokens (`lb_...`), GitHub PATs, database credentials, and private keys before persistence. Pattern-based redaction is best-effort and does not guarantee that every secret is caught.
* 🗂️ **Multi-Tier Scope Isolation**: Strict boundaries for `GLOBAL` (cross-project preferences), `PROJECT` (project-specific architecture & rules), `SESSION`, and `TASK`.
* 🔄 **Cross-Model Session Handoff**: Finish a milestone in Claude Desktop, generate an 8-character handle (`nx-a1b2c3d4`), and paste a single wake prompt into Cursor, ChatGPT, or Gemini to instantly restore full context!
* ⚡ **Zero-LLM Token Budget Cap (<800 Tokens)**: Compacts key decisions, active files, and pending tasks deterministically without consuming token budgets for summarization.

---

## 🚀 Quickstart (1 Minute Setup)

```bash
git clone https://github.com/ysunyang4/Nexus-Memory-MCP.git
cd Nexus-Memory-MCP
pnpm install && pnpm run build
```

### 1. Claude Desktop Configuration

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

### 2. Cursor / VS Code / Antigravity Setup

In your MCP settings:
* **Name**: `nexus-memory`
* **Type**: `command (stdio)`
* **Command**: `node <path-to-Nexus-Memory-MCP>/dist/index.js`

---

## 🛠️ Core Tools & Resource Reference

| Tool / Resource | Description | Key Parameters |
| :--- | :--- | :--- |
| `nexus_memory_bootstrap` | Load a compact (`<700` tokens) digest of high-importance `GLOBAL` & `PROJECT` memories at session start | `scopeId`, `minImportance`, `maxTokens` |
| `nexus_memory_set` | Save/update a scoped memory with secret sanitization and an explicit write receipt (`created`/`updated`/`unchanged`, `redacted`) | `key`, `content`, `scope` (`GLOBAL`/`PROJECT`/`SESSION`/`TASK`), `type` (`FACT`/`DECISION`/`PREFERENCE`/`CONSTRAINT`/`ARCHITECTURE`), `importance` (1–10), `confidence`, `tags` |
| `nexus_memory_get` | Exact lookup of a single active memory by `id` or `key` + `scope` | `id`, `key`, `scope`, `scopeId` |
| `nexus_memory_search` / `nexus_memory_recall` | Keyword search (latin words + CJK bigrams); only matching memories are returned, ranked by query coverage, then importance and recency | `query`, `scope`, `tags`, `minImportance`, `limit` |
| `nexus_memory_list` | List active memories with optional scope filtering | `scope`, `scopeId`, `limit` |
| `nexus_session_handoff` | Package current session into a compact bundle (`<800` tokens) with an 8-char handle | `title`, `summary`, `keyDecisions`, `activeFiles`, `pendingTasks` |
| `nexus_session_resume` | Resume session context using an 8-char handle (or auto-read `.nexus/session_handle.txt`) | `handle`, `releaseAfterRead` |
| `nexus_memory_consolidate` | Merge duplicate memories, unify tags, and archive superseded records | `scope`, `scopeId` |
| `nexus://memory/bootstrap` *(Resource)* | Markdown digest of high-importance `GLOBAL` and `PROJECT` memories | — |

---

## Verification

Includes a comprehensive test suite covering secret redaction, write receipts, session bootstrap, scoped memory CRUD, score ranking, and cross-session handoffs:

```powershell
pnpm test
```
* **Status**: `15 tests passed (100% pass rate)`

---

## Acknowledgements

Thanks to the [LINUX DO](https://linux.do/) community for its welcoming space for technical discussion and support for open-source sharing.

---

## 📄 License

Licensed under the [Apache-2.0 License](LICENSE).  
Part of the [Nexus](https://github.com/ysunyang4/Nexus) local AI infrastructure ecosystem.
