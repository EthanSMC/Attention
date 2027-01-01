"""Synthetic runner acceptance. Does not load the user profile or open a relay."""
import asyncio
from worker import xhs, final_card, ROOT

async def tests():
    for letter,expected in (("a","ready"),("b","ready"),("d","media"),("c","verification"),("e","needs_login")):
        job={"site":"xhs","canonical":"https://www.xiaohongshu.com/explore/"+letter*24,
             "direct":None,"title":"合成测试文章" if letter=="a" else ""}
        result=await xhs(job,lambda:True,smoke=True)
        state,title,brief,tags,n=final_card(result)
        assert state==expected,(letter,state,str(result.get("state",""))[:30])
        if expected=="ready":
            assert n>30 and title=="合成测试文章" and brief and "评论" not in brief and "种植" in tags
        if expected=="media":
            assert not n and title=="合成测试文章" and not brief and "种植" in tags
        assert not (ROOT/"bridge/connect.sock").exists()
        print("offline",letter,state,n,len(tags),flush=True)

if __name__=="__main__":asyncio.run(tests())
