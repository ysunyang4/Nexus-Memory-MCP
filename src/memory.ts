import crypto from "node:crypto";
import { MemoryStore, type MemoryRecord } from "./store.js";
import { redactSensitiveTokens, redactSensitiveTokensWithStats } from "./sanitizer.js";
import { estimateTokens } from "./handoff.js";

export type MemoryScope = "GLOBAL" | "PROJECT" | "SESSION" | "TASK";
export type MemoryType = "FACT" | "DECISION" | "PREFERENCE" | "CONSTRAINT" | "ARCHITECTURE";

export interface SetMemoryParams {
  id?: string;
  key: string;
  content: string;
  type?: MemoryType;
  scope?: MemoryScope;
  scopeId?: string;
  importance?: number; // 1 - 10
  confidence?: number; // 0.0 - 1.0
  tags?: string[];
}

export interface RecallMemoryParams {
  query?: string;
  scope?: MemoryScope;
  scopeId?: string;
  type?: MemoryType;
  tags?: string[];
  minImportance?: number;
  limit?: number;
}

export interface MemoryWriteReceipt {
  action: "created" | "updated" | "unchanged";
  previousVersion: number | null;
  redacted: boolean;
  redactedCount: number;
}

export interface MemoryEntry {
  id: string;
  key: string;
  content: string;
  type: MemoryType;
  scope: MemoryScope;
  scopeId?: string;
  importance: number;
  confidence: number;
  tags: string[];
  relations: {
    conflictsWith?: string[];
    supersedes?: string[];
  };
  version: number;
  status: string;
  createdAt: number;
  updatedAt: number;
  receipt?: MemoryWriteReceipt;
}

/** Returns the scope id used for PROJECT/SESSION/TASK memories when the caller gives none. */
export type DefaultScopeProvider = () => string;

export class MemoryService {
  constructor(
    private readonly store: MemoryStore,
    private readonly defaultScopeId: DefaultScopeProvider = () => process.cwd()
  ) {}

  /**
   * Resolve the scope id for a scope: an explicit scopeId wins; GLOBAL has none;
   * PROJECT/SESSION/TASK fall back to the default scope (MCP root, else cwd).
   */
  resolveScopeId(scope: MemoryScope, scopeId?: string): string | null {
    if (scopeId) return scopeId;
    return scope === "GLOBAL" ? null : this.defaultScopeId();
  }

