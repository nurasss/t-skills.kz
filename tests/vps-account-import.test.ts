import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const openDbs: DatabaseSync[] = [];

function migratedDb(path: string) {
  execFileSync(process.execPath, ["scripts/migrate-sqlite.mjs", "--db", path], { stdio: "ignore" });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  openDbs.push(db);
  return db;
}

function addUser(db: DatabaseSync, id: string, email: string, deletedAt: number | null = null) {
  db.prepare("INSERT INTO users (id, email, role, status, locale, created_at, updated_at, deleted_at) VALUES (?, ?, 'user', 'active', 'ru', 1, 1, ?)").run(id, email, deletedAt);
  db.prepare("INSERT INTO auth_credentials (user_id, password_hash, password_algorithm, email_verified_at, failed_attempts, created_at, updated_at) VALUES (?, ?, 'pbkdf2-sha256$v1', 1, 0, 1, 1)").run(id, `pbkdf2-sha256$v1$600000$salt$hash-${id}`);
  db.prepare("INSERT INTO assessments (id, user_id, test_id, state, versions_json, created_at, updated_at) VALUES (?, ?, 't-skills', 'COMPLETE', '{}', 1, 1)").run(`asm_${id}`, id);
  db.prepare("INSERT INTO reports (id, assessment_id, user_id, status, score_json, report_json, created_at, updated_at) VALUES (?, ?, ?, 'COMPLETE', '{\"o''k\":1}', NULL, 1, 1)").run(`rep_${id}`, `asm_${id}`, id);
}

test("VPS account import restores accounts with their data and never overwrites existing D1 users", () => {
  const dir = mkdtempSync(join(tmpdir(), "vps-import-"));
  try {
    const vps = migratedDb(join(dir, "vps.db"));
    addUser(vps, "usr_old_a", "Alice@Example.kz");
    addUser(vps, "usr_old_b", "bob@example.kz");
    addUser(vps, "usr_deleted", "gone@example.kz", 5);
    vps.close();
    openDbs.splice(openDbs.indexOf(vps), 1);

    const d1 = migratedDb(join(dir, "d1.db"));
    // Bob re-registered on Cloudflare after the move: his new account must stay untouched.
    addUser(d1, "usr_new_b", "BOB@example.kz");

    const out = join(dir, "import.sql");
    const log = execFileSync(process.execPath, ["scripts/import-vps-accounts.mjs", "--db", join(dir, "vps.db"), "--out", out], { encoding: "utf8" });
    assert.match(log, /VPS_IMPORT_LEGACY_PASSWORD_HASHES=2/);
    d1.exec(readFileSync(out, "utf8"));
    d1.exec(readFileSync(out, "utf8")); // idempotent: a second run changes nothing

    // Migrations seed a system user in both databases; it is skipped as an existing e-mail.
    const emails = d1.prepare("SELECT id, email FROM users WHERE id LIKE 'usr_%' ORDER BY id").all().map((row) => `${row.id}:${row.email}`);
    assert.deepEqual(emails, ["usr_new_b:BOB@example.kz", "usr_old_a:Alice@Example.kz"]);
    assert.equal(d1.prepare("SELECT count(*) AS n FROM reports WHERE user_id = 'usr_old_a'").get()?.n, 1);
    assert.equal(d1.prepare("SELECT score_json FROM reports WHERE id = 'rep_usr_old_a'").get()?.score_json, "{\"o'k\":1}");
    // Children of the colliding (skipped) old account are not attached to anyone.
    assert.equal(d1.prepare("SELECT count(*) AS n FROM assessments WHERE user_id = 'usr_old_b'").get()?.n, 0);
    assert.equal(d1.prepare("SELECT password_hash FROM auth_credentials WHERE user_id = 'usr_new_b'").get()?.password_hash, "pbkdf2-sha256$v1$600000$salt$hash-usr_new_b");
    assert.equal(d1.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally {
    for (const db of openDbs.splice(0)) {
      try { db.close(); } catch { /* already closed */ }
    }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold WAL files briefly */ }
  }
});
