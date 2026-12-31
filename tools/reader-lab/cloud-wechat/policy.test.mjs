import {test} from "node:test";
import assert from "node:assert/strict";
import {article,navRule,origin,classify,publicProof,validateSample,sampleKeys,terminal} from "./policy.mjs";
const source=origin+"/s/"+"p".repeat(22);
const challenge=origin+"/mp/wappoc_appmsgcaptcha";
const next=origin+"/mp/verify?from=fixture";
const pick=(target,extra={})=>navRule({target,source,manual:true,attempts:3,...extra});
test("allow an owner-initiated same-origin verification transition without counting it as text",()=>{
  assert.equal(classify(challenge,source),"verify");
  assert.equal(classify(next,source),"other");
  assert.deepEqual(pick(next),{kind:"verify",allow:true,reason:null,keepWindow:true});
  assert.equal(pick(next,{method:"POST"}).allow,true);
  assert.equal(pick(next,{manual:false}).allow,false);
  assert.equal(pick(next,{attempts:9}).allow,false);
  assert.equal(pick(challenge,{priorChallenge:true,manual:false}).allow,false);
});
test("aborted hops keep the remote display while authority stays narrow",()=>{
  for(const target of ["data:text/plain,xxx","about:blank","http://mp.weixin.qq.com/mp/verify",
      "https://mp.weixin.qq.com.test/mp/verify",origin+"/mp/search",origin+"/cgi-bin/login",origin+"/s/"+"q".repeat(22),
      "https://other@mp.weixin.qq.com/mp/verify",origin+":8090/mp/verify"]){
    assert.equal(pick(target).allow,false);
    assert.equal(pick(target).keepWindow,true);
    assert.equal(terminal(pick(target).reason),true);
  }
  assert.equal(pick(source,{method:"POST"}).allow,false);
  assert.equal(classify(source+"?display=1",source),"other");
  assert.equal(classify(source+"?display=1",source,true),"article");
  assert.equal(article(source+"?display=1"),false);
});
test("scope requires exactly five owner-supplied article identities in canonical order",()=>{
  const fixture=sampleKeys.map((key,i)=>({key,url:origin+"/s/"+String(i).repeat(23)}));
  assert.equal(validateSample(fixture).length,5);
  assert.throws(()=>validateSample(fixture.slice(1)));
  assert.throws(()=>validateSample([...fixture].reverse()));
  assert.throws(()=>validateSample(fixture.map(r=>({...r,url:source}))));
  assert.throws(()=>validateSample(fixture.map(r=>({...r,cmd:"control"}))));
});
test("HTTP 200, cached metadata or an incomplete selection cannot yield body success",()=>{
  const base={key:"B08",chars:405,paragraphs:21,coverage:21,selected:21,controls:0,confirmed:true,paint:true,status:200,
    route:"article",gate:null,identity:true,stable:true,complete:true};
  assert.equal(publicProof(base).reason,"body");
  for(const patch of [{gate:"verification"},{route:"verify"},{status:302},{identity:false},{paint:false},{complete:false},
     {selected:20},{coverage:19},{paragraphs:1},{stable:false},{chars:0},{confirmed:false}])
    assert.equal(publicProof({...base,...patch}).chars,0);
});
