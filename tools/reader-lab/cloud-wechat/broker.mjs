// One owner-approved finite campaign. Four distinct slots. This local
// writer runs separately from the untrusted offline evaluator. No API key
// is an argument, a prompt, a return value, a logged exception or a file in the lab.
import {readFileSync,writeFileSync,lstatSync,existsSync} from "node:fs";
import {join} from "node:path";
import {homedir} from "node:os";
import {parseEnv} from "node:util";
import {digest} from "../contract.mjs";
import {compileRequest,groups,phases,parseReply} from "./research.mjs";

const read=file=>JSON.parse(readFileSync(file,"utf8"));
const ownerOnly=(file,dir=false)=>{
  const s=lstatSync(file);
  if(s.uid!==process.getuid()||(s.mode&0o077)||s.isSymbolicLink()||!(dir?s.isDirectory():s.isFile()))throw Error("private_storage");
};
const save=(path,payload)=>writeFileSync(path,JSON.stringify(payload,null,2)+"\n",{mode:0o600,flag:"wx"});
export async function send(dir,group,phase,call=globalThis.fetch){
  ownerOnly(dir,true);
  if(!groups.includes(group)||!phases.includes(phase))throw Error("slot");
  const grant=join(dir,"allowance.json");
  ownerOnly(grant);
  const auth=read(grant);
  const slot=group+"."+phase;
  if(auth.finite!==true||!Number.isSafeInteger(auth.until)||Date.now()>=auth.until||auth.until-Date.now()>86400000||
     !Number.isInteger(auth.calls)||auth.calls<1||auth.calls>4||!auth.slots.includes(slot)||
     new Set(auth.slots).size!==auth.calls||auth.slots.length!==auth.calls)throw Error("no_allowance");
  const earlier=phase==="revise"?read(join(dir,group+".draft.json")):null;
  const assessment=phase==="revise"?read(join(dir,group+".feedback.json")):null;
  const observation=read(join(dir,slot+".observed.json"));
  const req=compileRequest(group,phase,observation,earlier,assessment??[]);
  const reserved=join(dir,slot+".reserved");
  const receipt=join(dir,slot+".json");
  if(existsSync(receipt)){
    const v=read(receipt);
    if(v.requestHash!==req.digest||v.hash!==digest(v.raw)||!existsSync(reserved))throw Error("wrong_replay");
    return v;
  }
  if(existsSync(reserved))throw Error("spent");
  const test=call!==globalThis.fetch;
  if(test&&!auth.fixture)throw Error("untrusted_transport");
  if(!test&&auth.fixture)throw Error("test_only");
  const keyPath=join(homedir(),".config/attention/deepseek.env");
  if(!test)ownerOnly(keyPath);
  const key=test?"offline-stub":parseEnv(readFileSync(keyPath,"utf8")).DEEPSEEK_API_KEY?.trim();
  if(!key||(!test&&!/^sk-[a-z0-9_-]{20,128}$/iu.test(key)))throw Error("no_provider");
  const at=new Date().toISOString();
  save(reserved,{slot,at,requestHash:req.digest});
  const res=await call("https://api.deepseek.com/chat/completions",{method:"POST",signal:AbortSignal.timeout(100000),
    redirect:"error",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify(req.payload)});
  if(!res.ok)throw Error("http_"+res.status);
  const chunks=[];let total=0;
  for await(const part of res.body){total+=part.length;if(total>100000)throw Error("large_response");chunks.push(part);}
  const reply=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if(!/^deepseek-(?:flash|v4\.1-flash(?:-[0-9]{4,8})?)$/iu.test(reply.model))throw Error("unexpected_model");
  const raw=reply.choices?.[0]?.message?.content;
  if(typeof raw!=="string"||!raw||Buffer.byteLength(raw)>18000||raw.includes(key)||/sk-[a-z0-9_-]{16,}/iu.test(raw))throw Error("invalid_content");
  const record={group,phase,at,ended:new Date().toISOString(),requestHash:req.digest,model:reply.model,
    input:reply.usage.prompt_tokens,output:reply.usage.completion_tokens,finish:reply.choices[0].finish_reason,
    hash:digest(raw),raw};
  save(receipt,record);
  return record;
}
if(process.argv[1]?.endsWith("/broker.mjs")){
  process.umask(0o077);
  send(...process.argv.slice(2,5)).then(v=>{
    const p=parseReply(v.raw,v.finish);
    process.stdout.write(JSON.stringify({group:v.group,phase:v.phase,model:v.model,finish:v.finish,input:v.input,
      output:v.output,ideas:p.ideas.length,programs:p.readers.length,test:!!p.test})+"\n");
  }).catch(e=>{
    const reason=/^(http_\d+|wrong_replay|unexpected_model|no_allowance|spent|no_provider|guard|invalid_content|private_storage|slot)$/u.test(e?.message)?e.message:e.name;
    console.error("writer",reason);process.exitCode=1;
  });
}