  /**
   * Set or update a scoped memory entry.
   */
  setMemory(params: SetMemoryParams): MemoryEntry {
    const scope: MemoryScope = params.scope || "PROJECT";
    const scopeId = this.resolveScopeId(scope, params.scopeId);
    const keyRedaction = redactSensitiveTokensWithStats(params.key.trim());
    const cleanKey = keyRedaction.sanitized;
    const contentRedaction = redactSensitiveTokensWithStats(params.content.trim());
    const cleanContent = contentRedaction.sanitized;
    const type: MemoryType = params.type || "FACT";
    const importance = Math.max(1, Math.min(10, params.importance ?? 5));
    const confidence = Math.max(0.1, Math.min(1.0, params.confidence ?? 1.0));
    let tagRedactions = 0;
    const tags = Array.from(
      new Set(
        (params.tags || [])
          .map((t) => {
            const r = redactSensitiveTokensWithStats(t.trim());
            tagRedactions += r.redactedCount;
            return r.sanitized.toLowerCase();
          })
          .filter(Boolean)
      )
    );
    const redactedCount = keyRedaction.redactedCount + contentRedaction.redactedCount + tagRedactions;
    const redaction = { redacted: redactedCount > 0, redactedCount };

    // Look for existing memory with the same key & scope
    const existing = this.getMemoryByKey(cleanKey, scope, scopeId || undefined);
    const now = Date.now();

    if (existing) {
      const mergedTags = tags.length ? tags : existing.tags;
      const isUnchanged =
        existing.content === cleanContent &&
        existing.type === type &&
        existing.importance === importance &&
        existing.confidence === confidence &&
        JSON.stringify(mergedTags) === JSON.stringify(existing.tags);

      if (isUnchanged) {
        return {
          ...existing,
          receipt: {
            action: "unchanged",
            previousVersion: existing.version,
            redacted: redaction.redacted,
            redactedCount: redaction.redactedCount,
          },
        };
      }

      const nextVersion = existing.version + 1;

      this.store.db
        .prepare(`
          UPDATE memories
          SET content = ?, type = ?, importance = ?, confidence = ?, tags = ?, version = ?, updated_at = ?, status = 'ACTIVE'
          WHERE id = ?
        `)
        .run(
          cleanContent,
          type,
          importance,
          confidence,
          JSON.stringify(mergedTags),
          nextVersion,
          now,
          existing.id
        );

      return {
        ...existing,
        content: cleanContent,
        type,
        importance,
        confidence,
        tags: mergedTags,
        version: nextVersion,
        updatedAt: now,
        receipt: {
          action: "updated",
          previousVersion: existing.version,
          redacted: redaction.redacted,
          redactedCount: redaction.redactedCount,
        },
      };
    }

    const id = params.id || `mem_${crypto.randomUUID()}`;
    const relations = { conflictsWith: [], supersedes: [] };

    this.store.db
      .prepare(`
        INSERT INTO memories (id, key, content, type, scope, scope_id, importance, confidence, tags, relations, status, version, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 1, ?, ?)
      `)
      .run(
        id,
        cleanKey,
        cleanContent,
        type,
        scope,
        scopeId,
        importance,
        confidence,
        JSON.stringify(tags),
        JSON.stringify(relations),
        now,
        now
      );

    return {
      id,
      key: cleanKey,
      content: cleanContent,
      type,
      scope,
      scopeId: scopeId || undefined,
      importance,
      confidence,
      tags,
      relations,
      version: 1,
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
      receipt: {
        action: "created",
        previousVersion: null,
        redacted: redaction.redacted,
        redactedCount: redaction.redactedCount,
      },
    };
  }

