// Owner-side HS. Neither this object nor its callbacks ever enter the VM.
// Identity data is retained only while the authorized batch is in memory.
import {inspectPair,materialize,normalize,noteEnvelope,officialCard,officialNoteId} from "./capture.mjs";
const kPattern=/^[A-Z]\d{2,4}$/u;
const siteKey={wechat_official_article:"wx",xiaohongshu:"xhs"};
const faults=new Set(["identity","blocked","missing","size","unverified","reader_disagreement",
  "unverified_note","incomplete_selection","ambiguous_caption","possibly_truncated","oversize_note",
  "official_no_match","no_local_reader","no_official_client","permission_required","current_gate",
  "unresolved_share","media_only","no_prose","unstable","no_title","source_changed","denied"]);
const failure=e=>faults.has(e?.message)?e.message:"unavailable";

export function intake(entries,collector) {
  if(!Array.isArray(entries)||entries.length>200)throw Error("batch_size");
  const seen=new Map(),ids=new Set(),unique=[],mapping=[];
  for(const item of entries) {
    const {key,value}=item;
    if(!kPattern.test(key)||ids.has(key)||typeof value!=="string"||value.length>12000)throw Error("bad_input");
    ids.add(key);
    const links=collector.extractUrlsFromText(value);
    if(links.length!==1){mapping.push({key,reason:"ambiguous_input"});continue;}
    const source=new URL(links[0]),match=collector.classifySourceUrl(source.href);
    const site=siteKey[match?.adapter.id];
    if(!site){mapping.push({key,reason:"outside_focus"});continue;}
    if(source.username||source.password||source.port||source.hash||
      !["content","shortlink"].includes(match.classification.kind)||
      collector.findDangerousUrlParameters(source.href).some(x=>!(site==="xhs"&&
        match.classification.kind==="content"&&x.parameter==="xsec_token"&&x.location==="query"))) {
      mapping.push({key,reason:"unsupported_input"});continue;
    }
    const short=match.classification.kind==="shortlink";
    if(source.protocol!=="https:"&&!(site==="xhs"&&short&&source.protocol==="http:")){
      mapping.push({key,reason:"insecure"});continue;
    }
    if(seen.has(source.href)){mapping.push({key,sameEntry:seen.get(source.href),site});continue;}
    seen.set(source.href,key);
    const noteId=site==="xhs"&&!short?officialNoteId(source.href):null;
    mapping.push({key,site});
    unique.push(Object.freeze({key,site,source:source.href,short,noteId}));
  }
  return {unique,mapping};
}

function identifiedNote(entry,known) {
  if(!known||known.source!==entry.source||!/^[0-9a-f]{24}$/u.test(known.id))throw Error("unresolved_share");
  if(entry.short) {
    if(!known.historicMatch||known.historicMatch.source!==entry.source||
        officialNoteId(known.historicMatch.final)!==known.id)throw Error("unresolved_share");
  }else if(known.id!==entry.noteId)throw Error("identity");
  if(!known.title?.trim())throw Error("no_title");
  return {id:known.id,title:known.title};
}

async function locateNote(entry,known,official) {
  const expected=identifiedNote(entry,known);
  if(!official)throw Error("no_official_client");
  // Search provider stays with the owner. It must never be a model tool.
  const listing=await official.results(expected.title);
  if(listing.gate)throw Error("current_gate");
  const index=officialCard(expected,listing.cards);
  if(index===null)throw Error("official_no_match");
  return {expected,index};
}
export async function observeNote(entry,known,official,located) {
  const {expected,index}=located??await locateNote(entry,known,official);
  // No model-specified click, arbitrary URL, or use of link query data.
  const local=await official.inspect(index,expected);
  const a=noteEnvelope(expected,local.first),b=noteEnvelope(expected,local.second);
  if(a.tags!==b.tags||a.lines.length!==b.lines.length||a.lines.some((s,i)=>s!==b.lines[i]))throw Error("unstable");
  if(!a.lines.length && !local.mediaVisible)throw Error("no_prose");
  return {a:a.lines,b:b.lines,tags:a.tags,lengths:a.lengths,visibleMedia:!!local.mediaVisible};
}

function observation(entry,evidence,server) {
  const {key,site}=entry, wx=site==="wx";
  if(!wx && evidence.tags>20)throw Error("ambiguous_caption");
  const record={key,site,partition:"check",server,stable:true,matched:true,
    channel:wx?"visible":"app_only",lines:evidence.lengths};
  if(!wx)record.tags=evidence.tags;
  return record;
}
function verifyRead(entry,evidence,route,response) {
  const wx=entry.site==="wx", prefix=wx?1:2;
  if(!route||route.error||route.veto||route.take.length!==1||route.take[0]!==Number(!wx))
    throw Error("no_local_reader");
  if(response?.error||response?.veto||!response?.take?.length)
    throw Error(!evidence.lengths.length&&evidence.visibleMedia?"media_only":"no_prose");
  const indexes=response.take.map(i=>i-prefix);
  const content=materialize(evidence.a,evidence.b,indexes);
  if(!/[\p{Letter}\p{Number}]/u.test(content))throw Error("no_prose");
  return content;
}
function outcome(key,site,stage,reason) {
  return {key,site,stage,reason,chars:0,read:false};
}

