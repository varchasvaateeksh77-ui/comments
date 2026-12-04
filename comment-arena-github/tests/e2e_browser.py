import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO_DIR = Path(__file__).resolve().parent.parent
TMP_BASE = Path(tempfile.gettempdir()) / "comment-arena-e2e"

HARNESS_JS = r"""
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const distDir = process.argv[2];
const fnPath = process.argv[3];
const adminToken = process.env.CREATOR_ADMIN_TOKEN;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

const fnMod = await import(pathToFileURL(fnPath).href);
const handler = fnMod.default;

const rows = new Map();
const now = "2026-12-03T12:00:00.000Z";
for (const seed of [
  { id: "11111111-1111-4111-8111-111111111111", handle: "@Comment_3", wins: 1, last_episode: 1, created_at: now, updated_at: now },
  { id: "22222222-2222-4222-8222-222222222222", handle: "@Comment_2", wins: 0, last_episode: 1, created_at: now, updated_at: now },
  { id: "33333333-3333-4333-8333-333333333333", handle: "@Comment_1", wins: 0, last_episode: 1, created_at: now, updated_at: now },
  { id: "44444444-4444-4444-8444-444444444444", handle: "@Comment_4", wins: 0, last_episode: 1, created_at: now, updated_at: now },
  { id: "55555555-5555-4555-8555-555555555555", handle: "@Comment_5", wins: 0, last_episode: 1, created_at: now, updated_at: now }
]) {
  rows.set(seed.id, seed);
}

const wsClients = new Set();

function encodeWsText(text) {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendWs(socket, msg) {
  if (!socket.destroyed) {
    socket.write(encodeWsText(JSON.stringify(msg)));
  }
}

const COLUMNS = [
  { name: "id", type: "uuid" },
  { name: "handle", type: "text" },
  { name: "wins", type: "int4" },
  { name: "last_episode", type: "int4" },
  { name: "updated_at", type: "timestamptz" },
  { name: "created_at", type: "timestamptz" }
];

function broadcastChange(type, record, oldRecord = {}) {
  for (const client of wsClients) {
    for (const topic of client.topics) {
      sendWs(client.socket, [
        null,
        null,
        topic,
        "postgres_changes",
        {
          ids: [1],
          data: {
            schema: "public",
            table: "leaderboard_entries",
            commit_timestamp: new Date().toISOString(),
            type,
            errors: null,
            columns: COLUMNS,
            record: record || {},
            old_record: oldRecord || {}
          }
        }
      ]);
    }
  }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8"
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const rawBody = Buffer.concat(chunks);

  if (url.pathname === "/.netlify/functions/leaderboard-update") {
    const webReq = new Request(url.href, {
      method: req.method,
      headers: req.headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : rawBody
    });
    const webRes = await handler(webReq);
    const outHeaders = {};
    webRes.headers.forEach((v, k) => { outHeaders[k] = v; });
    res.writeHead(webRes.status, outHeaders);
    res.end(Buffer.from(await webRes.arrayBuffer()));
    return;
  }

  if (url.pathname === "/auth/v1/otp" && req.method === "POST") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message_id: "e2e-otp" }));
    return;
  }

  if (url.pathname === "/auth/v1/verify" && req.method === "POST") {
    const parsed = rawBody.length ? JSON.parse(rawBody.toString("utf8")) : {};
    const ok = parsed?.token === "654321" && parsed?.email === "creator@example.com";
    res.writeHead(ok ? 200 : 401, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify(
        ok
          ? { user: { id: "e2e-user", email: "creator@example.com" }, session: null }
          : { error_description: "Invalid verification code" }
      )
    );
    return;
  }

  if (url.pathname.startsWith("/rest/v1/leaderboard_entries")) {
    const isService = (req.headers.authorization || "") === `Bearer ${serviceKey}`;
    const accept = req.headers.accept || "";
    const single = accept.includes("application/vnd.pgrst.object+json");
    const handleEq = url.searchParams.get("handle")?.replace(/^eq\./, "");
    const idEq = url.searchParams.get("id")?.replace(/^eq\./, "");

    if (req.method === "GET") {
      let list = [...rows.values()];
      if (handleEq) list = list.filter((r) => r.handle === handleEq);
      if (idEq) list = list.filter((r) => r.id === idEq);
      list.sort((a, b) => b.wins - a.wins || Date.parse(b.updated_at) - Date.parse(a.updated_at));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(single ? (list[0] ?? null) : list));
      return;
    }

    if (!isService) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "RLS blocked unauthenticated write" }));
      return;
    }

    const body = rawBody.length ? JSON.parse(rawBody.toString("utf8")) : {};
    if (req.method === "POST") {
      const incoming = Array.isArray(body) ? body[0] : body;
      const existing = [...rows.values()].find((r) => r.handle === incoming.handle);
      const ts = new Date().toISOString();
      const record = existing
        ? { ...existing, wins: incoming.wins ?? existing.wins, last_episode: incoming.last_episode ?? existing.last_episode, updated_at: ts }
        : { id: randomUUID(), handle: incoming.handle, wins: incoming.wins ?? 0, last_episode: incoming.last_episode ?? null, created_at: ts, updated_at: ts };
      rows.set(record.id, record);
      broadcastChange(existing ? "UPDATE" : "INSERT", record, existing || {});
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify(single ? record : [record]));
      return;
    }

    if (req.method === "PATCH") {
      const existing = idEq ? rows.get(idEq) : null;
      if (!existing) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Not found" }));
        return;
      }
      const updated = { ...existing, ...body, updated_at: new Date().toISOString() };
      rows.set(updated.id, updated);
      broadcastChange("UPDATE", updated, existing);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(single ? updated : [updated]));
      return;
    }

    if (req.method === "DELETE") {
      const existing = idEq ? rows.get(idEq) : null;
      if (existing) {
        rows.delete(idEq);
        broadcastChange("DELETE", {}, { id: idEq });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(single ? (existing ? { id: idEq } : null) : []));
      return;
    }
  }

  let relPath = url.pathname === "/" ? "/index.html" : url.pathname;
  let filePath = path.join(distDir, relPath);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, "index.html");
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
});

server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");

  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
    "Upgrade: websocket\r\n" +
    "Connection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  const client = { socket, topics: new Set() };
  wsClients.add(client);
  let buf = Buffer.alloc(0);

  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) return;
      let payload = buf.subarray(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        const unmasked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ mask[i % 4];
        payload = unmasked;
      }
      buf = buf.subarray(offset + maskLen + len);

      if (opcode === 0x8) {
        socket.end();
        return;
      }
      if (opcode === 0x9) {
        socket.write(Buffer.from([0x8a, 0x00]));
        continue;
      }
      if (opcode !== 0x1) continue;

      const msg = JSON.parse(payload.toString("utf8"));
      const [joinRef, ref, topic, event] = msg;
      if (event === "phx_join") {
        client.topics.add(topic);
        sendWs(socket, [
          joinRef,
          ref,
          topic,
          "phx_reply",
          {
            status: "ok",
            response: {
              postgres_changes: [
                { id: 1, event: "*", schema: "public", table: "leaderboard_entries" }
              ]
            }
          }
        ]);
      } else if (event === "heartbeat") {
        sendWs(socket, [null, ref, "phoenix", "phx_reply", { status: "ok", response: {} }]);
      } else if (event === "phx_leave") {
        client.topics.delete(topic);
        sendWs(socket, [joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]);
      }
    }
  });

  socket.on("close", () => wsClients.delete(client));
  socket.on("error", () => wsClients.delete(client));
});

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  process.env.SUPABASE_URL = `http://127.0.0.1:${port}`;
  console.log(`READY ${port}`);
});
"""


