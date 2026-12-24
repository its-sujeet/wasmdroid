// Start/stop the developer-only Frida init service on the local wasmdroid phone.
//
//   node local/frida.mjs start     opt in: start the root service, forward tcp:27042
//   node local/frida.mjs stop      opt out: stop it and remove the forward
//   node local/frida.mjs status
//
// The image defines `service frida ... disabled`, so Frida is off at every boot
// and only runs after an explicit opt-in. The binary must be pushed once with
// FRIDA_SERVER=/path/to/frida-server (or placed at ~/.wasmdroid/frida-server).
// Host tools then use `frida -H 127.0.0.1`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";

import { homedir as _homedir } from "node:os";
import { existsSync as _exists } from "node:fs";
const _pinnedAdb = path.join(_homedir(), ".wasmdroid", "adb");
const adb = process.env.ADB ?? (_exists(_pinnedAdb) ? _pinnedAdb : "adb");
const port = Number(process.env.WASMDROID_ADB_PORT ?? 5555);
const serverPort = Number(process.env.WASMDROID_ADB_SERVER_PORT ?? 5038);
process.env.ADB_LOCAL_TRANSPORT_MAX_PORT ??= String(Math.max(5554, port - 1));
const device = `127.0.0.1:${port}`;
const run = (args, opts = {}) => spawnSync(adb, ["-P", String(serverPort), ...args], { encoding: "utf8", timeout: 15_000, env: process.env, ...opts });
const guest = (cmd) => run(["-s", device, "shell", cmd]);
const pid = () => (guest("pidof frida-server.bin || pidof frida-server").stdout ?? "").trim();

const op = process.argv[2] ?? "status";
if (op === "status") {
	const p = pid();
	console.log(/^\d+$/.test(p) ? p : "off");
	process.exit(0);
}
if (op === "stop") {
	guest("setprop ctl.stop frida; kill $(pidof frida-server.bin) $(pidof frida-server) 2>/dev/null");
	run(["-s", device, "forward", "--remove", "tcp:27042"]);
	console.log("frida off");
	process.exit(0);
}
if (op === "start") {
	const src = process.env.FRIDA_SERVER ?? path.join(homedir(), ".wasmdroid", "frida-server");
	if (!existsSync(src)) {
		console.error(`no frida-server at ${src}. Download an Android arm64 frida-server binary and set FRIDA_SERVER=/path/to/file`);
		process.exit(1);
	}
	// init expects a foreground process; frida-server -D would daemonize and get restarted.
	const bin = "/data/local/tmp/frida-server.bin";
	const tmp = "/data/local/tmp/frida-server";
	let r = run(["-s", device, "push", src, bin], { timeout: 90_000 });
	if (r.status !== 0) { console.error(r.error?.message || r.stderr || "push failed"); process.exit(1); }
	// init has no ART env; frida-server needs BOOTCLASSPATH and DEX2OATBOOTCLASSPATH.
	const bcp = (guest("echo $BOOTCLASSPATH").stdout ?? "").trim();
	const d2o = (guest("echo $DEX2OATBOOTCLASSPATH").stdout ?? "").trim();
	r = guest(`chmod 755 ${bin}; printf '%s\\n' '#!/system/bin/sh' 'export BOOTCLASSPATH=${bcp}' 'export DEX2OATBOOTCLASSPATH=${d2o}' 'exec ${bin} "$@"' > ${tmp}; chmod 755 ${tmp}`);
	if (r.status !== 0) { console.error(r.stderr ?? "wrapper failed"); process.exit(1); }
	r = guest("setprop ctl.start frida; sleep 2; pidof frida-server.bin || pidof frida-server");
	let p = (r.stdout ?? "").trim().split(/\s+/).find((x) => /^\d+$/.test(x));
	if (!p) {
		// Fallback: the init service is unreliable in some guest images. adb shell
		// keeps a detached server alive; it is still opt-in and off at boot.
		guest("setprop ctl.stop frida");
		guest(`nohup ${tmp} -D >/dev/null 2>&1 &`);
		await new Promise((ok) => setTimeout(ok, 1500));
		p = (guest("pidof frida-server.bin || pidof frida-server").stdout ?? "").trim().split(/\s+/).find((x) => /^\d+$/.test(x));
	}
	if (!p) { console.error("frida did not start"); process.exit(1); }
	r = run(["-s", device, "forward", "tcp:27042", "tcp:27042"]);
	if (r.status !== 0) { console.error(r.stderr ?? "forward failed"); process.exit(1); }
	console.log(`frida on (pid ${p}), forwarded tcp:27042`);
	process.exit(0);
}
console.error("usage: node local/frida.mjs start|stop|status");
process.exit(2);
