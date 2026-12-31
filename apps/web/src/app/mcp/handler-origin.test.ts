import type { AttentionDatabase } from "@attention/db";
import {afterEach,expect,it,vi} from "vitest";
import {handleMcpRequest} from "./handler";

const capture=vi.hoisted(()=>vi.fn(() => ({ connect:async()=>undefined })));
vi.mock("../../server/mcp-tool-adapter",()=>({createAttentionMcpServer:capture}));
vi.mock("@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js",()=>({
  WebStandardStreamableHTTPServerTransport: class {
    async handleRequest(){ return new Response(null,{status:204}); }
  },
}));
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});

it.each([
  ["https://attention.example/","https://0.0.0.0:3000/mcp","https://attention.example"],
  ["https://legacy.example","http://internal:3000/mcp","https://legacy.example"],
  [undefined,"http://127.0.0.1:4310/mcp","http://127.0.0.1:4310"],
])("uses the configured web origin for article routes: %s",async (site,request,expected)=>{
  vi.stubEnv("NEXT_PUBLIC_APP_URL",site);
  vi.stubEnv("ATTENTION_MCP_PUBLIC_URL","https://mcp.example/mcp");
  const result=await handleMcpRequest(new Request(request,{
    method:"POST",body:"{}",headers:{"content-type":"application/json","x-forwarded-host":"untrusted.example"},
  }),{
    getDatabase:()=>({} as AttentionDatabase),
    principalResolver:async()=>({accountId:"fixture",clientId:null,credentialId:"fixture",
      credentialKind:"pat",scopes:["collection:read"],isFilter:true,isMember:false}),
    rateLimitConsumer:async()=>({allowed:true,limit:100,remaining:99,retryAfterSeconds:0}),
  });
  expect(result.status).toBe(204);
  expect(capture).toHaveBeenCalledWith(expect.objectContaining({serviceOrigin:expected}));
});
