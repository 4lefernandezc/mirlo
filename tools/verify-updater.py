"""Check a downloaded draft's updater manifest against its final assets and sidecar signatures."""
import argparse
import hashlib
import json
from pathlib import Path
import re


def verify_inventory(folder, version, assets):
    """Require every advertised download, including those without updater aliases."""
    prefix = f"Mirlo_{version}_"
    installers = {prefix + suffix for suffix in (
        "x64-setup.exe", "x64_en-US.msi", "amd64.AppImage", "amd64.deb",
    )}
    expected = installers | {name + ".sig" for name in installers} | {
        prefix + "portable_x64.zip", prefix + "linux-sources.tar.zst", "latest.json",
    }
    # The workflow hashes all Mirlo_* files. Do not include leftover versions.
    downloaded = {path.name for path in folder.glob("Mirlo_*")}
    if downloaded != expected - {"latest.json"} or expected != set(assets) - {"SHA256SUMS.txt"}:
        raise ValueError("Incomplete or unexpected draft inventory")
    for name in sorted(expected):
        entry = assets[name]
        path = folder / name
        if (entry.get("state") != "uploaded" or not path.is_file() or
                not path.stat().st_size or entry.get("size") != path.stat().st_size):
            raise ValueError(f"Missing or incomplete upload for {name}")
        if name.endswith(".sig") and not path.read_text(encoding="utf-8").strip():
            raise ValueError(f"Blank signature for {name}")
        # Some gh versions omit the digest. Check every one supplied, including
        # large Linux sources, without buffering the entire file.
        if entry.get("digest") is not None:
            digest = hashlib.sha256()
            with path.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
            if entry["digest"] != "sha256:" + digest.hexdigest():
                raise ValueError(f"SHA-256 mismatch for {name}")


def verify(folder, repository, tag, *, complete=False):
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
        if len(entries) != len(assets):
            raise ValueError("Duplicate draft asset")
    if complete:
        verify_inventory(folder, version, assets)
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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("repository")
    parser.add_argument("tag")
    parser.add_argument("notes", type=Path, nargs="?")
    parser.add_argument("--complete", action="store_true", help="require the full draft inventory")
    args = parser.parse_args()
    verify(args.folder, args.repository, args.tag, complete=args.complete)
    if args.notes:
        add_notes(args.folder, args.tag, json.loads(args.notes.read_text(encoding="utf-8")))
    print("Windows and Linux manifest entries match the draft assets.")
