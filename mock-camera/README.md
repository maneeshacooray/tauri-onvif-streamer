# Mock ONVIF camera

A tiny, dependency-free ONVIF PTZ camera emulator for testing this app without
real camera hardware. It exists mainly to test the **PTZ auto-stop watchdog**
(see the main README's PTZ Controls section): the app now force-stops
continuous PTZ movement after 10 seconds if no further move or explicit stop
arrives, as a safety net for a lost mouseup/mouseleave event. This lets you
verify that behavior on demand, on a machine with no camera around.

It implements just enough ONVIF to be discovered and driven from the PTZ
d-pad:

- WS-Discovery probe/probe-match, so the app's "Discover" button finds it
- `GetDeviceInformation`, `GetServices`, `GetProfiles` — enough for the app to
  connect and populate the dashboard
- `GetStatus`, `ContinuousMove`, `Stop` — enough to drive PTZ and observe it

Everything else the app asks for (stream/snapshot URIs, presets, OSD, encoder
config) gets a SOAP fault. The app already treats those as non-fatal (it logs
a warning and leaves that part of the UI blank), so the dashboard loads and
PTZ control works without them.

It does **not** simulate authentication — don't set credentials in the app
when using it.

## Running it

```bash
node mock-camera/server.js
```

Run this alongside `npm run tauri dev` on the same machine — the simplest
setup, since the mock defaults to advertising itself at `127.0.0.1`. Then in
the app, click **Discover**; "Mock-PTZ-Camera" should appear in the sidebar.
Select it, and the PTZ d-pad becomes usable once it connects.

To test from a packaged build on a different device on your LAN, set
`MOCK_CAMERA_IP` to this machine's LAN address before starting the server, so
the XAddrs it advertises are reachable from that device:

```bash
MOCK_CAMERA_IP=192.168.1.50 node mock-camera/server.js
```

(`MOCK_CAMERA_PORT` overrides the HTTP port, default `8554`, if `8554` is
already taken on your machine.)

## Testing the auto-stop watchdog

The server logs every `ContinuousMove` and `Stop` it receives, with a
timestamp relative to when it started and (for `Stop`) how long it had been
since the last move:

```
[+3.2s] ContinuousMove  pan=1 tilt=0 zoom=0
[+13.3s] Stop            (10.1s after last move)
```

1. Start the mock and the app, connect to "Mock-PTZ-Camera".
2. Press and hold a PTZ direction button, and keep it held past 10 seconds
   (e.g. pin the mouse button down, or hold a touch/trackpad press).
3. Watch the mock's console: you should see the `ContinuousMove` log line,
   then — even though you're still holding the button — a `Stop` line about
   10 seconds later, logged as `~10.0s after last move`. That's the watchdog
   firing, not your release.
4. Release the button normally (well under 10 seconds) on a separate try, and
   confirm the `Stop` line appears immediately, with the small elapsed time
   matching how long you actually held it.

If the second `Stop` never arrives in step 3, the watchdog isn't working.
