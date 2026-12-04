import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import handler from "../netlify/functions/leaderboard-update.mjs";

const ADMIN_TOKEN = "super-secret-creator-token-123";
const SERVICE_KEY = "service-role-secret-key-xyz";

function startSupabaseStub() {
  const rows = new Map();
  let lastAuthHeader = "";
  let otpCalls = 0;

  const server = http.createServer(async (req, res) => {
    lastAuthHeader = req.headers.authorization || "";
    const url = new URL(req.url || "/", "http://127.0.0.1");

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const body = rawBody ? JSON.parse(rawBody) : null;

    if (url.pathname === "/auth/v1/otp" && req.method === "POST") {
      otpCalls += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message_id: "stub-otp" }));
      return;
    }

    if (url.pathname === "/auth/v1/verify" && req.method === "POST") {
      const ok = body?.token === "424242" && body?.email === "creator@example.com";
      res.writeHead(ok ? 200 : 401, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(
          ok
            ? { user: { id: "user-1", email: "creator@example.com" }, session: null }
            : { error_description: "Invalid OTP" }
        )
      );
      return;
    }

    if (!url.pathname.startsWith("/rest/v1/leaderboard_entries")) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Not found" }));
      return;
    }

    const handleEq = url.searchParams.get("handle")?.replace(/^eq\./, "");
    const idEq = url.searchParams.get("id")?.replace(/^eq\./, "");
    const accept = req.headers.accept || "";
    const wantsSingleObject = accept.includes("application/vnd.pgrst.object+json");

    if (req.method === "GET") {
      let result = [...rows.values()];
      if (handleEq) result = result.filter((r) => r.handle === handleEq);
      if (idEq) result = result.filter((r) => r.id === idEq);

      res.writeHead(200, { "Content-Type": "application/json" });
      if (wantsSingleObject) {
        res.end(JSON.stringify(result[0] ?? null));
      } else {
        res.end(JSON.stringify(result));
      }
      return;
    }

    if (req.method === "POST") {
      const incoming = Array.isArray(body) ? body[0] : body;
      const existing = [...rows.values()].find((r) => r.handle === incoming.handle);
      const now = new Date().toISOString();
      const record = existing
        ? {
            ...existing,
            wins: incoming.wins ?? existing.wins,
            last_episode: incoming.last_episode ?? existing.last_episode,
            updated_at: now
          }
        : {
            id: randomUUID(),
            handle: incoming.handle,
            wins: incoming.wins ?? 0,
            last_episode: incoming.last_episode ?? null,
            created_at: now,
            updated_at: now
          };
      rows.set(record.id, record);
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify(wantsSingleObject ? record : [record]));
      return;
    }

    if (req.method === "PATCH") {
      const existing = idEq ? rows.get(idEq) : null;
      if (!existing) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Not found" }));
        return;
      }
      const updated = {
        ...existing,
        ...body,
        updated_at: new Date().toISOString()
      };
      rows.set(updated.id, updated);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(wantsSingleObject ? updated : [updated]));
      return;
    }

    if (req.method === "DELETE") {
      const existing = idEq ? rows.get(idEq) : null;
      if (!existing) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(wantsSingleObject ? null : []));
        return;
      }
      rows.delete(idEq);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(wantsSingleObject ? { id: idEq } : [{ id: idEq }]));
      return;
    }

    res.writeHead(405).end();
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        getLastAuthHeader: () => lastAuthHeader,
        getOtpCalls: () => otpCalls,
        close: () => new Promise((done) => server.close(done))
      });
    });
  });
}

function makeReq(method, body, token) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (token !== undefined) headers.set("Authorization", `Bearer ${token}`);
  return new Request("https://example.netlify.app/.netlify/functions/leaderboard-update", {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body)
  });
}

