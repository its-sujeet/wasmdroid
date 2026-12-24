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
import { closeSync, existsSync, mkdirSync, openSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { homedir } from "node:os";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const ADB = process.env.ADB ?? (existsSync(path.join(homedir(), ".wasmdroid", "adb"))
	? path.join(homedir(), ".wasmdroid", "adb") : "adb");
const ADB_SERVER_PORT = process.env.WASMDROID_ADB_SERVER_PORT ?? "5038";
const PORT = Number(process.env.PORT ?? 8497);
const BASE = `http://127.0.0.1:${PORT}`;

const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: "inherit", ...opts });
const get = async (p) => {
	try { const r = await fetch(BASE + p, { signal: AbortSignal.timeout(2000) }); return { status: r.status, text: (await r.text()).slice(0, 300) }; }
	catch { return { status: 0, text: "unreachable" }; }
};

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
	const status = await get("/adb/status");
	if (status.status === 200) {
		const adb = JSON.parse(status.text);
		if (adb.error) throw new Error(adb.error);
		console.log("already running on", BASE);
		return;
	}

	const logDir = path.join(ROOT, "logs");
	mkdirSync(logDir, { recursive: true });
	const logPath = path.join(logDir, "wasmdroid.log");
	const log = openSync(logPath, "a");
	let child;
	try {
		child = spawn(process.execPath, [path.join(HERE, "run.mjs")], {
			cwd: ROOT, detached: true, stdio: ["ignore", log, log],
			env: { ...process.env, PORT: String(PORT) },
		});
	} finally {
		closeSync(log);
	}
	let error;
	child.on("error", (e) => { error = e; });
	child.unref();

	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		if (error || child.exitCode !== null || child.signalCode !== null) {
			throw new Error(`Server exited during startup. See ${logPath}`, { cause: error });
		}
		const result = await get("/adb/status");
		if (result.status === 200) {
			const adb = JSON.parse(result.text);
			if (adb.error) {
				child.kill();
				throw new Error(adb.error);
			}
			console.log("server ready on", BASE);
			if (process.argv.includes("--server-only")) return;
			const browser = sh(process.execPath, [path.join(HERE, "browser.mjs"), `${BASE}/?wisp=${encodeURIComponent(`ws://127.0.0.1:${PORT}/wisp/`)}`]);
			if (browser.status !== 0) throw new Error("Browser launch failed");
			return;
		}
		await delay(250);
	}
	throw new Error(`Server still starting. See ${logPath}`);
};

const stop = () => {
	const r = sh("pkill", ["-f", "node .*local/run.mjs"], { stdio: "pipe" });
	console.log(r.status === 0 ? "server stopped" : "no server running");
};

const status = async () => {
	console.log("status", (await get("/adb/status")).text);
	console.log("adb  ", sh(ADB, ["-P", ADB_SERVER_PORT, "devices", "-l"], { stdio: "pipe", timeout: 5000 }).stdout?.toString().trim() || "none");
};

const test = async () => {
	let ok = true;
	const files = readdirSync(HERE).filter((name) => name.endsWith(".test.mjs"));
	const tests = sh(process.execPath, ["--test", "--test-concurrency=1", ...files.map((name) => path.join(HERE, name))]);
	ok &&= tests.status === 0;
	for (const p of ["/", "/adb/config", "/adb/status", "/adb/page.js", "/adb/frida"]) {
		const r = await get(p);
		console.log(`${r.status === 200 ? "ok  " : "FAIL"} ${p} ${r.status}`);
		ok &&= r.status === 200;
	}
	if (process.argv.includes("--server-only")) {
		process.exitCode = ok ? 0 : 1;
		return;
	}
	const a = sh(ADB, ["-P", ADB_SERVER_PORT, "-s", `127.0.0.1:${process.env.WASMDROID_ADB_PORT ?? 5555}`, "shell", "uname", "-a"], { stdio: "pipe", timeout: 10000 });
	const detail = a.error?.message || (a.status === 0 ? a.stdout : a.stderr)?.toString().trim();
	console.log(`${a.status === 0 ? "ok  " : "FAIL"} adb shell ${detail?.slice(0, 160) ?? ""}`);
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
	case "start":
		try { await start(); }
		catch (error) { console.error(error.message); process.exitCode = 1; }
		break;
	case "stop": stop(); break;
	case "status": await status(); break;
	case "test": await test(); break;
	case "mcp": mcp(); break;
	case "build": build(); break;
	default: console.error("commands: doctor|start|stop|status|test|mcp|build"); process.exit(2);
}
