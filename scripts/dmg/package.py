"""Build Writer's Finder layout without Apple Events and verify the finished disk."""

import plistlib
import subprocess
import sys
from pathlib import Path

from dmgbuild import build_dmg
from ds_store import DSStore
from mac_alias import Alias


def verify(dmg, background, positions):
    result = subprocess.check_output([
        "hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-plist", str(dmg)
    ])
    entities = plistlib.loads(result)["system-entities"]
    try:
        root = Path(next(e["mount-point"] for e in entities if "mount-point" in e))
        if not (root / "Writer.app/Contents/MacOS/Writer").is_file():
            raise ValueError("Missing Writer executable")
        if (root / "Applications").readlink() != Path("/Applications"):
            raise ValueError("Incorrect Applications shortcut")
        subprocess.run(["codesign", "--verify", "--deep", "--strict", str(root / "Writer.app")], check=True)
        with DSStore.open(str(root / ".DS_Store"), "r") as store:
            window = store["."]["bwsp"]
            view = store["."]["icvp"]
            if window["ShowToolbar"] or not window["WindowBounds"].endswith("{620, 340}}"):
                raise ValueError(f"Incorrect Finder window: {window}")
            if view["backgroundType"] != 2 or view["iconSize"] != 112:
                raise ValueError("Incorrect Finder icon view")
            alias = Alias.from_bytes(view["backgroundImageAlias"])
            if alias.target.filename != ".background.tiff" or (
                root / ".background.tiff"
            ).read_bytes() != background.read_bytes():
                raise ValueError("Incorrect installer background")
            for name, position in positions.items():
                if store[name]["Iloc"] != position:
                    raise ValueError(f"Incorrect position for {name}")
    finally:
        subprocess.run(["hdiutil", "detach", entities[0]["dev-entry"]], check=True)


if __name__ == "__main__":
    app, background, dmg = map(Path, sys.argv[1:])
    positions = {"Writer.app": (148, 189), "Applications": (472, 189)}
    build_dmg(
        str(dmg), "Writer",
        settings={
            "files": [str(app)],
            "symlinks": {"Applications": "/Applications"},
            "icon": str(app / "Contents/Resources/icon.icns"),
            "background": str(background),
            "window_rect": ((200, 140), (620, 340)),
            "icon_locations": positions,
            "icon_size": 112,
            "text_size": 13,
        },
        lookForHiDPI=False,  # The TIFF already contains both resolutions.
    )
    verify(dmg, background, positions)
    print("Verified the Writer disk image and Finder layout.")
