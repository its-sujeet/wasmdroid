// Regression test for the ADB bridge: host clients share one page WebSocket,
// each with its own guest byte pipe, and closing one leaves the others alone.
// Uses a raw WebSocket client (no global WebSocket handle keeping the runner alive).
import http from "node:http";
import net from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAdbBridge } from "./adb-bridge.mjs";
import { serveLocal } from "./serve-local.mjs";

const frame = (payload, opcode = 2) => {
	const n = payload.length;
	const head = Buffer.alloc(n < 126 ? 6 : n < 65536 ? 8 : 14);
	head[0] = 0x80 | opcode;
	let at;
	if (n < 126) { head[1] = 0x80 | n; at = 2; }
	else if (n < 65536) { head[1] = 0x80 | 126; head.writeUInt16BE(n, 2); at = 4; }
	else { head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(n), 2); at = 10; }
	const mask = randomBytes(4);
	head.set(mask, at);
	const body = Buffer.from(payload);
	for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
	return Buffer.concat([head.subarray(0, at + 4), body]);
};

async function rawWs(port) {
	const sock = net.connect(port, "127.0.0.1");
	await new Promise((r) => sock.once("connect", r));
	const key = randomBytes(16).toString("base64");
	sock.write(`GET /adb/ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
	let buf = Buffer.alloc(0);
	await new Promise((res, rej) => {
		const onData = (d) => {
			buf = Buffer.concat([buf, d]);
			const i = buf.indexOf("\r\n\r\n");
			if (i < 0) return;
			sock.off("data", onData);
			const head = buf.subarray(0, i).toString();
			buf = buf.subarray(i + 4);
			if (!head.startsWith("HTTP/1.1 101")) return rej(new Error(head));
			res();
		};
		sock.on("data", onData);
		sock.once("error", rej);
	});
	const messages = [];
	const waiters = [];
	sock.on("data", (d) => {
		buf = Buffer.concat([buf, d]);
		for (;;) {
			if (buf.length < 2) return;
			const n0 = buf[1] & 0x7f;
			let n = n0, at = 2;
			if (n0 === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; }
			else if (n0 === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
			if (buf.length < at + n) return;
			messages.push(Buffer.from(buf.subarray(at, at + n)));
			buf = buf.subarray(at + n);
			while (waiters.length) waiters.shift()();
		}
	});
	return {
		sock,
		send: (b) => sock.write(frame(b)),
		next: () => messages.length ? Promise.resolve(messages.shift()) : new Promise((r) => waiters.push(r)).then(() => messages.shift()),
		close: () => sock.destroy(),
	};
}

test("clients are multiplexed over one page socket and isolated", async (t) => {
	const bridge = createAdbBridge({ port: 0 });
	const wsServer = http.createServer();
	wsServer.on("upgrade", (req, socket, head) => bridge.handleUpgrade(req, socket, head));
	await new Promise((r) => wsServer.listen(0, "127.0.0.1", r));
	t.after(() => { bridge.close(); wsServer.closeAllConnections?.(); wsServer.close(); });

	const page = await rawWs(wsServer.address().port);
	t.after(() => page.close());

	// One fake guest server per client id.
	const fakes = new Map();
	const serve = (port) => {
		const f = net.createServer((c) => c.on("data", (d) => c.write(Buffer.concat([Buffer.from(`echo:`), d]))));
		f.listen(port, "127.0.0.1");
		fakes.set(port, f);
	};
	t.after(() => { for (const f of fakes.values()) { f.closeAllConnections?.(); f.close(); } });

	const clients = [];
	const connect = async (msg) => {
		const c = net.connect(bridge.state.port, "127.0.0.1");
		await new Promise((r) => c.once("connect", r));
		clients.push(c);
		c.write(msg);
		return c;
	};

	const a = await connect("a");
	const openA = await page.next(); // [0,1,id]
	assert.equal(openA[0], 0);
	assert.equal(openA[1], 1);
	const idA = openA[2];
	serve(20000 + idA);
	page.send(Buffer.from([0, 3, idA])); // guest ready
	const dataA = await page.next();
	assert.equal(dataA[0], idA);
	assert.equal(dataA.subarray(1).toString(), "a");

	const b = await connect("b");
	const openB = await page.next();
	const idB = openB[2];
	assert.notEqual(idB, idA);
	serve(20000 + idB);
	page.send(Buffer.from([0, 3, idB]));
	const dataB = await page.next();
	assert.equal(dataB.subarray(1).toString(), "b");

	// Guest reply for client b only.
	page.send(Buffer.concat([Buffer.from([idB]), Buffer.from("ok")]));
	const gotB = await new Promise((r) => b.once("data", (d) => r(d.toString())));
	assert.equal(gotB, "ok");

	a.destroy();
	await new Promise((r) => setTimeout(r, 50));
	assert.equal(bridge.state.clients, 1);
	b.destroy();
});

test("Frida status leaves the local server available to the ADB command", async (t) => {
	const dir = mkdtempSync(path.join(tmpdir(), "wasmdroid-adb-status-"));
	const savedEnv = { ADB: process.env.ADB, WASMDROID_NO_ADB: process.env.WASMDROID_NO_ADB };
	t.after(() => {
		for (const [key, value] of Object.entries(savedEnv)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(dir, { recursive: true, force: true });
	});
	process.env.WASMDROID_NO_ADB = "1";
	const server = await serveLocal({ site: dir, sets: dir, image: path.join(dir, "none.erofs"), port: 0 });
	t.after(() => new Promise((resolve) => server.close(resolve)));
	const base = `http://127.0.0.1:${server.address().port}`;
	process.env.ADB = path.join(dir, "adb");
	writeFileSync(process.env.ADB, `#!/usr/bin/env node
fetch(${JSON.stringify(base + "/adb/status")}, { signal: AbortSignal.timeout(2000) })
	.then((response) => { if (response.ok) console.log(123); });
`, { mode: 0o700 });

	const response = await fetch(base + "/adb/frida", { signal: AbortSignal.timeout(5000) });
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { running: true, out: "123" });
});

test("page waits for Android services before connecting to adbd", async () => {
	const timers = [];
	let ready = false;
	let probes = 0;
	const vm = {
		exec: async () => ready ? { exitCode: 0, stdout: "1\n" } : { exitCode: 1 },
		connect: async () => {
			probes++;
			return { close: async () => {} };
		},
	};
	runInNewContext(readFileSync(new URL("./adb-page.js", import.meta.url), "utf8"), {
		vm,
		fetch: async () => ({ json: async () => ({ port: 5555 }) }),
		setTimeout: (callback) => timers.push(callback),
		document: { getElementById: () => ({}) },
		WebSocket: class { addEventListener() {} },
		location: { protocol: "http:", host: "127.0.0.1:8497" },
		setInterval: () => {},
	});
	await timers.shift()();
	assert.equal(probes, 0);
	ready = true;
	await timers.shift()();
	assert.equal(probes, 1);
});
