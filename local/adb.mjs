// Run adb against the local wasmdroid phone without disturbing an adb server
// already used by Android Studio (usually on port 5037).
//
// We use a dedicated server port (5038) so `connect` never has to kill your
// existing server. ADB_LOCAL_TRANSPORT_MAX_PORT stops that server from probing
// the emulator port range, which would open a second connection to the guest
// and cause a second "Allow USB debugging" prompt.
//
// Usage:
//   node local/adb.mjs connect          # start our server + connect
//   node local/adb.mjs shell uname -a
//   node local/adb.mjs devices -l
//   node local/adb.mjs install app.apk
import { spawnSync } from "node:child_process";
import path from "node:path";

import { homedir as _homedir } from "node:os";
import { existsSync as _exists } from "node:fs";
const _pinnedAdb = path.join(_homedir(), ".wasmdroid", "adb");
const adb = process.env.ADB ?? (_exists(_pinnedAdb) ? _pinnedAdb : "adb");
const port = Number(process.env.WASMDROID_ADB_PORT ?? 5555);
const serverPort = Number(process.env.WASMDROID_ADB_SERVER_PORT ?? 5038);
for (const [name, n] of [["WASMDROID_ADB_PORT", port], ["WASMDROID_ADB_SERVER_PORT", serverPort]]) {
	if (!Number.isInteger(n) || n < 1 || n > 65535) {
		console.error(`bad ${name}: ${process.env[name]}`);
		process.exit(1);
	}
}
process.env.ADB_LOCAL_TRANSPORT_MAX_PORT ??= String(Math.max(5554, port - 1));

const device = `127.0.0.1:${port}`;
const needsDevice = new Set(["shell", "pull", "push", "install", "logcat", "exec-out", "forward", "uninstall"]);
const run = (args, opts = {}) => spawnSync(adb, [
	"-P", String(serverPort),
	...(needsDevice.has(args[0]) ? ["-s", device] : []),
	...args,
], { stdio: "inherit", env: process.env, ...opts });

let args = process.argv.slice(2);
if (args[0] === "connect") {
	const started = run(["start-server"], { stdio: "ignore" });
	if (started.error || started.status !== 0) {
		console.error(`cannot start adb server on ${serverPort}`);
		process.exit(1);
	}
	args = ["connect", `127.0.0.1:${port}`, ...args.slice(1)];
}
const r = run(args);
if (r.error) {
	console.error(`adb: ${r.error.message} (set ADB=/path/to/adb or put adb on PATH)`);
	process.exit(1);
}
process.exit(r.status ?? 1);
