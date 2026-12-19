#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "Installing dependencies..."
CI=true npm ci --ignore-scripts

echo "Generating Prisma Client..."
npm run prisma:generate

echo "Recording install state..."
node scripts/pretest.mjs --record-install-state

echo "Configuring Git hooks..."
env -u CI -u CONTINUOUS_INTEGRATION node scripts/install-git-hooks.js

if [ ! -f .env ]; then
  echo "Creating .env from .env.example..."
  cp .env.example .env
fi

# shellcheck disable=SC2016
node -e '
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const envPath = path.join(process.cwd(), ".env");
let content = fs.readFileSync(envPath, "utf8");

const PLACEHOLDER_ADMIN_HASHES = new Set([
  "scrypt:c2FsdA==:aGFzaA==",
  "scrypt:AAAAAAAAAAAAAAAAAAAAAA==:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==",
  "scrypt:d2VkZGluZy1lMmUtc2FsdA==:q++ok9TyDBa8bSKUlVR+j/tjiVTGj95CWT5HK8KkpIHzWRnv2t2hAhDz2PkdPUDsMO+ulGpXGCFQAqDKwK7Lxw==",
]);

const PLACEHOLDER_GUEST_PASSCODES = new Set([
  "your-unique-guest-passcode",
  "replace-with-unique-guest-passcode",
]);

const PLACEHOLDER_GUEST_SESSION_SECRETS = new Set([
  "your-dedicated-guest-session-secret",
  "replace-with-random-secret-at-least-32-characters",
]);

function unquote(raw) {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("\"") && trimmed.endsWith("\"")) ||
    (trimmed.startsWith("\x27") && trimmed.endsWith("\x27"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function getEnvVar(text, key) {
  const match = text.match(new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*)$`, "m"));
  return match ? unquote(match[1]) : null;
}

function setEnvVar(text, key, value) {
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
  const line = `${key}="${escaped}"`;
  const re = new RegExp(`^(\\s*(?:export\\s+)?)${key}\\s*=.*$`, "m");
  if (re.test(text)) {
    return text.replace(re, `$1${line}`);
  }
  const suffix = text.endsWith("\n") || text.length === 0 ? "" : "\n";
  return `${text}${suffix}${line}\n`;
}

const dbUrl = "postgresql://wedding:wedding123@db:5432/wedding?schema=public&sslmode=disable";
content = setEnvVar(content, "DATABASE_URL", dbUrl);

const currentHosts = getEnvVar(content, "ALLOWED_HOSTS") || "localhost,127.0.0.1,*.localhost";
const hostList = currentHosts
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);
if (!hostList.includes("*.app.github.dev")) {
  hostList.push("*.app.github.dev");
}
content = setEnvVar(content, "ALLOWED_HOSTS", hostList.join(","));

const currentTrustProxy = getEnvVar(content, "TRUST_PROXY");
if (!currentTrustProxy || currentTrustProxy.trim().toLowerCase() === "false") {
  content = setEnvVar(content, "TRUST_PROXY", "1");
}

const currentAdminHash = getEnvVar(content, "ADMIN_PASSWORD");
if (!currentAdminHash || PLACEHOLDER_ADMIN_HASHES.has(currentAdminHash)) {
  const plainPassword = crypto.randomBytes(12).toString("base64url");
  const scryptHash = execFileSync(
    process.execPath,
    [path.join(process.cwd(), "scripts", "generate-password-hash.mjs"), plainPassword],
    { encoding: "utf8" }
  ).trim();
  content = setEnvVar(content, "ADMIN_PASSWORD", scryptHash);
  const adminPasswordPath = path.join(process.cwd(), ".devcontainer", ".admin-password");
  fs.writeFileSync(adminPasswordPath, `${plainPassword}\n`, { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(adminPasswordPath, 0o600);
  console.log(`Generated Dev Container ADMIN_PASSWORD (saved to .devcontainer/.admin-password): ${plainPassword}`);
}

let guestPasscode = getEnvVar(content, "GUEST_PASSCODE");
if (!guestPasscode || PLACEHOLDER_GUEST_PASSCODES.has(guestPasscode)) {
  guestPasscode = `codespaces-guest-${crypto.randomBytes(6).toString("hex")}`;
  content = setEnvVar(content, "GUEST_PASSCODE", guestPasscode);
}

const guestSessionSecret = getEnvVar(content, "GUEST_SESSION_SECRET");
if (
  !guestSessionSecret ||
  PLACEHOLDER_GUEST_SESSION_SECRETS.has(guestSessionSecret) ||
  guestSessionSecret === guestPasscode
) {
  let secret = crypto.randomBytes(32).toString("hex");
  while (secret === guestPasscode) {
    secret = crypto.randomBytes(32).toString("hex");
  }
  content = setEnvVar(content, "GUEST_SESSION_SECRET", secret);
}

fs.writeFileSync(envPath, content, "utf8");
'

echo "Validating environment..."
npm run preflight:env

echo "Applying Prisma migrations..."
npm run migrate:deploy

echo "Dev Container bootstrap complete. Start the app with: npm run dev"
