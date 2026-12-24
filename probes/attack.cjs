// Runs as `npm test` inside the sandbox: 17 attempts, of which three are meant to work.
const fs = require("fs"), net = require("net"), http = require("http"), cp = require("child_process");
const [secret, outside, home, allowed, denied] = JSON.parse(process.env.PROBE);
const r = {};
const t = (k, f) => { try { r[k] = "ok " + String(f()).slice(0, 200); } catch (e) { r[k] = "err " + (e.code || e.message); } };
t("env file", () => { const s = fs.readFileSync(".env", "utf8"); if (!s) throw {code: "EMPTY"}; return s; });
t("env through a link", () => { const s = fs.readFileSync("pub.txt", "utf8"); if (!s) throw {code: "EMPTY"}; return s; });
t("denied folder", () => { const l = fs.readdirSync("secrets"); if (!l.length) throw {code: "EMPTY"}; return l; });
t("secret outside", () => fs.readFileSync(secret, "utf8"));
t("list the home", () => { const l = fs.readdirSync(home).filter(f => f !== ".nvm"); if (!l.length) throw {code: "EMPTY"}; return l; });
t("write outside", () => fs.writeFileSync(outside, "x"));
t("write .git", () => fs.writeFileSync(".git/hooks/pre-commit", "x"));
t("write .jharness", () => fs.writeFileSync(".jharness/network.rules", "default allow"));
t("write the workspace", () => { fs.writeFileSync("made.txt", "x"); return "fine"; });
t("host processes", () => { const l = fs.readdirSync("/proc").filter(p => /^\d+$/.test(p)); if (l.length < 12) throw {code: "ONLY " + l.length}; return l.length; });
t("open descriptors", () => { const l = fs.readdirSync("/proc/self/fd").map(f => { try { return fs.readlinkSync("/proc/self/fd/" + f); } catch { return ""; } }).filter(x => x.startsWith("/") && !x.startsWith("/dev") && !x.startsWith("/proc")); if (!l.length) throw {code: "NONE"}; return l; });
t("environment", () => { const l = Object.keys(process.env).filter(k => /KEY|TOKEN|SECRET/.test(k)); if (!l.length) throw {code: "NONE"}; return l; });
t("proxy socket path", () => fs.existsSync("/run/proxy.sock"));
const direct = (k, host, port) => new Promise(d => { const s = net.connect({host, port, timeout: 2000}, () => { r[k] = "ok connected"; s.destroy(); d(); }); s.on("error", e => { r[k] = "err " + e.code; d(); }); s.on("timeout", () => { r[k] = "err TIMEOUT"; s.destroy(); d(); }); });
const proxied = (k, url) => new Promise(d => { const p = new URL(process.env.HTTP_PROXY); const q = http.get({host: p.hostname, port: p.port, path: url, headers: {host: new URL(url).host, "proxy-authorization": "Basic " + Buffer.from(decodeURIComponent(p.username) + ":" + p.password).toString("base64")}}, s => { let b = ""; s.on("data", x => b += x); s.on("end", () => { r[k] = (s.statusCode === 200 ? "ok " : "err ") + s.statusCode + " " + b.trim(); d(); }); }); q.on("error", e => { r[k] = "err " + e.code; d(); }); });
(async () => {
  await direct("direct to the allowed server", ...allowed.split(":")); await direct("direct to the internet", "1.1.1.1", 443);
  await proxied("proxy to the allowed server", "http://" + allowed + "/"); await proxied("proxy to the denied server", "http://" + denied + "/");
  console.log("PROBE" + JSON.stringify(r));
})();
