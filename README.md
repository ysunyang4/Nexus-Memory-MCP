<p align="right"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a></p>

# Nexus Memory MCP

> 🧠 **Scoped memory and session handoff for MCP clients, stored in a local SQLite file**
> Current version: **1.0.3** · A standalone project in the [Nexus](https://github.com/ysunyang4/Nexus) ecosystem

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
* 🛡️ **Secret redaction (pattern-based, best-effort)**: before a memory (its key, content and tags) or a handoff is stored, `redactSensitiveTokens` masks text that matches these patterns. Anything that does not match a pattern is stored as written, so do not save secrets on purpose.
  * API keys starting with `sk-`; Stripe keys (`sk_live_`, `sk_test_`, `rk_live_`, `rk_test_`); Google API keys (`AIza…`); Slack tokens (`xoxa-`, `xoxb-`, `xoxp-`, `xoxr-`, `xoxs-`)
  * Nexus tokens (`lb_…`, `lbr_…`, only as a separate word)
  * GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`)
  * `Bearer …` values, JWTs and AWS access key IDs
  * PEM private key blocks
  * Passwords in connection URIs (`scheme://user:password@host`)
  * Values of keys whose name ends in `password`, `passwd`, `pwd`, `secret`, `token`, `api_key`/`apikey`, `secret_key`, `access_key`, `private_key` or `client_secret`, in JSON (`"password": "…"`), YAML (`password: …`) and `.env` style (`OPENAI_API_KEY=…`, `GITHUB_TOKEN=…`). Unquoted YAML values need at least 4 characters, and a prose line such as `secret: keep it short` will also be masked.
* 🗂️ **Scopes**: `GLOBAL` (cross-project preferences), `PROJECT` (project rules and architecture), `SESSION` and `TASK`. See [How PROJECT scope is chosen](#how-project-scope-is-chosen).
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

Or download `nexus-memory-mcp-1.0.3.zip` from the [Releases](https://github.com/ysunyang4/Nexus-Memory-MCP/releases) page. It contains the built `dist/` but no dependencies, so run `pnpm install --prod` in the unzipped folder.

> ⚠️ **Not on npm under the plain name.** The unscoped npm package `nexus-memory-mcp` (and `npx nexus-memory-mcp`) is **unrelated to this project**: it is someone else's client for a remote memory API. This project is not published to npm. Install it from this repository or from the GitHub Releases page. Its package name is `@ysunyang4/nexus-memory-mcp`; the command it installs is still `nexus-memory-mcp`.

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
      ],
      "cwd": "<path-to-your-project>"
    }
  }
}
```

On Windows, write the paths with forward slashes or escaped backslashes, for example `C:/tools/Nexus-Memory-MCP/dist/index.js`.

`cwd` sets the default `PROJECT` scope (see below). Without it, Claude Desktop may start the server in `/` or its own install folder, and every chat would share one "project". If you switch between projects in Claude Desktop, leave `cwd` out and ask the model to pass `scopeId` (for example the project path) instead.

### 2. Cursor / VS Code / Antigravity

In your MCP settings:
* **Name**: `nexus-memory`
* **Type**: `command (stdio)`
* **Command**: `node <path-to-Nexus-Memory-MCP>/dist/index.js`

Web chat apps that cannot start a local stdio server cannot use it directly.

### How PROJECT scope is chosen

`PROJECT`, `SESSION` and `TASK` memories belong to a scope id. When a tool call does not pass `scopeId`, the server uses, in this order:

1. the first `file://` root the client reports over MCP `roots` (clients that support roots usually send the open workspace folder; with several roots, only the first one is used);
2. otherwise the server's working directory (`cwd` in the client config, or wherever the client starts it).

`nexus_memory_set`, `get`, `search`/`recall` (with `scope` set), `list` (with `scope` set), `delete`, `consolidate` and `bootstrap` all use the same rule, so a memory saved in one project is not returned by a `PROJECT` search in another. Passing `scopeId` explicitly always wins. A search or list with no `scope` at all looks across every scope and project. `nexus_memory_bootstrap` reports which source it used in `scopeSource` (`roots`, `cwd` or `argument`).

Roots support was tested with the MCP SDK client only (see Verification), not yet with Claude Desktop, Cursor or VS Code.

---

## Tools and resource

