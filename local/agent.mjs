// Small loopback control API for agents and scripts driving the local phone.
// It speaks plain adb underneath, so it works with the wasmdroid bridge.
//
//   node local/agent.mjs            # http://127.0.0.1:8499
//
// Endpoints:
//   GET  /health
//   POST /shell    {"cmd":"uname -a"}
//   POST /tap      {"x":540,"y":960}
//   POST /swipe    {"x1":540,"y1":1600,"x2":540,"y2":400,"ms":300}
//   POST /key      {"code":"HOME"}
//   POST /text     {"text":"hello"}
//   POST /install  {"path":"/abs/app.apk"}   (push + pm install)
//   GET  /logcat?n=100
//   GET  /packages
//   GET  /screenshot                         (PNG)
//   GET  /ui                                 (uiautomator XML)
import http from "node:http";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { readFileSync, existsSync } from "node:fs";

const port = Number(process.env.WASMDROID_AGENT_PORT ?? 8499);
const adbPort = Number(process.env.WASMDROID_ADB_PORT ?? 5555);
const serverPort = Number(process.env.WASMDROID_ADB_SERVER_PORT ?? 5038);
import { homedir as _homedir } from "node:os";
import { existsSync as _exists } from "node:fs";
const _pinnedAdb = path.join(_homedir(), ".wasmdroid", "adb");
const adb = process.env.ADB ?? (_exists(_pinnedAdb) ? _pinnedAdb : "adb");
process.env.ADB_LOCAL_TRANSPORT_MAX_PORT ??= String(Math.max(5554, adbPort - 1));
const device = `127.0.0.1:${adbPort}`;

const run = (args, binary = false) => spawnSync(adb, ["-P", String(serverPort), "-s", device, ...args], {
	encoding: binary ? null : "utf8",
	maxBuffer: 32 * 1024 * 1024,
	env: process.env,
});
const sh = (cmd) => {
	const r = run(["shell", cmd]);
	return { ok: (r.status ?? 1) === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};

const json = (res, status, value) => {
	res.writeHead(status, { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "http://127.0.0.1:8498" });
	res.end(JSON.stringify(value));
};
const body = async (req) => {
	let raw = "";
	for await (const c of req) {
		raw += c;
		if (raw.length > 1024 * 1024) throw new Error("body too large");
	}
	return raw ? JSON.parse(raw) : {};
};

http.createServer(async (req, res) => {
	const url = new URL(req.url, `http://127.0.0.1:${port}`);
	try {
		if (url.pathname === "/health") return json(res, 200, { ok: true, device });
		if (req.method === "POST") {
			const b = await body(req);
			if (url.pathname === "/shell") return json(res, 200, sh(String(b.cmd ?? "")));
			if (url.pathname === "/tap") return json(res, 200, sh(`input tap ${Number(b.x)} ${Number(b.y)}`));
			if (url.pathname === "/swipe") return json(res, 200, sh(`input swipe ${Number(b.x1)} ${Number(b.y1)} ${Number(b.x2)} ${Number(b.y2)} ${Number(b.ms ?? 300)}`));
			if (url.pathname === "/key") return json(res, 200, sh(`input keyevent ${String(b.code ?? "")}`));
			if (url.pathname === "/text") return json(res, 200, sh(`input text '${String(b.text ?? "").replace(/'/g, "'\\''")}'`));
			if (url.pathname === "/install") {
				const apk = String(b.path ?? "");
				if (!existsSync(apk)) return json(res, 400, { ok: false, err: "no APK" });
				const remote = "/data/local/tmp/agent-install.apk";
				let r = run(["push", apk, remote]);
				if (r.status !== 0) return json(res, 500, { ok: false, err: r.stderr });
				r = sh(`pm install -r ${remote}`);
				return json(res, r.ok ? 200 : 500, r);
			}
			return json(res, 404, { ok: false, err: "unknown endpoint" });
		}
		if (url.pathname === "/logcat") return json(res, 200, sh(`logcat -d -t ${Number(url.searchParams.get("n") ?? 100)}`));
		if (url.pathname === "/packages") return json(res, 200, sh("pm list packages"));
		if (url.pathname === "/ui") {
			const s = sh("uiautomator dump /sdcard/wd-ui.xml >/dev/null 2>&1 && cat /sdcard/wd-ui.xml");
			return s.ok ? json(res, 200, { ok: true, xml: s.out }) : json(res, 500, s);
		}
		if (url.pathname === "/screenshot") {
			const r = run(["exec-out", "screencap", "-p"], true);
			if (r.status !== 0 || !r.stdout?.length) return json(res, 500, { ok: false, err: r.stderr?.toString() });
			res.writeHead(200, { "content-type": "image/png", "content-length": r.stdout.length });
			return res.end(r.stdout);
		}
		return json(res, 404, { ok: false, err: "unknown endpoint" });
	} catch (e) {
		return json(res, 400, { ok: false, err: String(e.message ?? e) });
	}
}).listen(port, "127.0.0.1", () => console.log(`agent API on http://127.0.0.1:${port}`));
