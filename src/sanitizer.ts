/**
 * Nexus Sanitizer - pattern-based, best-effort redaction of secrets and credentials.
 *
 * Masks text that matches known token shapes and `key: value` / `KEY=value` assignments
 * whose key looks like a credential. Anything that does not match a pattern is stored as
 * written, so this is a safety net, not a guarantee.
 */
export interface RedactionResult {
  sanitized: string;
  redacted: boolean;
  redactedCount: number;
}

// Key names that mark the value next to them as a credential. A key may carry a prefix
// (`client_secret`, `OPENAI_API_KEY`, `db.password`) but must END with one of these words.
const SECRET_KEY_WORDS =
  "password|passwd|pwd|secret|token|api[_-]?key|apikey|secret[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret";
const SECRET_KEY = `[A-Za-z0-9_.-]*(?:${SECRET_KEY_WORDS})`;

export function redactSensitiveTokensWithStats(input: string): RedactionResult {
  if (!input) return { sanitized: "", redacted: false, redactedCount: 0 };
  let result = input;
  let redactedCount = 0;

  const replaceCounted = (pattern: RegExp, replacement: string) => {
    result = result.replace(pattern, (...args) => {
      redactedCount++;
      return replacement.replace(/\$(\d)/g, (_, idx) => args[Number(idx)] ?? "");
    });
  };

  // 1. Nexus / LocalBridge tokens (not when `lb_` is part of a longer word like `global_lb_x`)
  replaceCounted(/(?<![A-Za-z0-9_])lb_[a-zA-Z0-9_-]{16,}/gi, "[REDACTED_LB_TOKEN]");
  replaceCounted(/(?<![A-Za-z0-9_])lbr_[a-zA-Z0-9_-]{16,}/gi, "[REDACTED_LBR_TOKEN]");

  // 2. OpenAI / Anthropic / DeepSeek style API keys (sk-...)
  replaceCounted(/sk-[a-zA-Z0-9_\-]{20,}/g, "[REDACTED_API_KEY]");

  // 3. Stripe secret / restricted keys
  replaceCounted(/\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{10,}/g, "[REDACTED_STRIPE_KEY]");

  // 4. Google API keys
  replaceCounted(/\bAIza[0-9A-Za-z_-]{35}/g, "[REDACTED_GOOGLE_API_KEY]");

  // 5. Slack tokens (xoxb-, xoxa-, xoxp-, xoxr-, xoxs-)
  replaceCounted(/\bxox[abprs]-[0-9A-Za-z-]{10,}/g, "[REDACTED_SLACK_TOKEN]");

  // 6. GitHub tokens
  replaceCounted(/\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{36,}/g, "[REDACTED_GH_TOKEN]");
  replaceCounted(/github_pat_[a-zA-Z0-9_]{50,}/g, "[REDACTED_GH_PAT]");

  // 7. Generic Bearer tokens
  replaceCounted(/Bearer\s+[a-zA-Z0-9_\-\.]{20,}/gi, "Bearer [REDACTED_BEARER_TOKEN]");

  // 8. JWTs
  replaceCounted(/eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}/g, "[REDACTED_JWT]");

  // 9. AWS access key IDs
  replaceCounted(/\b(?:A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}\b/g, "[REDACTED_AWS_KEY]");

  // 10. PEM private key blocks
  replaceCounted(/-----BEGIN[ A-Z0-9_-]*PRIVATE KEY-----[\s\S]*?-----END[ A-Z0-9_-]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]");
  replaceCounted(/-----BEGIN[ A-Z0-9_-]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]");

  // 11. Database URI credentials (e.g. postgres://user:pass@host)
  replaceCounted(/([a-zA-Z0-9+.-]+:\/\/[^:\s\/]+):([^@\s\/]+)@/g, "$1:[REDACTED_PASSWORD]@");

  // 12. Credential assignments.
  //  a) quoted value, optionally quoted key: JSON `"password": "x"`, YAML/TS `token: 'x'`, `secret="x"`
  replaceCounted(
    new RegExp(`(["']?)\\b(${SECRET_KEY})\\1(\\s*[:=]\\s*)(["'])(?!\\[REDACTED)([^"'\\n]*?)\\4`, "gi"),
    "$1$2$1$3$4[REDACTED]$4"
  );
  //  b) unquoted value after `=`: `.env` lines like OPENAI_API_KEY=abc, password=abc
  replaceCounted(
    new RegExp(`\\b(${SECRET_KEY})(\\s*=\\s*)(?!\\[REDACTED)([^\\s,;}{'"\\]\\[]+)`, "gi"),
    "$1$2[REDACTED]"
  );
  //  c) unquoted value after `:` (YAML `password: hunter2`); needs 4+ characters to limit prose hits
  replaceCounted(
    new RegExp(`\\b(${SECRET_KEY})(:[ \\t]*)(?!\\[REDACTED)([^\\s,;}{'"\\]\\[]{4,})`, "gi"),
    "$1$2[REDACTED]"
  );

  return {
    sanitized: result,
    redacted: redactedCount > 0,
    redactedCount,
  };
}

export function redactSensitiveTokens(input: string): string {
  return redactSensitiveTokensWithStats(input).sanitized;
}