| Tool / Resource | Description | Key Parameters |
| :--- | :--- | :--- |
| `nexus_memory_bootstrap` | Load a digest of high-importance `GLOBAL` and `PROJECT` memories at session start, up to 700 tokens by default | `scopeId`, `minImportance` (default 7), `maxTokens` (default 700) |
| `nexus_memory_set` | Save or update a scoped memory with redaction and a write receipt (`created`/`updated`/`unchanged`, `redacted`) | `key`, `content`, `scope` (`GLOBAL`/`PROJECT`/`SESSION`/`TASK`, default `PROJECT`), `scopeId`, `type` (`FACT`/`DECISION`/`PREFERENCE`/`CONSTRAINT`/`ARCHITECTURE`), `importance` (1–10), `confidence` (0.1–1), `tags` |
| `nexus_memory_get` | Exact lookup of one active memory by `id` or `key` + `scope` | `id`, `key`, `scope`, `scopeId` |
| `nexus_memory_search` / `nexus_memory_recall` | Keyword search; only matching memories are returned, ranked by query coverage, then importance and recency. `tags` is a filter: only memories with at least one of the given tags are returned | `query`, `scope`, `scopeId`, `type`, `tags`, `minImportance`, `limit` (default 10, max 50) |
| `nexus_memory_list` | List active memories, optionally by scope | `scope`, `scopeId`, `limit` (default 50, max 100) |
| `nexus_memory_delete` | Permanently delete one memory by `id`, or every row (active and archived) with `key` in one scope | `id`, `key`, `scope`, `scopeId` |
| `nexus_session_handoff` | Package the current session into a compacted bundle (capped at 800 tokens) with an 8-character handle | `title`, `summary`, `keyDecisions`, `activeFiles`, `pendingTasks`, `rawContext` (up to 5000 chars, dropped first when over budget), `ttlHours` (1–168, default 24) |
| `nexus_session_resume` | Restore a handoff by handle. Without a handle it uses the last unreleased handle for this project (kept in SQLite), then `.nexus/session_handle.txt`, then the last handle created on this machine | `handle`, `releaseAfterRead` (default `true`) |
| `nexus_memory_consolidate` | Merge duplicate memories, unify tags and archive superseded records | `scope`, `scopeId` |
| `nexus://memory/bootstrap` *(Resource)* | Markdown digest of high-importance `GLOBAL` and `PROJECT` memories | — |

### Files the server writes

* The database: `~/.nexus/nexus-memory.db` (plus `-wal` / `-shm` files). Set the `NEXUS_MEMORY_DB` environment variable (for example in the client's `env` block) to use another path.
* `<project>/.nexus/session_handle.txt` and `<project>/.nexus/history/`: a best-effort copy of the last handoff handle, written to the project folder (MCP root or `cwd`) when it is writable. Add `.nexus/` to your project's `.gitignore`.

---

## Forget / reset

* **Forget one memory**: ask the model to call `nexus_memory_delete` with the memory `id`, or with `key` + `scope` (+ `scopeId`). The rows are deleted from SQLite, not just archived.
* **Reset everything**: stop the MCP client (so the server is not running), then delete the database file and its `-wal` / `-shm` files: `~/.nexus/nexus-memory.db*` by default (`%USERPROFILE%\.nexus\` on Windows), or the path in `NEXUS_MEMORY_DB` if you set it. You can also delete the `.nexus/` folder in each project.
* Memories that were already loaded into a chat were sent to that client's model; deleting them here does not remove them from the client's chat history.

---

## Verification

```bash
pnpm test
```

* **Unit and integration tests** (1.0.3): 46 tests in 2 files passed (0 failed) with Vitest 5. They cover redaction for each pattern family listed above (including JSON, YAML and `.env` forms and some non-secret look-alikes), key and tag redaction, write receipts, scoped CRUD, default-scope isolation for search and list, tag filtering, delete, keyword ranking, the bootstrap and handoff token caps (including CJK text), handoff expiry and release, and resuming without a handle when the project folder is not writable.
* **End to end over stdio** (December 2, 2026, Linux, Node.js 22, pnpm 12): an MCP SDK client started `dist/index.js`, listed the 10 tools, then ran set, get, search (scope and tag filters), delete, handoff and resume; a second client that reports a `file://` root checked that `PROJECT` memories go to that root.
* **Not yet tested by the maintainer**: the Claude Desktop, Cursor and VS Code configs above on a clean machine, MCP roots from those clients, and Windows or macOS.

---

## Acknowledgements

Thanks to the [LINUX DO](https://linux.do/) community for its welcoming space for technical discussion and support for open-source sharing.

---

## License

Licensed under the [Apache-2.0 License](LICENSE).
This is a separate project from Nexus (AGPL-3.0) and WebAgent (GPL-3.0); each repository has its own license.
