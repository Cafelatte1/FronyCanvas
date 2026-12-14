import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthUnavailable, authConfig, authVariables, createVerifier } from "../backend/mcp-auth.mjs";
import { mockServiceKey, mockTokens, startMockIntrospect } from "./mock-introspect.mjs";

let mock;
const quiet = { log() {}, error() {} };

before(async () => { mock = await startMockIntrospect(); });
after(() => mock.close());

function verifier(options = {}) {
  mock.calls.length = 0;
  mock.extra = {};
  mock.behaviour = { status: 200, delayMs: 0, drop: 0 };
  let clock = Date.parse("2026-12-15T00:00:00Z");
  const made = createVerifier({ authUrl: mock.url, serviceKey: mockServiceKey, log: quiet, now: () => clock, ...options });
  return { ...made, advance: (ms) => { clock += ms; }, at: () => clock };
}

test("verifyToken accepts active oauth tokens and keys, and sends the token as JSON with the service key", async () => {
  const { verifyToken } = verifier();
  assert.deepEqual(await verifyToken(mockTokens.oauth), { caller: "oauth:mock-client", type: "oauth" });
  assert.deepEqual(await verifyToken(mockTokens.key), { caller: "key:mock", type: "key" });
  assert.deepEqual(mock.calls, [mockTokens.oauth, mockTokens.key]);
});

test("verifyToken answers null for a missing or inactive token, without calling for a missing one", async () => {
  const { verifyToken } = verifier();
  assert.equal(await verifyToken(undefined), null);
  assert.equal(await verifyToken(""), null);
  assert.equal(await verifyToken("fbat_revoked"), null);
  assert.deepEqual(mock.calls, ["fbat_revoked"]);
});

test("an active verdict is cached 60 s", async () => {
  const { verifyToken, advance } = verifier();
  await verifyToken(mockTokens.key);
  advance(59_000);
  await verifyToken(mockTokens.key);
  assert.equal(mock.calls.length, 1);
  advance(1_000);
  await verifyToken(mockTokens.key);
  assert.equal(mock.calls.length, 2);
});

test("an active verdict is never cached past expires_at", async () => {
  const v = verifier();
  mock.extra["fbat_short"] = { active: true, type: "oauth", caller: "oauth:short", expires_at: new Date(v.at() + 10_000).toISOString() };
  await v.verifyToken("fbat_short");
  v.advance(9_000);
  await v.verifyToken("fbat_short");
  assert.equal(mock.calls.length, 1);
  v.advance(1_000);
  await v.verifyToken("fbat_short");
  assert.equal(mock.calls.length, 2);
});

test("an inactive verdict is cached 5 s", async () => {
  const { verifyToken, advance } = verifier();
  await verifyToken("fbat_revoked");
  advance(4_900);
  assert.equal(await verifyToken("fbat_revoked"), null);
  assert.equal(mock.calls.length, 1);
  advance(100);
  await verifyToken("fbat_revoked");
  assert.equal(mock.calls.length, 2);
});

test("a dropped connection is retried once", async () => {
  const { verifyToken } = verifier();
  mock.behaviour.drop = 1;
  assert.deepEqual(await verifyToken(mockTokens.key), { caller: "key:mock", type: "key" });
  assert.deepEqual(mock.calls, [null, mockTokens.key]);
  mock.behaviour.drop = 2;
  await assert.rejects(verifyToken(mockTokens.oauth), AuthUnavailable);
  assert.equal(mock.calls.length, 4);
});

test("a timeout, a non-200 answer and an unreachable FronyAuth are AuthUnavailable, never a verdict", async () => {
  let v = verifier({ timeoutMs: 100 });
  mock.behaviour.delayMs = 300;
  await assert.rejects(v.verifyToken(mockTokens.key), AuthUnavailable);
  assert.equal(mock.calls.length, 2);
  // Let the slow answers finish before the next case counts calls.
  await new Promise((resolve) => setTimeout(resolve, 300));
  v = verifier();
  mock.behaviour.status = 500;
  await assert.rejects(v.verifyToken(mockTokens.key), AuthUnavailable);
  assert.equal(mock.calls.length, 1);
  // Not cached: FronyAuth back, the same token passes.
  mock.behaviour.status = 200;
  assert.ok(await v.verifyToken(mockTokens.key));

  const closed = createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  const down = createVerifier({ authUrl: `http://127.0.0.1:${port}`, serviceKey: mockServiceKey, log: quiet });
  await assert.rejects(down.verifyToken(mockTokens.key), AuthUnavailable);
});

test("a 401 from introspection (wrong service key) is logged loudly and is AuthUnavailable", async () => {
  const logged = [];
  const { verifyToken } = verifier({ serviceKey: "frony_wrong", log: { log() {}, error: (line) => logged.push(line) } });
  await assert.rejects(verifyToken(mockTokens.key), AuthUnavailable);
  assert.match(logged.join("\n"), /refused the service key.*FRONY_SERVICE_KEY/);
  assert.doesNotMatch(logged.join("\n"), new RegExp(mockTokens.key));
});

test("authConfig names every missing variable and derives the suffixed metadata URL", () => {
  assert.deepEqual(authConfig({}).missing, authVariables);
  const env = {
    FRONY_AUTH_URL: "http://auth.internal:8640/", FRONY_SERVICE_KEY: "frony_x",
    FRONY_AUTH_ISSUER: "https://auth.frony.app", FRONYCANVAS_MCP_RESOURCE: "https://canvas.frony.app/mcp",
  };
  const config = authConfig(env);
  assert.equal(config.authUrl, "http://auth.internal:8640");
  assert.equal(config.metadataPath, "/.well-known/oauth-protected-resource/mcp");
  assert.equal(config.metadataUrl, "https://canvas.frony.app/.well-known/oauth-protected-resource/mcp");
  assert.deepEqual(authConfig({ ...env, FRONY_AUTH_ISSUER: "https://auth.frony.app/" }).missing, ["FRONY_AUTH_ISSUER must not end with a slash"]);
});

test("the MCP port set without the auth settings stops the process before it listens", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "fronycanvas-mcp-config-"));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(FRONY|MY)/.test(name)));
    const child = spawn(process.execPath, ["backend/index.mjs"], {
      env: { ...env, PORT: "0", FRONYCANVAS_DATA_DIR: dataDir, FRONYCANVAS_MCP_PORT: "0", FRONY_AUTH_URL: mock.url },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    const [code] = await once(child, "exit");
    assert.notEqual(code, 0);
    assert.match(err, /FRONY_SERVICE_KEY, FRONY_AUTH_ISSUER, FRONYCANVAS_MCP_RESOURCE/);
    assert.doesNotMatch(out, /listening/);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