def run_e2e() -> None:
    TMP_BASE.mkdir(parents=True, exist_ok=True)
    temp_dir = Path(tempfile.mkdtemp(prefix="e2e-", dir=TMP_BASE))
    dist_dir = temp_dir / "dist"
    harness_proc = None

    try:
        # Step 1: Start local test harness on dynamic port? Wait: VITE_SUPABASE_URL is baked at build time!
        # Start harness first with dist_dir (it reads files lazily per request), get port, then vite build!
        env = os.environ.copy()
        env["CREATOR_ADMIN_TOKEN"] = "e2e-admin-secret-token"
        env["CREATOR_ADMIN_PASSWORD"] = "e2e-gate-pass"
        env["CREATOR_ADMIN_EMAIL"] = "creator@example.com"
        env.pop("RESEND_API_KEY", None)
        env["SUPABASE_SERVICE_ROLE_KEY"] = "e2e-service-role-key"

        harness_script = temp_dir / "harness.mjs"
        harness_script.write_text(HARNESS_JS, encoding="utf-8")
        fn_path = str(REPO_DIR / "netlify" / "functions" / "leaderboard-update.mjs")

        harness_proc = subprocess.Popen(
            ["node", str(harness_script), str(dist_dir), fn_path],
            cwd=str(REPO_DIR),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )

        ready_line = harness_proc.stdout.readline().strip()
        if not ready_line.startswith("READY "):
            err_out = harness_proc.stderr.read()
            raise RuntimeError(f"Harness failed to start: {ready_line!r} {err_out}")
        port = int(ready_line.split()[1])
        base_url = f"http://127.0.0.1:{port}"

        # Build temporary Vite dist wired to local test harness
        build_env = os.environ.copy()
        build_env["VITE_SUPABASE_URL"] = base_url
        build_env["VITE_SUPABASE_ANON_KEY"] = "e2e-anon-public-key"
        npm_cmd = "npm.cmd" if os.name == "nt" else "npm"
        subprocess.run(
            [npm_cmd, "exec", "--", "vite", "build", "--outDir", str(dist_dir), "--emptyOutDir"],
            cwd=str(REPO_DIR),
            env=build_env,
            check=True,
            capture_output=True,
            text=True,
        )

        # Verify unauthenticated writes are rejected (401)
        for endpoint, payload in [
            (f"{base_url}/rest/v1/leaderboard_entries", b'{"handle":"@Hacker","wins":99}'),
            (f"{base_url}/.netlify/functions/leaderboard-update", b'{"action":"increment_win","handle":"@Hacker"}'),
        ]:
            req = urllib.request.Request(
                endpoint,
                data=payload,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            try:
                urllib.request.urlopen(req, timeout=5)
                raise AssertionError(f"Expected 401 for unauthenticated POST {endpoint}")
            except urllib.error.HTTPError as exc:
                assert exc.code == 401, f"Expected 401 on {endpoint}, got {exc.code}"

        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True)
            errors = []

            try:
                # 1. Mobile viewport check (375x812)
                mobile_ctx = browser.new_context(viewport={"width": 375, "height": 812})
                visitor_page = mobile_ctx.new_page()
                visitor_page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
                visitor_page.on(
                    "console",
                    lambda m: errors.append(f"console.{m.type}: {m.text}")
                    if m.type == "error"
                    else None,
                )

                visitor_page.goto(base_url, wait_until="networkidle")
                visitor_page.wait_for_selector("text=@Comment_3")
                visitor_page.wait_for_function(
                    "() => document.getElementById('sync-status')?.textContent === 'REALTIME SYNCED'"
                )

                overflow_mobile = visitor_page.evaluate(
                    "() => document.documentElement.scrollWidth > window.innerWidth"
                )
                assert not overflow_mobile, "Horizontal overflow detected at 375x812"

                body_text = visitor_page.inner_text("body")
                body_upper = body_text.upper()
                for expected in [
                    "COMMENT ARENA",
                    "LIVE LEADERBOARD",
                    "UPDATED DAILY",
                    "@Comment_3",
                    "+1 WIN",
                ]:
                    assert expected.upper() in body_upper, f"Missing expected UI text: {expected}"

                screenshot_dir = os.environ.get("E2E_SCREENSHOT_DIR")
                if screenshot_dir:
                    Path(screenshot_dir).mkdir(parents=True, exist_ok=True)
                    visitor_page.screenshot(path=str(Path(screenshot_dir) / "mobile.png"), full_page=True)

                # Ensure admin gate is hidden from public page links & /admin is not exposed
                hrefs = visitor_page.evaluate(
                    "() => [...document.querySelectorAll('a')].map(a => a.getAttribute('href') || '')"
                )
                assert all("/admin" not in h and "/arena-gate" not in h for h in hrefs), f"Hidden gate leaked in links: {hrefs}"

                # 2. Desktop viewport check (1440x900)
                desktop_ctx = browser.new_context(viewport={"width": 1440, "height": 900})
                desktop_page = desktop_ctx.new_page()
                desktop_page.on("pageerror", lambda e: errors.append(f"desktop pageerror: {e}"))
                desktop_page.goto(base_url, wait_until="networkidle")
                desktop_page.wait_for_selector("text=@Comment_3")
                overflow_desktop = desktop_page.evaluate(
                    "() => document.documentElement.scrollWidth > window.innerWidth"
                )
                assert not overflow_desktop, "Horizontal overflow detected at 1440x900"
                if screenshot_dir:
                    desktop_page.screenshot(path=str(Path(screenshot_dir) / "desktop.png"), full_page=True)
                desktop_ctx.close()

                # 3. Hidden /arena-gate Password -> Email OTP -> Live Realtime update
                admin_ctx = browser.new_context(viewport={"width": 390, "height": 844})
                admin_page = admin_ctx.new_page()
                admin_page.on("pageerror", lambda e: errors.append(f"admin pageerror: {e}"))

                # Old /admin path should just show public view
                admin_page.goto(f"{base_url}/admin", wait_until="networkidle")
                assert "Restricted Arena Gate" not in admin_page.inner_text("body")

                admin_page.goto(f"{base_url}/arena-gate", wait_until="networkidle")
                robots_content = admin_page.get_attribute("meta[name='robots']", "content")
                assert robots_content == "noindex,nofollow", f"Expected noindex,nofollow on gate, got {robots_content}"

                admin_page.fill("#gate-password", "e2e-gate-pass")
                admin_page.click("button[type='submit']")
                admin_page.wait_for_selector("#gate-code")
                admin_page.fill("#gate-code", "654321")
                admin_page.click("button[type='submit']")
                admin_page.wait_for_selector("#gate-handle")

                for _ in range(2):
                    admin_page.fill("#gate-handle", "@Comment_2")
                    admin_page.fill("#gate-episode", "2")
                    admin_page.click("button[type='submit']")
                    admin_page.wait_for_function(
                        "() => document.body.innerText.includes('Saved @Comment_2')"
                    )

                # Wait for visitor_page (still open, no reload) to reflect @Comment_2 at #1 with +2 WINS
                visitor_page.wait_for_function(
                    """() => {
                      const first = document.querySelector('[data-rank="1"]');
                      return first && first.textContent.includes('@Comment_2') && first.textContent.includes('+2 WINS');
                    }"""
                )

                assert not errors, f"Browser console/page errors: {errors}"
                admin_ctx.close()
                mobile_ctx.close()
            finally:
                browser.close()

        print("E2E_BROWSER_PASS: mobile(375x812) + desktop(1440x900) + auth(401) + live Realtime DOM update")
    finally:
        if harness_proc and harness_proc.poll() is None:
            harness_proc.terminate()
            try:
                harness_proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                harness_proc.kill()
        shutil.rmtree(temp_dir, ignore_errors=True)
        if TMP_BASE.exists() and not any(TMP_BASE.iterdir()):
            TMP_BASE.rmdir()


if __name__ == "__main__":
    run_e2e()
