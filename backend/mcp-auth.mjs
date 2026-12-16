// Bearer checks for the MCP listener (FCV-021), delegated to FronyAuth's POST /introspect. Both OAuth
// access tokens (fbat_) and frony_ API keys arrive as `Authorization: Bearer` and are judged the same way.
// Fail closed: no token or `active:false` is a 401; FronyAuth unreachable, slow or answering anything but
// 200 is `AuthUnavailable` (a 503), never a pass and never a 401.
import { createHash } from "node:crypto";
import { log as writeLog } from "./log.mjs";

export const authVariables = ["FRONY_AUTH_URL", "FRONY_SERVICE_KEY", "FRONY_AUTH_ISSUER", "FRONYCANVAS_MCP_RESOURCE"];
const activeTtl = 60_000;
const inactiveTtl = 5_000;

export class AuthUnavailable extends Error {}

// The auth settings, or { missing } naming each unset or unusable variable. Values are never logged.
export function authConfig(env) {
  const missing = authVariables.filter((name) => !env[name]);
  const problems = [];
  const url = (name) => {
    try {
      return new URL(env[name]);
    } catch {
      problems.push(`${name} is not a URL`);
      return null;
    }
  };
  if (missing.length) return { missing };
  url("FRONY_AUTH_URL");
  url("FRONY_AUTH_ISSUER");
  const resource = url("FRONYCANVAS_MCP_RESOURCE");
  if (env.FRONY_AUTH_ISSUER.endsWith("/")) problems.push("FRONY_AUTH_ISSUER must not end with a slash");
  if (problems.length) return { missing: problems };
  // RFC 9728 with the resource's path as suffix: https://canvas.frony.app/.well-known/oauth-protected-resource/mcp
  const metadataPath = `/.well-known/oauth-protected-resource${resource.pathname === "/" ? "" : resource.pathname}`;
  return {
    authUrl: env.FRONY_AUTH_URL.replace(/\/+$/, ""),
    serviceKey: env.FRONY_SERVICE_KEY,
    issuer: env.FRONY_AUTH_ISSUER,
    resource: env.FRONYCANVAS_MCP_RESOURCE,
    metadataPath,
    metadataUrl: new URL(metadataPath, resource).href,
  };
}

// `verifyToken(token)` resolves to { caller, type } for an active token or null for a missing or inactive
// one, and rejects with AuthUnavailable when FronyAuth cannot give a verdict. Verdicts are cached by
// sha256(token): active ones at most 60 s and never past `expires_at`, inactive ones 5 s.
// `log` takes a message and optional fields; the default writes the server's JSON log (FCV-043).
const authLog = {
  log: (message, fields) => writeLog("auth", fields?.event ?? "note", { ...fields, event: undefined, message }),
  error: (message, fields) => writeLog("auth", fields?.event ?? "error", { ...fields, event: undefined, message }, "error"),
};

export function createVerifier({ authUrl, serviceKey, timeoutMs = 2000, now = Date.now, log = authLog }) {
  const cache = new Map();
  // Expired verdicts are dropped whenever the cache grows past 1000, so random tokens cannot fill memory.
  const remember = (key, entry, at) => {
    if (cache.size >= 1000) for (const [old, value] of cache) if (value.until <= at) cache.delete(old);
    cache.set(key, entry);
  };

  async function introspect(token) {
    let lastError;
    // One retry, for a network error or a timeout only: an answer, whatever it is, is final.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await fetch(`${authUrl}/introspect`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
          body: JSON.stringify({ token }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        lastError = error;
      }
    }
    throw new AuthUnavailable(`FronyAuth unreachable: ${lastError?.cause?.code ?? lastError?.name ?? "error"}`);
  }

  async function verifyToken(token) {
    if (!token) return null;
    const key = createHash("sha256").update(token).digest("hex");
    const at = now();
    const cached = cache.get(key);
    if (cached && cached.until > at) return cached.verdict;
    cache.delete(key);
    const response = await introspect(token);
    if (response.status === 401) {
      log.error("FronyCanvas MCP: FronyAuth refused the service key (introspect answered 401). Check FRONY_SERVICE_KEY.", { event: "service_key_refused" });
      throw new AuthUnavailable("FronyAuth refused the service key");
    }
    if (response.status !== 200) throw new AuthUnavailable(`FronyAuth answered ${response.status}`);
    let result;
    try {
      result = await response.json();
    } catch {
      throw new AuthUnavailable("FronyAuth answered with something other than JSON");
    }
    if (result?.active !== true) {
      remember(key, { verdict: null, until: at + inactiveTtl }, at);
      return null;
    }
    const verdict = { caller: String(result.caller ?? "unknown"), type: result.type };
    const expires = result.expires_at ? Date.parse(result.expires_at) : NaN;
    const until = Math.min(at + activeTtl, Number.isFinite(expires) ? expires : Infinity);
    if (until > at) remember(key, { verdict, until }, at);
    log.log(`FronyCanvas MCP: token accepted for ${verdict.caller}`, { event: "token_accepted", caller: verdict.caller });
    return verdict;
  }

  return { verifyToken, clearCache: () => cache.clear() };
}
