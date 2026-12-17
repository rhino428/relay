"""Build a one-click Relay Host zip for a personal access code user."""

from pathlib import Path
import argparse
import re
import sqlite3
import sys
import zipfile

ROOT = Path(__file__).resolve().parent.parent
RELEASE = ROOT / "release"
AGENT = RELEASE / "Relay-Agent.exe"
LAUNCHER = RELEASE / "Start-Host.bat"
DB = ROOT / "data" / "relay.sqlite"
WEBSITE = "https://rhino428.github.io/relay/"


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


def guide(display_name: str) -> str:
    return f"""RELAY HOST — ONE-CLICK SETUP
============================

This folder is set up for {display_name}'s PC. Keep this folder private.

1. Extract the whole zip
   Right-click the downloaded Relay-Host zip and choose "Extract All".
   Keep all files together in one folder.

2. Double-click Start-Host.bat
   A black window opens. It connects this PC automatically.
   Keep that window open.
   The window shows a pairing code, for example XXXX-XXXX.

3. Pair this PC
   - Open the Relay website: {WEBSITE}
   - Ask the relay owner for your personal access code and sign in.
   - In the Pair a home PC panel, type the pairing code from the black
     window and press Pair PC.
   - Press Connect to control this PC.
   - To let the relay owner connect, send them the pairing code shown in
     the black window.

4. Come back later
   Relay remembers this PC for that access code. Next time, sign in and
   press Connect. You do not need to pair again.

5. Stop hosting
   Close the black Relay Host window, or press Ctrl+C in it.

Troubleshooting
- If Windows shows a firewall prompt, allow Relay on private networks.
- If the window closes right away, extract the whole zip again and make
  sure Relay-Agent.exe, Start-Host.bat, and .env are in the same folder.
- The pairing code changes if you press N and Enter.

Do not share this folder. It contains a personal access code in .env.
It does not contain the relay owner key.
"""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--name",
        required=True,
        help="Display name or username from the Relay database",
    )
    parser.add_argument(
        "--output",
        help="Output zip path (default: release/Relay-Host-<name>.zip)",
    )
    parser.add_argument(
        "--server",
        help="Relay server URL (default: RELAY_SERVER from release/.env)",
    )
    args = parser.parse_args()

    if not AGENT.is_file():
        return fail("Missing release/Relay-Agent.exe")
    if not LAUNCHER.is_file():
        return fail("Missing release/Start-Host.bat")
    if not DB.is_file():
        return fail("Missing data/relay.sqlite")

    try:
        with sqlite3.connect(f"file:{DB.as_posix()}?mode=ro", uri=True) as db:
            row = db.execute(
                """SELECT display_name, username, access_code
                   FROM users
                   WHERE disabled = 0
                     AND (lower(display_name) = lower(?) OR lower(username) = lower(?))""",
                (args.name, args.name),
            ).fetchone()
    except sqlite3.Error as exc:
        return fail(f"Could not read the Relay database: {exc}")
    if not row:
        return fail(f"No active user named {args.name} in {DB}")
    display_name, _username, access_code = row
    if not isinstance(access_code, str) or not access_code.strip():
        return fail(f"User {display_name} has no access code")
    access_code = access_code.strip()

    release_env = read_env(RELEASE / ".env")
    root_env = read_env(ROOT / ".env")
    server = (args.server or release_env.get("RELAY_SERVER") or "").strip()
    if not server:
        return fail("Missing Relay server URL. Pass --server or set RELAY_SERVER in release/.env")
    server = server.rstrip("/")
    if not re.match(r"^https?://", server):
        return fail(f"Invalid Relay server URL: {server}")

    owner_keys = {
        value.strip()
        for env in (release_env, root_env)
        for key, value in env.items()
        if key == "RELAY_ACCESS_KEY" and value.strip()
    }
    if access_code in owner_keys:
        return fail("Refusing to build a host pack with the relay owner key")

    safe_name = re.sub(r"[^A-Za-z0-9_-]+", "-", display_name).strip("-") or "Host"
    output = Path(args.output) if args.output else RELEASE / f"Relay-Host-{safe_name}.zip"
    if not output.is_absolute():
        output = ROOT / output
    temp = output.with_name(output.name + ".tmp")

    host_env = (
        f"# Relay Host settings for {display_name}. Keep this folder private.\n"
        f"RELAY_SERVER={server}\n"
        f"RELAY_ACCESS_KEY={access_code}\n"
    )
    guide_text = guide(display_name)

    with zipfile.ZipFile(temp, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        archive.writestr("Relay-Host/Start-Host.bat", LAUNCHER.read_bytes())
        archive.write(AGENT, "Relay-Host/Relay-Agent.exe")
        archive.writestr("Relay-Host/.env", host_env.encode("utf-8"))
        archive.writestr("Relay-Host/README.txt", guide_text.encode("utf-8"))

    with zipfile.ZipFile(temp) as archive:
        if archive.testzip() is not None:
            temp.unlink(missing_ok=True)
            return fail("Built host pack failed its zip check")
        for name in archive.namelist():
            data = archive.read(name)
            for owner_key in owner_keys:
                if owner_key.encode("utf-8") in data:
                    temp.unlink(missing_ok=True)
                    return fail(f"Owner key found in {name}; host pack was not written")

    temp.replace(output)
    print(f"Built {output} for {display_name} with 4 files ({output.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
