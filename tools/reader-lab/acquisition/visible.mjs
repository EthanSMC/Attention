import {setTimeout as pause} from "node:timers/promises";
import {readWeChatEvidence} from "./capture.mjs";

// Local, attended research only. A new browser and fresh, empty contexts.
// Web servers and the production private reader must keep their own pinned
// transport. This adapter never attaches to an existing user profile.
export async function withVisibleReader(driver,ownerGrant,operation) {
  if(!(ownerGrant instanceof Set) || !ownerGrant.size || ownerGrant.size>200 ||
      typeof operation!=="function" || process.platform!=="darwin")throw Error("permission_required");
  const approved=new Set(ownerGrant);
  const used=new Set();
  let browser,closed=false;
  const requireGrant=source=>{
    if(closed||!approved.has(source)||!ownerGrant.has(source)||
       !/^https:\/\/mp\.weixin\.qq\.com\/s\/[A-Za-z0-9_-]{20,40}$/u.test(source))
      throw Error("permission_required");
  };
  const open=async source=>{
    requireGrant(source);
    if(used.has(source))throw Error("already_read");
    used.add(source);
    if(!browser)browser=await driver.chromium.launch({
      channel:"chromium",headless:false,chromiumSandbox:true,timeout:20000,
      args:["--disable-quic","--disable-background-networking","--disable-extensions",
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp","--disable-sync"],
    });
    if(used.size>1)await pause(3800);
    requireGrant(source);
    let context,gate;
    try{
      context=await browser.newContext({acceptDownloads:false,permissions:[],serviceWorkers:"block"});
      await context.routeWebSocket("**/*",socket=>socket.close());
      const page=await context.newPage();
      context.on("page",x=>{if(x!==page)void x.close().catch(()=>{});});
      gate=await driver.installArticleRequestGate(await context.newCDPSession(page),source);
      page.on("dialog",d=>void d.dismiss().catch(()=>{}));
      page.on("download",d=>void d.cancel().catch(()=>{}));
      requireGrant(source);
      const res=await page.goto(source,{waitUntil:"domcontentloaded",timeout:24000});
      if(!res?.ok()||page.url()!==source)throw Error("blocked");
      await pause(1100);
      const first=await readWeChatEvidence(page,source,driver);
      await pause(1500);
      const second=await readWeChatEvidence(page,source,driver);
      requireGrant(source);
      return {source,first,second};
    }finally{
      await context?.close().catch(()=>{});
      await gate?.close();
    }
  };
  try {return await operation(open);}
  finally {closed=true;await browser?.close();}
}
