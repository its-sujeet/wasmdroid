// Install an APK on the local wasmdroid phone without a streaming install.
//
// `adb install -r` streams the whole APK over the ADB bridge; a large APK can
// outlive a page reconnect and leave the device offline. Pushing to /data/local/tmp
// first keeps each transfer short and lets `pm install` run entirely in the guest.
//
//   node local/install.mjs APP.apk
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const apk = path.resolve(process.argv[2] ?? "");
if (!existsSync(apk)) { console.error(`no APK: ${apk}`); process.exit(1); }

import { homedir as _homedir } from "node:os";
import { existsSync as _exists } from "node:fs";
const _pinnedAdb = path.join(_homedir(), ".wasmdroid", "adb");
const adb = process.env.ADB ?? (_exists(_pinnedAdb) ? _pinnedAdb : "adb");
const port = Number(process.env.WASMDROID_ADB_PORT ?? 5555);
const serverPort = Number(process.env.WASMDROID_ADB_SERVER_PORT ?? 5038);
process.env.ADB_LOCAL_TRANSPORT_MAX_PORT ??= String(Math.max(5554, port - 1));
const device = `127.0.0.1:${port}`;
const run = (args) => {
	const r = spawnSync(adb, ["-P", String(serverPort), "-s", device, ...args], { stdio: "inherit", env: process.env });
	if (r.error || (r.status ?? 1) !== 0) process.exit(r.status ?? 1);
};

const remote = "/data/local/tmp/wasmdroid-install.apk";
run(["push", apk, remote]);
run(["shell", `pm install -r ${remote}`]);
console.log("installed");
