// A stand-in for FronyAuth's POST /introspect (FCV-021), for tests and local MCP checks. It answers in the
// confirmed contract's shape and only to callers that present `serviceKey` as their bearer.
// Run alone: `node test/mock-introspect.mjs [port]`; then start the backend with FRONY_AUTH_URL pointed at it
// and FRONY_SERVICE_KEY=frony_mock_service, and connect with one of `mockTokens`.
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const mockServiceKey = "frony_mock_service";
export const mockTokens = {
  oauth: "fbat_mock_oauth_token",
  key: "frony_mock_api_key",
};

const verdicts = () => ({
  [mockTokens.oauth]: { active: true, type: "oauth", caller: "oauth:mock-client", expires_at: new Date(Date.now() + 3_600_000).toISOString() },
  [mockTokens.key]: { active: true, type: "key", caller: "key:mock", expires_at: null },
});

// `behaviour` may be changed while running: { status, delayMs, drop } (drop: close the next n connections
// without an answer). `calls` lists every introspected token; `extra` adds verdicts by token.
export async function startMockIntrospect({ port = 0, host = "127.0.0.1", serviceKey = mockServiceKey } = {}) {
  const mock = { calls: [], extra: {}, behaviour: { status: 200, delayMs: 0, drop: 0 } };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (mock.behaviour.drop > 0) {
      mock.behaviour.drop -= 1;
      mock.calls.push(null);
      return req.socket.destroy();
    }
    const send = (status, value) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (req.method !== "POST" || req.url !== "/introspect") return send(404, { error: "not found" });
    if (req.headers.authorization !== `Bearer ${serviceKey}`) return send(401, { error: "invalid service key" });
    let token;
    try {
      token = JSON.parse(body).token;
    } catch {
      return send(400, { error: "body must be JSON" });
    }
    mock.calls.push(token);
    if (mock.behaviour.delayMs) await new Promise((resolve) => setTimeout(resolve, mock.behaviour.delayMs));
    if (res.destroyed) return;
    if (mock.behaviour.status !== 200) return send(mock.behaviour.status, { error: "mock failure" });
    send(200, mock.extra[token] ?? verdicts()[token] ?? { active: false });
  });
  await new Promise((resolve) => server.listen(port, host, resolve));
  mock.url = `http://${host}:${server.address().port}`;
  mock.close = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return mock;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mock = await startMockIntrospect({ port: Number(process.argv[2] ?? 0) });
  console.log(`Mock FronyAuth introspection on ${mock.url} (service key ${mockServiceKey}); tokens: ${Object.values(mockTokens).join(", ")}`);
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => mock.close().then(() => process.exit(0)));
}
