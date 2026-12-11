#!/usr/bin/env node
// Local CI/CD for T-Skills, used while GitHub Actions is unavailable.
//
// Runs on the developer machine, outside OneDrive, in its own clone of the
// GitHub repository, and reports results to GitHub as commit statuses
// ("local-ci/*"), so they show up as checks on pull requests.
//
//   node scripts/ci/local-ci.mjs verify [--ref <branch|sha|pr:N>] [--no-status]
//   node scripts/ci/local-ci.mjs deploy [--ref main] [--allow-branch] [--yes]
//   node scripts/ci/local-ci.mjs watch  [--interval 120]
//
// verify  clean checkout -> npm ci (only when package-lock.json changed) ->
//         tsc -> unit tests -> lint -> build -> BCC local smoke -> deploy
//         config check (non-blocking until the legal values exist).
// deploy  verify, then: wrangler login check, pending D1 migrations (asks,
//         records a time-travel bookmark), confirmation, wrangler deploy,
//         production smoke; on smoke failure rolls back to the previous
//         version automatically.
// watch   polls open pull requests from this repository (never forks: their
//         code would run on this machine) and main; verifies every new head.
//
// Needs: git, node, gh (logged in, for statuses), wrangler login (deploy only).
// Environment: CI_WORKDIR (default C:/dev/t-skills-ci), CI_LOGDIR
// (default <CI_WORKDIR>-logs), GH_PATH, CI_REPO (default nurasss/t-skills.kz).
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";

const REPO = process.env.CI_REPO ?? "nurasss/t-skills.kz";
const WORKDIR = process.env.CI_WORKDIR ?? "C:/dev/t-skills-ci";
const LOGDIR = process.env.CI_LOGDIR ?? `${WORKDIR}-logs`;
const PROD_URL = "https://t-skills.kz";
const WRANGLER_ENV = ["--config", "wrangler.jsonc", "--env", "production"];

const [command = "help", ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);

function parseFlags(args) {
  const out = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith("--")) { out[key] = next; i += 1; } else out[key] = true;
  }
  return out;
}

function log(message) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);
}

function ghPath() {
  if (process.env.GH_PATH) return process.env.GH_PATH;
  const probe = spawnSync("gh", ["--version"], { encoding: "utf8" });
  if (probe.status === 0) return "gh";
  const windowsDefault = "C:/Program Files/GitHub CLI/gh.exe";
  if (existsSync(windowsDefault)) return windowsDefault;
  return null;
}
const GH = ghPath();

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  return result;
}