test("leaderboard-update enforces fail-closed config, auth, method, validation, and CRUD", async (t) => {
  const stub = await startSupabaseStub();
  const prevEnv = {
    CREATOR_ADMIN_TOKEN: process.env.CREATOR_ADMIN_TOKEN,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_URL: process.env.SUPABASE_URL
  };

  t.after(async () => {
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    await stub.close();
  });

  // 405 on non-POST
  const getRes = await handler(makeReq("GET"));
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get("cache-control"), "no-store");

  // 503 when server env missing
  delete process.env.CREATOR_ADMIN_TOKEN;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  const unconfiguredRes = await handler(
    makeReq("POST", { action: "increment_win", handle: "@Comment_3" }, ADMIN_TOKEN)
  );
  assert.equal(unconfiguredRes.status, 503);

  // Configure valid env
  process.env.CREATOR_ADMIN_TOKEN = ADMIN_TOKEN;
  process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
  process.env.SUPABASE_URL = stub.url;

  // 401 on missing or wrong bearer token
  const missingAuth = await handler(makeReq("POST", { action: "increment_win", handle: "@Comment_3" }));
  assert.equal(missingAuth.status, 401);

  const badAuth = await handler(
    makeReq("POST", { action: "increment_win", handle: "@Comment_3" }, "wrong-token")
  );
  assert.equal(badAuth.status, 401);

  // 400 on invalid payloads
  const badJson = await handler(makeReq("POST", "{not-json", ADMIN_TOKEN));
  assert.equal(badJson.status, 400);

  const badWins = await handler(
    makeReq("POST", { action: "set_entry", handle: "@Comment_3", wins: -2 }, ADMIN_TOKEN)
  );
  assert.equal(badWins.status, 400);

  const badUuid = await handler(
    makeReq("POST", { action: "delete_entry", id: "not-a-uuid" }, ADMIN_TOKEN)
  );
  assert.equal(badUuid.status, 400);

  // 200 on increment_win (insert -> 1, update -> 2)
  const inc1 = await handler(
    makeReq("POST", { action: "increment_win", handle: "Comment_3", episode: 1 }, ADMIN_TOKEN)
  );
  assert.equal(inc1.status, 200);
  const inc1Data = await inc1.json();
  assert.equal(inc1Data.ok, true);
  assert.equal(inc1Data.entry.handle, "@Comment_3");
  assert.equal(inc1Data.entry.wins, 1);
  assert.equal(inc1Data.entry.last_episode, 1);
  assert.equal(stub.getLastAuthHeader(), `Bearer ${SERVICE_KEY}`);

  const inc2 = await handler(
    makeReq("POST", { action: "increment_win", handle: "@Comment_3", episode: 2 }, ADMIN_TOKEN)
  );
  assert.equal(inc2.status, 200);
  const inc2Data = await inc2.json();
  assert.equal(inc2Data.entry.wins, 2);
  assert.equal(inc2Data.entry.last_episode, 2);

  // 200 on set_entry
  const setRes = await handler(
    makeReq("POST", { action: "set_entry", handle: "@Comment_2", wins: 0, episode: 2 }, ADMIN_TOKEN)
  );
  assert.equal(setRes.status, 200);
  const setData = await setRes.json();
  assert.equal(setData.entry.wins, 0);

  // 200 on delete_entry, then 404 when deleted again
  const delRes = await handler(
    makeReq("POST", { action: "delete_entry", id: setData.entry.id }, ADMIN_TOKEN)
  );
  assert.equal(delRes.status, 200);
  const delData = await delRes.json();
  assert.equal(delData.deletedId, setData.entry.id);

  const delMissing = await handler(
    makeReq("POST", { action: "delete_entry", id: setData.entry.id }, ADMIN_TOKEN)
  );
  assert.equal(delMissing.status, 404);
});

test("leaderboard-update enforces password + email verification code flow (Supabase OTP & Resend)", async (t) => {
  const stub = await startSupabaseStub();
  const prevEnv = {
    CREATOR_ADMIN_TOKEN: process.env.CREATOR_ADMIN_TOKEN,
    CREATOR_ADMIN_PASSWORD: process.env.CREATOR_ADMIN_PASSWORD,
    CREATOR_ADMIN_EMAIL: process.env.CREATOR_ADMIN_EMAIL,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_URL: process.env.SUPABASE_URL
  };
  const origFetch = globalThis.fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    await stub.close();
  });

  process.env.CREATOR_ADMIN_TOKEN = ADMIN_TOKEN;
  process.env.CREATOR_ADMIN_PASSWORD = "gate-password-999";
  process.env.CREATOR_ADMIN_EMAIL = "creator@example.com";
  delete process.env.RESEND_API_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
  process.env.SUPABASE_URL = stub.url;

  // Reject wrong password BEFORE sending any OTP email
  const badPw = await handler(makeReq("POST", { action: "request_code", password: "wrong" }));
  assert.equal(badPw.status, 401);
  assert.equal(stub.getOtpCalls(), 0);

  // Supabase OTP delivery
  const reqSupa = await handler(
    makeReq("POST", { action: "request_code", password: "gate-password-999" })
  );
  assert.equal(reqSupa.status, 200);
  const reqSupaData = await reqSupa.json();
  assert.equal(reqSupaData.delivery, "supabase");
  assert.equal(reqSupaData.maskedEmail, "cr***@example.com");
  assert.equal(stub.getOtpCalls(), 1);

  const badCode = await handler(
    makeReq("POST", { action: "verify_code", password: "gate-password-999", code: "000000" })
  );
  assert.equal(badCode.status, 401);

  const okVerify = await handler(
    makeReq("POST", { action: "verify_code", password: "gate-password-999", code: "424242" })
  );
  assert.equal(okVerify.status, 200);
  const { sessionToken } = await okVerify.json();
  assert.ok(typeof sessionToken === "string" && sessionToken.split(".").length === 3);

  const winWithSession = await handler(
    makeReq("POST", { action: "increment_win", handle: "@OtpWinner", episode: 5 }, sessionToken)
  );
  assert.equal(winWithSession.status, 200);

  // Resend email delivery path
  let sentCode = "";
  process.env.RESEND_API_KEY = "re_test_key";
  globalThis.fetch = async (url, init) => {
    if (String(url) === "https://api.resend.com/emails") {
      const payload = JSON.parse(init.body);
      const match = String(payload.text).match(/\b(\d{6})\b/);
      sentCode = match?.[1] || "";
      return new Response(JSON.stringify({ id: "email-1" }), { status: 200 });
    }
    return origFetch(url, init);
  };

  const reqResend = await handler(
    makeReq("POST", { action: "request_code", password: "gate-password-999" })
  );
  assert.equal(reqResend.status, 200);
  const { delivery, challengeToken } = await reqResend.json();
  assert.equal(delivery, "resend");
  assert.match(sentCode, /^\d{6}$/);

  const badChallengeCode = await handler(
    makeReq("POST", {
      action: "verify_code",
      password: "gate-password-999",
      code: "111111",
      challengeToken
    })
  );
  assert.equal(badChallengeCode.status, 401);

  const okResendVerify = await handler(
    makeReq("POST", {
      action: "verify_code",
      password: "gate-password-999",
      code: sentCode,
      challengeToken
    })
  );
  assert.equal(okResendVerify.status, 200);
  const resendData = await okResendVerify.json();
  assert.ok(typeof resendData.sessionToken === "string");
});
