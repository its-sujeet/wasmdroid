// Repackage an APK with Frida Gadget and install it on the local wasmdroid phone.
//
// Needs apktool, apksigner and an Android arm64 frida-gadget .so (FRIDA_GADGET).
//   node local/gadget.mjs build  APP.apk OUT.apk
//   node local/gadget.mjs install APP.apk        (build + adb install -r)
//
// The gadget listens on 127.0.0.1:27042 inside the guest. Host tools connect with
// `frida -H 127.0.0.1:27042 -n <process>` (no ptrace needed), or `frida -H ... -p PID`.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync, copyFileSync } from "node:fs";
import path from "node:path";
import { homedir, tmpdir } from "node:os";
import { randomBytes } from "node:crypto";

const run = (cmd, args, opts = {}) => {
	const r = spawnSync(cmd, args, { encoding: "utf8", stdio: "inherit", ...opts });
	if (r.error || (r.status ?? 1) !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.error?.message ?? "exit " + r.status}`);
};
const quiet = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: "utf8", ...opts });

const apktoolJar = process.env.APKTOOL_JAR ?? path.join(homedir(), ".wasmdroid", "apktool.jar");
const apktoolArgs = existsSync(apktoolJar) ? ["-jar", apktoolJar] : [];
const apktoolCmd = existsSync(apktoolJar) ? "java" : "apktool";
const op = process.argv[2] ?? "build";
const apk = path.resolve(process.argv[3] ?? "");
if (!existsSync(apk)) { console.error(`no APK: ${apk}`); process.exit(1); }
const out = path.resolve(process.argv[4] ?? path.join(homedir(), "wasmdroid-gadget.apk"));
const gadget = process.env.FRIDA_GADGET ?? path.join(homedir(), ".wasmdroid", "frida-gadget.so");
if (!existsSync(gadget)) {
	console.error(`no frida-gadget.so at ${gadget}; set FRIDA_GADGET=/path/to/frida-gadget-android-arm64.so`);
	process.exit(1);
}

const work = path.join(tmpdir(), `wd-gadget-${randomBytes(4).toString("hex")}`);
mkdirSync(work, { recursive: true });
process.on("exit", () => { try { rmSync(work, { recursive: true, force: true }); } catch {} });

try {
	run(apktoolCmd, [...apktoolArgs, "d", "-f", "-o", path.join(work, "src"), apk]);

	// Find the launcher activity in the decoded manifest.
	const manifest = readFileSync(path.join(work, "src", "AndroidManifest.xml"), "utf8");
	const activities = [...manifest.matchAll(/<activity\b[^>]*android:name="([^"]+)"[^>]*(?:\/>|>([\s\S]*?)<\/activity>)/g)];
	const launcher = activities.find((m) => /android\.intent\.action\.MAIN/.test(m[0]) && /android\.intent\.category\.LAUNCHER/.test(m[0]));
	if (!launcher) throw new Error("could not find a MAIN/LAUNCHER activity");
	const cls = launcher[1].startsWith(".") ? manifest.match(/<manifest[^>]*package="([^"]+)"/)?.[1] + launcher[1] : launcher[1];
	const rel = cls.replace(/\./g, "/") + ".smali";
	const roots = ["smali", "smali_classes2", "smali_classes3", "smali_classes4"].map((d) => path.join(work, "src", d));
	const root = roots.find((d) => existsSync(path.join(d, rel)));
	if (!root) throw new Error(`no smali for ${cls}`);

	const smali = path.join(root, rel);
	let src = readFileSync(smali, "utf8");
	const marker = `const-string v0, "frida-gadget"`;
	if (!src.includes(marker)) {
		src = src.replace(/(invoke-super \{p0, p1\}, Landroid\/app\/Activity;->onCreate\(Landroid\/os\/Bundle;\)V\n)/,
			`$1\n    ${marker}\n    invoke-static {v0}, Ljava/lang/System;->loadLibrary(Ljava/lang/String;)V\n`);
		writeFileSync(smali, src);
	}

	const libdir = path.join(work, "src", "lib", "arm64-v8a");
	mkdirSync(libdir, { recursive: true });
	copyFileSync(gadget, path.join(libdir, "libfrida-gadget.so"));

	run(apktoolCmd, [...apktoolArgs, "b", "-o", path.join(work, "unsigned.apk"), path.join(work, "src")]);

	// Sign with a throwaway dev key (apksigner v2/v3).
	const key = path.join(work, "key.jks");
	run("keytool", ["-genkeypair", "-keystore", key, "-alias", "wd", "-keyalg", "RSA", "-keysize", "2048",
		"-validity", "3650", "-storepass", "wasmdroid", "-keypass", "wasmdroid", "-dname", "CN=wasmdroid-gadget"]);
	run("apksigner", ["sign", "--ks", key, "--ks-key-alias", "wd", "--ks-pass", "pass:wasmdroid",
		"--key-pass", "pass:wasmdroid", "--out", out, path.join(work, "unsigned.apk")],
		{ env: { ...process.env, PATH: `/usr/bin:${process.env.PATH ?? ""}` } });
	console.log(`built ${out}`);

	if (op === "install") {
		const adb = process.env.ADB ?? "adb";
		const port = Number(process.env.WASMDROID_ADB_PORT ?? 5555);
		const serverPort = Number(process.env.WASMDROID_ADB_SERVER_PORT ?? 5038);
		const d = `127.0.0.1:${port}`;
		run(adb, ["-P", String(serverPort), "-s", d, "install", "-r", out]);
		console.log("installed; connect with frida -H 127.0.0.1:27042");
	}
} catch (e) {
	console.error(String(e.message ?? e));
	process.exit(1);
}
