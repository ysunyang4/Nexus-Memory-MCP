#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { RootsListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { MemoryStore } from "./store.js";
import { MemoryService, type MemoryScope, type MemoryType } from "./memory.js";
import { HandoffService } from "./handoff.js";

export const VERSION = "1.0.3";

// ------------------------------------------------------------
// Default PROJECT scope: the client's first MCP root (file://), else process.cwd().
// Roots are fetched lazily before each tool call and cached until the client sends
// notifications/roots/list_changed.
// ------------------------------------------------------------
let rootsChecked = false;
let rootScope: string | undefined;

function defaultScopeId(): string {
  return rootScope ?? process.cwd();
}

function defaultScopeSource(): "roots" | "cwd" {
  return rootScope ? "roots" : "cwd";
}

// Initialize services
const store = new MemoryStore();
const memoryService = new MemoryService(store, defaultScopeId);
const handoffService = new HandoffService(store, defaultScopeId);

// Create MCP Server
const server = new McpServer(
  {
    name: "nexus-memory-mcp",
    version: VERSION,
  },
  {
    instructions:
      "At the start of a new session, call `nexus_memory_bootstrap` (or read resource `nexus://memory/bootstrap`) once to inject high-importance GLOBAL and PROJECT memories (<700 tokens). Use `nexus_memory_get` for exact key/id lookup, `nexus_memory_recall` or `nexus_memory_search` for keyword search, and `nexus_memory_set` to persist durable facts, preferences, or architectural decisions (returns explicit write receipt). Use `nexus_memory_delete` when the user asks to forget something.",
  }
);

async function refreshRoots(): Promise<void> {
  if (rootsChecked) return;
  rootsChecked = true;
  rootScope = undefined;
  if (!server.server.getClientCapabilities()?.roots) return;
  try {
    const res = await server.server.listRoots(undefined, { timeout: 5000 });
    const first = res.roots.find((r) => r.uri.startsWith("file://"));
    if (first) rootScope = fileURLToPath(first.uri);
  } catch (err: any) {
    console.error(`[Nexus Memory MCP] roots/list failed, using cwd as PROJECT scope: ${err?.message ?? err}`);
  }
}

server.server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
  rootsChecked = false;
});

// ============================================================
// 1. Tool: nexus_memory_set
// ============================================================
server.registerTool(
  "nexus_memory_set",
  {
    description: "Save or update a scoped persistent memory (Global, Project, Session, Task) with automatic secret redaction and conflict resolution.",
    inputSchema: {
      key: z.string().describe("Unique identifier for this memory item (e.g. 'auth_architecture', 'db_choice', 'user_preference')"),
      content: z.string().describe("Detailed knowledge, decision, or fact to store"),
      type: z.enum(["FACT", "DECISION", "PREFERENCE", "CONSTRAINT", "ARCHITECTURE"]).optional().describe("Category of memory (default: 'FACT')"),
      scope: z.enum(["GLOBAL", "PROJECT", "SESSION", "TASK"]).optional().describe("Scope boundary (default: 'PROJECT')"),
      scopeId: z.string().optional().describe("Project ID or path for PROJECT/SESSION/TASK scope. Default: the client's first MCP root, else the server's working directory"),
      importance: z.number().min(1).max(10).optional().describe("Importance rating from 1 (trivial) to 10 (critical), default: 5"),
      confidence: z.number().min(0.1).max(1.0).optional().describe("Confidence score from 0.1 to 1.0 (default: 1.0)"),
      tags: z.array(z.string()).optional().describe("Optional tags (lowercased); search can filter by them"),
    },
  },
  async (args) => {
    await refreshRoots();
    try {
      const entry = memoryService.setMemory({
        key: args.key,
        content: args.content,
        type: args.type as MemoryType | undefined,
        scope: args.scope as MemoryScope | undefined,
        scopeId: args.scopeId,
        importance: args.importance,
        confidence: args.confidence,
        tags: args.tags,
      });

      const receipt = entry.receipt;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: true,
                message: `Memory '${entry.key}' ${receipt?.action || "saved"} (Scope: ${entry.scope}, Version: ${entry.version}, Redacted: ${receipt?.redacted ? `yes (${receipt.redactedCount})` : "no"})`,
                receipt,
                memory: entry,
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to save memory: ${err.message}` }],
      };
    }
  }
);

// ============================================================
// 2. Tool: nexus_memory_recall
// ============================================================
server.registerTool(
  "nexus_memory_recall",
  {
    description: "Recall and rank memories based on query keyword matching, scope isolation, importance weighting, and recency.",
    inputSchema: {
      query: z.string().optional().describe("Search keyword or phrase to match against keys and contents"),
      scope: z.enum(["GLOBAL", "PROJECT", "SESSION", "TASK"]).optional().describe("Filter by scope. PROJECT/SESSION/TASK without scopeId search the default scope (MCP root, else cwd). Omit to search all scopes"),
      scopeId: z.string().optional().describe("Filter by specific scopeId/project path"),
      type: z.enum(["FACT", "DECISION", "PREFERENCE", "CONSTRAINT", "ARCHITECTURE"]).optional().describe("Filter by memory type"),
      tags: z.array(z.string()).optional().describe("Filter: only memories that carry at least one of these tags (matches also rank higher)"),
      minImportance: z.number().min(1).max(10).optional().describe("Minimum importance score filter"),
      limit: z.number().min(1).max(50).optional().describe("Maximum number of results to return (default: 10)"),
    },
  },
  async (args) => {
    await refreshRoots();
    try {
      const result = memoryService.recallMemories({
        query: args.query,
        scope: args.scope as MemoryScope | undefined,
        scopeId: args.scopeId,
        type: args.type as MemoryType | undefined,
        tags: args.tags,
        minImportance: args.minImportance,
        limit: args.limit,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: true,
                count: result.total,
                memories: result.memories,
                reasoning: result.reasoning,
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to recall memories: ${err.message}` }],
      };
    }
  }
);

