"""No database, credentials, cookies or network required."""
import unittest

from worker import final_card, safe_wx, own_source

class Reader(unittest.TestCase):
    def test_stops(self):
        for name in ["verification","current_gate","verification_required"]:
            self.assertEqual(final_card({"state":name})[0],"verification")
        for name in ["not_logged_in","login_required","needs_login"]:
            self.assertEqual(final_card({"state":name})[0],"needs_login")
        for name in ["blocked","restricted","paused_origin","rate_limited"]:
            self.assertEqual(final_card({"state":name})[0],"blocked")
        for name in ["timeout","transient","startup_error"]:
            self.assertEqual(final_card({"state":name})[0],"transient")
        for name in ["app_only","gone","unavailable","no_match"]:
            self.assertEqual(final_card({"state":name})[0],"unresolved")

    def test_only_sn_passes(self):
        address="https://mp.weixin.qq.com/s?__biz=ABCD%3D&mid=190&idx=1"
        full=address+"&sn="+"c"*32
        job={"id":"opaque","token":"lease","title":"do not transfer","site":"wx","canonical":address,
            "direct":full+"&sid=tracking#extra"}
        self.assertIsNone(safe_wx(job)["direct"])
        self.assertEqual(safe_wx(dict(job,direct=full+"&from=timeline")),
                         {"site":"wx","canonical":address,"direct":full})
        for s in [full.replace("190","191"),full+"&idx=1",full+"&sn=bad",full.replace(".qq.com",".qq.com.example")]:
            self.assertIsNone(safe_wx(dict(job,direct=s))["direct"])
        for url in [address.replace(".com",".com.test"),address+"&key=x",address.replace("https:","http:"),"file:///etc/hosts"]:
            with self.assertRaises(ValueError):safe_wx(dict(job,canonical=url))
        self.assertEqual(set(own_source(job)),{"site","direct","canonical","title"})

    def test_output(self):
        base={"title":"合成标题","state":"ready","brief":"论文要点","labels":["教育"],"chars":120}
        self.assertEqual(final_card(base)[0],"ready")
        for fields in [{"chars":True},{"chars":2},{"chars":80001},{"brief":"xsec_token=do_not_save"},
                       {"labels":["https://example.org"]},{"brief":"测试联络号码13800000000"},
                       {"state":"media","chars":0},{"labels":["一"]*6},{"brief":"长"*161}]:
            with self.assertRaises(ValueError):final_card(dict(base,**fields))
        self.assertEqual(final_card(dict(base,state="blocked"))[1:],(None,None,[],0))
        self.assertEqual(final_card(dict(base,state="media",chars=0,brief=None))[0],"media")

if __name__=="__main__":unittest.main()