function git(args, cwd = WORKDIR) {
  const result = run("git", args, { cwd });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

function gh(args) {
  if (!GH) throw new Error("gh not found (set GH_PATH)");
  const result = run(GH, args);
  if (result.status !== 0) throw new Error(`gh ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** Commit status on GitHub; failures here never fail the build. */
function setStatus(sha, context, state, description) {
  if (flags["no-status"] || !GH) return;
  try {
    gh(["api", `repos/${REPO}/statuses/${sha}`, "-f", `state=${state}`, "-f", `context=${context}`, "-f", `description=${description.slice(0, 139)}`]);
  } catch (error) {
    log(`warning: could not set status ${context}: ${error.message}`);
  }
}

function ensureWorkspace() {
  if (!existsSync(join(WORKDIR, ".git"))) {
    log(`cloning ${REPO} into ${WORKDIR}`);
    mkdirSync(WORKDIR, { recursive: true });
    git(["clone", `https://github.com/${REPO}.git`, "."], WORKDIR);
  }
  git(["fetch", "--prune", "origin", "+refs/heads/*:refs/remotes/origin/*", "+refs/pull/*/head:refs/remotes/origin/pr/*"]);
}

function resolveRef(ref) {
  const pr = /^pr:(\d+)$/.exec(ref);
  if (pr) return git(["rev-parse", `refs/remotes/origin/pr/${pr[1]}`]);
  for (const candidate of [`refs/remotes/origin/${ref}`, ref]) {
    const result = run("git", ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`], { cwd: WORKDIR });
    if (result.status === 0) return result.stdout.trim();
  }
  throw new Error(`unknown ref: ${ref}`);
}

function checkout(sha) {
  git(["checkout", "--force", "--detach", sha]);
  // Keep node_modules (reinstalled only when the lockfile changes); drop
  // everything else, including dist/ and local Wrangler state.
  git(["clean", "-ffdx", "-e", "node_modules"]);
}

function lockHash() {
  return createHash("sha256").update(readFileSync(join(WORKDIR, "package-lock.json"))).digest("hex");
}

function packageScripts() {
  return JSON.parse(readFileSync(join(WORKDIR, "package.json"), "utf8")).scripts ?? {};
}

function runStep(step, logDir) {
  return new Promise((resolve) => {
    const logFile = join(logDir, `${step.id}.log`);
    const out = createWriteStream(logFile);
    const started = Date.now();
    let tail = "";
    const child = spawn(step.cmd, { cwd: WORKDIR, shell: true, env: { ...process.env, CI: "1", FORCE_COLOR: "0" } });
    const collect = (chunk) => { out.write(chunk); tail = (tail + chunk.toString()).slice(-6000); };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = setTimeout(() => { collect(`\nTIMEOUT after ${step.timeoutMin} min\n`); child.kill(); }, step.timeoutMin * 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      out.end();
      resolve({ ok: code === 0, seconds: Math.round((Date.now() - started) / 1000), tail, logFile });
    });
  });
}

async function verify(ref) {
  ensureWorkspace();
  const sha = resolveRef(ref);
  const short = sha.slice(0, 7);
  log(`verify ${ref} @ ${short}`);
  checkout(sha);
  const logDir = join(LOGDIR, `${new Date().toISOString().replace(/[:.]/g, "-")}-${short}`);
  mkdirSync(logDir, { recursive: true });

  const scripts = packageScripts();
  const stampFile = join(WORKDIR, "node_modules", ".local-ci-lock");
  const needInstall = !existsSync(stampFile) || readFileSync(stampFile, "utf8") !== lockHash();
  const steps = [
    needInstall && { id: "install", cmd: "npm ci --include=dev --include=optional --no-audit --no-fund", blocking: true, timeoutMin: 20 },
    { id: "typecheck", cmd: "npx tsc --noEmit", blocking: true, timeoutMin: 10 },
    { id: "unit", cmd: "npm test", blocking: true, timeoutMin: 15 },
    { id: "lint", cmd: "npm run lint", blocking: true, timeoutMin: 10 },
    { id: "build", cmd: "npm run build", blocking: true, timeoutMin: 20 },
    scripts["test:bcc-local"] && { id: "bcc-local", cmd: "npm run test:bcc-local", blocking: true, timeoutMin: 10 },
    scripts["test:auth-local"] && { id: "auth-local", cmd: "npm run test:auth-local", blocking: true, timeoutMin: 10 },
    scripts["test:google-local"] && { id: "google-local", cmd: "npm run test:google-local", blocking: true, timeoutMin: 10 },
    // Full API smoke against a local Worker (rebuilds itself, ~3 min).
    scripts["test:e2e"] && { id: "e2e", cmd: "npm run test:e2e", blocking: true, timeoutMin: 20 },
    // Fails until the legal values are provided (AGENTS.md §10); reported, not blocking.
    { id: "deploy-config", cmd: "npm run deploy:config-check", blocking: false, timeoutMin: 2 },
  ].filter(Boolean);

  setStatus(sha, "local-ci", "pending", `running: ${steps.map((s) => s.id).join(", ")}`);
  const results = [];
  let failed = false;
  for (const step of steps) {
    if (failed && step.blocking) {
      results.push({ step, skipped: true });
      setStatus(sha, `local-ci/${step.id}`, "error", "skipped: an earlier step failed");
      continue;
    }
    setStatus(sha, `local-ci/${step.id}`, "pending", "running");
    log(`  ${step.id} ...`);
    const result = await runStep(step, logDir);
    results.push({ step, ...result });
    if (step.id === "install" && result.ok) writeFileSync(stampFile, lockHash());
    if (result.ok) {
      log(`  ${step.id} ok (${result.seconds}s)`);
      setStatus(sha, `local-ci/${step.id}`, "success", `ok in ${result.seconds}s`);
    } else if (step.blocking) {
      failed = true;
      log(`  ${step.id} FAILED (${result.seconds}s), log: ${result.logFile}\n${result.tail.split("\n").slice(-30).join("\n")}`);
      setStatus(sha, `local-ci/${step.id}`, "failure", `failed in ${result.seconds}s (log on the CI machine)`);
    } else {
      const reason = result.tail.match(/DEPLOY_CONFIG_[A-Z_]+(?::[A-Za-z_:]+)?/)?.[0] ?? "failed";
      log(`  ${step.id} WARNING (non-blocking): ${reason}`);
      setStatus(sha, `local-ci/${step.id}`, "success", `non-blocking, failed: ${reason}`);
    }
  }

  const summary = results.map((r) => `${r.step.id}=${r.skipped ? "skipped" : r.ok ? "ok" : r.step.blocking ? "FAIL" : "warn"}`).join(" ");
  writeFileSync(join(logDir, "summary.txt"), `${ref} ${sha}\n${summary}\n`);
  setStatus(sha, "local-ci", failed ? "failure" : "success", failed ? `failed: ${summary}` : `passed: ${summary}`);
  log(`${failed ? "FAILED" : "PASSED"} ${short}: ${summary}`);
  log(`logs: ${logDir}`);
  return { sha, ok: !failed, logDir };
}

function wrangler(args) {
  // One command string: npx is a .cmd shim on Windows and needs a shell.
  const quoted = args.map((arg) => (/^[\w./:=@-]+$/.test(arg) ? arg : `"${arg.replaceAll('"', "")}"`));
  const result = run(`npx wrangler ${quoted.join(" ")}`, [], { cwd: WORKDIR, shell: true });
  return { ok: result.status === 0, out: `${result.stdout}\n${result.stderr}` };
}

function currentVersion() {
  const status = wrangler(["deployments", "status", ...WRANGLER_ENV, "--json"]);
  if (!status.ok) throw new Error(`cannot read the current deployment:\n${status.out.slice(-1500)}`);
  const json = JSON.parse(status.out.slice(status.out.indexOf("{"), status.out.lastIndexOf("}") + 1));
  return json.versions?.[0]?.version_id ?? null;
}

async function confirm(question) {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(question);
  rl.close();
  return answer.trim();
}

async function smoke() {
  const checks = [
    ["GET /", "/", undefined, 200],
    ["GET /teen", "/teen", undefined, 200],
    ["GET /auth", "/auth", undefined, 200],
    ["GET /api/health", "/api/health", undefined, 200],
    ["GET font", "/fonts/Roboto_400Regular.ttf", undefined, 200],
    ["POST /api/teen/pdf removed", "/api/teen/pdf", "POST", 404],
  ];
  const failures = [];
  for (const [name, path, method, expected] of checks) {
    let status = 0;
    let body = "";
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        const response = await fetch(`${PROD_URL}${path}`, { method: method ?? "GET", signal: AbortSignal.timeout(15_000), headers: { "Cache-Control": "no-cache" } });
        status = response.status;
        body = path === "/api/health" ? await response.text() : "";
        if (status === expected) break;
      } catch (error) { status = `error: ${error.message}`; }
      await delay(5000);
    }
    const healthy = path !== "/api/health" || /"status":"ok"/.test(body);
    if (status !== expected || !healthy) failures.push(`${name}: ${status}${healthy ? "" : " (health not ok)"}`);
    else log(`  smoke ${name}: ${status}`);
  }
  return failures;
}

async function deploy(ref) {
  const verified = await verify(ref);
  if (!verified.ok) throw new Error("verify failed: nothing deployed");
  const { sha } = verified;
  const short = sha.slice(0, 7);
  const onMain = run("git", ["merge-base", "--is-ancestor", sha, "refs/remotes/origin/main"], { cwd: WORKDIR }).status === 0;
  if (!onMain && !flags["allow-branch"]) throw new Error(`${short} is not on main; merge first or pass --allow-branch`);

  const who = wrangler(["whoami"]);
  if (!who.ok || /not authenticated/i.test(who.out)) throw new Error("wrangler is not logged in: run `npx wrangler login` (you approve it in the browser)");

  const previous = currentVersion();
  log(`production now runs version ${previous}`);

  const migrations = wrangler(["d1", "migrations", "list", "DB", "--remote", ...WRANGLER_ENV]);
  if (!migrations.ok) throw new Error(`cannot list D1 migrations:\n${migrations.out.slice(-1500)}`);
  const pendingMigrations = !/No migrations to apply/i.test(migrations.out);
  if (pendingMigrations) {
    console.log(migrations.out.slice(-3000));
    const bookmark = wrangler(["d1", "time-travel", "info", "DB", ...WRANGLER_ENV]);
    log(`D1 restore point before migrating:\n${bookmark.out.trim().slice(-800)}`);
  }

  if (!flags.yes) {
    const expected = `deploy ${short}`;
    const answer = await confirm(`\nDeploy ${short}${pendingMigrations ? " AND APPLY THE D1 MIGRATIONS ABOVE" : ""} to ${PROD_URL}? Type "${expected}" to continue: `);
    if (answer !== expected) throw new Error("not confirmed: nothing deployed");
  }

  if (pendingMigrations) {
    const applied = wrangler(["d1", "migrations", "apply", "DB", "--remote", ...WRANGLER_ENV]);
    if (!applied.ok) throw new Error(`migration failed, Worker not deployed:\n${applied.out.slice(-2000)}`);
    log("D1 migrations applied");
  }

  setStatus(sha, "local-cd/production", "pending", "deploying");
  const deployed = wrangler(["deploy", ...WRANGLER_ENV, "--message", `local-cd ${short}`]);
  if (!deployed.ok) {
    setStatus(sha, "local-cd/production", "failure", "wrangler deploy failed");
    throw new Error(`wrangler deploy failed:\n${deployed.out.slice(-2000)}`);
  }
  const version = deployed.out.match(/Current Version ID:\s*([0-9a-f-]{36})/)?.[1] ?? "unknown";
  log(`deployed version ${version}; smoke testing ${PROD_URL}`);

  const failures = await smoke();
  if (failures.length === 0) {
    setStatus(sha, "local-cd/production", "success", `live: version ${version}`);
    log(`DEPLOYED ${short} as ${version}. Rollback: npx wrangler rollback ${previous} --config wrangler.jsonc --env production`);
    log("Not automated: complete /teen and download the PDF in a browser (AGENTS.md §9).");
    return;
  }

  log(`SMOKE FAILED:\n  ${failures.join("\n  ")}\nrolling back to ${previous}`);
  const rollback = previous
    ? wrangler(["rollback", previous, ...WRANGLER_ENV, "--message", `local-cd: smoke failed for ${short}`, "--yes"])
    : { ok: false, out: "no previous version known" };
  setStatus(sha, "local-cd/production", "failure", `smoke failed; rollback ${rollback.ok ? "done" : "FAILED"}`);
  if (!rollback.ok) throw new Error(`ROLLBACK FAILED, act manually:\n${rollback.out.slice(-1500)}`);
  if (pendingMigrations) log("Note: D1 migrations were applied and are NOT rolled back; use the time-travel restore point above if needed.");
  throw new Error(`deploy rolled back to ${previous}`);
}

function hasLocalCiStatus(sha) {
  const json = JSON.parse(gh(["api", `repos/${REPO}/commits/${sha}/status`]));
  return (json.statuses ?? []).some((s) => s.context === "local-ci" && s.state !== "pending");
}

async function watch() {
  const interval = Number(flags.interval ?? 120);
  log(`watching ${REPO} every ${interval}s (Ctrl+C to stop); fork pull requests are ignored`);
  for (;;) {
    try {
      ensureWorkspace();
      const prs = JSON.parse(gh(["pr", "list", "--repo", REPO, "--state", "open", "--json", "number,headRefOid,isCrossRepository"]));
      const targets = [
        { ref: "main", sha: resolveRef("main") },
        ...prs.filter((pr) => !pr.isCrossRepository).map((pr) => ({ ref: `pr:${pr.number}`, sha: pr.headRefOid })),
      ];
      for (const target of targets) {
        if (hasLocalCiStatus(target.sha)) continue;
        await verify(target.ref);
      }
    } catch (error) {
      log(`watch error: ${error.message}`);
    }
    await delay(interval * 1000);
  }
}

try {
  if (command === "verify") {
    const result = await verify(String(flags.ref ?? "main"));
    process.exitCode = result.ok ? 0 : 1;
  } else if (command === "deploy") {
    await deploy(String(flags.ref ?? "main"));
  } else if (command === "watch") {
    await watch();
  } else {
    console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 26).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
  }
} catch (error) {
  log(`ERROR: ${error.message}`);
  process.exitCode = 1;
}