// ============================================================
// 3. Tool: nexus_memory_list
// ============================================================
server.registerTool(
  "nexus_memory_list",
  {
    description: "List active memories with optional scope filter.",
    inputSchema: {
      scope: z.enum(["GLOBAL", "PROJECT", "SESSION", "TASK"]).optional().describe("Scope filter. PROJECT/SESSION/TASK without scopeId list the default scope. Omit to list all"),
      scopeId: z.string().optional().describe("Project path or scope identifier"),
      limit: z.number().min(1).max(100).optional().describe("Maximum items to list (default: 50)"),
    },
  },
  async (args) => {
    await refreshRoots();
    try {
      const memories = memoryService.listMemories({
        scope: args.scope as MemoryScope | undefined,
        scopeId: args.scopeId,
        limit: args.limit,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: true,
                count: memories.length,
                memories,
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to list memories: ${err.message}` }],
      };
    }
  }
);

// ============================================================
// 4. Tool: nexus_session_handoff
// ============================================================
server.registerTool(
  "nexus_session_handoff",
  {
    description: "Package current task context into a compact handoff bundle with an 8-char handle (nx-xxxxxxxx) for cross-session and cross-model continuity (<800 tokens).",
    inputSchema: {
      title: z.string().describe("Descriptive title of the milestone or session phase"),
      summary: z.string().describe("Structured summary of completed work, current state, and key takeaways"),
      keyDecisions: z.array(z.string()).optional().describe("Crucial design, architectural, or technical decisions made"),
      activeFiles: z.array(z.string()).optional().describe("Key files modified or required for the next phase"),
      pendingTasks: z.array(z.string()).optional().describe("Next actionable steps for the next AI/session"),
      rawContext: z.string().max(5000).optional().describe("Optional compact error snippets or code references (up to 5000 chars)"),
      ttlHours: z.number().min(1).max(168).optional().describe("Hours until this handoff handle expires (1-168, default: 24)"),
    },
  },
  async (args) => {
    await refreshRoots();
    try {
      const handoff = handoffService.createHandoff({
        title: args.title,
        summary: args.summary,
        keyDecisions: args.keyDecisions,
        activeFiles: args.activeFiles,
        pendingTasks: args.pendingTasks,
        rawContext: args.rawContext,
        ttlHours: args.ttlHours,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: true,
                message: "Session handoff package created successfully.",
                handle: handoff.handle,
                title: handoff.title,
                tokenEstimate: handoff.tokenEstimate,
                wakePrompt: handoff.wakePrompt,
                diskHandlePath: handoff.diskHandlePath ?? null,
                note: handoff.diskHandlePath
                  ? "Handle saved in SQLite and in the project .nexus folder."
                  : "Handle saved in SQLite (the project .nexus folder was not writable). nexus_session_resume without a handle will still find it.",
                expiresAt: new Date(handoff.expiresAt).toISOString(),
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to create session handoff: ${err.message}` }],
      };
    }
  }
);

