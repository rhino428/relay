# Relay

Relay turns a browser into a private window into your home PC. It streams the
screen and PC sound with WebRTC and sends mouse, keyboard and scroll input back
to the computer. It is a small, self-hosted remote desktop with a cloud-gaming
style "Game" mouse mode.

```
 Browser (React)  <---- WebRTC video + encrypted input channel ---->  Host agent (Python)
        \                                                                    /
         \---- signaling (WebSocket) ---->  Relay server (Bun)  <----------/
```

- Video and input travel directly between your browser and your PC when the
  network allows it. The relay server introduces the two sides.
- If a direct link is not possible (strict NAT or firewall), add a TURN server
  with the environment variables below. Media stays encrypted; TURN only
  forwards the packets.
- The relay server never sees your screen or input.

## What is included

| Part | Path | Role |
| --- | --- | --- |
| Website | `web/` | Access screen, control room, live session view and input handling |
| Relay server | `server/index.ts` | Access-key check, device presence, WebRTC signaling, static file serving |
| Host agent | `agent/agent.py` | Screen capture, VP8 streaming, mouse and keyboard injection |
| Dev runner | `scripts/dev.ts` | Starts the relay and the Vite dev server together |

## Quick start

Requirements:

- [Bun](https://bun.sh) 1.2 or newer for the website and relay server.
- Python 3.10 or newer on the PC you want to control.
- A modern browser with WebRTC (Chrome, Edge, Firefox or Safari).

### 1. Start the website and relay

```bash
bun install
bun run dev
```

Open the printed address (normally `http://localhost:5173`). The access key
from your `.env` file (or the temporary key printed in the relay terminal) is
for owner access. It lets you manage users and pair PCs. Other people sign in
with their own personal access code. Get your access code from the relay
owner; the owner can add users in the Access codes panel and read the active
codes from `access-codes.txt` on the server computer.

Use a long access key before you let anyone else reach the site. `.env` is not
committed to git.

For a production-style run from one port:

```bash
bun run build
bun run start
# open http://localhost:8787
```

### Put the site on GitHub Pages

GitHub Pages hosts only static files. It cannot run the relay server. The
website on Pages must connect to a relay that is reachable from the internet
over HTTPS/WSS.

1. Start the relay on a computer that stays on:

   ```bash
   bun run dev
   ```

2. Give the relay a public HTTPS address. A free Cloudflare Quick Tunnel works
   for a test (its address changes each time it starts):

   ```bash
   cloudflared tunnel --url http://127.0.0.1:8787
   ```

   Copy the `https://....trycloudflare.com` address from the output.

3. Put that address in `.github/workflows/pages.yml` and
   `.github/workflows/ios.yml` as `VITE_RELAY_URL`, in `release/.env` as
   `RELAY_SERVER`, and in the APK build command below. Push to `main`. In
   GitHub, open **Settings → Pages** and set **Source** to **GitHub Actions**
   if it is not set yet. Rebuild the APK and run
   `python scripts/make-share-pack.py` so the apps and share pack use the new
   address.

4. Open `https://<your-github-name>.github.io/relay/`. Start the host agent with
   `python agent.py --server https://<your-tunnel-address>` and enter the same
   access key as the relay.

For a stable address that does not change, use a named Cloudflare Tunnel, a
small VPS, or a hosting service such as Render.

### 2. Start the host agent on your PC

```bash
cd agent
python -m venv .venv
# Windows:
.venv\Scripts\activate
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
python agent.py --server http://localhost:8787
```

The agent asks for the access key. After it connects, refresh or return to the
website. Your PC appears in the control room.

If the relay runs on another machine, pass its address instead:

```bash
python agent.py --server https://relay.example.com
```

### 3. Connect

Press **Connect** on your PC's card. The session view opens when the video and
input channel are ready.

### Two tabs: Normal and Chromebook

The website has two connection tabs at the top:

- **Normal** — uses your relay server with direct WebRTC. This is the fastest
  path, with the lowest ping. Use it at home or on open Wi-Fi.
- **Chromebook** — uses the free ntfy signaling service and a free TURN relay.
  Use it on school Wi-Fi and strict networks that block other servers.

The site opens on **Normal** by default. You can link directly to a tab with
`?mode=normal` or `?mode=chromebook`.

Pairing and connecting work in both tabs. Relay Agent listens on the Normal
relay and the Chromebook relay at the same time by default, so one host window
and one pairing code work from either tab. On a PC set up earlier, replace the
old `Relay-Host` folder or `Relay-Agent.exe` with the new one from
`Relay-Share.zip` so the PC accepts Chromebook links.

In Chromebook mode, you can pair a shared PC that uses a different access code.
After you enter its pairing code, the site uses a private channel tied to that
pairing code. Pairing still needs the relay server to save the PC. If the relay
server is blocked but ntfy is open, Chromebook mode can still find and connect
PCs that use the same access code as the browser, and PCs shared with that
access code. A shared PC appears this way after its host has reached the relay
server once to learn the user list. A new pairing code (`N` on the host) closes
old Chromebook links too.

### Android phones and Meta Quest

`Relay-android.apk` is the Relay app for Android phones, tablets and Meta
Quest headsets. It needs Android 6 or newer. The same file works on every
Android device; it includes no native code, so it runs on both phone chips
and Quest headsets.

- **Android phone or tablet:** Download `Relay-android.apk` from the
  **Downloads** panel or copy it from `release/`. Open the file on the device
  and allow installs from this source when Android asks.
- **Meta Quest:** Install the APK with SideQuest (drag it into the SideQuest
  window, or use **Install APK from folder**), or run
  `adb install release/Relay-android.apk`. The app shows in the Quest app
  library as a 2D panel app. Point the controller at the panel to use it.

The app opens on the **Normal** tab. If the relay server is blocked on that
network, switch to the **Chromebook** tab inside the app.

To build the APK, use JDK 21 and an Android SDK with platform 35:

```sh
bun install
VITE_BASE=./ VITE_RELAY_URL=https://aspects-ought-prizes-sector.trycloudflare.com \
  bun run build
bun x cap sync android
cd android && ./gradlew assembleRelease
```

The signed APK is written to
`android/app/build/outputs/apk/release/app-release.apk`. The build reads the
signing key from `android/keystore.properties` (not in git). Without that
file, Gradle writes an unsigned APK that devices will not install. Keep
`android/relay-release.jks` and `android/keystore.properties` in a safe place:
the device needs the same key to install a newer APK over an older one.

The manifest adds the Meta Quest 2D app category
(`com.oculus.intent.category.2D`) and focus-aware metadata, and marks the
touchscreen as optional so the same APK installs on Quest headsets.

### Themes

The **Themes** tab at the top opens one small panel with a button for every
available theme: Sky, Midnight, Forest, Sunset, Ocean, Rose, Grape and Sand.
The theme choices stay in that panel, so they do not take space on the page.
Your choice is saved on your account and for your access code in this browser.

### Personal access codes and host pairing

- Every user has a personal access code. Get your access code from the
  relay owner. Change it from the Access codes panel after you sign in.
- To host a PC, extract `Relay-Share.zip` and open the `Relay-Host` folder,
  then double-click `Start-Host.bat` (or run `release\Start-Host.bat` from the
  owner pack). In the shared host folder, the first run asks for your personal
  access code from the relay owner and saves it in `.env` on that PC. Relay
  Agent reads `RELAY_SERVER` and `RELAY_ACCESS_KEY` from `.env`, connects
  automatically, and shows a pairing code in its window.
- On another PC, sign in with your owner key or personal access code, open
  **Pair a home PC**, and enter the pairing code. The host then appears in
  your computer list and you can press **Connect** to control it. Relay
  remembers that PC for your access code, so you do not need to pair it again
  next time. Pairing works in both the Normal and Chromebook tabs. A PC
  paired in one tab appears in the other tab when the host PC runs Relay
  Agent and you use the same access code. `Relay-Share.zip` is safe to send
  to anyone: it includes the iPhone app, share guide, and the `Relay-Host`
  folder, with no keys, access codes, or `access-codes.txt`.
- While a browser is connected, a small notice at the top left corner of
  the shared screen says "Someone is controlling this PC". It stays above
  other windows and closes when the session ends. You can drag the notice
  to any place on the screen. On Windows, it does not take focus from the
  current window.
- On the host PC window, type `N` + Enter to randomize the pairing code. This
  also stops the active session and removes old pairings. Type `S` + Enter to
  stop the active session without changing the code.
- After sign-in, the website **Downloads** panel shows only three files:
  `Relay-unsigned.ipa`, `Relay-android.apk` and `Relay-Share.zip`. The relay
  server sends these files only after it accepts the access code. The page
  shows no download links before sign-in. All three downloads contain no
  access codes and no `access-codes.txt` file. `Relay-Pack.zip` stays private
  because it contains `.env`.
- Only the relay owner can see the user list and add, change or delete
  personal access codes. Regular users cannot delete codes. When the owner
  adds a person, the optional username can use letters, numbers, dots,
  dashes and underscores. Usernames can be any length, from one character to
  a very long name. On the website, access codes are hidden by default.
  Press the small eye button to show a code.
- The testing account (`testeraccount`) has a **Testing mode** button. When
  testing mode is on, that account has owner permissions. Turn it off to
  return to normal access. Open sessions on owner computers end when you
  turn it off. The button appears only on the testing account.
- The server writes all active codes to `access-codes.txt` on the server
  computer, with each person's name above their code and the owner key under
  `Owner`. The file updates when someone changes their access code, including
  their own code. Keep that file private.

### Physical controllers

While a session is live, connect an Xbox-style controller and press a button.
The browser sends its buttons and sticks to the host PC. Touch controls in the
Gamepad panel stay available too. If the virtual Xbox driver is not installed,
the host uses a keyboard and mouse fallback.

- **Desktop mode** — the pointer moves to where you point, with clicks, right
  clicks, dragging and scrolling.
- **Game mode** — click the screen to lock the pointer. Mouse movement is sent
  as relative motion, which suits first-person games. Press `Esc` to release
  the pointer.
- **FPS** — cap the stream at 60 (default), 30 or 20 frames per second.
- **Fullscreen** — fill the screen. The toolbar stays available.
- **Leave** — closes the session and releases every held key and button.

Only one browser can control a PC at a time. A second browser can press
**Take over**; the first session closes.

## Host agent options

```text
python agent.py --help

--server URL     Relay address. Default: http://localhost:8787
--key KEY        Access key. Default: RELAY_ACCESS_KEY, otherwise asks.
--transport MODE Signaling transport: both (default), ws (Normal only),
                 or ntfy (Chromebook only).
--ntfy-server URL Chromebook signaling base. Default: https://ntfy.envs.net
--name NAME      Name shown on the website. Default: hostname.
--monitor N      Monitor to share, 1 = primary. Default: 1.
--fps N          Starting frame rate, 5-60. Default: 60.
--width N        Maximum stream width, 0 = native. Default: 1920.
--height N       Maximum stream height, 0 = native. Default: 1080.
```

Environment variables: `RELAY_SERVER`, `RELAY_ACCESS_KEY`, `RELAY_DEVICE_NAME`,
`RELAY_MONITOR`, `RELAY_FPS`, `RELAY_MAX_WIDTH`, `RELAY_MAX_HEIGHT`.

By default the agent connects to both signaling paths: the Normal relay
(WebSocket) and the Chromebook relay (ntfy). Use `--transport ws` to listen on
the Normal relay only, or `--transport ntfy` to listen on the Chromebook relay
only.

The agent saves its device ID in `~/.relay/device_id` so your PC keeps the same
identity between runs. On Windows it uses Desktop Duplication (`dxcam`) for
fast capture, and a fast VP8 encoder preset, so 60 FPS streams use less CPU and
have lower delay. Other systems fall back to the normal screen capture path.

## Server settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `RELAY_ACCESS_KEY` | generated on start | Key for the website and host agent |
| `RELAY_HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` to share on your local network |
| `RELAY_PORT` | `8787` | Relay port (the Vite dev proxy reads this too) |
| `RELAY_STUN_URL` | Google and Cloudflare STUN | Override the STUN server |
| `RELAY_TURN_URL` | not set | TURN URL(s), comma separated |
| `RELAY_TURN_USERNAME` | not set | TURN username |
| `RELAY_TURN_CREDENTIAL` | not set | TURN password |
| `VITE_RELAY_URL` | not set (same origin) | Public relay URL for a static build, for example on GitHub Pages |
| `VITE_BASE` | `/` | Base path for a static build, for example `/relay/` on GitHub Pages |

Copy `.env.example` to `.env` to set these values. `.env` is ignored by git.

## Reach your PC from outside your home

A local run only listens on your own machine. To use Relay from another
network, put the relay behind HTTPS and point the agent at the public URL.

1. Run Relay on a small server or on the home PC with `RELAY_HOST=127.0.0.1`.
2. Put a TLS reverse proxy in front of port `8787`. Caddy example:

   ```caddyfile
   relay.example.com {
       reverse_proxy 127.0.0.1:8787
   }
   ```

3. Open `https://relay.example.com` in your browser.
4. Start the agent with `python agent.py --server https://relay.example.com`.
5. If the video stays on "Reaching …" on mobile data or strict networks, add
   TURN credentials from your TURN provider:

   ```env
   RELAY_TURN_URL=turn:turn.example.com:3478
   RELAY_TURN_USERNAME=relay
   RELAY_TURN_CREDENTIAL=secret
   ```

Never expose a short or default access key to the public internet. The access
key gives full control of any connected PC. The relay limits failed key
attempts per address, but a long random key is still your main protection.

## Security and platform notes

- WebRTC media and data channels use DTLS-SRTP encryption. Signaling passes
  through the relay over HTTPS/WSS when you serve it over TLS.
- `Ctrl+Alt+Del` cannot be injected by a normal desktop app. Some browsers also
  keep reserved shortcuts such as `Ctrl+W` and `Ctrl+T` for themselves.
- Windows protects elevated windows from lower-integrity input. If you need to
  click inside an app running as administrator, start the terminal that runs
  the agent as administrator.
- If a key or mouse button could stay held after a sudden disconnect, the
  agent releases all held input when the session closes, when the page loses
  focus, and when you switch mouse modes.
- PC sound is sent over WebRTC on Windows from the default speaker output.
  Other systems currently stream video only. The server video fallback (used
  when WebRTC cannot connect) has no sound.
- **Not included yet:** file transfer, clipboard sync, touch gestures for
  phones, multi-monitor capture (use `--monitor 2`, `3`, … for one screen at a
  time), and remote wake from sleep.

## Troubleshooting

**"Cannot reach the relay server yet"** — the relay is not running, the port is
blocked, or you opened the Vite dev page while the relay process stopped. Check
the terminal and run `bun run dev` again.

**The PC never appears** — check the agent window. A rejected key prints a
message and exits. Confirm the agent's `--server` address is reachable from
that PC and that its URL scheme matches the site (`https` needs `wss`).

**"No answer from your PC"** — the offer reached the relay but no session came
back. The agent may have stopped, another session may be replacing it, or the
screen capture failed. Check the agent terminal.

**Chromebook mode cannot find the PC** — make sure the PC runs the new
`Relay-Agent.exe` from the latest `Relay-Share.zip`, the PC and the website
use the same access code or the PC is shared with your access code, and the
Chromebook can open `https://ntfy.envs.net`. If the relay server is blocked,
the PC must have reached it once after Relay Agent started. Check that the
agent window says `Chromebook relay online`.

**Connecting on a strict network fails** — add TURN settings above. STUN alone
cannot connect some NAT combinations.

**Input works for normal apps only** — start the agent as administrator, or
avoid controlling elevated windows and the UAC secure desktop.

**Screen is tiny or the taskbar is missing** — the agent captures the selected
whole monitor. Use `--monitor 2` for a second display, or raise the stream cap
with `--width 2560 --height 1440`.

## Project layout

```text
agent/
  agent.py            host agent
  control_notice.py   always-on-top notice shown during a session
  requirements.txt
server/
  index.ts            signaling relay and static server
web/
  index.html
  src/
    App.tsx           access, dashboard and session flow
    components/       AccessGate, Dashboard, DeviceCard, SetupPanel, Session, Brand, CopyButton
    hooks/useRelaySocket.ts
    lib/format.ts
    styles.css
scripts/dev.ts        starts relay + Vite
android/              Capacitor Android project (phone + Meta Quest APK)
.env.example
vite.config.ts
package.json
```
