// Loaded only by the disposable, network-disabled integration test.
global.fetch=async(url, init)=>{
  if(url!=="https://api.deepseek.com/chat/completions"||init.redirect!=="error"||
     !init.headers.Authorization.startsWith("Bearer sk-fixture-"))throw Error("unexpected provider");
  const args=JSON.parse(init.body);
  if(args.model!=="deepseek-flash"||args.max_tokens!==1800||args.stream!==false||
    !/coding (agent|researcher)/u.test(args.messages[0].content))throw Error("bad config");
  const packet=JSON.parse(args.messages[1].content);
  const code='function read(p){return {action:"insufficient",take:[]}}';
  const raw=packet.observed?JSON.stringify({
    ideas:Array.from({length:5},(_,i)=>({method:"idea "+i,probe:"synthetic",discard:"error"})),
    readers:[{name:"abstain",code,probe:"identity"}],
  }):JSON.stringify({readers:[{code}],approaches:[],phase:packet.phase});
  return Response.json({model:args.model,usage:{prompt_tokens:35,completion_tokens:15},choices:[{message:{content:raw},finish_reason:"stop"}]});
};
