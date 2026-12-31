"""Check a downloaded draft's updater manifest against its final assets and sidecar signatures."""
import json
from pathlib import Path
import re
import sys


def verify(folder, repository, tag):
    manifest = json.loads((folder / "latest.json").read_text(encoding="utf-8"))
    version = tag.removeprefix("v")
    if manifest.get("version", "").removeprefix("v") != version:
        raise ValueError("Unexpected updater version")
    platforms = manifest.get("platforms", {})
    # Tauri can link to GitHub's API instead of the named download. Resolve
    # numeric IDs against the exact files in this release, never by ID alone.
    metadata = folder / "release-assets.json"
    assets = {}
    if metadata.is_file():
        entries = json.loads(metadata.read_text(encoding="utf-8-sig"))["assets"]
        assets = {entry["name"]: entry for entry in entries}
    targets = {
        "windows-x86_64": f"Mirlo_{version}_x64-setup.exe",
        "linux-x86_64": f"Mirlo_{version}_amd64.AppImage",
    }
    for alias, suffix in {
        "windows-x86_64-nsis": "x64-setup.exe",
        "windows-x86_64-msi": "x64_en-US.msi",
        "linux-x86_64-appimage": "amd64.AppImage",
        "linux-x86_64-deb": "amd64.deb",
    }.items():
        if alias in platforms:
            targets[alias] = f"Mirlo_{version}_{suffix}"
    for platform, filename in targets.items():
        item = platforms.get(platform, {})
        url = f"https://github.com/{repository}/releases/download/{tag}/{filename}"
        entry = assets.get(filename, {})
        api_url = entry.get("apiUrl", "")
        allowed = {url}
        if re.fullmatch(rf"https://api\.github\.com/repos/{re.escape(repository)}/releases/assets/[0-9]+", api_url):
            allowed.add(api_url)
        if item.get("url") not in allowed:
            raise ValueError(f"Missing or unexpected download URL for {platform}")
        bundle = folder / filename
        if not bundle.is_file() or not bundle.stat().st_size:
            raise ValueError(f"Missing or empty {filename}")
        if metadata.is_file() and (entry.get("state") != "uploaded" or entry.get("size") != bundle.stat().st_size):
            raise ValueError(f"Missing or incomplete upload for {filename}")
        signature = (folder / (filename + ".sig")).read_text(encoding="utf-8").strip()
        if not signature or signature != item.get("signature", "").strip():
            raise ValueError(f"Signature mismatch for {platform}")


def add_notes(folder, tag, notes):
    """Add localized display text to the draft manifest only. Never touch signed files."""
    path = folder / "latest.json"
    manifest = json.loads(path.read_text(encoding="utf-8"))
    version = tag.removeprefix("v")
    if notes.get("version") != version or manifest.get("version", "").removeprefix("v") != version:
        raise ValueError("Release notes do not match this version")
    for lang in ("en", "es"):
        text = notes.get(lang)
        if not isinstance(text, str) or not text.strip() or len(text) > 900:
            raise ValueError("Missing or oversized release notes")
    manifest["notes"] = notes["en"]
    manifest["mirloNotes"] = {lang: notes[lang] for lang in ("en", "es")}
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    verify(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
    if len(sys.argv) == 5:
        add_notes(Path(sys.argv[1]), sys.argv[3], json.loads(Path(sys.argv[4]).read_text(encoding="utf-8")))
    print("Windows and Linux manifest entries match the draft assets.")
