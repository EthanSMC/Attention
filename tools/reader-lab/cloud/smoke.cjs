const {chromium}=require("playwright-core");
const fs=require("node:fs");
const os=require("node:os");
(async function check(){
  if(!process.getuid()||Object.keys(os.networkInterfaces()).some(x=>x!=="lo"))throw Error("namespace");
  const flags=fs.readFileSync("/proc/self/status","utf8");
  if(!/^CapEff:\s+0+$/m.test(flags)||fs.existsSync("/run/docker.sock")||(fs.existsSync("/home")&&fs.readdirSync("/home").length>0))throw Error("mount");
  const b=await chromium.launch({executablePath:"/opt/browser/lib/chromium/chromium",
    headless:false,chromiumSandbox:true,timeout:20000,args:["--disable-background-networking","--disable-sync","--disable-extensions","--disable-quic"]});
  try {
    const page=await b.newPage({offline:true,permissions:[],acceptDownloads:false});
    await page.setContent("<html><body><article>中文页面读取验证</article></body></html>");
    if(await page.locator("article").innerText()!=="中文页面读取验证")throw Error("render");
    const children=fs.readdirSync("/proc").filter(k=>/^\d+$/.test(k)).flatMap(k=>{
      try {
        const t=fs.readFileSync("/proc/"+k+"/cmdline","utf8");
        if(!t.includes("--type=renderer"))return [];
        const stat=fs.readFileSync("/proc/"+k+"/status","utf8");
        return [!t.includes("--no-sandbox")&&/^Seccomp:\s+2$/m.test(stat)&&/^NoNewPrivs:\s+1$/m.test(stat)];
      }catch{return [];}
    });
    if(!children.length||!children.every(Boolean))throw Error("renderer_isolation");
    console.log(JSON.stringify({render:true,rendererSandbox:true,network:"loopback_only",chrome:b.version(),uid:process.getuid(),count:children.length}));
  } finally {await b.close();}
})().catch(e=>{console.error(String(e.message).slice(0,1700));process.exitCode=1;});
