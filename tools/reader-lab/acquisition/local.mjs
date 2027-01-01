import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {readFileSync} from "node:fs";
import {build} from "esbuild";
import {z} from "zod";
import {runBatch,intake} from "./system.mjs";
import {selectedReader} from "./audit.mjs";
import {withVisibleReader} from "./visible.mjs";

const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(process.env.ATTENTION_SOURCE_ROOT||path.join(here,"../../.."));

// Only build and import checked-in adapters. Never import a program from a
// receipt, manifest, article, CLI argument or remote source on the host.
export async function projectModules() {
  const entry=path.join(root,"apps/browser-agent");
  const driver=await build({absWorkingDir:root,stdin:{
    contents:[
      'export * from "./packages/collector/src/index.ts";',
      'export {installArticleRequestGate} from "./apps/browser-agent/src/article-request-gate.ts";',
      'export {readPlatformPage} from "./packages/content-reader/src/platform-dom.ts";',
      'export {platformTarget} from "./packages/content-reader/src/platform-target.ts";',
    ].join("\n"),resolveDir:root,loader:"ts"},bundle:true,platform:"node",format:"esm",
    target:"node24",legalComments:"inline",write:false,logLevel:"silent"});
  const sources=await import("data:text/javascript;base64,"+Buffer.from(driver.outputFiles[0].contents).toString("base64"));
  const mod=createRequire(path.join(entry,"package.json"));
  return {...sources,chromium:mod("playwright").chromium};
}
const input=z.array(z.object({key:z.string().regex(/^[A-Z]\d{2,4}$/u),value:z.string().max(12000),
  failure:z.enum(["verification_required","source_not_found","login_required"])}).strict()).min(1).max(200);

// A local caller supplies the explicit failed entries on stdin. This path
// does not open an official-account session. Use an owner-supplied client
// inside the host application for account-only note evidence.
export async function localStudy({dir,entries,known,official,consume}) {
  const records=input.parse(entries);
  const driver=await projectModules();
  const targets=intake(records,driver);
  const index=new Map(records.map(r=>[r.key,r.failure]));
  const grant=new Set(targets.unique.map(r=>r.source));
  const server=new Map(targets.unique.map(r=>[r.source,index.get(r.key)]));
  const select=await selectedReader(dir);
  return withVisibleReader(driver,grant,openWx=>runBatch({entries:records,collector:driver,grant,
    server,known,official,openWx,select,consume}));
}
async function main() {
  const [action,dir]=process.argv.slice(2);
  if(action==="--check-driver"){
    const driver=await projectModules();
    if(!driver.chromium||!driver.extractUrlsFromText||!driver.installArticleRequestGate)throw Error("missing_driver");
    console.log("driver_ready");return;
  }
  if(action!=="--owner-visible"||!dir||process.stdin.isTTY)throw Error("requires_explicit_input");
  const buffer=readFileSync(0);
  if(buffer.length>500000)throw Error("request_size");
  const outcome=await localStudy({dir,entries:JSON.parse(buffer.toString("utf8"))});
  console.log(JSON.stringify(outcome));
}
if(process.argv[1]===fileURLToPath(import.meta.url))
  main().catch(()=>{console.error("local_read_failed");process.exitCode=1;});
