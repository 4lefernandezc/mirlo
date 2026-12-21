"""Check a downloaded draft's updater manifest against its final assets and sidecar signatures."""
import json
from pathlib import Path
import sys
from urllib.parse import unquote


def verify(folder, repository, tag):
    manifest = json.loads((folder / "latest.json").read_text(encoding="utf-8"))
    version = tag.removeprefix("v")
    if manifest.get("version", "").removeprefix("v") != version:
        raise ValueError("Unexpected updater version")
    platforms = manifest.get("platforms", {})
    targets = {
        "windows-x86_64": f"Mirlo_{version}_x64-setup.exe",
        "linux-x86_64": f"Mirlo_{version}_amd64.AppImage",
    }
    for platform, filename in targets.items():
        item = platforms.get(platform, {})
        url = f"https://github.com/{repository}/releases/download/{tag}/{filename}"
        if unquote(item.get("url", "")) != url:
            raise ValueError(f"Missing or unexpected download URL for {platform}")
        bundle = folder / filename
        if not bundle.is_file() or not bundle.stat().st_size:
            raise ValueError(f"Missing or empty {filename}")
        signature = (folder / (filename + ".sig")).read_text(encoding="utf-8").strip()
        if not signature or signature != item.get("signature", "").strip():
            raise ValueError(f"Signature mismatch for {platform}")


if __name__ == "__main__":
    verify(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
    print("Windows and Linux manifest entries match the draft assets.")
