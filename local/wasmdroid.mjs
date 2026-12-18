// One entry point for the local wasmdroid dev environment.
//
//   node local/wasmdroid.mjs doctor   # check tools, ports, server, adb, MCP
//   node local/wasmdroid.mjs start    # start server + your own browser window
//   node local/wasmdroid.mjs stop     # stop the local server
//   node local/wasmdroid.mjs status   # server / adb / MCP state
//   node local/wasmdroid.mjs test     # unit tests + HTTP + adb smoke
//   node local/wasmdroid.mjs mcp      # show MCP connection state
//   node local/wasmdroid.mjs build    # print the full source-build steps
import { spawn, spawnSync } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.dirname(HERE);
const ADB = process.env.ADB ?? (existsSync(path.join(homedir(), ".wasmdroid", "adb"))
	? path.join(homedir(), ".wasmdroid", "adb") : "adb");
const PORT = Number(process.env.PORT ?? 8497);
const BASE = `http://127.0.0.1:${PORT}`;

const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: "inherit", ...opts });
const get = async (p) => {
	try { const r = await fetch(BASE + p); return { status: r.status, text: (await r.text()).slice(0, 300) }; }
	catch { return { status: 0, text: "unreachable" }; }
};
const listening = async () => (await get("/adb/status")).status === 200;

const doctor = async () => {
	console.log("node  ", process.version);
	console.log("adb   ", sh(ADB, ["version"], { stdio: "pipe" }).stdout?.toString().split("\n")[0] ?? "missing");
	console.log("server", (await get("/adb/status")).text);
	console.log("config", (await get("/adb/config")).text);
	console.log("frida ", (await get("/adb/frida")).text);
	const mcp = sh("opencode", ["mcp", "list"], { stdio: "pipe", timeout: 8000 });
	console.log("mcp   ", (mcp.stdout ?? mcp.stderr ?? "").toString().trim().replace(/\n/g, " | ") || "check with: opencode mcp list");
};

const start = async () => {
	if (await listening()) console.log("already running");
	else {
		const log = openSync(path.join(ROOT, "logs", "wasmdroid.log"), "a");
		const p = spawn(process.execPath, [path.join(HERE, "run.mjs")], { cwd: ROOT, detached: true, stdio: ["ignore", log, log], env: { ...process.env, PORT: String(PORT) } });
		p.unref();
		await new Promise((r) => setTimeout(r, 4000));
		console.log("server started on", BASE);
	}
	sh(process.execPath, [path.join(HERE, "browser.mjs"), `${BASE}/?wisp=ws%3A%2F%2F127.0.0.1%3A${PORT}%2Fwisp%2F`]);
	console.log("browser opened; click Continue on your saved phone and keep the window open");
};

const stop = () => {
	const r = sh("pkill", ["-f", "node .*local/run.mjs"], { stdio: "pipe" });
	console.log(r.status === 0 ? "server stopped" : "no server running");
};

const status = async () => {
	console.log("status", (await get("/adb/status")).text);
	console.log("adb  ", sh(ADB, ["-P", "5038", "devices", "-l"], { stdio: "pipe" }).stdout?.toString().trim() || "none");
};

const test = async () => {
	let ok = true;
	// Node --test needs a glob expanded by the shell.
	const tests = sh("bash", ["-c", `cd ${ROOT} && node --test local/*.test.mjs`], { stdio: "inherit" });
	ok &&= tests.status === 0;
	for (const p of ["/", "/adb/config", "/adb/status", "/adb/page.js", "/adb/frida"]) {
		const r = await get(p);
		console.log(`${r.status === 200 ? "ok  " : "FAIL"} ${p} ${r.status}`);
		ok &&= r.status === 200;
	}
	const a = sh(ADB, ["-P", "5038", "-s", `127.0.0.1:${process.env.WASMDROID_ADB_PORT ?? 5555}`, "shell", "uname", "-a"], { stdio: "pipe" });
	console.log(`${a.status === 0 ? "ok  " : "FAIL"} adb shell ${(a.stdout ?? "").toString().trim().slice(0, 60)}`);
	ok &&= a.status === 0;
	process.exit(ok ? 0 : 1);
};

const mcp = () => { sh("opencode", ["mcp", "list"]); };

const build = () => {
	console.log(`Full source build (already done once; only needed after changing unkernel):
1) cd unkernel && JOBS=8 ./setup.sh
2) sudo KW_ANDROID_INPUTS=<dir with the LineageOS UTM zip> \\
     bash guest/build.sh distro android
3) KW_BUILD=vendor/build-android KW_EXTRA_CONFIG=android.config \\
     bash kernel/build.sh kernel && ... smp datadisk base
4) bash gl/wasm/build.sh all && bash ../relay/build.sh /tmp/relay-bin
5) SITE_DIR=site/dist bash ../site/build-site.sh   (see local/RUNBOOK.md)
See AVD-REPLACEMENT-PLAN.md for the exact env vars.`);
};

switch (process.argv[2] ?? "doctor") {
	case "doctor": await doctor(); break;
	case "start": await start(); break;
	case "stop": stop(); break;
	case "status": await status(); break;
	case "test": await test(); break;
	case "mcp": mcp(); break;
	case "build": build(); break;
	default: console.error("commands: doctor|start|stop|status|test|mcp|build"); process.exit(2);
}
