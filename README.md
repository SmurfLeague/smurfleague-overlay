# SmurfLeague Windows Desktop HUD

SmurfLeague HUD is an open-source, borderless transparent Electron desktop overlay for Rocket League on Windows (`GPL-3.0-only`). It renders an always-on-top glass HUD over Borderless Rocket League without hooking, injecting into, or reading game memory.

## How It Works (100% EAC-Safe)

1. **Official Local Telemetry (`TAStatsAPI.ini`)**: Rocket League includes a built-in localhost match stats exporter (`[TAGame.MatchStatsExporter_TA]`) in `Documents\My Games\Rocket League\TAGame\Config\TAStatsAPI.ini`. On startup, the app ensures `Port=49123`, `WebPort=49124`, and `PacketSendRate=30` are enabled and bridges live match packets to the HUD window.
2. **Windows XInput Controller Sync**: A background XInput listener reads controller button bitmasks so holding your scoreboard button (`RB` by default) reveals the HUD during active matches and post-game lobbies without taking focus away from Rocket League.
3. **Local `.replay` File Watcher**: Watches your local Rocket League `Demos` folders for newly saved `.replay` files, parses match headers locally offline, and optionally uploads tagged replays to your SmurfLeague account (or an optional personal Ballchasing API key) for 15Hz mechanics analysis.
4. **Sandboxed Renderer & Verified Auto-Updates**: Every `BrowserWindow` runs with `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`. Installed NSIS `.exe` builds update automatically from GitHub Releases via `electron-updater`, and `smurfleague://` protocol links handle 1-click invite activation without modifying signed binaries.

## Directory Layout

- `main.js` — Electron lifecycle entry point, `smurfleague://` protocol handler, and single-instance lock
- `preload.js` — Sandboxed `contextBridge` exposing `window.boostlineDesktop`
- `assets/icon.ico`, `assets/icon.png`, `assets/icon.svg`, `assets/tray-icon.png` — Standard Smurf application, installer, and HiDPI tray icons
- `src/appIcon.js` — Multi-DPI native tray and window icon loader
- `src/constants.js` — Window defaults, controller/hotkey presets, smurf rule options, and playlist MMR brackets
- `src/state.js` — Runtime state store and preference normalizers
- `src/security.js` — Origin checks, OS-encrypted (`safeStorage`) session persistence, and request headers
- `src/configStore.js` — `hud-config.json` storage, `smurfleague://` deep-link invite parsing, private room code generation, and window URLs
- `src/windowLayout.js` — DPI-aware HUD scaling, screen bounds, and popup stacking
- `src/xinputController.js` — Windows XInput controller polling, Controller Nav Focus Mode, and global hotkeys
- `src/taStatsRelay.js` — `TAStatsAPI.ini` configuration and localhost TCP/WebSocket telemetry bridge
- `src/replayHeaderParser.js` — Offline binary `.replay` header parser
- `src/ballchasingClient.js` — Optional personal-key Ballchasing replay lookup and upload client
- `src/replayWatcher.js` — Local replay folder watcher and manual replay picker helpers
- `src/windows.js` — Frameless HUD window, settings dialogs, and post-goal replay save reminder popup
- `src/menus.js` — System tray context menu and HUD settings menu
- `src/ipcHandlers.js` — Origin-verified Electron `ipcMain` handlers
- `src/updater.js` — Dual-mode GitHub Releases (`electron-updater`) and Ed25519 manifest updater

## Running From Source

```bash
cd desktop
npm install
SMURFLEAGUE_ORIGIN=https://smurf-league.com npm start
```

## Building the Windows Installers Locally

```bash
cd desktop
npm install
npm run dist        # Windows NSIS installer (.exe)
npm run dist:store  # Microsoft Store package (.appx)
```

This produces `dist/SmurfLeague-HUD-Setup.exe` (Windows `x64`), `dist/latest.yml`, blockmap differential update files, and `SmurfLeague-HUD-Store-<version>.appx` for Microsoft Store submission.

## Publishing Releases

1. Push updates to the public GitHub repository (`SmurfLeague/smurfleague-overlay`).
2. Optionally set repository variable `SMURFLEAGUE_ORIGIN=https://smurf-league.com`.
3. Tag and push a release (`git tag v1.6.61 && git push origin v1.6.61`) or trigger `.github/workflows/release.yml` manually to build `SmurfLeague-HUD-Setup.exe`, generate `SHA256SUMS.txt`, and publish to GitHub Releases.

## Code signing policy

Official Windows installers are built transparently from this public repository using GitHub Actions and published alongside `SHA256SUMS.txt` checksums so anyone can verify the installer binary matches the public build logs.

- **Maintainer & release approver:** [@SmurfLeague](https://github.com/SmurfLeague)
- **Privacy policy:** This program communicates only with the user's configured SmurfLeague HUD web origin (`https://smurf-league.com` by default) to display live match standings and user-requested replay analysis, plus `https://ballchasing.com` only when the user explicitly enables or configures Ballchasing replay uploads. This program will not transfer any other information to networked systems unless specifically requested by the user or the person installing or operating it.

## License

Licensed under the [GNU General Public License v3.0](LICENSE) (`GPL-3.0-only`).
