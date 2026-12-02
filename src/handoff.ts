import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MemoryStore, type HandoffRecord } from "./store.js";
import { redactSensitiveTokens } from "./sanitizer.js";

export interface CreateHandoffParams {
  title: string;
  summary: string;
  keyDecisions?: string[];
  activeFiles?: string[];
  pendingTasks?: string[];
  rawContext?: string;
  ttlHours?: number; // 1 - 168 (default 24)
}

export interface HandoffPackage {
  handle: string;
  title: string;
  summary: string;
  keyDecisions: string[];
  activeFiles: string[];
  pendingTasks: string[];
  rawContext?: string | null;
  tokenEstimate: number;
  createdAt: number;
  expiresAt: number;
  wakePrompt: string;
  diskHandlePath?: string;
}

export const HANDOFF_TOKEN_BUDGET = 800;

/** Rough token estimate: ~1 token per CJK character, ~4 characters per token otherwise. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  return Math.ceil(cjk + (text.length - cjk) / 4);
}

function truncateToTokens(text: string, maxTokens: number): string {
  if (estimateTokens(text) <= maxTokens) return text;
  const marker = " …[compacted]";
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateTokens(text.slice(0, mid)) + 4 <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo).trimEnd() + marker;
}

interface HandoffParts {
  title: string;
  summary: string;
  keyDecisions: string[];
  activeFiles: string[];
  pendingTasks: string[];
  rawContext: string | null;
}

function partsTokens(p: HandoffParts): number {
  return (
    estimateTokens(p.title) +
    estimateTokens(p.summary) +
    p.keyDecisions.reduce((n, x) => n + estimateTokens(x) + 1, 0) +
    p.activeFiles.reduce((n, x) => n + estimateTokens(x) + 1, 0) +
    p.pendingTasks.reduce((n, x) => n + estimateTokens(x) + 1, 0) +
    estimateTokens(p.rawContext || "")
  );
}

/**
 * Deterministically shrink a handoff so the whole package stays within the token budget.
 * Order of sacrifice: raw context, list lengths, long list items, then the summary.
 */
export function compactHandoff(input: HandoffParts, budget = HANDOFF_TOKEN_BUDGET): HandoffParts {
  const p: HandoffParts = {
    title: truncateToTokens(input.title, 40),
    summary: input.summary,
    keyDecisions: input.keyDecisions.slice(0, 8).map((x) => truncateToTokens(x, 60)),
    activeFiles: input.activeFiles.slice(0, 12).map((x) => truncateToTokens(x, 30)),
    pendingTasks: input.pendingTasks.slice(0, 10).map((x) => truncateToTokens(x, 60)),
    rawContext: input.rawContext,
  };
  if (partsTokens(p) <= budget) return p;

  if (p.rawContext) {
    const room = budget - partsTokens({ ...p, rawContext: null });
    p.rawContext = room > 50 ? truncateToTokens(p.rawContext, room) : null;
    if (partsTokens(p) <= budget) return p;
  }

  // Reserve at least a third of the budget for the summary, shrink lists to fit the rest.
  const listBudget = Math.floor(budget * 0.5);
  const shrinkList = (list: string[], each: number) => list.map((x) => truncateToTokens(x, each));
  for (const each of [40, 25, 15]) {
    const listTokens = partsTokens({ ...p, title: "", summary: "", rawContext: null });
    if (listTokens <= listBudget) break;
    p.keyDecisions = shrinkList(p.keyDecisions, each);
    p.pendingTasks = shrinkList(p.pendingTasks, each);
  }
  while (partsTokens({ ...p, title: "", summary: "", rawContext: null }) > listBudget) {
    if (p.keyDecisions.length > 3) p.keyDecisions.pop();
    else if (p.pendingTasks.length > 3) p.pendingTasks.pop();
    else if (p.activeFiles.length > 4) p.activeFiles.pop();
    else break;
  }

  const summaryRoom = budget - partsTokens({ ...p, summary: "" });
  p.summary = truncateToTokens(p.summary, Math.max(20, summaryRoom));
  return p;
}

const LAST_HANDLE_KEY = "last_handoff_handle";

export class HandoffService {
  /**
   * @param projectDir returns the project directory used for the best-effort
   *   `.nexus/session_handle.txt` file and for the per-project "last handle" (MCP root, else cwd).
   */
  constructor(
    private readonly store: MemoryStore,
    private readonly projectDir: () => string = () => process.cwd()
  ) {}

