// Integration test in an empty, network-disabled Chromium context.
// From tools/reader-lab, run with node --test test/visible-case.mjs.
import {test} from "node:test";
import assert from "node:assert/strict";
import {projectModules} from "../acquisition/local.mjs";
import {inspectPair,readWeChatEvidence,noteEnvelope} from "../acquisition/capture.mjs";
import {intake} from "../acquisition/system.mjs";
import {readVisibleNote} from "../acquisition/private-client.mjs";

test("project adapters identify valid entries without retaining follow-on URLs in the summary",async()=>{
  const mod=await projectModules(),base="https://mp.weixin.qq.com/s/synthetic-article-0001";
  const note="https://www.xiaohongshu.com/explore/00112233445566778899aabb";
  const x=intake([{key:"A01",value:"合成分享 "+base},{key:"B02",value:base},
    {key:"B03",value:"公开 "+note},{key:"B04",value:"https://xhslink.cn/o/xyzabcd"},
    {key:"B05",value:note+"?session=fixture"}],mod);
  assert.deepEqual(x.unique.map(r=>r.site),["wx","xhs","xhs"]);
  assert.equal(x.mapping[1].sameEntry,"A01");
  assert.equal(x.mapping[4].reason,"unsupported_input");
  assert(!JSON.stringify(x.mapping).includes("https"));
});
test("actual Chrome layout rejects overlays, hidden copies, counters, ambiguous roots and inconsistent frames",
  {timeout:45000},async()=>{
    const driver=await projectModules();
    const b=await driver.chromium.launch({channel:"chromium",chromiumSandbox:true,headless:true});
    try{
      const context=await b.newContext({serviceWorkers:"block",acceptDownloads:false,offline:true,permissions:[]});
      const p=await context.newPage();
      const url="https://mp.weixin.qq.com/s/synthetic-article-0001";
      const title='<h1 id="activity-name">示例文章</h1>';
      const body='<div id="js_content"><p>甲<span>乙</span></p><p>原文内容。'+
        "可见的正文内容".repeat(18)+'</p><p><span role="button">展开</span>原文结尾</p></div>';
      let content=title+body;
      let wrong=0;
      await context.route("**/*",r=>{
        if(r.request().url()!==url){wrong++;return r.abort();}
        return r.fulfill({status:200,contentType:"text/html; charset=utf-8",body:content});
      });
      const open=async page=>{content=page;await p.goto(url,{waitUntil:"domcontentloaded",timeout:12000});};
      await open(content);
      const a=await readWeChatEvidence(p,url,driver),c=await readWeChatEvidence(p,url,driver);
      const ok=inspectPair(a,c);
      assert.equal(ok.controls,2);assert.equal(ok.lines.length,3);
      assert.equal(a.lines[0],"甲乙");assert(!a.lines.join("").includes("展开"));
      await open(title+body.replace("</div>",'<p style="display:none">不可见</p></div>'));
      const hidden=await readWeChatEvidence(p,url,driver);
      assert(!hidden.lines.join("").includes("不可见"));
      await open(title+body.replace("</div>",'<div class="profile_container"><p>资料卡</p></div><div class="qr_code_pc">二维码</div></div>'));
      const clean=await readWeChatEvidence(p,url,driver);
      assert.equal(clean.agrees,true);
      assert.deepEqual(clean.lines,a.lines);
      const paragraphs=Array.from({length:937},(_,i)=>"第"+(i+1)+"段。"+"长文章逐行核对。".repeat(5));
      await open(title+'<div id="js_content"><p>'+paragraphs.join("</p><p>")+"</p></div>");
      const long=await readWeChatEvidence(p,url,driver);
      assert(long.agrees&&long.lines.length<=480&&long.paragraphs===937);
      assert.equal(long.lines.join("\n"),paragraphs.join("\n"));
      await open(title+'<div id="js_content">'+paragraphs.slice(0,4).join("<br>")+"</div>");
      const breaks=await readWeChatEvidence(p,url,driver);
      assert.deepEqual(breaks.lines,paragraphs.slice(0,4));
      await open(title+body.replace("原文结尾","结尾已变"));
      const changed=await readWeChatEvidence(p,url,driver);
      assert.throws(()=>inspectPair(a,changed));
      for(const html of [title+body+body,title+body+'<div class="login-mask">请先登录</div>',
          title+body+'<div class="verify-mask">验证</div>',title+body.replace('id="js_content"','id="js_content" style="display:none"')]){
        await open(html);await assert.rejects(readWeChatEvidence(p,url,driver));
      }
      assert.equal(wrong,0);
    }finally{await b.close();}
  });

test("official detail adapter reads only a verified visible caption and separates topic links", {timeout:45000},async()=>{
  const {chromium}=await projectModules();
  const b=await chromium.launch({channel:"chromium",chromiumSandbox:true,headless:true});
  try{
    const p=await b.newPage({offline:true,javaScriptEnabled:false,permissions:[],acceptDownloads:false});
    const expected={title:"测试笔记",id:"00112233445566778899aabb"};
    const url="https://www.xiaohongshu.com/search_result/"+expected.id+"?source=opaque";
    const good='<section class="note-content"><div id="detail-title">测试笔记</div>'+
      '<div id="detail-desc"><span>第一行<br>第二行</span><a class="tag">#测试</a>'+
      '<span style="display:none">隐藏内容</span><span>第三行</span></div>'+
      '<div class="comments-container">不属于作者区</div></section>';
    let html=good;
    await p.route("**/*",r=>r.request().url()===url?
      r.fulfill({body:html,contentType:"text/html; charset=utf-8"}):r.abort());
    await p.goto(url);
    const sample=await readVisibleNote(p,expected);
    assert(!JSON.stringify(sample).includes("opaque"));
    const rows=noteEnvelope(expected,sample);
    assert.deepEqual(rows.lines,["第一行","第二行","第三行"]);
    assert.equal(rows.tags,1);
    await assert.rejects(readVisibleNote(p,{...expected,id:"111122223333444455556666"}));
    for(const unsafe of [good+good,good+'<div class="login-mask">登录后查看</div>',
      good.replace("第二行",'<span class="comment-item">评论</span>')]){
      html=unsafe;await p.reload();await assert.rejects(readVisibleNote(p,expected));
    }
  }finally{await b.close();}
});
