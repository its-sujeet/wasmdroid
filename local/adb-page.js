// ADB spike, page side. Injected by local/serve-local.mjs into the phone page.
//
// It uses only what the android page already exposes: window.vm is the running
// kernel handle, whose exec() starts adbd and whose connect(port) is a raw byte
// stream to it (kwtty's CONNECT over vsock). Bytes travel to the local server's
// /adb/ WebSocket and out to a normal adb client on 127.0.0.1 (port from
// /adb/config, default 5555).
(() => {
	const RETRY_MS = 1000;
	let started = false;
	let setupDone = false;
	let savedAfterAuth = false;

	// A small dev panel: internet, MITM proxy and Frida, without a rebuild.
	function addDevPanel(vm) {
		if (document.getElementById("wd-dev-panel")) return;
		const box = document.createElement("div");
		box.id = "wd-dev-panel";
		Object.assign(box.style, {
			position: "fixed", right: "8px", bottom: "8px", zIndex: 2147483647,
			background: "rgba(0,0,0,.8)", color: "#fff", padding: "8px 10px",
			borderRadius: "8px", font: "13px system-ui", display: "grid", gap: "6px",
		});
		const row = (label) => {
			const l = document.createElement("label");
			Object.assign(l.style, { display: "flex", alignItems: "center", gap: "6px" });
			l.append(label);
			box.append(l);
			return l;
		};
		const current = new URL(location.href);
		const net = document.createElement("input");
		net.type = "checkbox";
		net.checked = current.searchParams.get("wisp") !== "0";
		net.onchange = () => {
			const u = new URL(location.href);
			u.searchParams.set("wisp", net.checked ? `ws://${location.host}/wisp/` : "0");
			location.href = u.href;
		};
		row(" Internet").prepend(net);

		const mitm = document.createElement("input");
		mitm.type = "checkbox";
		mitm.disabled = true;
		const ca = document.createElement("a");
		ca.href = "/adb/ca";
		ca.download = "wasmdroid-proxy-ca.crt";
		ca.textContent = "Download proxy CA";
		ca.style.color = "inherit";
		const proxyStatus = document.createElement("span");
		proxyStatus.setAttribute("role", "status");
		const execProxy = async (command) => {
			const result = await vm.exec("/system/bin/sh", ["-c", command], { user: "root" });
			if (result.exitCode !== 0) throw new Error(result.stderr?.trim() || "Android proxy setting failed");
			return result.stdout?.trim();
		};
		const initProxy = async () => {
			try {
				const response = await fetch("/adb/config");
				if (!response.ok) throw new Error("Could not load proxy configuration");
				const { mitmPort } = await response.json();
				if (!Number.isInteger(mitmPort) || mitmPort < 1 || mitmPort > 65535) throw new Error("Invalid proxy port");
				const proxy = `mitm.wasmdroid:${mitmPort}`;
				mitm.checked = (await execProxy("settings get global http_proxy")) === proxy;
				mitm.onchange = async () => {
					const enabled = mitm.checked;
					mitm.disabled = true;
					try {
						if (enabled && !(await fetch("/adb/ca", { method: "HEAD" })).ok) {
							throw new Error("Start the local proxy and configure its CA first");
						}
						const target = enabled ? proxy : ":0";
						await execProxy(`settings put global http_proxy ${target}`);
						if ((await execProxy("settings get global http_proxy")) !== target) throw new Error("Proxy setting did not take effect");
						proxyStatus.textContent = enabled ? "Proxy on. Trust its CA in your test app." : "Proxy off";
					} catch (error) {
						mitm.checked = !enabled;
						proxyStatus.textContent = error.message;
					} finally {
						mitm.disabled = false;
					}
				};
				mitm.disabled = false;
			} catch (error) {
				proxyStatus.textContent = error.message;
			}
		};
		row(" HTTPS debugging proxy").prepend(mitm);
		box.append(ca, proxyStatus);
		void initProxy();

		const frida = document.createElement("button");
		frida.textContent = "Frida: …";
		const refresh = async () => {
			try {
				const s = await (await fetch("/adb/frida")).json();
				frida.textContent = `Frida: ${s.running ? "ON (tap to disable)" : "off (tap to enable)"}`;
				return s.running;
			} catch { frida.textContent = "Frida: unknown"; return false; }
		};
		void refresh();
		frida.onclick = () => { void (async () => {
			try {
				const running = await refresh();
				const op = running ? "stop" : "start";
				if (!confirm(`Frida is ${running ? "on" : "off"}. ${running ? "Disable" : "Enable"} it?`)) return;
				const r = await (await fetch("/adb/frida", { method: "POST", body: JSON.stringify({ op }) })).json();
				console.info("wasmdroid dev: frida", op, r.out ?? r.err ?? "");
				await refresh();
			} catch (e) { console.error("wasmdroid dev: frida failed", e); }
		})(); };
		box.append(frida);
		document.body.append(box);
	}

	/** Persist the one-time USB-debugging approval into the saved phone. */
	const watchAuth = async (vm) => {
		if (savedAfterAuth) return;
		try {
			const r = await vm.exec("/system/bin/sh", ["-c", "logcat -d -t 200 2>/dev/null | grep -c 'adb client .* authorized'"], { user: "root" });
			if (Number((r.stdout ?? "").trim()) > 0) {
				savedAfterAuth = true;
				document.getElementById("row-save")?.click();
				console.info("wasmdroid adb: saved phone with adb authorization");
			}
		} catch { /* logcat is best-effort */ }
	};

	const setup = async (vm, port) => {
		const key = await fetch("/adb/key").then((r) => (r.ok ? r.text() : "")).catch(() => "");
		const quote = (s) => s.replace(/'/g, "'\\''");
		const lines = [
			"settings put global adb_enabled 1",
			"settings put global development_settings_enabled 1",
			`setprop service.adb.tcp.port ${port}`,
			`setprop persist.adb.tcp.port ${port}`,
			"mkdir -p /data/misc/adb",
			key.trim() ? `printf '%s\\n' '${quote(key.trim())}' > /data/misc/adb/adb_keys; chmod 600 /data/misc/adb/adb_keys` : "",
			// init must restart adbd so it reads service.adb.tcp.port; adbd here has no --daemon flag.
			"setprop ctl.restart adbd",
			"sleep 2",
		].filter(Boolean);
		const r = await vm.exec("/system/bin/sh", ["-c", lines.join("\n")], { user: "root" });
		console.info("wasmdroid adb: adbd setup", { exitCode: r.exitCode, stderr: r.stderr?.slice?.(0, 300) });
	};

	const relay = async (vm, port) => {
		addDevPanel(vm);
		const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/adb/`);
		ws.binaryType = "arraybuffer";
		const channels = new Map(); // id -> { writer, guest, pending }
		const send = (id, bytes) => {
			if (ws.readyState !== WebSocket.OPEN) return;
			const out = new Uint8Array(1 + bytes.length);
			out[0] = id;
			out.set(bytes, 1);
			ws.send(out);
		};
		const control = (type, id) => {
			if (ws.readyState === WebSocket.OPEN) ws.send(new Uint8Array([0, type, id]));
		};
		const open = async (id) => {
			if (channels.has(id)) return;
			const ch = { writer: null, guest: null, pending: [] };
			channels.set(id, ch);
			try {
				const guest = await vm.connect(port);
				ch.guest = guest;
				ch.writer = guest.writable.getWriter();
				control(3, id); // tells the host it may send now
				for (const b of ch.pending) await ch.writer.write(b);
				ch.pending.length = 0;
				(async () => {
					const reader = guest.readable.getReader();
					for (;;) {
						const { done, value } = await reader.read();
						if (done) break;
						send(id, value);
					}
					control(2, id);
				})().catch((e) => console.warn("wasmdroid adb: guest read ended", e));
			} catch (e) {
				console.error("wasmdroid adb: cannot reach guest port", port, e);
				if (/ECONNREFUSED|ENODEV|EREMOTE/i.test(String(e?.message ?? e))) {
					setupDone = false; // adbd is gone: let the close handler re-run setup
					ws.close();
				}
				channels.delete(id);
				control(2, id);
			}
		};
		const close = (id) => {
			const ch = channels.get(id);
			if (!ch) return;
			channels.delete(id);
			ch.writer?.close().catch(() => {});
			ch.guest?.close().catch(() => {});
		};

		ws.addEventListener("message", (e) => {
			const b = new Uint8Array(e.data);
			if (!b.length) return;
			if (b[0] === 0) {
				if (b[1] === 1) void open(b[2]);
				else if (b[1] === 2 || b[1] === 4) close(b[2]);
				return;
			}
			const ch = channels.get(b[0]);
			const bytes = b.subarray(1);
			if (ch?.writer) ch.writer.write(bytes).catch((e) => console.warn("wasmdroid adb: write failed", e));
			else if (ch) ch.pending.push(bytes);
		});
		const watch = setInterval(() => { if (setupDone) void watchAuth(vm); }, 2000);
		ws.addEventListener("close", () => {
			clearInterval(watch);
			for (const id of [...channels.keys()]) close(id);
			// adbd may have been restarted (or the tab reloaded): rebuild the tunnel.
			setTimeout(() => { started = false; tick(); }, 2000);
		});
		ws.addEventListener("error", (e) => console.error("wasmdroid adb: socket error", e));
	};

	const tick = async () => {
		if (started) return;
		// The android page exposes its KernelHandle as window.vm (not window.KW).
		const vm = globalThis.vm;
		if (!vm || typeof vm.exec !== "function" || typeof vm.connect !== "function") return setTimeout(tick, RETRY_MS);
		started = true;
		try {
			const cfg = await fetch("/adb/config").then((r) => r.json()).catch(() => ({ port: 5555 }));
			const port = Number(cfg.port) > 0 ? Number(cfg.port) : 5555;
			if (!setupDone) {
				// A cold VM is exposed before Android can handle settings and adbd setup.
				const readiness = await vm.exec("/system/bin/sh", ["-c",
					'service check package | grep -q "Service package: found" && settings get global device_provisioned',
				], { user: "root" });
				if (readiness.exitCode !== 0 || !/^(?:0|1|null)$/.test(readiness.stdout?.trim() ?? "")) {
					started = false;
					setTimeout(tick, RETRY_MS);
					return;
				}
				// Don't restart adbd when a saved session already has it listening:
				// that would drop the developer's connection on every page reload.
				let listening = false;
				try {
					const probe = await vm.connect(port);
					await probe.close();
					listening = true;
				} catch { /* not listening yet */ }
				if (!listening) await setup(vm, port);
				setupDone = true;
			}
			await relay(vm, port);
		} catch (e) {
			console.error("wasmdroid adb: setup failed", e);
			started = false;
			setTimeout(tick, 3000);
		}
	};

	setTimeout(tick, RETRY_MS);
})();
