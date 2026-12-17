"""Build release/Relay-Share.zip with the iPhone app, host files, and guides."""

from pathlib import Path
import re
import sqlite3
import sys
import zipfile

ROOT = Path(__file__).resolve().parent.parent
RELEASE = ROOT / "release"
IPA = RELEASE / "Relay-unsigned.ipa"
AGENT = RELEASE / "Relay-Agent.exe"
LAUNCHER = RELEASE / "Start-Host.bat"
GUIDE = RELEASE / "README-Share.txt"
HOST_GUIDE = RELEASE / "README-Host.txt"
FINAL = RELEASE / "Relay-Share.zip"
TEMP = RELEASE / "Relay-Share.zip.tmp"


def fail(message: str) -> int:
    print(message)
    return 1


def read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        values[name.strip()] = value.strip().strip('"').strip("'")
    return values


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
    for path in (IPA, AGENT, LAUNCHER, GUIDE, HOST_GUIDE):
        if not path.is_file():
            return fail(f"Missing release/{path.name}")

    server = read_env(RELEASE / ".env").get("RELAY_SERVER", "").strip().rstrip("/")
    if not server:
        return fail("Missing RELAY_SERVER in release/.env")
    if not re.match(r"^https?://", server) or any(c.isspace() for c in server):
        return fail(f"Invalid RELAY_SERVER in release/.env: {server}")

    host_env = (
        "# Relay Host settings. Keep this folder private after you add your code.\n"
        f"RELAY_SERVER={server}\n"
    )

    # Make sure the shared files contain no private keys or codes.
    secrets = [*owner_keys(), *active_personal_codes()]
    forbidden = [secret.encode("utf-8") for secret in secrets]
    text_files = {
        "Relay-Share/README.txt": GUIDE.read_text(encoding="utf-8"),
        "Relay-Share/Relay-Host/README.txt": HOST_GUIDE.read_text(encoding="utf-8"),
        "Relay-Share/Relay-Host/Start-Host.bat": LAUNCHER.read_text(encoding="utf-8"),
        "Relay-Share/Relay-Host/.env": host_env,
    }
    for name, text in text_files.items():
        if any(secret in text for secret in secrets):
            return fail(f"Private string in {name}")
    if "RELAY_ACCESS_KEY=" in host_env:
        return fail("Relay-Host/.env must not contain an access code")

    agent_data = AGENT.read_bytes()
    if any(needle in agent_data for needle in forbidden):
        return fail("Private string in Relay-Agent.exe")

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
        archive.writestr("Relay-Share/README.txt", text_files["Relay-Share/README.txt"])
        archive.write(IPA, "Relay-Share/Relay-unsigned.ipa")
        archive.writestr(
            "Relay-Share/Relay-Host/Start-Host.bat",
            text_files["Relay-Share/Relay-Host/Start-Host.bat"],
        )
        archive.write(AGENT, "Relay-Share/Relay-Host/Relay-Agent.exe")
        archive.writestr("Relay-Share/Relay-Host/.env", host_env)
        archive.writestr(
            "Relay-Share/Relay-Host/README.txt",
            text_files["Relay-Share/Relay-Host/README.txt"],
        )

    with zipfile.ZipFile(TEMP) as archive:
        expected = [
            "Relay-Share/README.txt",
            "Relay-Share/Relay-Host/.env",
            "Relay-Share/Relay-Host/README.txt",
            "Relay-Share/Relay-Host/Relay-Agent.exe",
            "Relay-Share/Relay-Host/Start-Host.bat",
            "Relay-Share/Relay-unsigned.ipa",
        ]
        if archive.testzip() is not None or sorted(archive.namelist()) != expected:
            TEMP.unlink(missing_ok=True)
            return fail("Built share pack failed its zip check")

    TEMP.replace(FINAL)
    print(f"Built {FINAL} with 6 files ({FINAL.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