// The explicit grant is the actual set of owner-provided links, never a
// domain wildcard. Unsupported rows and aliases stay visible in the report.
export async function runBatch({entries,collector,grant,server,known=new Map(),openWx,official,select,consume,
  blocked=new Set()}) {
  if(!(grant instanceof Set)||!(server instanceof Map)||typeof select!=="function"||
      typeof select.plan!=="function")throw Error("approval_required");
  const {unique,mapping}=intake(entries,collector);
  const approved=new Set(grant),before=new Map(server);
  const ready=[],outcomes=new Map(),pending=[],actions=[],cachedCards=new Map(),observed=new Map();
  for(const e of unique) {
    const previous=before.get(e.source);
    const guarded=e.site==="wx"?previous==="verification_required":["login_required","source_not_found"].includes(previous);
    if(!approved.has(e.source)||!guarded||blocked.has(e.source)) {
      outcomes.set(e.key,outcome(e.key,e.site,"permission","not_approved_or_not_failed"));continue;
    }
    let located,reason,identityKey;
    if(e.site==="xhs") {
      try{
        const expected=identifiedNote(e,known.get(e.source));
        identityKey=expected.id+"\n"+normalize(expected.title);
        if(!cachedCards.has(identityKey))
          cachedCards.set(identityKey,locateNote(e,known.get(e.source),official));
        located=await cachedCards.get(identityKey);
      }
      catch(err){reason=failure(err);}
    }
    const identity=e.site==="wx"||!!located;
    pending.push({e,previous,located,reason,identityKey,request:{site:e.site,allowed:true,currentGate:reason==="current_gate",
      prior:e.site==="wx"?"verify":previous==="login_required"?"login":"unavailable",identity,
      match:!!located,local:e.site==="wx"&&!!openWx,official:!!located}});
  }
  const plan=pending.length?await select.plan(pending.map(r=>r.request)):[];
  if(!Array.isArray(plan)||plan.length!==pending.length)throw Error("unbound_plan");
  for(const [i,{e,previous,located,reason,identityKey}] of pending.entries()) {
    const choice=plan[i];
    if(!["stop","local","official","refresh"].includes(choice))throw Error("unbound_plan");
    actions.push({key:e.key,choice});
    try{
      if(reason)throw Error(reason);
      if(!grant.has(e.source)||blocked.has(e.source))throw Error("permission_required");
      let evidence;
      if(e.site==="wx"){
        if(choice!=="local"||!openWx)throw Error("no_local_reader");
        const pair=await openWx(e.source);
        if(pair.source!==e.source)throw Error("identity");
        const result=inspectPair(pair.first,pair.second);
        evidence={a:pair.first.lines,b:pair.second.lines,lengths:result.lines};
      }else {
        if(choice!=="official"||!located)throw Error("no_official_client");
        if(!observed.has(identityKey))observed.set(identityKey,observeNote(e,known.get(e.source),official,located));
        evidence=await observed.get(identityKey);
      }
      if(!grant.has(e.source)||blocked.has(e.source))throw Error("permission_required");
      const trace=observation(e,evidence,previous);
      ready.push({e,evidence,trace});
    }catch(err){
      const reason=failure(err);
      const stage=["identity","unresolved_share","source_changed","official_no_match","no_title"].includes(reason)
        ?"identity":["no_prose","reader_disagreement","ambiguous_caption","possibly_truncated","unstable"].includes(reason)
          ?"extraction":"acquisition";
      outcomes.set(e.key,outcome(e.key,e.site,stage,reason));
    }
  }
  const packet={version:1,content:"visible_structure_only",rows:ready.map(r=>r.trace)};
  if(ready.length) {
    const predictions=await select(packet);
    for(const {e,evidence} of ready){
      const byKey=rows=>rows.filter(r=>r.key===e.key);
      const route=byKey(predictions.route),reads=byKey(predictions[e.site]);
      let content;
      try {
        if(route.length!==1||reads.length!==1)throw Error("no_local_reader");
        if(!grant.has(e.source)||blocked.has(e.source))throw Error("permission_required");
        content=verifyRead(e,evidence,route[0],reads[0]);
      }catch(err){
        const reason=failure(err);
        outcomes.set(e.key,outcome(e.key,e.site,reason==="media_only"?"media":"extraction",reason));
        continue;
      }
      const chars=[...normalize(content)].length;
      if(consume)await consume(e.key,content); // local in-memory callback only
      outcomes.set(e.key,{key:e.key,site:e.site,stage:"complete",read:true,reason:"verified_text",chars});
    }
  }
  const rows=unique.map(e=>outcomes.get(e.key));
  const counts=Object.fromEntries(["wx","xhs"].map(site=>{
    const selected=rows.filter(r=>r.site===site);
    return [site,{total:selected.length,bodies:selected.filter(r=>r.read).length}];
  }));
  return {mapping,rows,counts,actions,observationCount:packet.rows.length};
}
