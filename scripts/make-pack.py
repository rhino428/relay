"""Build release/Relay-Pack.zip from the verified files in release/."""

from pathlib import Path
import sys
import zipfile

ROOT = Path(__file__).resolve().parent.parent
RELEASE = ROOT / "release"
FINAL = RELEASE / "Relay-Pack.zip"
TEMP = RELEASE / "Relay-Pack.zip.tmp"

REQUIRED = [
    "Relay-Agent.exe",
    "Relay-Server.exe",
    "Relay-unsigned.ipa",
    ".env",
    ".env.example",
    "dist/index.html",
    "Start-Relay.bat",
    "Start-Host.bat",
    "README.txt",
]


def main() -> int:
    missing = [name for name in REQUIRED if not (RELEASE / name).is_file()]
    if missing:
        print("Missing release files: " + ", ".join(missing))
        return 1

    count = 0
    with zipfile.ZipFile(TEMP, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for path in sorted(RELEASE.rglob("*")):
            if not path.is_file():
                continue
            rel = path.relative_to(RELEASE)
            if rel.parts and (rel.parts[0] == "data" or rel.parts[0].startswith("Relay-Host")):
                continue
            if (
                rel.name.startswith("Relay-Pack.zip")
                or rel.name
                in (
                    "Relay-Share.zip",
                    "README-Share.txt",
                    "README-Host.txt",
                    "access-codes.txt",
                )
            ):
                continue
            archive.write(path, "Relay/" + rel.as_posix())
            count += 1

    TEMP.replace(FINAL)
    print(f"Built {FINAL} with {count} files ({FINAL.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
