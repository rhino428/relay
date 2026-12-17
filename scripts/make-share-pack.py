"""Build release/Relay-Share.zip with only the iPhone app and a short guide."""

from pathlib import Path
import re
import sqlite3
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


def owner_keys() -> list[str]:
    keys: list[str] = []
    for path in (ROOT / ".env", RELEASE / ".env"):
        if not path.is_file():
            continue
        match = re.search(
            r"(?m)^RELAY_ACCESS_KEY=(.*)$",
            path.read_text(encoding="utf-8"),
        )
        if match:
            key = match.group(1).strip()
            if key and key not in keys:
                keys.append(key)
    return keys


def active_personal_codes() -> list[str]:
    db_path = ROOT / "data" / "relay.sqlite"
    if not db_path.is_file():
        return []
    try:
        with sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True) as db:
            rows = db.execute(
                "SELECT access_code FROM users WHERE disabled = 0"
            ).fetchall()
    except sqlite3.Error as exc:
        raise SystemExit(f"Could not read access codes for safety scan: {exc}")
    codes: list[str] = []
    for row in rows:
        code = row[0]
        # One-character codes like "$" would match ordinary code in the app.
        if isinstance(code, str) and len(code) >= 4 and code not in codes:
            codes.append(code)
    return codes


def main() -> int:
    if not IPA.is_file():
        return fail("Missing release/Relay-unsigned.ipa")
    if not GUIDE.is_file():
        return fail("Missing release/README-Share.txt")

    # Make sure the shared guide and IPA contain no private keys or codes.
    secrets = [*owner_keys(), *active_personal_codes()]
    forbidden = [secret.encode("utf-8") for secret in secrets]
    guide_text = GUIDE.read_text(encoding="utf-8")
    if any(secret in guide_text for secret in secrets):
        return fail("Private string in release/README-Share.txt")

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
