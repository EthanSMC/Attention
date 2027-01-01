import {createHash} from "node:crypto";
import {parse,tokenizer} from "acorn";
import {z} from "zod";

export const digest = value => createHash("sha256").update(value).digest("hex");
export const Probe=z.object({
  site:z.enum(["wx","xhs"]),layout:z.enum(["native","semantic","figure","shell","empty","ambiguous","duplicate"]),
  noise:z.enum(["before","after","both"]),paragraphs:z.number().int().min(1).max(4),
}).strict();

export function parseReader(source) {
  if(typeof source!=="string"||Buffer.byteLength(source)>6000||
    Array.from(source).some(c=>c.charCodeAt(0)<32&&!"\t\n\r".includes(c))||
    /\b(?:require|import|export|process|globalThis|WebAssembly|eval|Function|fetch|Date|XMLHttpRequest|setTimeout|Worker|module|WebSocket|Promise)\b|Math\s*\.\s*random|https?:\/\/|sk-[a-zA-Z0-9_-]{16,}/u.test(source))throw Error("invalid_source");
  let tree;
  try{tree=parse(source,{ecmaVersion:2022,sourceType:"module"});}
  catch{throw Error("invalid_source");}
  const entries=tree.body.filter(n=>n.type!=="EmptyStatement");
  const node=entries[0];
  if(entries.length!==1||node.type!=="FunctionDeclaration"||node.id?.name!=="read"||
    node.async||node.generator||node.params.length!==1||node.params[0]?.type!=="Identifier")
    throw Error("invalid_source");
  return node;
}
export function validateSource(code) {
  const n=parseReader(code);
  return code.slice(n.start,n.end);
}

// Limited punctuation repair, followed by the same full parser and sandbox.
export function syntaxCheck(raw) {
  if(typeof raw!=="string"||Buffer.byteLength(raw)>6000)throw Error("invalid_source");
  let source=raw;
  const changes=[];
  for(let i=0;i<=3;i++){
    try{
      parse(source,{ecmaVersion:2022,sourceType:"module"});
      return {code:validateSource(source),changes,original:digest(raw)};
    } catch(e){
      if(!(e instanceof SyntaxError)||i===3)throw Error("invalid_source",{cause:e});
      const at=e.pos;
      if(/Unexpected token/u.test(e.message)&&/take\s*:\s*\[\s*\]\s*\}$/u.test(source.slice(0,at))
         &&/^(?:var|let|const|return)\b/u.test(source.slice(at))){
        changes.push({edit:"insert_semicolon",offset:at});
        source=source.slice(0,at)+";"+source.slice(at);
        continue;
      }
      if(!/return.*outside of function/u.test(e.message))throw Error("invalid_source",{cause:e});
      let depth=0,end=-1;
      for(const token of tokenizer(source,{ecmaVersion:2022})){
        if(token.type.label==="{"||token.type.label==="$"+"{")depth++;
        if(token.type.label==="}"&&--depth===0&&end===-1)end=token.start;
      }
      if(depth!==-1||end<2||end>=at||source[end-1]!=="}"||!source.trimEnd().endsWith("}"))
        throw Error("invalid_source",{cause:e});
      changes.push({edit:"remove_redundant_brace",offset:end});
      source=source.slice(0,end)+source.slice(end+1);
    }
  }
  throw Error("invalid_source");
}

// Deletion candidates are retested like full submissions. Do not remove
// branches with an alternate, assignments to external state, or gate logic.
export function prune(code) {
  const fn=parseReader(code),cuts=[];
  for(const n of fn.body.body){
    if(n.type!=="VariableDeclaration"&&n.type!=="FunctionDeclaration"&&n.type!=="IfStatement")continue;
    if(n.alternate || /\b(?:gate|renderable|login|verify|stop|insufficient|render|retry|refresh_link)\b/.test(code.slice(n.start,n.end)))continue;
    const smaller=code.slice(0,n.start)+code.slice(n.end);
    try {cuts.push(validateSource(smaller));}catch{/* invalid edit */}
  }
  return cuts.slice(0,5);
}
