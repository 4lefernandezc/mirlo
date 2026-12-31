"""Synthetic draft assets. No network access or signing credentials required."""
import hashlib
import json
from pathlib import Path
import runpy
import tempfile
import unittest


helpers = runpy.run_path(str(Path(__file__).resolve().parents[1] / "verify-updater.py"))
verify = helpers["verify"]
add_notes = helpers["add_notes"]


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

    def full_draft(self):
        self.check()
        for suffix in ("x64_en-US.msi", "amd64.deb", "portable_x64.zip", "linux-sources.tar.zst"):
            path = self.folder / ("Mirlo_1.2.3_" + suffix)
            path.write_bytes(b"package")
            if suffix.endswith((".msi", ".deb")):
                (self.folder / (path.name + ".sig")).write_bytes(b"sig")
        return [{"name": path.name, "size": path.stat().st_size, "state": "uploaded",
                 "digest": "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()}
                for path in self.folder.iterdir()]

    def verify_draft(self, entries):
        (self.folder / "release-assets.json").write_text(json.dumps({"assets": entries}), encoding="utf-8")
        verify(self.folder, "example/repo", "v1.2.3", complete=True)

    def test_complete_draft_checks_every_upload_even_without_platform_aliases(self):
        entries = self.full_draft()
        self.assertEqual(len(entries), 11)
        self.verify_draft(entries)
        for item in entries:
            with self.subTest(name=item["name"]), self.assertRaises(ValueError):
                self.verify_draft([entry for entry in entries if entry != item])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            self.verify_draft(entries + entries[:1])
        with self.assertRaisesRegex(ValueError, "inventory"):
            (self.folder / "Mirlo_old_setup.exe").write_bytes(b"stale")
            self.verify_draft(entries)

    def test_complete_draft_detects_same_size_replacement_and_blank_sidecar(self):
        entries = self.full_draft()
        package = self.folder / "Mirlo_1.2.3_portable_x64.zip"
        package.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            self.verify_draft(entries)
        package.write_bytes(b"package")
        for item in entries:
            item.pop("digest")
        self.verify_draft(entries)
        (self.folder / "Mirlo_1.2.3_amd64.deb.sig").write_bytes(b"   ")
        with self.assertRaisesRegex(ValueError, "Blank"):
            self.verify_draft(entries)

    def test_add_notes_only_changes_release_text(self):
        self.check()
        notes = {"version": "1.2.3", "en": "Changes", "es": "Cambios"}
        for bad in ({"version": "stale"}, {"en": ""}, {"es": 5}, {"en": "x" * 901}):
            with self.assertRaises(ValueError):
                add_notes(self.folder, "v1.2.3", {**notes, **bad})
        add_notes(self.folder, "v1.2.3", notes)
        result = json.loads((self.folder / "latest.json").read_text(encoding="utf-8"))
        self.assertEqual(result["notes"], "Changes")
        self.assertEqual(result["mirloNotes"]["es"], "Cambios")
        self.assertEqual(result["platforms"], self.manifest["platforms"])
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