// ============================================================
// 5. Tool: nexus_session_resume
// ============================================================
server.registerTool(
  "nexus_session_resume",
  {
    description: "Resume and inject prior session context using a handoff handle (or the last unreleased handle when omitted).",
    inputSchema: {
      handle: z.string().optional().describe("The handle (e.g. nx-a1b2c3d4). If omitted: the last unreleased handle for this project (SQLite), then .nexus/session_handle.txt, then the last handle created on this machine"),
      releaseAfterRead: z.boolean().optional().describe("Whether to archive the handle after reading to prevent token duplication (default: true)"),
    },
  },
  async (args) => {
    await refreshRoots();
    try {
      const result = handoffService.resumeHandoff(args.handle, args.releaseAfterRead ?? true);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to resume session handoff: ${err.message}` }],
      };
    }
  }
);

// ============================================================
// 6. Tool: nexus_memory_consolidate
// ============================================================
server.registerTool(
  "nexus_memory_consolidate",
  {
    description: "Consolidate duplicate or conflicting active memories across a given scope into canonical records.",
    inputSchema: {
      scope: z.enum(["GLOBAL", "PROJECT", "SESSION", "TASK"]).optional().describe("Scope boundary to consolidate (default: 'PROJECT')"),
      scopeId: z.string().optional().describe("Project path or scope identifier"),
    },
  },
  async (args) => {
    await refreshRoots();
    try {
      const result = memoryService.consolidate(
        (args.scope as MemoryScope) || "PROJECT",
        args.scopeId
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: true,
                message: `Consolidated ${result.consolidatedCount} entries, superseded ${result.supersededCount} duplicates.`,
                activeTotal: result.activeTotal,
                details: result.details,
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to consolidate memories: ${err.message}` }],
      };
    }
  }
);

// ============================================================
// 7. Tool: nexus_memory_bootstrap (Session Start Digest)
// ============================================================
server.registerTool(
  "nexus_memory_bootstrap",
  {
    description: "Load a compact (<700 tokens) digest of high-importance GLOBAL and current PROJECT memories at the start of a session.",
    inputSchema: {
      scopeId: z.string().optional().describe("Target project path or scope ID (default: the client's first MCP root, else the server's working directory)"),
      minImportance: z.number().min(1).max(10).optional().describe("Minimum importance threshold (default: 7)"),
      maxTokens: z.number().min(100).max(2000).optional().describe("Token budget cap for the digest (default: 700)"),
    },
  },
  async (args) => {
    await refreshRoots();
    try {
      const summary = memoryService.getBootstrapSummary({
        scopeId: args.scopeId,
        minImportance: args.minImportance,
        maxTokens: args.maxTokens,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ success: true, ...summary, scopeSource: args.scopeId ? "argument" : defaultScopeSource() }, null, 2),
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to bootstrap memories: ${err.message}` }],
      };
    }
  }
);

// ============================================================
// 8. Tool: nexus_memory_get (Exact Key or ID Lookup)
// ============================================================
server.registerTool(
  "nexus_memory_get",
  {
    description: "Get a single active memory by exact `id` or by `key` + `scope`.",
    inputSchema: {
      id: z.string().optional().describe("Exact memory ID (e.g. mem_...)"),
      key: z.string().optional().describe("Exact memory key (used when id is omitted)"),
      scope: z.enum(["GLOBAL", "PROJECT", "SESSION", "TASK"]).optional().describe("Scope boundary (default: 'PROJECT')"),
      scopeId: z.string().optional().describe("Project path or scope identifier"),
    },
  },
  async (args) => {
    await refreshRoots();
    try {
      if (!args.id && !args.key) {
        return {
          isError: true,
          content: [{ type: "text", text: "Either `id` or `key` must be provided." }],
        };
      }
      const entry = args.id
        ? memoryService.getMemory(args.id)
        : memoryService.getMemoryByKey(args.key!, (args.scope as MemoryScope) || "PROJECT", args.scopeId);

      if (!entry) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ success: true, found: false, memory: null }, null, 2),
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ success: true, found: true, memory: entry }, null, 2),
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to get memory: ${err.message}` }],
      };
    }
  }
);

