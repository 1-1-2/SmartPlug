"""前端静态约束：零外部资源、无单一大脚本、旧单体文件已退场。

只做仓库层面的结构断言，不替代浏览器里的真实体验检查。
"""
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
MAX_SCRIPT_BYTES = 100 * 1024  # 规格：不再出现约 137KB 的单脚本


class FrontendStaticTest(unittest.TestCase):
    def _js_files(self):
        files = []
        for base, _dirs, names in os.walk(os.path.join(WEB, "js")):
            for name in names:
                if name.endswith((".js", ".mjs")):
                    files.append(os.path.join(base, name))
        return files

    def test_legacy_monoliths_are_gone(self):
        self.assertFalse(os.path.exists(os.path.join(WEB, "app.js")))
        self.assertFalse(os.path.exists(os.path.join(WEB, "style.css")))

    def test_no_single_oversized_script(self):
        files = self._js_files()
        self.assertTrue(files, "web/js should contain the split frontend modules")
        for path in files:
            size = os.path.getsize(path)
            self.assertLess(
                size, MAX_SCRIPT_BYTES,
                "%s is %d bytes (limit %d)" % (os.path.basename(path), size, MAX_SCRIPT_BYTES),
            )

    def test_html_references_only_local_assets(self):
        with open(os.path.join(WEB, "index.html"), encoding="utf-8") as f:
            html = f.read()
        self.assertNotRegex(html, r"<script[^>]+src=[\"']https?://")
        self.assertNotRegex(html, r"<link[^>]+href=[\"']https?://")
        self.assertIn("./js/main.js", html)
        self.assertIn('type="module"', html)

    def test_js_imports_are_relative(self):
        pattern = re.compile(r"(?:import|export)\s+(?:[^;]*?)\s+from\s+['\"]([^'\"]+)['\"]")
        for path in self._js_files():
            with open(path, encoding="utf-8") as f:
                src = f.read()
            for target in pattern.findall(src):
                self.assertTrue(
                    target.startswith("./") or target.startswith("../"),
                    "%s imports non-relative module %s" % (os.path.basename(path), target),
                )


if __name__ == "__main__":
    unittest.main()
