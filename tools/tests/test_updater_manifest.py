"""Synthetic draft assets. No network access or signing credentials required."""
import json
from pathlib import Path
import runpy
import tempfile
import unittest


verify = runpy.run_path(str(Path(__file__).resolve().parents[1] / "verify-updater.py"))["verify"]


class UpdaterManifest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.manifest = {"version": "1.2.3", "platforms": {}}
        for platform, suffix in [("windows-x86_64", "x64-setup.exe"), ("linux-x86_64", "amd64.AppImage")]:
            name = "Mirlo_1.2.3_" + suffix
            (self.folder / name).write_bytes(b"example")
            (self.folder / (name + ".sig")).write_text(platform + "\n", encoding="utf-8")
            self.manifest["platforms"][platform] = {
                "url": f"https://github.com/example/repo/releases/download/v1.2.3/{name}",
                "signature": platform,
            }

    def check(self):
        (self.folder / "latest.json").write_text(json.dumps(self.manifest), encoding="utf-8")
        verify(self.folder, "example/repo", "v1.2.3")

    def test_both_targets(self):
        self.check()

    def test_api_urls_must_resolve_to_the_matching_uploaded_bundle(self):
        assets = []
        for i, item in enumerate(self.manifest["platforms"].values(), 100):
            name = item["url"].rsplit("/", 1)[1]
            item["url"] = f"https://api.github.com/repos/example/repo/releases/assets/{i}"
            assets.append({"name": name, "apiUrl": item["url"], "size": 7, "state": "uploaded"})
        with self.assertRaises(ValueError):
            self.check()
        metadata = self.folder / "release-assets.json"
        metadata.write_text(json.dumps({"assets": assets}), encoding="utf-8")
        self.check()
        platforms = self.manifest["platforms"]
        platforms["linux-x86_64-appimage"] = dict(platforms["linux-x86_64"])
        self.check()
        platforms["linux-x86_64-appimage"]["url"] = assets[0]["apiUrl"]
        with self.assertRaises(ValueError):
            self.check()
        del platforms["linux-x86_64-appimage"]
        platforms["linux-x86_64"]["url"] = assets[0]["apiUrl"]
        with self.assertRaises(ValueError):
            self.check()

    def test_incomplete_upload(self):
        entries = [{"name": item["url"].rsplit("/", 1)[1], "size": 8, "state": "uploaded"}
                   for item in self.manifest["platforms"].values()]
        (self.folder / "release-assets.json").write_text(json.dumps({"assets": entries}), encoding="utf-8")
        with self.assertRaises(ValueError):
            self.check()

    def test_missing_platform(self):
        del self.manifest["platforms"]["windows-x86_64"]
        with self.assertRaises(ValueError):
            self.check()

    def test_mismatched_sidecar(self):
        self.manifest["platforms"]["linux-x86_64"]["signature"] = "old"
        with self.assertRaises(ValueError):
            self.check()

    def test_empty_or_missing_bundle(self):
        bundle = self.folder / "Mirlo_1.2.3_x64-setup.exe"
        bundle.write_bytes(b"")
        with self.assertRaises(ValueError):
            self.check()
        bundle.unlink()
        with self.assertRaises(ValueError):
            self.check()

    def test_blank_signatures_cannot_match(self):
        (self.folder / "Mirlo_1.2.3_amd64.AppImage.sig").write_text("  ", encoding="utf-8")
        self.manifest["platforms"]["linux-x86_64"]["signature"] = " "
        with self.assertRaises(ValueError):
            self.check()

    def test_wrong_bundle_or_version(self):
        self.manifest["version"] = "0.0.0"
        with self.assertRaises(ValueError):
            self.check()
        self.manifest["version"] = "1.2.3"
        self.manifest["platforms"]["windows-x86_64"]["url"] = "https://example.invalid/test.exe"
        with self.assertRaises(ValueError):
            self.check()


if __name__ == "__main__":
    unittest.main()
