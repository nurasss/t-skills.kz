// Sets the BCC terminal secrets in Cloudflare without the MAC key ever being
// shown, logged or written to disk. Run it yourself in a terminal:
//
//   node scripts/bcc-set-secrets.mjs --terminal 90040501
//
// It asks for key component 1 and component 2 (hex, from the bank's
// password-protected archives; typing is hidden), combines them with XOR,
// checks the result and pipes it straight into
// `wrangler secret put BCC_MAC_KEY`. Then it sets BCC_TERMINAL_ID.
// Nothing is printed except lengths and a short fingerprint (first 4 hex of
// SHA-256 of the key) so you can tell later whether the same key was used.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

const args = process.argv.slice(2);
const terminal = args[args.indexOf("--terminal") + 1];
const wranglerArgs = ["--config", "wrangler.jsonc", "--env", process.env.BCC_ENV ?? "production"];

function readHidden(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(value);
        }
        if (char === "\u0003") { process.stdout.write("\n"); process.exit(130); }
        if (char === "\u007f" || char === "\b") { if (value.length) { value = value.slice(0, -1); process.stdout.write("\b \b"); } continue; }
        value += char;
        process.stdout.write("*");
      }
    };
    stdin.on("data", onData);
  });
}

function cleanHex(value) {
  return value.replace(/[\s:-]/g, "").toUpperCase();
}

function putSecret(name, value) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["-y", "wrangler@4.146.0", "secret", "put", name, ...wranglerArgs], { stdio: ["pipe", "inherit", "inherit"], shell: process.platform === "win32" });
    child.stdin.end(value);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`wrangler secret put ${name} failed (${code})`))));
  });
}

if (!process.stdin.isTTY) {
  console.error("Run this in an interactive terminal.");
  process.exit(1);
}
if (!/^\d{8}$/.test(terminal ?? "")) {
  console.error("Usage: node scripts/bcc-set-secrets.mjs --terminal <8-digit TID from the bank letter>");
  process.exit(1);
}

const first = cleanHex(await readHidden("Компонент 1 (hex, ввод скрыт): "));
const second = cleanHex(await readHidden("Компонент 2 (hex, ввод скрыт): "));
for (const [label, part] of [["1", first], ["2", second]]) {
  if (!/^[0-9A-F]+$/.test(part) || part.length % 2 !== 0) {
    console.error(`Компонент ${label}: ожидается шестнадцатеричная строка чётной длины (сейчас ${part.length} символов).`);
    process.exit(1);
  }
}
if (first.length !== second.length) {
  console.error(`Компоненты разной длины (${first.length} и ${second.length}) — проверьте, что скопировали целиком.`);
  process.exit(1);
}
const key = Buffer.from(first, "hex").map((byte, index) => byte ^ Buffer.from(second, "hex")[index]);
const keyHex = Buffer.from(key).toString("hex").toUpperCase();
if (keyHex.length < 32 || keyHex.length > 128) {
  console.error(`Длина ключа ${keyHex.length} hex-символов, сайт принимает 32–128. Уточните у банка формат.`);
  process.exit(1);
}
const fingerprint = createHash("sha256").update(keyHex).digest("hex").slice(0, 4);
console.log(`Ключ собран: ${keyHex.length / 2} байт, отпечаток ${fingerprint}. Записываю в Cloudflare…`);

await putSecret("BCC_MAC_KEY", keyHex);
await putSecret("BCC_TERMINAL_ID", terminal);
console.log("Готово: BCC_MAC_KEY и BCC_TERMINAL_ID записаны. Значения нигде не сохранены.");