// ============================================================
// 9. Tool: nexus_memory_search (Alias for nexus_memory_recall)
// ============================================================
server.registerTool(
  "nexus_memory_search",
  {
    description: "Search and rank memories by keyword, scope, type, or tags (alias of nexus_memory_recall).",
    inputSchema: {
      query: z.string().optional().describe("Search keyword or phrase to match against keys and contents"),
      scope: z.enum(["GLOBAL", "PROJECT", "SESSION", "TASK"]).optional().describe("Filter by scope. PROJECT/SESSION/TASK without scopeId search the default scope (MCP root, else cwd). Omit to search all scopes"),
      scopeId: z.string().optional().describe("Filter by specific scopeId/project path"),
      type: z.enum(["FACT", "DECISION", "PREFERENCE", "CONSTRAINT", "ARCHITECTURE"]).optional().describe("Filter by memory type"),
      tags: z.array(z.string()).optional().describe("Filter: only memories that carry at least one of these tags (matches also rank higher)"),
      minImportance: z.number().min(1).max(10).optional().describe("Minimum importance score filter"),
      limit: z.number().min(1).max(50).optional().describe("Maximum number of results to return (default: 10)"),
    },
  },
  async (args) => {
    await refreshRoots();
    try {
      const result = memoryService.recallMemories({
        query: args.query,
        scope: args.scope as MemoryScope | undefined,
        scopeId: args.scopeId,
        type: args.type as MemoryType | undefined,
        tags: args.tags,
        minImportance: args.minImportance,
        limit: args.limit,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: true,
                count: result.total,
                memories: result.memories,
                reasoning: result.reasoning,
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to search memories: ${err.message}` }],
      };
    }
  }
);

// ============================================================
// 10. Tool: nexus_memory_delete (Forget)
// ============================================================
server.registerTool(
  "nexus_memory_delete",
  {
    description:
      "Permanently delete a memory by exact `id`, or every row (active and archived) with `key` in one scope. Use when the user asks to forget something.",
    inputSchema: {
      id: z.string().optional().describe("Exact memory ID (e.g. mem_...)"),
      key: z.string().optional().describe("Exact memory key (used when id is omitted)"),
      scope: z.enum(["GLOBAL", "PROJECT", "SESSION", "TASK"]).optional().describe("Scope of the key (default: 'PROJECT')"),
      scopeId: z.string().optional().describe("Project path or scope identifier (default: MCP root, else cwd)"),
    },
  },
  async (args) => {
    await refreshRoots();
    try {
      if (!args.id && !args.key) {
        return {
          isError: true,
          content: [{ type: "text", text: "Either `id` or `key` must be provided." }],
        };
      }
      const result = args.id
        ? (() => {
            const ok = memoryService.deleteMemory(args.id!);
            return { deleted: ok ? 1 : 0, ids: ok ? [args.id!] : [] };
          })()
        : memoryService.deleteMemoryByKey(args.key!, (args.scope as MemoryScope) || "PROJECT", args.scopeId);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: true,
                deleted: result.deleted,
                ids: result.ids,
                ...("scopeId" in result ? { scopeId: result.scopeId } : {}),
                message: result.deleted > 0 ? `Deleted ${result.deleted} memory row(s).` : "No matching memory found.",
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Failed to delete memory: ${err.message}` }],
      };
    }
  }
);

// ============================================================
// Resource: nexus://memory/bootstrap
// ============================================================
server.registerResource(
  "memory-bootstrap",
  "nexus://memory/bootstrap",
  {
    description: "Compact session-start digest of high-importance GLOBAL and PROJECT memories.",
    mimeType: "text/markdown",
  },
  async (uri) => {
    await refreshRoots();
    const summary = memoryService.getBootstrapSummary();
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: summary.digest,
        },
      ],
    };
  }
);

// Start server on stdio transport
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Log startup info to stderr (never stdout, so stdio JSON-RPC remains clean)
  console.error("[Nexus Memory MCP] Server initialized and listening on stdio.");
}

main().catch((err) => {
  console.error("[Nexus Memory MCP] Fatal error starting server:", err);
  process.exit(1);
});