  /**
   * Get a memory by ID.
   */
  getMemory(id: string): MemoryEntry | null {
    const row = this.store.db
      .prepare("SELECT * FROM memories WHERE id = ?")
      .get(id) as MemoryRecord | undefined;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Get a memory by key, scope, and optional scopeId.
   */
  getMemoryByKey(key: string, scope: MemoryScope = "PROJECT", scopeId?: string): MemoryEntry | null {
    key = redactSensitiveTokens(key.trim());
    const targetScopeId = this.resolveScopeId(scope, scopeId);
    const query = targetScopeId !== null
      ? "SELECT * FROM memories WHERE key = ? AND scope = ? AND scope_id = ? AND status = 'ACTIVE' LIMIT 1"
      : "SELECT * FROM memories WHERE key = ? AND scope = ? AND status = 'ACTIVE' LIMIT 1";

    const row = (targetScopeId !== null
      ? this.store.db.prepare(query).get(key, scope, targetScopeId)
      : this.store.db.prepare(query).get(key, scope)) as MemoryRecord | undefined;

    return row ? this.mapRow(row) : null;
  }

  /**
   * Recall memories with multi-attribute scoring and transparent reasoning.
   */
  recallMemories(params: RecallMemoryParams): {
    memories: MemoryEntry[];
    total: number;
    reasoning: string[];
  } {
    const limit = Math.max(1, Math.min(50, params.limit || 10));
    // PROJECT/SESSION/TASK without a scopeId use the same default scope as get/set.
    const targetScopeId = params.scope ? this.resolveScopeId(params.scope, params.scopeId) : params.scopeId ?? null;

    let sql = "SELECT * FROM memories WHERE status = 'ACTIVE'";
    const conditions: string[] = [];
    const bindings: any[] = [];

    if (params.scope) {
      conditions.push("scope = ?");
      bindings.push(params.scope);
    }
    if (targetScopeId !== null) {
      conditions.push("scope_id = ?");
      bindings.push(targetScopeId);
    }
    if (params.type) {
      conditions.push("type = ?");
      bindings.push(params.type);
    }
    if (params.minImportance) {
      conditions.push("importance >= ?");
      bindings.push(params.minImportance);
    }

    if (conditions.length > 0) {
      sql += " AND " + conditions.join(" AND ");
    }

    const rows = this.store.db.prepare(sql).all(...bindings) as MemoryRecord[];
    const entries = rows.map((r) => this.mapRow(r));

    // Keyword & Tag Matching Scoring
    // A query is split into terms (ASCII words + CJK bigrams). When a query is given, only
    // memories that match at least one term are returned, ranked by how much of the query
    // they cover first and by importance second.
    const queryTerms = tokenizeQuery(params.query);
    const tagFilters = (params.tags || []).map((t) => t.trim().toLowerCase()).filter(Boolean);

    const scored = entries
      .map((entry) => {
        let score = entry.importance * 2 * entry.confidence;
        let matched = 0;

        if (queryTerms.length > 0) {
          const keyLower = entry.key.toLowerCase();
          const haystack = `${keyLower}\n${entry.content.toLowerCase()}\n${entry.tags.join(" ")}`;
          for (const term of queryTerms) {
            if (haystack.includes(term)) {
              matched += 1;
              if (keyLower.includes(term)) score += 5;
            }
          }
          score += (matched / queryTerms.length) * 100;
        }

        let matchedTagCount = 0;
        if (tagFilters.length > 0) {
          matchedTagCount = tagFilters.filter((t) => entry.tags.includes(t)).length;
          score += matchedTagCount * 10;
        }

        // Small recency bonus (last 24 hours gets up to +3)
        const ageHours = (Date.now() - entry.updatedAt) / (1000 * 3600);
        if (ageHours < 24) score += Math.max(0, 3 - ageHours / 8);

        return { entry, score, matched, matchedTagCount };
      })
      // A query keeps memories that match at least one term; tags keep memories that carry
      // at least one of the given tags (any-of). Both apply when both are given.
      .filter((s) => queryTerms.length === 0 || s.matched > 0)
      .filter((s) => tagFilters.length === 0 || s.matchedTagCount > 0);

    scored.sort((a, b) => b.score - a.score);
    const selected = scored.slice(0, limit).map((s) => s.entry);

    const reasoning = selected.map(
      (m) => `Recalled [${m.type}] '${m.key}' (Scope: ${m.scope}, Importance: ${m.importance}, Conf: ${m.confidence})`
    );

    return {
      memories: selected,
      total: selected.length,
      reasoning,
    };
  }

  /**
   * List memories with optional filtering.
   */
  listMemories(params?: { scope?: MemoryScope; scopeId?: string; limit?: number }): MemoryEntry[] {
    const limit = Math.max(1, Math.min(100, params?.limit || 50));
    let sql = "SELECT * FROM memories WHERE status = 'ACTIVE'";
    const bindings: any[] = [];

    if (params?.scope) {
      sql += " AND scope = ?";
      bindings.push(params.scope);
    }
    const targetScopeId = params?.scope ? this.resolveScopeId(params.scope, params.scopeId) : params?.scopeId ?? null;
    if (targetScopeId !== null) {
      sql += " AND scope_id = ?";
      bindings.push(targetScopeId);
    }

    sql += " ORDER BY updated_at DESC LIMIT ?";
    bindings.push(limit);

    const rows = this.store.db.prepare(sql).all(...bindings) as MemoryRecord[];
    return rows.map((r) => this.mapRow(r));
  }

  /**
   * Delete memory by ID.
   */
  deleteMemory(id: string): boolean {
    const res = this.store.db.prepare("DELETE FROM memories WHERE id = ?").run(id);
    return res.changes > 0;
  }

  /**
   * Permanently delete every row (active or archived) with this key in one scope.
   * PROJECT/SESSION/TASK without a scopeId use the default scope, like get/set.
   */
  deleteMemoryByKey(key: string, scope: MemoryScope = "PROJECT", scopeId?: string): { deleted: number; ids: string[]; scopeId: string | null } {
    const cleanKey = redactSensitiveTokens(key.trim());
    const targetScopeId = this.resolveScopeId(scope, scopeId);
    const where = targetScopeId !== null ? "key = ? AND scope = ? AND scope_id = ?" : "key = ? AND scope = ?";
    const args = targetScopeId !== null ? [cleanKey, scope, targetScopeId] : [cleanKey, scope];
    const rows = this.store.db.prepare(`SELECT id FROM memories WHERE ${where}`).all(...args) as Array<{ id: string }>;
    const res = this.store.db.prepare(`DELETE FROM memories WHERE ${where}`).run(...args);
    return { deleted: res.changes, ids: rows.map((r) => r.id), scopeId: targetScopeId };
  }

  /**
   * Consolidate duplicate or overlapping active memories across a given scope.
   */
  consolidate(scope: MemoryScope = "PROJECT", scopeId?: string): {
    consolidatedCount: number;
    supersededCount: number;
    activeTotal: number;
    details: Array<{ key: string; action: string; reason: string }>;
  } {
    const targetScopeId = this.resolveScopeId(scope, scopeId);
    const entries = this.listMemories({ scope, scopeId: targetScopeId || undefined, limit: 1000 });

    const groups = new Map<string, MemoryEntry[]>();
    for (const mem of entries) {
      const normKey = mem.key.trim().toLowerCase();
      if (!groups.has(normKey)) groups.set(normKey, []);
      groups.get(normKey)!.push(mem);
    }

    const details: Array<{ key: string; action: string; reason: string }> = [];
    let consolidatedCount = 0;
    let supersededCount = 0;

    for (const [, group] of groups.entries()) {
      if (group.length > 1) {
        // Sort: highest importance * confidence first, then latest updated
        group.sort((a, b) => b.importance * b.confidence - a.importance * a.confidence || b.updatedAt - a.updatedAt);
        const primary = group[0];
        const duplicates = group.slice(1);

        const allTags = Array.from(new Set(group.flatMap((g) => g.tags)));
        const allContents = Array.from(new Set(group.map((g) => g.content.trim())));
        const mergedContent = allContents.join("\n---\n");

        primary.content = mergedContent;
        primary.tags = allTags;
        primary.confidence = Math.min(1.0, primary.confidence + 0.05);
        primary.importance = Math.max(...group.map((g) => g.importance));
        primary.updatedAt = Date.now();

        this.store.db
          .prepare("UPDATE memories SET content = ?, tags = ?, confidence = ?, importance = ?, updated_at = ? WHERE id = ?")
          .run(primary.content, JSON.stringify(primary.tags), primary.confidence, primary.importance, primary.updatedAt, primary.id);

        consolidatedCount++;
        details.push({
          key: primary.key,
          action: "MERGED",
          reason: `Consolidated ${duplicates.length} duplicate entries into canonical entry '${primary.id}'`,
        });

        for (const dup of duplicates) {
          this.store.db.prepare("UPDATE memories SET status = 'ARCHIVED' WHERE id = ?").run(dup.id);
          supersededCount++;
        }
      }
    }

    const countRow = this.store.db.prepare("SELECT COUNT(*) as count FROM memories WHERE status = 'ACTIVE'").get() as { count: number };

    return {
      consolidatedCount,
      supersededCount,
      activeTotal: countRow.count,
      details,
    };
  }

  /**
   * Build a deterministic, token-capped (<maxTokens) session bootstrap digest
   * combining high-importance GLOBAL and current PROJECT memories.
   */
  getBootstrapSummary(params?: { scopeId?: string; minImportance?: number; maxTokens?: number }): {
    scopeId: string;
    minImportance: number;
    globalCount: number;
    projectCount: number;
    totalActiveCount: number;
    tokenEstimate: number;
    digest: string;
  } {
    const scopeId = params?.scopeId || this.defaultScopeId();
    const minImportance = Math.max(1, Math.min(10, params?.minImportance ?? 7));
    const maxTokens = Math.max(100, params?.maxTokens ?? 700);

    const globalRows = this.store.db
      .prepare(
        "SELECT * FROM memories WHERE scope = 'GLOBAL' AND status = 'ACTIVE' AND importance >= ? ORDER BY importance DESC, updated_at DESC LIMIT 20"
      )
      .all(minImportance) as MemoryRecord[];

    const projectRows = this.store.db
      .prepare(
        "SELECT * FROM memories WHERE scope = 'PROJECT' AND scope_id = ? AND status = 'ACTIVE' AND importance >= ? ORDER BY importance DESC, updated_at DESC LIMIT 25"
      )
      .all(scopeId, minImportance) as MemoryRecord[];

    const totalRow = this.store.db
      .prepare("SELECT COUNT(*) as count FROM memories WHERE status = 'ACTIVE'")
      .get() as { count: number };

    const lines: string[] = [];
    const appendSection = (title: string, rows: MemoryRecord[]) => {
      if (rows.length === 0) return;
      lines.push(title);
      for (const r of rows) {
        const compact = r.content.replace(/\s+/g, " ").trim().slice(0, 180);
        const line = `- [${r.type}|${r.importance}] ${r.key}: ${compact}`;
        const notice = "- ... (truncated to stay within token budget; use nexus_memory_recall for details)";
        if (estimateTokens([...lines, line, notice].join("\n")) > maxTokens) {
          if (estimateTokens([...lines, notice].join("\n")) <= maxTokens) lines.push(notice);
          break;
        }
        lines.push(line);
      }
    };

    appendSection("## GLOBAL (High-Importance Preferences & Facts)", globalRows);
    appendSection(`## PROJECT (${scopeId})`, projectRows);

    const digest =
      lines.length > 0
        ? lines.join("\n")
        : `No active GLOBAL or PROJECT memories with importance >= ${minImportance}. (Total active memories: ${totalRow.count})`;

    return {
      scopeId,
      minImportance,
      globalCount: globalRows.length,
      projectCount: projectRows.length,
      totalActiveCount: totalRow.count,
      tokenEstimate: estimateTokens(digest),
      digest,
    };
  }

  private mapRow(row: MemoryRecord): MemoryEntry {
    return {
      id: row.id,
      key: row.key,
      content: row.content,
      type: row.type as MemoryType,
      scope: row.scope as MemoryScope,
      scopeId: row.scope_id || undefined,
      importance: row.importance,
      confidence: row.confidence,
      tags: JSON.parse(row.tags || "[]"),
      relations: JSON.parse(row.relations || "{}"),
      version: row.version,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

const STOPWORDS = new Set([
  "the", "an", "is", "are", "was", "be", "of", "to", "in", "on", "at", "for", "and", "or",
  "what", "which", "how", "do", "does", "did", "my", "me", "it", "its", "this", "that", "with", "about",
]);

const CJK_RUN = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;

/**
 * Split a search query into lowercase terms: ASCII/latin words, plus bigrams for CJK text
 * (single CJK characters are kept when the run is one character long).
 */
export function tokenizeQuery(query?: string): string[] {
  const q = (query || "").trim().toLowerCase();
  if (!q) return [];
  const terms = new Set<string>();
  for (const w of q.replace(CJK_RUN, " ").split(/[^\p{L}\p{N}_.\-:/]+/u)) {
    const t = w.replace(/^[.\-:/]+|[.\-:/]+$/g, "");
    if ((t.length >= 2 || /^\d$/.test(t)) && !STOPWORDS.has(t)) terms.add(t);
  }
  for (const run of q.match(CJK_RUN) || []) {
    if (run.length === 1) terms.add(run);
    for (let i = 0; i + 1 < run.length; i++) terms.add(run.slice(i, i + 2));
  }
  return [...terms];
}
