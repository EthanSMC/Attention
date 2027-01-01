// An immutable experimental archive. "Best" is scoped to the exact same
// case fingerprint and measurement tier, never to production traffic.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {digest} from "../contract.mjs";
import {kinds,parseCandidates} from "./research.mjs";
import {lessons} from "./request.mjs";
import {decode,store,receipt} from "./replay.mjs";
import {loadStudy} from "./audit.mjs";

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function testLabels(observer,program) {
  const table=new Map(observer.map(t=>[t.key,t]));
  return program.map(r=>{
    const old=table.get(r.key);
    if(!old)throw Error("missing_partner");
    const before=old.status==="passed",after=r.status==="passed";
    return {key:r.key,a:old.status,b:r.status,delta:before?(after?"retained":"regressed"):(after?"fixed":"unresolved")};
  });
}

export function historyFor(dir) {
  const {lock,baseline,candidates}=loadStudy(dir);
  const audit=decode(path.join(dir,"followup/audit.json"));
  if(audit.sealed.readers!==digest(JSON.stringify(candidates))||audit.sealed.prior!==digest(JSON.stringify(lock)))
    throw Error("unbound_audit");
  const failures=new Set(),groups={};
  for(const g of kinds) {
    const frozen=decode(path.join(dir,g,"freeze.json"));
    const first=receipt(dir,g,"draft"),second=receipt(dir,g,"revise");
    const revision=parseCandidates(second.raw,"revise",second.finish);
    const original=decode(path.join(dir,g,"check.json"));
    const raw=frozen.trials.filter(t=>t.mode==="raw"&&!t.variant);
    const a=raw.find(t=>t.phase==="draft"),b=raw.find(t=>t.phase==="revise");
    const feedback=decode(path.join(dir,g,"feedback.json"));
    if(revision.discardedTest)failures.add("incomplete_program");
    for(const t of feedback)for(const r of [...t.real.examples,...t.synthetic.examples]){
      if(r.status==="passed")continue;
      if(r.issue==="topic")failures.add("author_topics");
      if(r.issue==="wrap"||r.axis==="inline"&&r.status==="partial")failures.add("keep_continuations");
      if(r.axis==="long"&&r.status==="missing"&&g==="wx")failures.add("no_title_anchor");
      if(r.axis==="gated")failures.add("permission_barriers");
      if(r.axis==="media")failures.add("empty_media");
      if(r.axis==="identity")failures.add("title_collision");
    }
    const post=audit.records[g];
    if(post.stress.changed.some(r=>r.axis==="ambiguity"))failures.add("mixed_sources");
    if(!original.pass)failures.add("selector_overfit");
    const noLoss=post.replay.regressions.length===0&&post.stress.regressions.length===0&&
      !post.singleRoot?.regressions?.length;
    const review=!!audit.approvals[g]&&noLoss;
    groups[g]={
      input:lock.input,baseline:baseline[g].key,selected:candidates[g].key,view:candidates[g].mode,
      draftHash:first.hash,revisionHash:second.hash,
      hypothesisCount:parseCandidates(first.raw,"draft").ideas.length,
      testedPrograms:raw.length,pruned:frozen.trials.filter(t=>t.variant!==0).length,
      trials:frozen.trials.map(t=>({source:t.source,program:t.key,phase:t.phase,variant:t.variant,view:t.mode,
        real:t.real,synthetic:t.synthetic,selected:t.key===frozen.winner.key&&t.mode===frozen.winner.mode})),
      modelChange:a&&b?testLabels(a.outcomes,b.outcomes):null,developmentChange:frozen.paired,
      detector:frozen.other.diagnostics.synthetic,novelTests:frozen.other.experiment.generated,
      holdout:original.results.check,holdoutPassed:original.pass,
      followup:{origin:"post_holdout",stress:post.stress,paired:post.singleRoot?.after,
        unseenSynthetic:post.newCases.stats,actualTrace:post.replay.after,review},
    };
  }
  return {version:1,input:lock.input,method:"offline_structural_replay",
    automaticPromotion:false,serving:false,lessons:[...failures].sort(),groups};
}

function score(entry) {
  return kinds.reduce((s,g)=>{
    const v=entry.groups[g].followup;
    return s+v.actualTrace.exact+v.stress.after.exact+v.unseenSynthetic.exact;
  },0);
}
export function remember(dir,root) {
  const memory=historyFor(dir);
  const key=digest(JSON.stringify(memory));
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  if(!path.isAbsolute(root)||fs.realpathSync(root)!==root||fs.statSync(root).mode&0o077)throw Error("private_history");
  const ledger=path.join(root,memory.input);
  fs.mkdirSync(ledger,{recursive:true,mode:0o700});
  if(fs.realpathSync(ledger)!==ledger)throw Error("invalid_ledger");
  const dst=path.join(ledger,key+".json");
  store(dst,memory);
  const versions=fs.readdirSync(ledger).filter(name=>/^[a-f0-9]{64}\.json$/u.test(name)).map(name=>{
    const entry=decode(path.join(ledger,name));
    if(digest(JSON.stringify(entry))+".json"!==name||entry.input!==memory.input||
       entry.method!==memory.method||entry.serving!==false)throw Error("modified_history");
    return {key:name.slice(0,64),entry};
  }).sort((a,b)=>score(b.entry)-score(a.entry)||a.key.localeCompare(b.key));
  const previous=path.join(ledger,"best.json");
  const stored=fs.existsSync(previous)?decode(previous):null;
  const eligible=versions.filter(v=>kinds.every(g=>v.entry.groups[g].followup.review));
  const retained=eligible.find(v=>stored?.key===v.key);
  const winner=retained&&score(retained.entry)===score(eligible[0].entry)?retained:eligible[0];
  if(winner){
    const best={key:winner.key,method:memory.method,serving:false};
    if(!same(best,stored)){
      const tmp=previous+"."+process.pid+".tmp";
      store(tmp,best);
      fs.renameSync(tmp,previous);
    }
  }
  return {key,versions:versions.length,best:winner?.key??null,
    lessons:[...new Set(versions.flatMap(v=>v.entry.lessons.filter(x=>lessons.includes(x))))].sort()};
}
// A different batch may reuse a failure hypothesis, never an old score or
// a copied page. Only approved vocabulary can be carried forward.
export function priorLessons(root) {
  if(!root||!fs.existsSync(root))return [];
  if(!path.isAbsolute(root)||fs.realpathSync(root)!==root||fs.statSync(root).mode&0o077)
    throw Error("private_history");
  const found=new Set();
  for(const scope of fs.readdirSync(root)) {
    if(!/^[0-9a-f]{64}$/u.test(scope))continue;
    const dir=path.join(root,scope);
    if(fs.realpathSync(dir)!==dir)throw Error("invalid_ledger");
    const best=path.join(dir,"best.json");
    if(!fs.existsSync(best))continue;
    const ref=decode(best);
    if(!/^[0-9a-f]{64}$/u.test(ref.key)||ref.serving!==false)throw Error("invalid_history");
    const record=decode(path.join(dir,ref.key+".json"));
    if(digest(JSON.stringify(record))!==ref.key||record.input!==scope||record.serving!==false||
      record.method!=="offline_structural_replay")throw Error("modified_history");
    for(const item of record.lessons)if(lessons.includes(item))found.add(item);
  }
  return [...found].sort();
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [dir,root]=process.argv.slice(2);
  console.log(remember(dir,root));
}
