import assert from "node:assert/strict";
import test from "node:test";
import fc from "fast-check";
import { fetchJsonResponse } from "@/app/orbita-api";
import { httpsRedirectFor } from "@/lib/security-headers";
import { derivePasswordProof, PASSWORD_PROOF_PATTERN } from "@/lib/password-proof";
import { hashPasswordProof, verifyCredential, UNUSABLE_PASSWORD_HASH } from "@/lib/password";
import { nextPaymentStatus, paymentReturnState, PAYMENT_OPERATIONAL_STATUSES } from "@/lib/payment-event-policy";
import { teenRuntimeContent } from "@/lib/t-skills/teen/runtime";
import { scoreTeenStage1, selectTeenStage2 } from "@/lib/t-skills/teen/scoring";

test("6c3e8a2: exhaustive return states, including delayed bank confirmation", () => {
  for (const refresh of [false, true]) {
    assert.equal(paymentReturnState(null, refresh), "failed");
    for (const status of PAYMENT_OPERATIONAL_STATUSES) {
      assert.equal(paymentReturnState({ status, entitled: 1 }, refresh), "success");
      const result = paymentReturnState({ status, entitled: 0 }, refresh);
      assert.equal(result === "success", status === "PAID");
      assert.equal(result === "pending", refresh && status === "PAYMENT_PENDING");
      if (status !== "PAYMENT_PENDING") assert.equal(nextPaymentStatus(status, "PAYMENT_FAILED"), status);
    }
  }
});

test("9d51611: public HTTP redirects preserve paths and queries and terminate", () => {
  fc.assert(fc.property(fc.string(), fc.constantFrom("GET", "POST", "PUT", "DELETE"), (value, method) => {
    const url = new URL("http://app.example.invalid:8888/a%20b");
    url.searchParams.set("next", value);
    const result = httpsRedirectFor(new Request(url, { method }));
    assert.equal(result?.status, 308);
    const location = new URL(result.headers.get("location")!);
    assert.equal(location.origin, "https://app.example.invalid");
    assert.equal(location.pathname + location.search, url.pathname + url.search);
    assert.equal(httpsRedirectFor(new Request(location)), null);
  }), { seed: 9611 });
});

test("ee1c6e9 / 9d51611: normalized email, proof round trip and disabled credentials", async () => {
  await fc.assert(fc.asyncProperty(fc.string({ minLength: 1 }), async (password) => {
    const proof = await derivePasswordProof(" Person@Example.invalid ", password, 2);
    assert.match(proof, PASSWORD_PROOF_PATTERN);
    assert.equal(await derivePasswordProof("person@example.invalid", password, 2), proof);
    const hash = await hashPasswordProof(proof);
    assert.equal((await verifyCredential({ password, proof }, hash)).valid, true);
    assert.equal((await verifyCredential({ password, proof }, UNUSABLE_PASSWORD_HASH)).valid, false);
  }), { seed: 1169, numRuns: 30 });
});

test("0401f5c: concurrent writes share a token request and include credentials", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.credentials, "include");
    if (url === "/api/auth/csrf") {
      calls++;
      return Response.json({ csrf_token: "fixture" });
    }
    assert.equal(new Headers(init.headers).get("X-CSRF-Token"), "fixture");
    return Response.json({});
  });
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom("POST", "PUT", "PATCH", "DELETE"), { minLength: 1, maxLength: 8 }), async (methods) => {
    const before = calls;
    await Promise.all(methods.map(method => fetchJsonResponse("/fixture", { method })));
    assert.equal(calls, before + 1);
  }), { seed: 401, numRuns: 20 });
});

test("3c40c82: pair symmetry, conservation, and clarification selection", () => {
  const items = teenRuntimeContent().items75;
  const swapped = items.map(item => ({ ...item, leftTraitId: item.rightTraitId, rightTraitId: item.leftTraitId }));
  fc.assert(fc.property(fc.array(fc.integer({ min: -2, max: 2 }), { minLength: 75, maxLength: 75 }), values => {
    const answers = (sign: number) => Object.fromEntries(items.map((q, i) => [q.id, sign * values[i]]));
    const first = scoreTeenStage1(items, answers(1));
    const mirror = scoreTeenStage1(swapped, answers(-1));
    assert.deepEqual(first.totals, mirror.totals);
    assert.equal(Object.values(first.totals).reduce((sum, n) => sum + n, 0), 0);
    const selected = selectTeenStage2(first.totals, first.contributions);
    assert.equal(new Set(selected).size, 8);
    assert.deepEqual(selected, selectTeenStage2(mirror.totals, mirror.contributions));
  }), { seed: 340, numRuns: 300 });
});