  /**
   * Package current conversation state into a compact handoff package with an 8-char handle.
   */
  createHandoff(params: CreateHandoffParams): HandoffPackage {
    this.cleanupExpired();

    const handle = `nx-${crypto.randomBytes(4).toString("hex")}`;
    const title = redactSensitiveTokens(params.title.trim());
    const rawSummary = redactSensitiveTokens(params.summary.trim());

    const keyDecisions = (params.keyDecisions || [])
      .map((d) => redactSensitiveTokens(String(d).trim()))
      .filter(Boolean);

    const activeFiles = (params.activeFiles || [])
      .map((f) => redactSensitiveTokens(String(f).trim()))
      .filter(Boolean);

    const pendingTasks = (params.pendingTasks || [])
      .map((t) => redactSensitiveTokens(String(t).trim()))
      .filter(Boolean);

    const rawContext = params.rawContext
      ? redactSensitiveTokens(params.rawContext.slice(0, 5000).trim())
      : null;

    const ttlHours = Math.max(1, Math.min(168, params.ttlHours || 24));
    const now = Date.now();
    const expiresAt = now + ttlHours * 3600 * 1000;

    // Enforce the token budget on the stored package
    const compact = compactHandoff({ title, summary: rawSummary, keyDecisions, activeFiles, pendingTasks, rawContext });
    const tokenEstimate = partsTokens(compact);

    this.store.db
      .prepare(`
        INSERT INTO session_handoffs (handle, title, summary, key_decisions, active_files, pending_tasks, raw_context, token_count, created_at, expires_at, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')
      `)
      .run(
        handle,
        compact.title,
        compact.summary,
        JSON.stringify(compact.keyDecisions),
        JSON.stringify(compact.activeFiles),
        JSON.stringify(compact.pendingTasks),
        compact.rawContext,
        tokenEstimate,
        now,
        expiresAt
      );

    const wakePrompt = `Nexus handoff handle: ${handle} (${compact.title}). Call nexus_session_resume to load the context and continue.`;

    // Remember the last handle in SQLite (always works), both per project and globally.
    const projectDir = this.projectDir();
    this.store.setState(LAST_HANDLE_KEY, handle);
    this.store.setState(`${LAST_HANDLE_KEY}:${projectDir}`, handle);

    // Best effort: also write it to <project>/.nexus/session_handle.txt
    let diskHandlePath: string | undefined;
    try {
      const nexusDir = path.join(projectDir, ".nexus");
      if (!fs.existsSync(nexusDir)) {
        fs.mkdirSync(nexusDir, { recursive: true });
      }
      const filePath = path.join(nexusDir, "session_handle.txt");
      fs.writeFileSync(filePath, handle, "utf-8");
      diskHandlePath = filePath;
    } catch {
      // Ignored if the project directory is not writable; the handle is still in SQLite.
    }

    return {
      handle,
      title: compact.title,
      summary: compact.summary,
      keyDecisions: compact.keyDecisions,
      activeFiles: compact.activeFiles,
      pendingTasks: compact.pendingTasks,
      rawContext: compact.rawContext,
      tokenEstimate,
      createdAt: now,
      expiresAt,
      wakePrompt,
      diskHandlePath,
    };
  }

