import unittest
from main import Monitor, parse, ROOT


class Events(unittest.TestCase):
    def test_pair(self):
        m = Monitor()
        for line in (ROOT / "sample.log").read_text().splitlines():
            m.add("[ 15.220] " + line)
        self.assertEqual(m.history[2]["ppid"], 4210)
        self.assertEqual(m.history[2]["name"], "sleep")
        self.assertEqual(m.pending, {})

    def test_unknown(self):
        m = Monitor()
        m.add('procmon26: EXIT pid=18 comm="test app"')
        self.assertIsNone(m.history[0]["ppid"])
        self.assertIsNone(parse("procmon26: CREATE incomplete"))
        self.assertIsNone(parse('other: EXIT pid=18 comm="test app"'))

    def test_limit(self):
        m = Monitor()
        for i in range(510):
            m.add(f'procmon26: EXIT pid={i} comm="test"')
        self.assertEqual(len(m.history), 500)
        self.assertEqual(m.status()["exited"], 510)
