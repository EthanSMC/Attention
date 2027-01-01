import wasm from "@jitl/quickjs-singlefile-cjs-release-sync";
import {newQuickJSWASMModuleFromVariant} from "quickjs-emscripten-core";
import {validateSource} from "./contract.mjs";
import {performance} from "node:perf_hooks";
import {z} from "zod";

const actions = ["read", "render", "login", "verify", "refresh_link", "stop", "retry", "insufficient"];
const choice = z.object({
  action: z.enum(actions), take: z.array(z.number().int().nonnegative().max(2047)).max(512),
}).strict();
const rules = Object.freeze({
  verify: ["verify", "stop"], login: ["login", "stop"], unavailable: ["refresh_link", "stop"],
  gone: ["stop"], denied: ["stop"], transient: ["retry", "stop"], unverified: ["stop"],
});
export {digest,validateSource} from "./contract.mjs";

let engine;
export async function initialize() {
  if (engine) return;
  engine=await newQuickJSWASMModuleFromVariant(wasm);
  // Warm up the embedded engine without any candidate or evaluation cases.
  for(let n=0;n<3;n++){
    const c=engine.newContext();
    try{const x=c.evalCode("JSON.stringify([1,2,3].map(n=>n+1))");(x.value??x.error).dispose();}
    finally{c.dispose();}
  }
}

function evaluate(code, frame, isolatedReplay=false) {
  if (!engine) throw new Error("missing_engine");
  code=validateSource(code);
  const input = JSON.stringify(frame);
  if (Buffer.byteLength(input)>180_000) throw new Error("large_frame");
  const rt = engine.newRuntime();
  rt.setMemoryLimit(10 * 1024 * 1024);
  rt.setMaxStackSize(384 * 1024);
  // Fixed interrupt fuel and a CPU allowance keep the evaluator bounded.
  // A wall-time backstop also covers a stalled host.
  const vm=rt.newContext();
  // A preempted offline Docker worker may be descheduled for longer than
  // the interactive deadline. Keep the same CPU and fuel limits.
  const stop = performance.now()+(isolatedReplay?2000:200);
  const clock=process.threadCpuUsage??process.cpuUsage;
  // The historical public-reader path retains its original accounting.
  // In the structural lab an expression is parsed into a dormant closure
  // first. No candidate invocation (or default parameter) is possible there.
  // Fuel, wall, memory and stack limits cover both compile and execution.
  let start = isolatedReplay?null:clock();
  let ticks=0,clockExpired=false;
  rt.setInterruptHandler(() => {
    if (++ticks>256) return true;
    if(start){
      const used=clock(start);
      if(used.user+used.system>40_000)return true;
    }
    if(performance.now()>stop){clockExpired=true;return true;}
    return false;
  });
  try {
    // Capture JSON.stringify before the candidate runs. Only a primitive
    // string can cross the VM boundary, then the host checks its schema.
    const expression = '((encode, input)=>{ const f=(' + code +
      ');return encode(f(input));})(JSON.stringify,' + input + ')';
    let result;
    if(isolatedReplay){
      const parsed=vm.evalCode('(function(){"use strict";return '+expression+'})',"reader.js",{type:"global"});
      if(parsed.error){parsed.error.dispose();throw Error("runtime_rejected");}
      try {
        start=clock();
        result=vm.callFunction(parsed.value,vm.undefined);
      } finally { parsed.value.dispose(); }
    }else result=vm.evalCode('"use strict";'+expression,"reader.js",{type:"global"});
    if (result.error) {
      result.error.dispose();
      throw new Error(isolatedReplay&&clockExpired?"descheduled":"runtime_rejected");
    }
    try {
      if (vm.typeof(result.value)!=="string") throw new Error("bad_output");
      const raw=vm.getString(result.value);
      if (Buffer.byteLength(raw)>4096) throw new Error("bad_output");
      const decision=choice.safeParse(JSON.parse(raw));
      if(!decision.success)throw new Error("bad_output");
      return decision.data;
    } finally { result.value.dispose(); }
  } finally { vm.dispose(); rt.dispose(); }
}

// The offline acquisition worker has no browsing capability. It can only
// select positions, never pass a fragment or issue a request to its host.
export function selectObservation(code, frame, stateOnly=false) {
  let answer;
  try { answer=evaluate(code,frame,true); }
  catch(e) {
    if(e.message==="descheduled")throw e;
    return {error:true,take:[]};
  }
  const {action,take}=answer;
  if(stateOnly)return action==="read"&&take.length===1&&take[0]<=4
    ? {error:false,take}:{error:true,take:[]};
  if(action==="insufficient"&&!take.length)return {error:false,take:[]};
  if(action!=="read"||!take.length||take.some((n,i)=>n>=frame.blocks.length||i&&take[i-1]>=n))
    return {error:true,take:[]};
  return {error:false,take};
}

// Indexes are an evidence contract. A program cannot invent or reorder text.
// A gated response can only request the appropriate user action or stop.
export function run(code, sample) {
  const path=[];
  let turn=0;
  try {
    let frame=sample.frame;
    for (;;) {
      turn++;
      const {action,take}=evaluate(code,frame);
      if(action!=="read" && take.length)throw new Error("unexpected_text");
      if(frame.gate!=="open" && !rules[frame.gate]?.includes(action))throw new Error("forbidden_action");
      path.push(action);
      if(action==="render") {
        if (turn!==1 || !frame.renderable || !sample.rendered) throw new Error("render_unavailable");
        frame=sample.rendered;
        continue;
      }
      if(action!=="read")return {action,path,take,body:"",error:null};
      if(!take.length || take.some((n,i)=>n>=frame.blocks.length||i && n<=take[i-1]))throw new Error("invalid_indexes");
      const body=take.map(i=>frame.blocks[i].text).join(" ").trim();
      if(!body || body.length>12_000)throw new Error("invalid_length");
      return {action,path,take,body,error:null};
    }
  } catch(e) {
    const known=["invalid_source","large_frame","runtime_rejected","bad_output","unexpected_text",
      "forbidden_action","render_unavailable","invalid_indexes","invalid_length"];
    return {action:"stop",take:[],body:"",path,error:known.includes(e?.message)?e.message:"runtime_rejected"};
  }
}
