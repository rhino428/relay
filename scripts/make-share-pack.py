"""Build release/Relay-Share.zip with only the iPhone app and a short guide."""

from pathlib import Path
import re
import sys
import zipfile

ROOT = Path(__file__).resolve().parent.parent
RELEASE = ROOT / "release"
IPA = RELEASE / "Relay-unsigned.ipa"
GUIDE = RELEASE / "README-Share.txt"
FINAL = RELEASE / "Relay-Share.zip"
TEMP = RELEASE / "Relay-Share.zip.tmp"


def fail(message: str) -> int:
    print(message)
    return 1


def main() -> int:
    if not IPA.is_file():
        return fail("Missing release/Relay-unsigned.ipa")
    if not GUIDE.is_file():
        return fail("Missing release/README-Share.txt")

    # Make sure the shared IPA contains no private settings or old codes.
    env_path = ROOT / ".env"
    owner_key = ""
    if env_path.is_file():
        match = re.search(
            r"(?m)^RELAY_ACCESS_KEY=(.*)$",
            env_path.read_text(encoding="utf-8"),
        )
        if match:
            owner_key = match.group(1).strip()
    forbidden = [b"theo123"]
    if owner_key:
        forbidden.append(owner_key.encode("utf-8"))

    try:
        with zipfile.ZipFile(IPA) as ipa:
            bad = ipa.testzip()
            if bad is not None:
                return fail(f"Bad IPA entry: {bad}")
            for name in ipa.namelist():
                lowered = name.lower()
                if (
                    lowered.endswith(".env")
                    or "access-codes" in lowered
                    or lowered.endswith(".sqlite")
                ):
                    return fail(f"Private file in IPA: {name}")
                data = ipa.read(name)
                if any(needle in data for needle in forbidden):
                    return fail(f"Private string in IPA: {name}")
    except zipfile.BadZipFile:
        return fail("release/Relay-unsigned.ipa is not a valid zip file")

    with zipfile.ZipFile(TEMP, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        archive.write(GUIDE, "Relay-Share/README.txt")
        archive.write(IPA, "Relay-Share/Relay-unsigned.ipa")

    TEMP.replace(FINAL)
    print(f"Built {FINAL} with 2 files ({FINAL.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