  /**
   * Resume/Load a session handoff by handle.
   * If handle is omitted, uses (in order) the last handle saved in SQLite for this project,
   * <project>/.nexus/session_handle.txt, then the last handle created on this machine.
   */
  resumeHandoff(handle?: string, releaseAfterRead = true): {
    success: boolean;
    handle: string;
    title: string;
    summary: string;
    keyDecisions: string[];
    activeFiles: string[];
    pendingTasks: string[];
    rawContext?: string | null;
    tokenBudgetCap: string;
    released: boolean;
    message: string;
  } {
    let targetHandle = handle?.trim();
    const projectDir = this.projectDir();

    if (!targetHandle) {
      targetHandle = this.store.getState(`${LAST_HANDLE_KEY}:${projectDir}`) || undefined;
    }
    if (!targetHandle) {
      try {
        const localHandleFile = path.join(projectDir, ".nexus", "session_handle.txt");
        if (fs.existsSync(localHandleFile)) {
          targetHandle = fs.readFileSync(localHandleFile, "utf-8").trim() || undefined;
        }
      } catch {}
    }
    if (!targetHandle) {
      targetHandle = this.store.getState(LAST_HANDLE_KEY) || undefined;
    }

    if (!targetHandle) {
      throw new Error("Missing handoff handle, and no unreleased handoff is recorded. Pass the handle from the wake prompt.");
    }

    const row = this.store.db
      .prepare("SELECT * FROM session_handoffs WHERE handle = ?")
      .get(targetHandle) as HandoffRecord | undefined;

    if (!row) {
      throw new Error(`Session handoff handle '${targetHandle}' not found.`);
    }

    if (row.status === "ARCHIVED") {
      throw new Error(
        `Session handoff handle '${targetHandle}' was already resumed and released. Create a new handoff, or resume with releaseAfterRead=false to keep a handle reusable.`
      );
    }

    if (row.expires_at < Date.now()) {
      throw new Error(`Session handoff handle '${targetHandle}' has expired at ${new Date(row.expires_at).toISOString()}.`);
    }

    // Update access stats
    this.store.db
      .prepare(`
        UPDATE session_handoffs
        SET accessed_at = ?, access_count = access_count + 1, status = ?
        WHERE handle = ?
      `)
      .run(Date.now(), releaseAfterRead ? "ARCHIVED" : row.status, targetHandle);

    // Older rows may predate budget enforcement; compact again on the way out.
    const compact = compactHandoff({
      title: row.title,
      summary: row.summary,
      keyDecisions: JSON.parse(row.key_decisions || "[]"),
      activeFiles: JSON.parse(row.active_files || "[]"),
      pendingTasks: JSON.parse(row.pending_tasks || "[]"),
      rawContext: row.raw_context,
    });

    // Handle release: forget it as "last handle" and archive the file copy
    if (releaseAfterRead) {
      this.store.clearStateValue(LAST_HANDLE_KEY, targetHandle);
      try {
        const handleFilePath = path.join(projectDir, ".nexus", "session_handle.txt");
        if (fs.existsSync(handleFilePath) && fs.readFileSync(handleFilePath, "utf-8").trim() === targetHandle) {
          const archiveDir = path.join(projectDir, ".nexus", "history");
          if (!fs.existsSync(archiveDir)) {
            fs.mkdirSync(archiveDir, { recursive: true });
          }
          fs.writeFileSync(
            path.join(archiveDir, `${targetHandle}_resumed_${Date.now()}.txt`),
            targetHandle,
            "utf-8"
          );
          fs.writeFileSync(handleFilePath, "", "utf-8");
        }
      } catch {}
    }

    return {
      success: true,
      handle: row.handle,
      title: compact.title,
      summary: compact.summary,
      keyDecisions: compact.keyDecisions,
      activeFiles: compact.activeFiles,
      pendingTasks: compact.pendingTasks,
      rawContext: compact.rawContext,
      tokenBudgetCap: "< 800 tokens",
      released: releaseAfterRead,
      message: releaseAfterRead
        ? "Successfully resumed session context. Handle released and archived."
        : "Successfully resumed session context.",
    };
  }

  /**
   * List active or expired handoff packages.
   */
  listHandoffs(includeExpired = false): Array<{
    handle: string;
    title: string;
    tokenCount: number;
    createdAt: number;
    expiresAt: number;
    isExpired: boolean;
    status: string;
  }> {
    const now = Date.now();
    const rows = this.store.db
      .prepare("SELECT * FROM session_handoffs ORDER BY created_at DESC LIMIT 50")
      .all() as HandoffRecord[];

    return rows
      .filter((r) => includeExpired || r.expires_at > now)
      .map((r) => ({
        handle: r.handle,
        title: r.title,
        tokenCount: r.token_count,
        createdAt: r.created_at,
        expiresAt: r.expires_at,
        isExpired: r.expires_at <= now,
        status: r.status,
      }));
  }

  private cleanupExpired(): void {
    const expiredCutoff = Date.now() - 7 * 24 * 3600 * 1000; // delete after 7 days
    this.store.db
      .prepare("DELETE FROM session_handoffs WHERE expires_at < ?")
      .run(expiredCutoff);
  }
}
