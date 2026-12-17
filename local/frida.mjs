// Start/stop Frida on the local wasmdroid phone.
//
//   node local/frida.mjs start     push + run frida-server, forward tcp:27042
//   node local/frida.mjs stop
//   node local/frida.mjs status
//
// Provide an Android arm64 frida-server binary with FRIDA_SERVER=/path/to/file
// or place it at ~/.wasmdroid/frida-server. Then host tools use `frida -H`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";

const adb = process.env.ADB ?? "adb";
const port = Number(process.env.WASMDROID_ADB_PORT ?? 5555);
const serverPort = Number(process.env.WASMDROID_ADB_SERVER_PORT ?? 5038);
process.env.ADB_LOCAL_TRANSPORT_MAX_PORT ??= String(Math.max(5554, port - 1));
const device = `127.0.0.1:${port}`;
const run = (args, opts = {}) => spawnSync(adb, ["-P", String(serverPort), ...args], { encoding: "utf8", env: process.env, ...opts });
const guest = (cmd) => run(["-s", device, "shell", cmd]);

const op = process.argv[2] ?? "status";
if (op === "status") {
	const r = guest("pidof frida-server");
	const pid = (r.stdout ?? "").trim();
	console.log(/^\d+$/.test(pid) ? pid : "not running");
	process.exit(0);
}
if (op === "stop") {
	guest("kill $(pidof frida-server) 2>/dev/null");
	run(["-s", device, "forward", "--remove", "tcp:27042"]);
	console.log("frida stopped");
	process.exit(0);
}
if (op === "start") {
	const src = process.env.FRIDA_SERVER ?? path.join(homedir(), ".wasmdroid", "frida-server");
	if (!existsSync(src)) {
		console.error(`no frida-server at ${src}. Download an Android arm64 frida-server binary and set FRIDA_SERVER=/path/to/file`);
		process.exit(1);
	}
	const tmp = "/data/local/tmp/frida-server";
	let r = run(["-s", device, "push", src, tmp]);
	if (r.status !== 0) { console.error(r.stderr ?? "push failed"); process.exit(1); }
	r = guest(`chmod 755 ${tmp}`);
	if (r.status !== 0) { console.error(r.stderr ?? "chmod failed"); process.exit(1); }
	r = guest(`nohup ${tmp} -D >/dev/null 2>&1 &`);
	if (r.status !== 0) { console.error(r.stderr ?? "start failed"); process.exit(1); }
	await new Promise((ok) => setTimeout(ok, 1500));
	r = run(["-s", device, "forward", "tcp:27042", "tcp:27042"]);
	if (r.status !== 0) { console.error(r.stderr ?? "forward failed"); process.exit(1); }
	const pid = (guest("pidof frida-server").stdout ?? "").trim();
	console.log(`frida running (pid ${pid || "?"}), forwarded tcp:27042`);
	process.exit(0);
}
console.error(`usage: node local/frida.mjs start|stop|status`);
process.exit(2);
