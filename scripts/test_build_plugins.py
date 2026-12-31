import json
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parent.parent


class PluginArchivesTest(unittest.TestCase):
    def test_release_metadata_and_claude_connection_match(self):
        """Keep release metadata aligned with the unified connection."""
        package = json.loads((ROOT / "package.json").read_text())
        self.assertEqual(package["version"], "2.0.0")
        for filename in ("plugin.json", ".claude-plugin/plugin.json", "server.json"):
            manifest = json.loads((ROOT / filename).read_text())
            self.assertEqual(manifest["version"], package["version"], filename)
        registry = json.loads((ROOT / "server.json").read_text())
        self.assertEqual(registry["packages"][0]["version"], package["version"])
        self.assertLessEqual(len(registry["description"]), 100, "MCP registry schema description limit")
        self.assertEqual(registry["remotes"][0]["url"], "https://freehire.me/api/v1/mcp")
        lock = json.loads((ROOT / "package-lock.json").read_text())
        self.assertEqual(lock["version"], package["version"])
        self.assertEqual(lock["packages"][""]["version"], package["version"])
        claude = json.loads((ROOT / ".claude-plugin/mcp.json").read_text())
        self.assertEqual(claude["mcpServers"]["freehire"]["url"],
                         "https://freehire.me/api/v1/mcp")

    def test_archives_include_current_sources_and_package_version(self):
        """Check current packaged files and reject an oversized subtitle."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ("package.json", "plugin.json", "mcp.json", "LICENSE"):
                shutil.copyfile(ROOT / name, root / name)
            for name in ("skills", "assets", "scripts", ".claude-plugin", "docs"):
                shutil.copytree(ROOT / name, root / name)
            package = json.loads((root / "package.json").read_text())
            package["version"] = "9.8.7"
            (root / "package.json").write_text(json.dumps(package))
            reference = root / "skills/find-tech-jobs/references/current.md"
            reference.parent.mkdir()
            reference.write_text("Current search guidance\n")

            subprocess.run(
                [sys.executable, str(root / "scripts/build-plugins.py")],
                check=True, capture_output=True, text=True,
            )
            output = root / "dist/plugins"
            bundle = root / "plugins/claude"
            self.assertEqual(sorted(path.relative_to(bundle).as_posix()
                                    for path in bundle.rglob("*") if path.is_file()), [
                ".claude-plugin/icon.png", ".claude-plugin/plugin.json", "LICENSE", "README.md",
                "skills/find-tech-jobs/SKILL.md", "skills/find-tech-jobs/references/current.md",
            ])
            bundle_manifest = json.loads((bundle / ".claude-plugin/plugin.json").read_text())
            self.assertEqual(bundle_manifest["version"], "9.8.7")
            self.assertEqual(bundle_manifest["mcpServers"]["freehire"]["url"], "https://freehire.me/api/v1/mcp")
            self.assertEqual(bundle_manifest["privacyPolicyUrl"], "https://freehire.me/privacy")
            self.assertEqual(bundle_manifest["icon"], "./.claude-plugin/icon.png")
            self.assertEqual((bundle / bundle_manifest["icon"]).read_bytes(),
                             (root / "assets/icon.png").read_bytes())
            self.assertEqual((bundle / "skills/find-tech-jobs/references/current.md").read_bytes(),
                             b"Current search guidance\n")
            subprocess.run([sys.executable, str(root / "scripts/build-plugins.py"),
                            "--check-claude-bundle"], check=True, capture_output=True)
            (bundle / "README.md").write_text("stale")
            stale = subprocess.run([sys.executable, str(root / "scripts/build-plugins.py"),
                                    "--check-claude-bundle"], capture_output=True)
            self.assertNotEqual(stale.returncode, 0)
            self.assertEqual((bundle / "README.md").read_text(), "stale")
            self.assertEqual(
                sorted(path.name for path in output.iterdir()),
                ["freehire-chatgpt-9.8.7.zip", "freehire-claude-skill-9.8.7.zip"],
            )
            with ZipFile(output / "freehire-chatgpt-9.8.7.zip") as archive:
                manifest = json.loads(archive.read("plugin.json"))
                self.assertEqual(manifest["version"], "9.8.7")
                self.assertEqual(manifest["name"], "freehire")
                interface = manifest["extensions"]["com.openai"]["interface"]
                self.assertLessEqual(len(interface["shortDescription"]), 30)
                cases = manifest["extensions"]["com.openai"]["review"]["test_cases"]
                self.assertEqual(len(cases["positive"]), 6)
                self.assertEqual(len(cases["negative"]), 3)
                for case in cases["positive"]:
                    for field in ("description", "prompt", "tools_triggered", "expected_behavior"):
                        self.assertTrue(case[field].strip(), field)

                self.assertEqual(
                    archive.read(interface["composerIcon"].removeprefix("./")),
                    (root / "assets/icon.png").read_bytes(),
                )
                mcp = json.loads(archive.read("mcp.json"))
                self.assertEqual(
                    mcp["mcpServers"]["freehire"]["url"],
                    "https://freehire.me/api/v1/mcp",
                )
                self.assertEqual(
                    mcp["mcpServers"]["freehire"]["extensions"]["com.openai"]["auth"],
                    {"type": "oauth", "client": {"mode": "dcr"}},
                )
                self.assertEqual(
                    archive.read("skills/find-tech-jobs/references/current.md"),
                    b"Current search guidance\n",
                )
                self.assertEqual(
                    archive.read("skills/find-tech-jobs/SKILL.md"),
                    (root / "skills/find-tech-jobs/SKILL.md").read_bytes(),
                )
                self.assertFalse(any(
                    name.startswith(("src/", "node_modules/", ".git/"))
                    for name in archive.namelist()
                ))
            with ZipFile(output / "freehire-claude-skill-9.8.7.zip") as archive:
                self.assertEqual(sorted(archive.namelist()), [
                    "find-tech-jobs/SKILL.md",
                    "find-tech-jobs/references/current.md",
                ])
                self.assertEqual(
                    archive.read("find-tech-jobs/SKILL.md"),
                    (root / "skills/find-tech-jobs/SKILL.md").read_bytes(),
                )


            invalid = json.loads((root / "plugin.json").read_text())
            invalid["extensions"]["com.openai"]["interface"]["shortDescription"] = "x" * 31
            (root / "plugin.json").write_text(json.dumps(invalid))
            rejected = subprocess.run(
                [sys.executable, str(root / "scripts/build-plugins.py")],
                capture_output=True, text=True,
            )
            self.assertNotEqual(rejected.returncode, 0)
            self.assertIn("shortDescription", rejected.stderr)

    def test_claude_bundle_text_passes_the_directory_word_check(self):
        """The plugin directory refuses commands, variables and character codes in plugin text."""
        flagged = re.compile(r"\\|\$|\{|--|&#|\bnpm\b|\bnode\b|credential|token|\.json\b|CLAUDE\.md|curl")
        bundle = ROOT / "plugins/claude"
        for path in bundle.rglob("*.md"):
            text = path.read_text(encoding="utf-8")
            # Skip skill frontmatter: its --- fences are not plugin text.
            body = text.split("---", 2)[2] if text.startswith("---") else text
            for line in body.splitlines():
                self.assertIsNone(flagged.search(line), f"{path.relative_to(ROOT)}: {line}")


if __name__ == "__main__":
    unittest.main()
