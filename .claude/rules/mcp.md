---
paths:
  - "backend/mcp*.mjs"
  - "backend/index.mjs"
  - "test/mcp*.mjs"
  - "test/mock-introspect.mjs"
  - "test/browser-server.mjs"
---
# MCP server
- The MCP server (`backend/mcp.mjs`) is a second listener in the backend process, started only when `FRONYCANVAS_MCP_PORT` is set (host `FRONYCANVAS_MCP_HOST`, default `127.0.0.1`); it shares the project lock, sidecar queues and event registry, and never mounts `/api`. Stateless streamable HTTP: a new server and transport per POST, no session ids, GET and DELETE answer 405 (FCV-021).
- Fail closed: with the port set, a missing `FRONY_AUTH_URL`, `FRONY_SERVICE_KEY`, `FRONY_AUTH_ISSUER` or `FRONYCANVAS_MCP_RESOURCE` stops the process at start-up. Only a missing or `active:false` token is a 401 (with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`); FronyAuth unreachable, slow (2 s, one retry) or answering anything but 200, including a 401 for a wrong service key, is a 503. Never 401 for an outage and never open (FCV-021).
- `verifyToken` (`backend/mcp-auth.mjs`) posts `{"token"}` to `/introspect` with the service key as bearer, accepts only `active: true` and checks no aud, sub or scope; verdicts are cached by sha256(token), active at most 60 s and never past `expires_at`, inactive 5 s. Log `caller`, never a token (FCV-021).
- CORS only on `/mcp` (methods GET, POST, DELETE, OPTIONS) and the metadata route (GET, OPTIONS): `Access-Control-Allow-Origin: *`, request headers echoed, `Access-Control-Expose-Headers: WWW-Authenticate, Mcp-Session-Id`, preflights pass without a token, and the 401 and 503 carry the headers too. The metadata document (`resource`, `authorization_servers: [issuer]`, `bearer_methods_supported: ["header"]`, `resource_name`) is served without auth (FCV-021).
- One tool call is one write: `edit_canvas` applies all its changes in a fixed order through `writeBoard`'s transform form (read, transform, validate, snapshot, write, emit under one lock hold) with source `mcp` and the revision the AI read; any failing change writes nothing. Edits go only through `shared/board-graph.js`; reads leave out layout, viewport and decorations, and writes never take coordinates (FCV-021).
- `update_nodes[].edits` (never with `body`) apply in order, and each `old_text` must occur exactly once, overlaps counted, in the body as the earlier edits left it, else `text_not_found`/`text_ambiguous` and nothing is written; there is deliberately no replace-all, since Korean particles change with the word. Every read an edit may follow (`read_canvas` with `bodies` or `known_revision`, `find_text`) returns the revision, so an edit never needs a full re-read (FCV-037).
- Tool descriptions are English, open with when to use the tool in the words a person would type, then what must come first and when not to use it, within 2 KB; `instructions` stay within 512 characters and say to call `help`, whose guide names every tool. Every error result is `{ code, message, retryable, next_tool }` with an English message; map each new server code in `errorTable` (FCV-021).
- Test servers get the mock introspection (`test/mock-introspect.mjs`) and drop inherited `FRONY_*` variables, so no test calls a real FronyAuth.
