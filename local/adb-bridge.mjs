// ADB spike: a local device endpoint for wasmdroid's guest adbd.
//
// Each host TCP client gets its own guest connection (a `vm.connect(5555)` in
// the page). The page and this server multiplex them over one WebSocket:
//   data frame  = [channel id 1..255][raw bytes]
//   control     = [0][1 open | 2 closed by guest | 3 ready | 4 close][channel id]
// No ADB protocol parsing is needed: each client has a private byte pipe.
// Bound to loopback only: this is a root adbd, exposed on this computer alone.
import net from "node:net";
import path from "node:path";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { acceptWebSocket } from "./wisp.mjs";

export function createAdbBridge({ port = Number(process.env.WASMDROID_ADB_PORT ?? 5555), log = () => {} } = {}) {
	let page = null;
	let nextId = 1;
	const channels = new Map(); // id -> { sock, ready(), readyDone, destroy() }
	const state = { port, page: false, clients: 0, error: null };

	const control = (type, id) => { if (page) page.send(Buffer.from([0, type, id])); };
	const data = (id, buf) => { if (page) page.send(Buffer.concat([Buffer.from([id]), buf])); };

	const server = net.createServer((sock) => {
		sock.setNoDelay(true);
		sock.on("error", () => {});
		// Never reuse an id that still has a live channel.
		let id = nextId++ & 0xff || 1;
		for (let n = 0; n < 255 && channels.has(id); n++) id = (id % 255) + 1;
		if (channels.has(id)) return sock.destroy(); // all 255 channels busy
		const ch = { sock, readyDone: false };
		const pending = [];
		const hold = (d) => pending.push(d);
		sock.on("data", hold);
		ch.ready = () => {
			if (ch.readyDone) return;
			ch.readyDone = true;
			sock.off("data", hold);
			sock.on("data", (d) => data(id, d));
			for (const b of pending) data(id, b);
			pending.length = 0;
		};
		channels.set(id, ch);
		state.clients = channels.size;
		log(`adb: client ${id} attached`);
		control(1, id); // ask the page to open a guest connection for this client

		const bye = () => {
			if (channels.get(id) !== ch) return;
			channels.delete(id);
			state.clients = channels.size;
			control(4, id);
			log(`adb: client ${id} detached`);
		};
		sock.on("close", bye);
		sock.on("error", bye);
	});

	function handleUpgrade(req, socket, head) {
		const ws = acceptWebSocket(req, socket, head, (buf) => {
			if (!buf.length) return;
			if (buf[0] === 0) {
				const type = buf[1], id = buf[2];
				const ch = channels.get(id);
				if (type === 3) ch?.ready();                     // page opened the guest side
				else if (type === 2) ch?.sock.destroy();        // guest side ended
				return;
			}
			const ch = channels.get(buf[0]);
			if (ch?.readyDone) ch.sock.write(buf.subarray(1));
		}, () => {
			if (page !== ws) return;
			page = null;
			state.page = false;
			log("adb: page detached");
			for (const [id, ch] of channels) { ch.sock.destroy(); channels.delete(id); }
			state.clients = 0;
		});
		if (!ws) return;
		page = ws;
		state.page = true;
		log("adb: page attached");
		// Clients that connected before the page: ask for their guest connections now.
		for (const id of channels.keys()) control(1, id);
	}

	function publicKey() {
		try {
			return readFileSync(path.join(homedir(), ".android", "adbkey.pub"), "utf8");
		} catch {
			return "";
		}
	}

	server.on("error", (e) => {
		state.error = e.message;
		log(`adb: listener error: ${e.message}`);
	});
	server.listen(port, "127.0.0.1", () => {
		state.port = server.address().port; // port 0 picks a free one (tests)
		log(`adb: listening on 127.0.0.1:${state.port}`);
	});

	return {
		handleUpgrade,
		state,
		publicKey,
		close: () => {
			for (const ch of channels.values()) ch.sock.destroy();
			channels.clear();
			state.clients = 0;
			page?.close();
			server.close();
		},
	};
}
