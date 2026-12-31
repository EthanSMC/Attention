import type { CDPSession } from "playwright";
import { allowedResource } from "./network-policy.js";

interface Paused { requestId: string; frameId: string; resourceType: string; request: { url: string; method: string } }
interface LocalTunnel { server: string; username: string; password: string }
interface Challenge { requestId: string; authChallenge: { source?: string; origin: string; scheme: string; realm: string } }
const types = new Set(["Document", "Script", "Stylesheet", "Image", "Font", "XHR", "Fetch"]);

/** Request-stage CDP events include redirects; a Playwright route by itself
 * does not validate every redirect hop before cookies/headers are sent. */
export async function installArticleRequestGate(session: CDPSession, source: string, tunnel?: LocalTunnel) {
  if (tunnel && !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(tunnel.server))
    throw new Error("unexpected_local_proxy");
  const { frameTree } = await session.send("Page.getFrameTree");
  const pending = new Set<Promise<void>>();
  let count = 0;
  const handle = async (event: Paused) => {
    try {
      const navigation = event.resourceType === "Document";
      const boundedFetch = event.resourceType === "XHR" || event.resourceType === "Fetch";
      const permitted = ++count <= 300 && event.frameId === frameTree.frame.id && event.request.method === "GET" &&
        types.has(event.resourceType) && allowedResource(event.request.url, source, navigation || boundedFetch);
      await session.send(permitted ? "Fetch.continueRequest" : "Fetch.failRequest", permitted ?
        { requestId: event.requestId } : { requestId: event.requestId, errorReason: "BlockedByClient" });
    } catch { await session.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" }).catch(() => {}); }
  };
  const paused = (event: Paused) => {
    const operation = handle(event); pending.add(operation);
    void operation.finally(() => pending.delete(operation));
  };
  // This CDP session owns Fetch interception. A separate Playwright proxy
  // handler can miss its 407 challenge. Bind the per-process credentials to
  // the exact loopback proxy. Never supply them to an origin (401).
  const attempted = new Set<string>();
  const authenticate = ({ requestId, authChallenge: c }: Challenge) => {
    const allow = tunnel && c.source === "Proxy" && c.origin === tunnel.server &&
      c.scheme === "basic" && c.realm === "attention" && !attempted.has(requestId) && attempted.size < 300;
    if (allow) attempted.add(requestId);
    const operation = session.send("Fetch.continueWithAuth", {
      requestId, authChallengeResponse: allow && tunnel ? {
        response: "ProvideCredentials", username: tunnel.username, password: tunnel.password,
      } : { response: "CancelAuth" },
    }).then(() => {}, () => {});
    pending.add(operation);
    void operation.finally(() => pending.delete(operation));
  };
  session.on("Fetch.requestPaused", paused);
  if (tunnel) session.on("Fetch.authRequired", authenticate);
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }], handleAuthRequests: !!tunnel });
  return {
    // Close the browser context first. Never disable Fetch on a live page,
    // which could release an in-flight blocked request to the network.
    async close() {
      session.off("Fetch.requestPaused", paused);
      if (tunnel) session.off("Fetch.authRequired", authenticate);
      await Promise.allSettled(pending);
    },
  };
}
