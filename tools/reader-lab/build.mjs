import {build} from "esbuild";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";

const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(process.env.ATTENTION_SOURCE_ROOT || path.join(here,"../.."));
const deps=path.join(here,"node_modules");
const manifest=JSON.parse(fs.readFileSync(path.join(here,"package.json"),"utf8"));
for(const [name,pin] of Object.entries({...manifest.dependencies,...manifest.devDependencies})){
  const packageFile=path.join(deps,name,"package.json");
  if(JSON.parse(fs.readFileSync(packageFile,"utf8")).version!==pin)throw Error("wrong_dependency");
}
const bundle=path.join(here,"dist");
fs.mkdirSync(bundle,{recursive:true,mode:0o700});
for(const [entry,output] of [["main","lab"],["broker","broker"]]){
  const result=await build({entryPoints:[path.join(here,entry+".mjs")],platform:"node",bundle:true,write:false,
    format:"cjs",target:"node24",legalComments:"inline",metafile:true,
    alias:{"@attention/production-writer":path.join(root,"apps/fetcher/src/hl/gateway.ts"),
      "@attention/content-reader":path.join(root,"packages/content-reader/src/index.ts"),
      "@attention/content-reader-contracts":path.join(root,"packages/content-reader-contracts/src/index.ts"),
      ...Object.fromEntries(Object.keys(manifest.dependencies).map(k=>[k,path.join(deps,k)]))},
    nodePaths:[deps], logLevel:"warning"});
  const bytes=result.outputFiles[0].contents;
  const source=Buffer.from(bytes).toString("utf8");
  if(output==="lab"&&(source.includes("api.deepseek.com")||source.includes("/run/secrets/")))throw Error("secret_boundary");
  if(output==="broker"&&(source.includes("quickjs-emscripten-core")||source.includes("newQuickJSWASMModuleFromVariant")))throw Error("evaluator_in_broker");
  fs.writeFileSync(path.join(bundle,output+".cjs"),bytes,{mode:0o600});
  console.log(output,bytes.length,createHash("sha256").update(bytes).digest("hex"));
}
