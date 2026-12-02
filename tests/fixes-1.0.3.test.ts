import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryStore } from "../src/store.js";
import { MemoryService } from "../src/memory.js";
import { HandoffService } from "../src/handoff.js";
import { redactSensitiveTokens, redactSensitiveTokensWithStats } from "../src/sanitizer.js";

describe("1.0.3 fixes", () => {
  let store: MemoryStore;
  let currentScope: string;
  let memoryService: MemoryService;
  let handoffService: HandoffService;

  beforeEach(() => {
    store = new MemoryStore(":memory:");
    currentScope = "/work/projA";
    memoryService = new MemoryService(store, () => currentScope);
    handoffService = new HandoffService(store, () => currentScope);
  });

  afterEach(() => {
    store.close();
  });

  describe("sanitizer: new secret shapes", () => {
    // Fake fixtures, assembled at runtime so secret scanners do not flag the test file.
    const fake = (n: number) => "a1B2c3D4e5".repeat(4).slice(0, n);
    const GOOGLE = ["AI", "za"].join("") + fake(35);
    const SLACK_BOT = ["xo", "xb-"].join("") + "000000000000-" + fake(12);
    const SLACK_USER = ["xo", "xp-"].join("") + "000000000000-000000000000-" + fake(8);
    const STRIPE_LIVE = ["sk", "live", fake(24)].join("_");
    const STRIPE_RESTRICTED = ["rk", "live", fake(24)].join("_");
    const STRIPE_TEST = ["sk", "test", fake(24)].join("_");
    const cases: Array<[string, string, string]> = [
      ["JSON password", '{"password": "hunter2-json"}', "hunter2-json"],
      ["JSON client_secret", '{"client_secret":"abcDEF123456"}', "abcDEF123456"],
      ["JSON api_key", "{'api_key': 'k-123456789'}", "k-123456789"],
      ["YAML password", "db:\n  password: hunter2yaml\n  user: app", "hunter2yaml"],
      ["YAML token", "auth_token: tok_abcdefgh", "tok_abcdefgh"],
      ["ENV API key", "OPENAI_API_KEY=abcdefghijklmnop123", "abcdefghijklmnop123"],
      ["ENV token", "export GITHUB_TOKEN=plainvalue123", "plainvalue123"],
      ["ENV secret", "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIK7MDENG", "wJalrXUtnFEMIK7MDENG"],
      ["ENV app secret", "APP_SECRET=s3cr3tValue", "s3cr3tValue"],
      ["Google API key", `key ${GOOGLE} end`, GOOGLE],
      ["Slack bot", SLACK_BOT, SLACK_BOT],
      ["Slack user", SLACK_USER, SLACK_USER],
      ["Stripe live", STRIPE_LIVE, STRIPE_LIVE],
      ["Stripe restricted", STRIPE_RESTRICTED, STRIPE_RESTRICTED],
      ["Stripe test", STRIPE_TEST, STRIPE_TEST],
    ];
    for (const [name, raw, secret] of cases) {
      it(`redacts ${name}`, () => {
        const out = redactSensitiveTokensWithStats(raw);
        expect(out.sanitized, name).not.toContain(secret);
        expect(out.redacted, name).toBe(true);
      });
    }

    it("keeps JSON/YAML/ENV structure readable", () => {
      expect(redactSensitiveTokens('{"password": "x1y2z3"}')).toBe('{"password": "[REDACTED]"}');
      expect(redactSensitiveTokens("password: hunter2yaml")).toBe("password: [REDACTED]");
      expect(redactSensitiveTokens("OPENAI_API_KEY=abcdefghijklmnop123")).toBe("OPENAI_API_KEY=[REDACTED]");
    });

    it("counts an already-redacted value once", () => {
      const out = redactSensitiveTokensWithStats("OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwx");
      expect(out.sanitized).toBe("OPENAI_API_KEY=[REDACTED_API_KEY]");
      expect(out.redactedCount).toBe(1);
    });

    it("does not treat lb_ inside a longer word as a token", () => {
      const text = "global_lb_config_value_for_load_balancer";
      expect(redactSensitiveTokens(text)).toBe(text);
      expect(redactSensitiveTokens("token lb_1234567890abcdef123456")).toContain("[REDACTED_LB_TOKEN]");
    });

    it("leaves ordinary prose and non-secret keys alone", () => {
      const texts = [
        "Use pnpm 10 and run tests with vitest; the token budget is 800.",
        "max_tokens: 2000",
        "token_budget: 800",
        "primary key: user_id",
        "The handoff is capped at 800 tokens.",
      ];
      for (const t of texts) expect(redactSensitiveTokens(t), t).toBe(t);
    });
  });

  describe("key and tag redaction", () => {
    it("redacts secrets in key and tags and counts them in the receipt", () => {
      const mem = memoryService.setMemory({
        key: "deploy sk-abcdefghijklmnopqrstuvwx",
        content: "plain content",
        tags: ["ghp_" + "a".repeat(36)],
      });
      expect(mem.key).not.toContain("sk-abcdefghijklmnopqrstuvwx");
      expect(mem.tags.join(" ")).not.toContain("ghp_");
      expect(mem.receipt?.redactedCount).toBe(2);
      // lookups with the original key find the redacted row
      expect(memoryService.getMemoryByKey("deploy sk-abcdefghijklmnopqrstuvwx")?.id).toBe(mem.id);
    });
  });

  describe("default PROJECT scope", () => {
    it("set/get/search/list share the injected default scope (no cross-project leak)", () => {
      currentScope = "/work/projA";
      memoryService.setMemory({ key: "proj_a_rule", content: "projA uses pnpm" });
      currentScope = "/work/projB";
      memoryService.setMemory({ key: "proj_b_rule", content: "projB uses pnpm too" });

      expect(memoryService.getMemoryByKey("proj_a_rule")).toBeNull();
      const search = memoryService.recallMemories({ query: "pnpm", scope: "PROJECT" });
      expect(search.memories.map((m) => m.key)).toEqual(["proj_b_rule"]);
      expect(memoryService.listMemories({ scope: "PROJECT" }).map((m) => m.key)).toEqual(["proj_b_rule"]);

      // explicit scopeId still reaches the other project
      const other = memoryService.recallMemories({ query: "pnpm", scope: "PROJECT", scopeId: "/work/projA" });
      expect(other.memories.map((m) => m.key)).toEqual(["proj_a_rule"]);

      // no scope at all searches every scope
      expect(memoryService.recallMemories({ query: "pnpm" }).total).toBe(2);
    });

    it("bootstrap uses the injected default scope", () => {
      currentScope = "/work/projC";
      memoryService.setMemory({ key: "c_rule", content: "important", importance: 9 });
      const b = memoryService.getBootstrapSummary();
      expect(b.scopeId).toBe("/work/projC");
      expect(b.projectCount).toBe(1);
    });
  });

  describe("tag filter", () => {
    it("returns only memories carrying at least one requested tag", () => {
      memoryService.setMemory({ key: "a", content: "alpha note", tags: ["alpha"] });
      memoryService.setMemory({ key: "b", content: "beta note", tags: ["beta", "shared"] });
      memoryService.setMemory({ key: "c", content: "gamma note" });

      expect(memoryService.recallMemories({ tags: ["missing"] }).total).toBe(0);
      expect(memoryService.recallMemories({ tags: ["beta"] }).memories.map((m) => m.key)).toEqual(["b"]);
      expect(memoryService.recallMemories({ tags: ["ALPHA", "beta"] }).total).toBe(2);
      expect(memoryService.recallMemories({ query: "note", tags: ["alpha"] }).memories.map((m) => m.key)).toEqual(["a"]);
    });
  });

  describe("delete", () => {
    it("deletes by id and by key + scope, including archived duplicates", () => {
      const a = memoryService.setMemory({ key: "forget_me", content: "x" });
      expect(memoryService.deleteMemory(a.id)).toBe(true);
      expect(memoryService.getMemory(a.id)).toBeNull();

      memoryService.setMemory({ key: "dup", content: "one" });
      store.db
        .prepare(
          `INSERT INTO memories (id, key, content, type, scope, scope_id, importance, confidence, tags, relations, status, version, created_at, updated_at)
           VALUES ('mem_old', 'dup', 'old', 'FACT', 'PROJECT', ?, 5, 1.0, '[]', '{}', 'ARCHIVED', 1, 1, 1)`
        )
        .run(currentScope);
      memoryService.setMemory({ key: "dup", content: "global", scope: "GLOBAL" });

      const res = memoryService.deleteMemoryByKey("dup", "PROJECT");
      expect(res.deleted).toBe(2);
      expect(res.scopeId).toBe(currentScope);
      expect(memoryService.getMemoryByKey("dup", "GLOBAL")?.content).toBe("global");
      expect(memoryService.deleteMemoryByKey("dup", "PROJECT").deleted).toBe(0);
    });
  });

  describe("handoff", () => {
    // A "project dir" below a regular file cannot be created, like an unwritable cwd.
    let blocker: string;
    beforeEach(() => {
      blocker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nexus-block-")), "not-a-dir");
      fs.writeFileSync(blocker, "x");
    });
    afterEach(() => {
      fs.rmSync(path.dirname(blocker), { recursive: true, force: true });
    });

    it("wake prompt is English", () => {
      const pkg = handoffService.createHandoff({ title: "Auth done", summary: "s" });
      expect(pkg.wakePrompt).toBe(`Nexus handoff handle: ${pkg.handle} (Auth done). Call nexus_session_resume to load the context and continue.`);
    });

    it("resumes without a handle when the project dir is not writable (handle kept in SQLite)", () => {
      currentScope = path.join(blocker, "project");
      const pkg = handoffService.createHandoff({ title: "t", summary: "s" });
      expect(pkg.diskHandlePath).toBeUndefined();

      const resumed = handoffService.resumeHandoff(undefined, true);
      expect(resumed.handle).toBe(pkg.handle);
      // released handles are forgotten
      expect(() => handoffService.resumeHandoff(undefined, true)).toThrow(/Missing handoff handle/);
    });

    it("falls back to the machine-wide last handle from another project", () => {
      currentScope = path.join(blocker, "a");
      const pkg = handoffService.createHandoff({ title: "from A", summary: "s" });
      currentScope = path.join(blocker, "b");
      expect(handoffService.resumeHandoff(undefined, false).handle).toBe(pkg.handle);
    });

    it("still writes the best-effort project file when writable", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-mem-"));
      try {
        currentScope = dir;
        const pkg = handoffService.createHandoff({ title: "t", summary: "s" });
        expect(pkg.diskHandlePath).toBe(path.join(dir, ".nexus", "session_handle.txt"));
        expect(fs.readFileSync(pkg.diskHandlePath!, "utf-8")).toBe(pkg.handle);
        handoffService.resumeHandoff(undefined, true);
        expect(fs.readFileSync(pkg.diskHandlePath!, "utf-8")).toBe("");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
