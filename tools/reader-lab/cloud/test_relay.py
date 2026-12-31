"""Run with python3 -B -m unittest discover -s tools/reader-lab/cloud."""
import asyncio
import ipaddress
import hashlib
import json
import unittest
from unittest.mock import patch, AsyncMock
import relay
import service
import read_once

class EgressTests(unittest.TestCase):
    def test_exact_families(self):
        for name in ("www.xiaohongshu.com","xhscdn.com.evil.example","mp.weixin.qq.com",
                     "xhslink.cn","static.xhscdn.com","www.xiaohongshu.com:80","xiaohongshu.com.",
                     "https://www.xiaohongshu.com","www.xiaohongshu.com@other.test","other.example","localhost"):
            yes=name in ("www.xiaohongshu.com","mp.weixin.qq.com","xhslink.cn","static.xhscdn.com")
            self.assertEqual(relay.allowed(name),yes)

    def test_restricted_network_ranges(self):
        for addr in ("0.0.0.0","127.0.0.1","10.10.2.2","172.30.0.1","192.168.1.2","169.254.169.254",
                     "100.100.100.200","198.18.2.1","224.0.0.1","::1","fe80::1","::ffff:127.0.0.1",
                     "2002:0a00:0001::1","64:ff9b::a00:1","fc00::1","ff02::1","fe80::1%en0"):
            self.assertFalse(relay.public(addr),addr)
        self.assertTrue(relay.public(str(ipaddress.ip_address("1.1.1.1"))))

    def test_only_tls_connect(self):
        self.assertEqual(relay.request(b"CONNECT mp.weixin.qq.com:443 HTTP/1.1\r\nHost: mp.weixin.qq.com:443\r\n\r\n"),"mp.weixin.qq.com")
        for bad in (b"GET https://mp.weixin.qq.com/ HTTP/1.1",b"CONNECT 127.0.0.1:443 HTTP/1.1",
                    b"CONNECT mp.weixin.qq.com:80 HTTP/1.1",b"CONNECT mp.weixin.qq.com.test:443 HTTP/1.1",
                    b"CONNECT localhost:443 HTTP/1.1"):
            with self.assertRaises(ValueError):relay.request(bad)

    def test_mixed_dns_fails_closed(self):
        async def f():
            with patch.object(asyncio.get_running_loop(),"getaddrinfo",new=AsyncMock(return_value=[
                    (2,1,6,"",("1.1.1.1",443)),(2,1,6,"",("127.0.0.1",443))])):
                with patch("asyncio.open_connection",new=AsyncMock()) as send:
                    with self.assertRaises(ValueError):await relay.upstream("www.xiaohongshu.com")
                    send.assert_not_awaited()
        asyncio.run(f())

    def test_index_protocol_rejects_untrusted_input(self):
        good={"key":"A06","site":"xhs","tags":10,"lines":[12,23]}
        for extra in ({"url":"https://example.org/"},{"text":"private"},{"lines":[True]},{"tags":33},
                      {"key":"C02"},{"site":"other"},{"lines":[]},{"lines":[90000]}):
            with self.assertRaises(ValueError):
                asyncio.run(service.judge({**good,**extra}))

    def test_only_preapproved_batch_can_start_once(self):
        rows=[{"key":key,"title":"测试标题"} for key in service.KEYS]
        seal=hashlib.sha256(service.encoded(rows)).hexdigest()
        self.assertEqual(read_once.validate(json.dumps(rows).encode(),seal),rows)
        for changed in (rows[1:],rows[::-1],rows+[rows[0]],[*rows[:-1],{"key":"A00"}]):
            with self.assertRaises(ValueError):read_once.validate(json.dumps(changed).encode(),seal)
        with self.assertRaises(ValueError):read_once.validate(b"x"*24000,seal)

    def test_owner_only_commands_cannot_be_sent_by_jobs(self):
        for action in ("desktop","login","renew","view","search","direct","unknown"):
            with self.assertRaises(ValueError):asyncio.run(read_once.call(action))

if __name__=="__main__":
    unittest.main()
