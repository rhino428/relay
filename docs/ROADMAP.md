# Relay Expansion Roadmap

Updated: 2026-12-17

## Locked decisions

- Keep the current remote desktop core: WebRTC video/input, WebSocket relay
  fallback, touch controls, keyboard input, and session controls.
- Free stable address: Tailscale Funnel (stable `*.ts.net` HTTPS/WSS address,
  no domain purchase).
- Free TURN: Cloudflare Realtime TURN free tier (1,000 GB per month shared
  with SFU). Backup: Metered Open Relay (20 GB per month free).
- Accounts: one owner account plus invited trusted accounts. Trusted accounts
  get full control of PCs shared with them. The owner can turn off access for
  any person on any PC at any time.
- Pairing: each PC gets a one-time pairing code. A paired PC gets a device
  token so it does not need the shared access key every time.
- Windows app: Tauri, tray app, starts with Windows, bundles the PC host,
  works as host and client, unsigned `.exe` installer, auto-update from GitHub
  Releases.
- Gaming input: virtual Xbox controller (ViGEmBus) plus keyboard/mouse
  fallback. Layout editor: drag, resize, change keys, save game profiles.
- Game detection: prompt on the phone to enable Gaming Mode.
- Design: light blue and white first. Dark mode later.
- iPhone: unsigned IPA installed with Sideloadly.

## Phase 0: Preserve and clean up

- [x] Keep current remote desktop features and transport.
- [x] Phone touch input, soft keyboard for text fields, hide/show top bar.
- [x] PC agent fixes: do not send false "session ended" when switching to the
      relay stream; accept relay controls for the active session; detect text
      fields for the phone keyboard.
- [x] Remove temporary debug logging from the relay server and agent.
- [ ] Push the cleaned PC agent and requirements to GitHub.
- [ ] Create free Tailscale and Cloudflare accounts (owner action).

## Phase 1: Stable connection, accounts, and pairing

- [ ] Stable free address with Tailscale Funnel. Allow a runtime server URL
      setting in the apps so the address is not baked into builds.
- [ ] Free TURN support: Cloudflare Realtime TURN credentials endpoint and
      environment configuration. Keep the WebSocket stream as fallback.
- [ ] SQLite storage on the relay for users, sessions, devices, sharing, and
      pairing codes.
- [ ] Owner bootstrap and password login. Invite codes for trusted accounts.
- [ ] Device pairing codes and per-device tokens.
- [ ] Paired device list with online and offline state.
- [ ] Share a PC with trusted accounts. Owner can revoke access per person and
      PC. Revoking ends an active session.
- [ ] Server-side signaling authorization: only permitted users can reach a
      device; agents only receive signals from permitted users.
- [ ] Keep the existing access key working as an admin/bootstrap path until
      all apps move to accounts. Do not break the current IPA or agent.
- [ ] Add backend tests for login, pairing, sharing, revoke, and signaling
      authorization.

## Phase 2: Blue and white redesign

- [ ] Shared light blue and white design tokens and components.
- [ ] Login, devices, pairing, trusted people, and settings screens.
- [ ] Clean session toolbar and controls while keeping all current controls.
- [ ] Mobile layout optimized for small screens and touch.
- [ ] Mobile touch layout.

## Phase 3: Windows desktop app

- [ ] Tauri app with bundled React UI and PC host agent.
- [ ] Tray behavior, start with Windows, host and client modes.
- [ ] Unsigned `.exe` installer built by GitHub Actions.
- [ ] Auto-update from GitHub Releases.
- [ ] Install, pair, connect, and update tests on Windows.

## Phase 4: Mobile Gaming Mode

- [ ] Gaming Mode toggle and game-detection prompt.
- [ ] Xbox-style touch controller: sticks, ABXY, D-pad, triggers, bumpers,
      start/menu.
- [ ] Custom keyboard controller: WASD, Space, Shift, Ctrl, and editable keys.
- [ ] Layout editor: add/remove, move, resize, change key, multiple saved game
      profiles synced to the account.
- [ ] Host input: virtual Xbox controller with keyboard/mouse fallback.
- [ ] Low-latency tuning and tests.

## Phase 5: Testing and releases

- [ ] End-to-end tests for web, Windows, iPhone, and PC agent.
- [ ] Security review: pairing, tokens, rate limits, permissions, revoke.
- [ ] Release updated website, Windows installer, and unsigned IPA.
