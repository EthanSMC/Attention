import assert from "node:assert/strict";
import test from "node:test";
import {targets,classifyAddress,readTarget,verifyCaption} from "./surface.mjs";
const ids=["00112233445566778899aabb","112233445566778899aabbcc","2233445566778899aabbccdd","33445566778899aabbccddee"];
function examples(){
  const rows=["A01","A02","A03","A04","B08"].map((key,i)=>({
    key,site:"wx",identity:"",title:"",url:"https://mp.weixin.qq.com/s/abcdefghijklmnopqrstuvwxyz"+i}));
  for(const [i,key] of ["A05","A06","A07","B05","B06","B07"].entries()){
    const identity=i===3?"":ids[i===5?0:i===4?3:i];
    rows.push({key,site:"xhs",identity,title:identity?"标题"+identity.slice(0,2):"",
      url:i<3?"https://www.xiaohongshu.com/explore/"+identity:"https://xhslink.cn/o/sampleLink"+i});
  }
  return rows;
}
test("accept only the bound batch and keep the duplicate note on two distinct routes",()=>{
  const rows=examples(),work=targets(rows);
  assert.equal(work.size,11);assert.equal(work.get("B05").identity,"");
  for(const change of [{identity:ids[3]},{key:"Q33"},{url:"https://xiaohongshu.com.evil.example/explore/"+ids[0]},
    {url:rows[5].url+"?auth_token=invalid"},{url:rows[5].url.replace("www.","other@www.")},{url:rows[6].url}]){
    const clone=examples();Object.assign(clone[5],change);
    assert.throws(()=>targets(clone));
  }
  assert.throws(()=>targets(rows.slice(1)));
  const aliases=examples();aliases.at(-1).identity=ids[3];
  assert.throws(()=>targets(aliases));
});
test("a jump to an app notice or root page is distinct from a note",()=>{
  assert.equal(classifyAddress("https://www.xiaohongshu.com/404"),"error_page");
  assert.equal(classifyAddress("https://www.xiaohongshu.com/explore"),"home");
  assert.equal(classifyAddress("https://www.xiaohongshu.com/search_result/"+ids[1]),"note");
  assert.equal(classifyAddress("https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha"),"verification");
  assert.equal(classifyAddress("http://www.xiaohongshu.com/explore/"+ids[1]),"other");
});
test("gates never run a caption reader or receive credit",async()=>{
  let calls=0;
  const page={url:()=>"https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha",evaluate:()=>{calls++;}};
  const result=await readTarget(page,examples()[0]);
  assert.equal(calls,0);assert.equal(result.status,"verification");assert.equal(result.complete,undefined);
});
test("a different note cannot replace the supplied identity",async()=>{
  const page={url:()=>"https://www.xiaohongshu.com/explore/"+ids[2],evaluate:async()=>({article:true,gate:null})};
  const result=await readTarget(page,examples()[5]);
  assert.equal(result.status,"no_verified_identity");
});
test("all visible content must be accounted for, including inline topics",()=>{
  const actual={screen:"第一段#话题第二段#另一个",topics:["#话题","#另一个"]};
  assert(verifyCaption(["第一段","第二段"],actual,2));
  assert(!verifyCaption(["第一段"],actual,2));
  assert(!verifyCaption(["第二段","第一段"],actual,2));
  assert(!verifyCaption(["第一段","第二段"],actual,1));
  assert(!verifyCaption(["第一段","第二段"],{...actual,screen:actual.screen+"评论"},2));
  assert(verifyCaption(["我说#话题"],{screen:"我说#话题#话题",topics:["#话题"]},1));
  assert(verifyCaption([],{screen:"#话题",topics:["#话题"]},1));
});
