// Open the local wasmdroid phone in a browser window you own, outside the
// in-app tab (which the harness closes/recreates when sessions change).
//
//   node local/browser.mjs
//   BROWSER=google-chrome node local/browser.mjs 'http://127.0.0.1:8498/'
//
// Keep this window open: the ADB bridge WebSocket lives in this page.
import { spawn } from "node:child_process";

const browser = process.env.BROWSER ?? "firefox";
const url = process.argv[2] ?? "http://127.0.0.1:8498/?wisp=ws%3A%2F%2F127.0.0.1%3A8498%2Fwisp%2F";
const args = browser.includes("firefox") ? ["--new-window", url] : ["--new-window", url];
const child = spawn(browser, args, { detached: true, stdio: "ignore" });
child.on("error", (e) => {
	console.error(`cannot start ${browser}: ${e.message} (set BROWSER=/path/to/browser)`);
	process.exit(1);
});
child.unref();
console.log(`opened ${url} in ${browser}; keep that window open`);
