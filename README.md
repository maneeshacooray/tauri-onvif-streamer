# Tauri ONVIF Streamer

A desktop app (Tauri + React + Rust) for discovering, viewing, and controlling ONVIF-compliant IP cameras on the local network.

## Features

- **Discovery** — find ONVIF cameras on the LAN via WS-Discovery.
- **Device info** — manufacturer, model, firmware version, serial number, and hardware ID.
- **Streaming** — fetch RTSP stream and snapshot URIs per media profile, preview snapshots, and open live streams in [mpv](https://mpv.io/).
- **Video encoder config** — read and update resolution, bitrate, quality, FPS, and GOP length.
- **PTZ control** — continuous and absolute pan/tilt/zoom moves, stop, live status, and hardware preset positions (list, save, go to, remove). Continuous move auto-stops after 10s of inactivity as a safety net if a stop event is ever lost.
- **On-screen display** — enable/disable OSD and set custom OSD text.
- Credential prompt on authentication failure — stores one username/password for the running session and applies it to all subsequent ONVIF/SOAP/snapshot requests (not scoped per camera; setting new credentials replaces the previous ones for every device).

## Tech Stack

- [Tauri 2](https://tauri.app/) (Rust backend)
- React 19 + TypeScript + Vite
- [onvif-rs](https://github.com/lumeohq/onvif-rs) for ONVIF/SOAP (device management, media, PTZ)
- Tokio async runtime, reqwest for HTTP

## Prerequisites

- [Node.js](https://nodejs.org/) and npm
- [Rust](https://www.rust-lang.org/tools/install) toolchain
- [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS
- [mpv](https://mpv.io/) installed and on `PATH` (used to open live streams)
- Git HTTPS access to [maneeshacooray/ip-cam-discover](https://github.com/maneeshacooray/ip-cam-discover) (private repo; `onvif-discover` is pulled from it as a git dependency over HTTPS, so cargo/git must be configured with credentials — e.g. a credential helper or token — that can authenticate to it)

## Getting Started

```bash
npm install
npm run tauri dev
```

## Build

```bash
npm run tauri build
```

## Testing without real camera hardware

`mock-camera/` contains a small ONVIF PTZ camera emulator you can run locally
(`node mock-camera/server.js`) to exercise discovery, connecting, and PTZ
control — including verifying the PTZ auto-stop watchdog above — without a
physical camera. See `mock-camera/README.md`.

## Project Layout

- `src/` — React frontend (`App.tsx` holds the main UI)
- `src-tauri/src/commands.rs` — Tauri commands exposing ONVIF operations to the frontend
- `src-tauri/src/lib.rs` — app setup and command registration
- `mock-camera/` — standalone ONVIF camera emulator for local testing (see above)
