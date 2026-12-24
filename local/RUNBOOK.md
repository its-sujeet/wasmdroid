# Runbook — verify everything outside OpenCode

OpenCode's in-app browser tab is owned by the harness and gets destroyed when the
session crashes. Do the live checks in a **normal terminal** and a **browser window you
own**. Nothing here needs the in-app browser.

## 1. Start the local stack
```bash
cd ~/Documents/wasamdroid
node local/run.mjs                      # terminal 1 — serves 8497, ADB on 5555
node local/browser.mjs                  # terminal 2 — opens Chrome on 8497
# or: BROWSER=chromium node local/browser.mjs
```
Open a new phone or click **Continue** to restore a saved phone. On first ADB
connection, approve the USB debugging prompt in the guest. Keep the browser
window open while using ADB.

## 2. Fast checks (no device needed)

Use `node local/wasmdroid.mjs start --server-only` to start without opening a browser.
Use `node local/wasmdroid.mjs test --server-only` to run the unit and HTTP checks without a guest.
```bash
node --test local/*.test.mjs
curl -s localhost:8497/adb/config
curl -s localhost:8497/adb/status
curl -s localhost:8497/adb/frida
opencode mcp list                       # inspect configured MCP servers
```

## 3. ADB
```bash
node local/adb.mjs connect                    # uses ~/.wasmdroid/adb automatically
node local/adb.mjs devices -l
node local/adb.mjs shell uname -a
node local/adb.mjs pull /system/app/HTMLViewer/HTMLViewer.apk /tmp/t.apk
node local/install.mjs /tmp/t.apk
node local/adb.mjs logcat -d -t 5
```

## 4. Internet / MITM / Frida toggles
The dev panel is at the bottom right.

- **Internet** switches between the local Wisp relay and offline mode.
- **HTTPS debugging proxy** uses a local mitmproxy instance. Start it with
  `mitmweb --listen-host 127.0.0.1 --listen-port 8080 --web-host 127.0.0.1`.
  Set `WASMDROID_MITM_PORT` to the proxy port before starting wasmdroid if
  8080 is already occupied. If mitmproxy uses a separate config directory, set
  `WASMDROID_MITM_CA` to its `mitmproxy-ca-cert.pem`.
- Use **Download proxy CA**, then transfer the certificate to the Android guest
  with **Add files**. Install it as a user CA in the disposable guest's Android
  security settings. For an app you own, allow the user CA in the app's
  debug-only Network Security Configuration. Add
  `<certificates src="user" overridePins="false"/>` within the debug trust anchors.
  [Android’s debug CA guide](https://developer.android.com/privacy-and-security/security-config#debug-overrides)
- Enable **HTTPS debugging proxy**, make a request from the debug app, and
  inspect its request and response in mitmweb. Disable the switch to clear
  the Android proxy, then remove the user CA in Android settings when finished.
- **Frida**: `node local/frida.mjs start|stop|status`. Off by default at every boot.
  Host tools: `frida-ps -H 127.0.0.1:27042` (explicit port required).

## 5. Frida Gadget (the attach workaround)
```bash
FRIDA_GADGET=~/.wasmdroid/frida-gadget.so \
  node local/gadget.mjs build /path/to/app.apk /tmp/gadget.apk
node local/install.mjs /tmp/gadget.apk          # push + pm install
adb -P 5038 -s 127.0.0.1:5555 shell am start -n <pkg>/.<Activity>
adb -P 5038 -s 127.0.0.1:5555 shell 'netstat -tln | grep 27042'
frida -H 127.0.0.1:27042 -n <process>
```

## 6. Agents
Two MCP servers are configured in `opencode.json`:
- `mobile-mcp` — 36 tools, general automation
- `phonedriver` — 20 tools, token-efficient, replay/CI

Use them from OpenCode once the browser window above is open. `local/agent.mjs` is a
fallback loopback REST API on port 8499.

## Known limits
- Frida **server** attach to app processes fails (SELinux/ptrace). Use Gadget.
- A fresh snapshot still needs one USB-debugging tap unless you press **Save my phone**.
- If the browser window closes, ADB goes `offline`; reopen it, no config change needed.
