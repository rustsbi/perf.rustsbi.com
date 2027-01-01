"""Check the inline format against ordinary JSON and the browser decoder."""

import json
from pathlib import Path
import shutil
import subprocess
import unittest

from inline_report import pack


def unpack(payload):
    shapes, columns, root = payload
    fields = {key: iter(items) for key, items in columns.items()}

    def decode(value):
        if not isinstance(value, list):
            return value
        if value[0] == -1:
            return [decode(child) for child in value[1:]]
        return {key: decode(next(fields[key])) for key in shapes[value[0]]}

    return decode(root)


class InlineReportTest(unittest.TestCase):
    report = {
        "benchmarks": [{"id": "base", "value": 0}, {"id": "time", "value": -0.1234567890123456},
                       {"id": "spi", "note": "</script> & 缺测", "value": None}, {}],
        "defaultTrend": {"reports": [{"benchmarks": []}, {"benchmarks": [{"id": "time"}]}]},
        "nested": {"nested": [[], False, True, -1, [0], {"nested": "x"}]},
        "__proto__": {"constructor": "data"},
    }

    def test_lossless_column_order(self):
        payload = json.loads(json.dumps(pack(self.report)))
        self.assertEqual(unpack(payload), self.report)
        self.assertEqual(payload[1]["id"], ["base", "time", "spi", "time"])

    @unittest.skipUnless(shutil.which("node"), "requires Node.js")
    def test_browser_decoder(self):
        module = Path(__file__).resolve().parents[2] / "dist/inline-report.js"
        script = module.read_text(encoding="utf-8") + """
          import assert from 'node:assert/strict';
          const [original, packed] = JSON.parse(process.argv[2]);
          assert.deepStrictEqual(unpack(packed), original);
          assert.deepStrictEqual(unpack(packed), original);
        """
        subprocess.run(["node", "--input-type=module", "-", json.dumps([self.report, pack(self.report)])],
                       input=script.encode(), check=True)


if __name__ == "__main__":
    unittest.main()
