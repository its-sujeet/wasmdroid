# Runbook — verify everything outside OpenCode

OpenCode's in-app browser tab is owned by the harness and gets destroyed when the
session crashes. Do the live checks in a **normal terminal** and a **browser window you
own**. Nothing here needs the in-app browser.

## 1. Start the local stack
```bash
cd ~/Documents/wasamdroid
node local/run.mjs                      # terminal 1 — serves 8497, ADB on 5555
node local/browser.mjs                  # terminal 2 — opens Firefox on 8497
# or: BROWSER=google-chrome node local/browser.mjs
```
In the browser click **Continue** on the saved phone (already has ADB authorization).
Keep that window open — the ADB WebSocket lives there.

## 2. Fast checks (no device needed)
```bash
node --test local/*.test.mjs            # 8/8
curl -s localhost:8498/adb/config
curl -s localhost:8498/adb/status
curl -s localhost:8498/adb/frida
opencode mcp list                       # mobile-mcp + phonedriver connected
```

## 3. ADB
```bash
export ADB=/tmp/opencode/platform-tools/adb   # or your adb
node local/adb.mjs connect
node local/adb.mjs devices -l
node local/adb.mjs shell uname -a
node local/adb.mjs pull /system/app/HTMLViewer/HTMLViewer.apk /tmp/t.apk
node local/adb.mjs install -r /tmp/t.apk
node local/adb.mjs logcat -d -t 5
```

## 4. Internet / MITM / Frida toggles
The dev panel is in the page (bottom-right):
- **Internet** → `?wisp=ws://127.0.0.1:8498/wisp/`; guest `curl https://example.com` → 200.
- **MITM**: start `mitmdump -p 18080` first, then tick the checkbox. Off sets proxy to `:0`.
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
