// Import and bundle the very same quota used by the running HL writer.
// Run in that writer only. The VM and all article fixtures stay elsewhere.
import fs from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {Quota} from "@attention/production-writer";
import {accessSchema,guide,taskSchema} from "./protocol.mjs";
import {createHash} from "node:crypto";
import {syntaxCheck} from "./contract.mjs";
import {researchRequest} from "./acquisition/request.mjs";

const quotaFile="/var/lib/attention-writer/budget.sqlite";
const credential="/run/secrets/attention_hl_deepseek";
const MODEL="deepseek-flash";
const tag=s=>createHash("sha256").update(s).digest("hex");

async function ask() {
  const encoded=process.env.ATTENTION_LAB_PACKET;
  if(!encoded||encoded.length>24_000)throw Error("large_request");
  const packet=JSON.parse(Buffer.from(encoded,"base64").toString("utf8"));
  if(!/^[a-f0-9]{16}$/u.test(packet.id))throw Error("unknown_release");
  const research=Object.hasOwn(packet,"acquisition");
  if(Object.keys(packet).some(k=>k!=="id"&&k!==(research?"acquisition":"input")))throw Error("invalid_packet");
  const task=research?packet.acquisition:taskSchema.parse(packet.input);
  const access=research?undefined:accessSchema.parse(task.access);
  const slot=research?"acquisition."+task.group+".":"";
  const quota=new Quota(quotaFile);
  const ledger=new DatabaseSync("/var/lib/attention-writer/reader-lab.sqlite");
  ledger.exec("PRAGMA busy_timeout=500; CREATE TABLE IF NOT EXISTS reader_runs (id TEXT NOT NULL, phase TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL, content TEXT, PRIMARY KEY(id,phase));");
  try {
    const lookup=phase=>ledger.prepare("SELECT status,content FROM reader_runs WHERE id=? AND phase=?").get(packet.id,slot+phase);
    const record=research&&task.phase==="revise"?lookup("draft"):null;
    const request=research?researchRequest(task,record?.status==="done"?JSON.parse(record.content):null):null;
    const previous=lookup(task.phase);
    if(previous) {
      if(previous.status!=="done") throw Error("prior_dispatch_not_complete");
      const cached=JSON.parse(previous.content);
      if(research&&cached.requestHash!==request.requestHash)throw Error("changed_request");
      return cached;
    }
    // Never let an arbitrary program be uploaded as 'previous code'.
    if(!research&&task.phase==="revise"){
      const first=ledger.prepare("SELECT status,content FROM reader_runs WHERE id=? AND phase='draft'").get(packet.id);
      if(first?.status!=="done")throw Error("no_draft");
      const data=JSON.parse(first.content);
      let readers=[];
      try { readers=JSON.parse(data.raw).readers??[]; } catch { /* request a new format */ }
      if(JSON.stringify(data.access)!==JSON.stringify(access)||
          task.feedback.some(f=>!readers.some(r=>{
            try{return syntaxCheck(r.code).code===f.source;}catch{return false;}
          })))throw Error("unknown_feedback");
    }
    const key=fs.readFileSync(credential,"utf8").trim();
    if(!/^sk-[a-zA-Z0-9_-]{16,250}$/u.test(key))throw Error("credential_unavailable");
    const now=Date.now();
    if(quota.used(now)+(task.phase==="draft"?2:1)>12)throw Error("budget");
    ledger.prepare("INSERT INTO reader_runs(id,phase,at,status) VALUES(?,?,?,'sending')").run(packet.id,slot+task.phase,now);
    if(!quota.charge(now))throw Error("budget");
    const res=await fetch("https://api.deepseek.com/chat/completions",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(85_000),
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},
      body:JSON.stringify(request?.payload??{model:MODEL,stream:false,thinking:{type:"disabled"},
        response_format:{type:"json_object"},max_tokens:1800,
        messages:[{role:"system",content:guide},{role:"user",content:JSON.stringify(task)}]}),
    });
    if(!res.ok)throw Error("provider_"+res.status);
    const pieces=[];
    let bytes=0;
    for await (const part of res.body) {
      bytes+=part.length;
      if(bytes>100_000)throw Error("large_reply");
      pieces.push(part);
    }
    const data=JSON.parse(Buffer.concat(pieces).toString("utf8"));
    if(!/^(deepseek-flash|deepseek-v4\.1-flash(?:-[0-9]{4,8})?)$/iu.test(data.model))throw Error("wrong_model");
    const raw=data.choices?.[0]?.message?.content;
    if(typeof raw!=="string"||Buffer.byteLength(raw)>18_000||raw.includes(key))throw Error("invalid_reply");
    const reply={phase:task.phase,access,model:data.model,used:quota.used(Date.now()),finish:data.choices[0].finish_reason,
      input:data.usage.prompt_tokens,output:data.usage.completion_tokens,raw,digest:tag(raw)};
    if(request)Object.assign(reply,{group:request.group,hash:reply.digest,requestHash:request.requestHash,
      memoryHash:request.memoryHash,observed:request.observed,at:new Date(now).toISOString()});
    ledger.prepare("UPDATE reader_runs SET status='done',content=? WHERE id=? AND phase=?").run(JSON.stringify(reply),packet.id,slot+task.phase);
    ledger.prepare("DELETE FROM reader_runs WHERE at<?").run(now-7*86_400_000);
    return reply;
  } finally {ledger.close();quota.close();}
}

ask().then(r=>process.stdout.write(JSON.stringify(r))).catch(e=>{
  const status=/^(?:budget|provider_\d+|no_draft|prior_dispatch_not_complete|unknown_feedback|wrong_model|credential_unavailable|large_reply|invalid_reply)$/u.test(e?.message)?e.message:"request_failed";
  console.error(status);
  process.exitCode=1;
});
