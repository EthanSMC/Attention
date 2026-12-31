"""Run only as the fixed offline self-check service. The server ignores input."""
import asyncio
from worker import isolated_job

async def test():
    guarded=0
    def grant():
        nonlocal guarded
        guarded+=1
        return True
    result=await asyncio.wait_for(isolated_job({"site":"xhs","canonical":None,"title":None,"direct":None},grant),60)
    assert guarded>=5 and result["state"]=="ready" and result["chars"]==45
    assert result["title"]=="合成测试文章" and result["brief"] and "种植" in result["labels"]
    print("offline_pipeline_ready",flush=True)

if __name__=="__main__":asyncio.run(test())
