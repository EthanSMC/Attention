import {setTimeout as pause} from "node:timers/promises";
import {readWeChatEvidence, inspectPair} from "./capture.mjs";

// Called only by the trusted local reader, never by a candidate or broker.
// Deliberately use a new anonymous process with no persistent profile.
export async function openWeChatArticle(source, driver, consume=inspectPair) {
  const {chromium,sourcePolicy,createEgressProxy,installArticleRequestGate,platformTarget}=driver;
  const policy=sourcePolicy(source);
  const u=new URL(policy.source);
  const target=platformTarget(u.href,"wechat_official_article",u.href);
  if (u.origin!=="https://mp.weixin.qq.com" || !target || "code" in target ||
      !/^\/s\/[a-z0-9_-]{6,128}\/?$/iu.test(u.pathname) || u.search || u.hash)
    throw Error("invalid_input");
  const tunnel=await createEgressProxy(policy.hosts);
  let browser,context,gate;
  try {
    browser=await chromium.launch({channel:"chromium",headless:true,chromiumSandbox:true,timeout:20000,
      proxy:{server:tunnel.proxy.server,bypass:tunnel.proxy.bypass},
      args:["--disable-quic","--disable-background-networking","--disable-extensions",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp","--disable-sync"]});
    context=await browser.newContext({acceptDownloads:false,serviceWorkers:"block",permissions:[]});
    await context.routeWebSocket("**/*", socket=>socket.close());
    const page=await context.newPage();
    context.on("page", p=>{ if (p!==page) void p.close().catch(()=>{}); });
    page.on("dialog",d=>void d.dismiss().catch(()=>{}));
    page.on("download",d=>void d.cancel().catch(()=>{}));
    gate=await installArticleRequestGate(await context.newCDPSession(page),u.href,tunnel.proxy);
    const res=await page.goto(u.href,{waitUntil:"domcontentloaded",timeout:25000});
    if(!res?.ok() || page.url()!==u.href) throw Error("blocked");
    await pause(1000);
    const a=await readWeChatEvidence(page,u.href,driver);
    await pause(1200);
    const b=await readWeChatEvidence(page,u.href,driver);
    return await consume(a,b);
  } finally {
    try { await context?.close().catch(()=>{}); await browser?.close().catch(()=>{}); }
    finally { await tunnel.close(); await gate?.close(); }
  }
}
