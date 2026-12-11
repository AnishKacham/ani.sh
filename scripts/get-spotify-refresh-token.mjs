#!/usr/bin/env node
// One-off helper: runs the Spotify Authorization Code flow and prints a refresh token.
// Usage: npm run auth:spotify
//
// Requires SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET (from .env.local or the environment),
// and http://127.0.0.1:8888/callback registered as a redirect URI in the Spotify dashboard.

import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = path.join(ROOT, ".env.local");

// Minimal .env parser so this script has no dependencies.
// Values already set in the environment take precedence.
function loadEnvFile(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(ENV_FILE);

const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error(
    "Missing SPOTIFY_CLIENT_ID or SPOTIFY_CLIENT_SECRET.\n" +
      "Add them to .env.local (see the Spotify developer dashboard), then run this again.",
  );
  process.exit(1);
}

const PORT = 8888;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const SCOPES = ["user-read-currently-playing", "user-read-recently-played"];
const state = randomBytes(16).toString("hex");

const authUrl =
  "https://accounts.spotify.com/authorize?" +
  new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    scope: SCOPES.join(" "),
    redirect_uri: REDIRECT_URI,
    state,
  }).toString();

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function page(title, body) {
  return `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<body style="font-family:sans-serif;padding:2rem"><h2>${escapeHtml(title)}</h2>
<pre style="white-space:pre-wrap">${escapeHtml(body)}</pre></body>`;
}

async function exchangeCode(code) {
  const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64");
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Token exchange failed (${res.status}): ${JSON.stringify(data)}`);
  }
  if (!data.refresh_token) {
    throw new Error(`Spotify did not return a refresh_token: ${JSON.stringify(data)}`);
  }
  return data;
}

function fail(res, message) {
  res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
  res.end(page("Authorization failed", message));
  console.error(`\nError: ${message}`);
  setTimeout(() => process.exit(1), 100);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, REDIRECT_URI);

  if (url.pathname !== "/callback") {
    res.writeHead(404).end("Not found");
    return;
  }

  const error = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  const returnedState = url.searchParams.get("state");

  if (error) return fail(res, `Spotify returned an error: ${error}`);
  if (returnedState !== state) {
    return fail(res, "State mismatch. Run the script again and use the newest URL.");
  }
  if (!code) return fail(res, "No authorization code in the callback URL.");

  try {
    const tokens = await exchangeCode(code);

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(page("Done", "You can close this tab. Check your terminal for the refresh token."));

    console.log("\nSuccess! Add this line to .env.local:\n");
    console.log(`SPOTIFY_REFRESH_TOKEN=${tokens.refresh_token}\n`);
    console.log(`Granted scopes: ${tokens.scope}`);

    server.close();
  } catch (err) {
    fail(res, err.message);
  }
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. Stop whatever is using it and try again.`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("1. Make sure this redirect URI is registered in your Spotify app:");
  console.log(`   ${REDIRECT_URI}\n`);
  console.log("2. Open this URL in your browser and approve access:\n");
  console.log(`   ${authUrl}\n`);
  console.log("Waiting for Spotify to redirect back...");
});
