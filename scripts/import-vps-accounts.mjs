// Builds a D1 import file from the old VPS SQLite database (deploy/vps: /data/app.db)
// so accounts and their assessments/reports return after the move to Cloudflare.
//
// Usage:
//   node scripts/import-vps-accounts.mjs --db ./app.db --out ./vps-accounts.sql
//   npx wrangler d1 time-travel info DB --config wrangler.jsonc --env production   # note the bookmark first
//   npx wrangler d1 execute DB --remote --config wrangler.jsonc --env production --file ./vps-accounts.sql
//
// Safety:
// - Read-only on the source (opened with readOnly).
// - Never overwrites: every row is INSERT OR IGNORE, a user is skipped when the
//   same e-mail (case-insensitive) already exists in D1, and a child row is
//   skipped when any of its foreign-key parents is missing in D1.
// - Sessions, one-time tokens, rate limits, telemetry and site configuration
//   (content, prices, catalogs, feature flags) are not imported.
// - The output contains personal data and password hashes: keep it private and
//   delete it after the import.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** User-owned tables, imported in foreign-key order. Missing tables are skipped. */
const USER_DATA_TABLES = [
  "users",
  "auth_credentials",
  "consents",
  "assessments",
  "assessment_onboarding",
  "assessment_responses",
  "adaptive_runs",
  "adaptive_questions",
  "reports",
  "career_match_snapshots",
  "career_adaptive_questions",
  "career_adaptive_answers",
  "t_skills_trait_profiles",
  "t_skills_clarification_questions",
  "t_skills_clarification_answers",
  "t_skills_career_results",
  "t_skills_career_tiebreak_answers",
  "t_skills_narratives",
  "t_skills_uncertainty_snapshots",
  "entitlements",
  "orders",
  "payment_events",
  "promo_redemptions",
  "privacy_requests",
  "admin_role_assignments",
];

// D1 rejects SQL statements above 100 KB.
const MAX_STATEMENT_BYTES = 100_000;

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}

const dbPath = argument("--db");
const outPath = resolve(argument("--out", "vps-accounts.sql"));
if (!dbPath) {
  console.error("Usage: node scripts/import-vps-accounts.mjs --db <app.db> [--out vps-accounts.sql]");
  process.exit(2);
}

const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;

function sqlLiteral(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString("hex")}'`;
  return `'${String(value).replaceAll("'", "''")}'`;
}

const source = new DatabaseSync(resolve(dbPath), { readOnly: true });
const existingTables = new Set(
  source.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name),
);

const tables = USER_DATA_TABLES.filter((table) => existingTables.has(table));
const columnsOf = (table) => source.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().map((row) => row.name);
const foreignKeysOf = (table) => source.prepare(`PRAGMA foreign_key_list(${quoteIdent(table)})`).all();

// Order by foreign keys among the imported tables (parents first).
const ordered = [];
const visiting = new Set();
function visit(table) {
  if (ordered.includes(table) || visiting.has(table)) return;
  visiting.add(table);
  for (const fk of foreignKeysOf(table)) if (tables.includes(fk.table) && fk.table !== table) visit(fk.table);
  visiting.delete(table);
  ordered.push(table);
}
tables.forEach(visit);

const statements = [];
const summary = [];
let oversized = 0;

for (const table of ordered) {
  const columns = columnsOf(table);
  const foreignKeys = foreignKeysOf(table);
  let where = "";
  let filter = "";
  if (table === "users") filter = " WHERE deleted_at IS NULL";
  const rows = source.prepare(`SELECT * FROM ${quoteIdent(table)}${filter}`).all();
  let emitted = 0;
  for (const row of rows) {
    const guards = [];
    if (table === "users") {
      guards.push(`NOT EXISTS (SELECT 1 FROM "users" WHERE lower("email") = lower(${sqlLiteral(row.email)}))`);
    }
    for (const fk of foreignKeys) {
      const value = row[fk.from];
      if (value === null || value === undefined) continue;
      guards.push(`EXISTS (SELECT 1 FROM ${quoteIdent(fk.table)} WHERE ${quoteIdent(fk.to ?? "id")} = ${sqlLiteral(value)})`);
    }
    where = guards.length ? ` WHERE ${guards.join(" AND ")}` : "";
    const statement = `INSERT OR IGNORE INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(", ")}) SELECT ${columns.map((column) => sqlLiteral(row[column])).join(", ")}${where};`;
    if (Buffer.byteLength(statement) > MAX_STATEMENT_BYTES) {
      oversized += 1;
      console.warn(`SKIPPED_OVERSIZED_ROW table=${table} bytes=${Buffer.byteLength(statement)}`);
      continue;
    }
    statements.push(statement);
    emitted += 1;
  }
  summary.push(`${table}=${emitted}`);
}

const legacyHashes = existingTables.has("auth_credentials")
  ? source.prepare("SELECT count(*) AS n FROM auth_credentials c JOIN users u ON u.id = c.user_id WHERE u.deleted_at IS NULL AND c.password_hash LIKE 'pbkdf2-sha256$%'").get().n
  : 0;
source.close();

writeFileSync(outPath, `${statements.join("\n")}\n`, { mode: 0o600 });
console.log(`VPS_IMPORT_SQL=${outPath}`);
console.log(`VPS_IMPORT_ROWS ${summary.join(" ")}`);
console.log(`VPS_IMPORT_SKIPPED_OVERSIZED=${oversized}`);
console.log(`VPS_IMPORT_LEGACY_PASSWORD_HASHES=${legacyHashes} (these users set a new password via "Забыли пароль?" on Workers)`);