test("9a9dbb1: migration path precedence and repeatability", async () => {
  const { mkdtempSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const script = resolve("scripts/migrate-sqlite.mjs");
  for (const mode of ["default", "env", "flag"]) {
    const cwd = mkdtempSync(join(tmpdir(), "tskills-path-"));
    try {
      const env = { ...process.env };
      delete env.SQLITE_DB_PATH;
      if (mode !== "default") env.SQLITE_DB_PATH = "env path/app.db";
      const args = mode === "flag" ? ["--db", "cli/app.db"] : [];
      const run = () => execFileSync(process.execPath, [script, ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      run();
      assert.match(run(), /MIGRATE_SQLITE_DONE applied=0 /);
      for (const [key, path] of Object.entries({ default: "data/app.db", env: "env path/app.db", flag: "cli/app.db" })) {
        assert.equal(existsSync(join(cwd, path)), key === mode);
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }
});

test("1b84728: essential pages and deployment sources survive packaging", async () => {
  const { readFileSync } = await import("node:fs");
  const config = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));
  assert.equal(config.main, "dist/server/index.js");
  assert.equal(config.env.production.workers_dev, false);
  for (const path of ["app/page.tsx", "app/layout.tsx", "app/teen/page.tsx", "app/auth/page.tsx", "app/account/page.tsx", "app/admin/page.tsx", "worker/index.ts"]) {
    assert.match(readFileSync(path, "utf8"), /export default/, path);
  }
});

test("ENT v9: every subject subset of size 0–3 preserves the published scores", async () => {
  const { createHash } = await import("node:crypto");
  const { TEEN_SUBJECTS } = await import("@/lib/t-skills/teen/taxonomy");
  const { teenCareerCatalog, TEEN_CAREER_CATALOG_ENT_V9 } = await import("@/lib/t-skills/teen/careers");
  const { scoreEntV9Subjects } = await import("@/lib/t-skills/teen/matching");
  const subsets = [];
  for (let mask = 0; mask < 2 ** TEEN_SUBJECTS.length; mask++) {
    const subjects = TEEN_SUBJECTS.filter((_, index) => mask & (1 << index));
    if (subjects.length <= 3) subsets.push(subjects);
  }
  assert.equal(subsets.length, 470);
  // Baseline from 181b3cb, in catalog order then ascending subset mask.
  const digest = createHash("sha256");
  for (const profession of teenCareerCatalog(TEEN_CAREER_CATALOG_ENT_V9)) {
    for (const subjects of subsets) {
      const score = scoreEntV9Subjects(profession, subjects);
      assert.equal(score, scoreEntV9Subjects(profession, [...subjects].reverse()));
      digest.update(String(score) + ";");
    }
  }
  assert.equal(digest.digest("hex"), "8d8efad414d7e73a9f951bbdabe5d83fa5b99c5185a535b53e1a5d8f14a6847a");
});

test("teen graph scoring preserves the raw vector norm up to six-decimal rounding", async () => {
  const { estimateTeenTraitsGraph } = await import("@/lib/t-skills/teen/scoring");
  const items = teenRuntimeContent().items75;
  fc.assert(fc.property(fc.array(fc.integer({ min: -2, max: 2 }), { minLength: 75, maxLength: 75 }), values => {
    const answers = Object.fromEntries(items.map((item, i) => [item.id, values[i]]));
    const { totals } = scoreTeenStage1(items, answers);
    const result = estimateTeenTraitsGraph(items, totals);
    const norm = (v: typeof totals) => Math.hypot(...Object.values(v));
    assert.ok(Math.abs(norm(result) - norm(totals)) <= Math.sqrt(25) * 0.0000005 + 1e-10);
  }), { seed: 3401, numRuns: 500 });
});
