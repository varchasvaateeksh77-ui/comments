import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HANDLE_RE = /^@[^\s@]{1,31}$/;
const CODE_RE = /^\d{6,8}$/;
const OTP_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function json(status, payload, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders
    }
  });
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest();
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  return timingSafeEqual(sha256(a), sha256(b));
}

function signHmac(secret, payload) {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

function createOtpChallenge(secret, email, code) {
  const exp = String(Date.now() + OTP_TTL_MS);
  const nonce = randomBytes(16).toString("hex");
  const sig = signHmac(secret, `otp:${email.toLowerCase()}:${exp}:${nonce}:${code}`);
  return `${exp}.${nonce}.${sig}`;
}

function verifyOtpChallenge(secret, email, code, token) {
  if (typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [exp, nonce, sig] = parts;
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum <= Date.now() || !nonce) return false;
  const expected = signHmac(secret, `otp:${email.toLowerCase()}:${exp}:${nonce}:${code}`);
  return safeEqual(sig, expected);
}

function createSessionToken(secret) {
  const exp = Date.now() + SESSION_TTL_MS;
  const nonce = randomBytes(16).toString("hex");
  const sig = signHmac(secret, `sess:${exp}:${nonce}`);
  return { sessionToken: `${exp}.${nonce}.${sig}`, expiresAt: exp };
}

function verifySessionToken(secret, token) {
  if (typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [exp, nonce, sig] = parts;
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum <= Date.now() || !nonce) return false;
  const expected = signHmac(secret, `sess:${exp}:${nonce}`);
  return safeEqual(sig, expected);
}

function isAuthorized(authHeader, adminToken) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
  const provided = authHeader.slice(7).trim();
  if (!provided) return false;
  return safeEqual(provided, adminToken) || verifySessionToken(adminToken, provided);
}

function maskEmail(email) {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "***";
  const prefix = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

function parseHandle(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
  return HANDLE_RE.test(normalized) ? normalized : null;
}

function parseEpisode(raw) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (!Number.isInteger(raw) || raw <= 0 || raw > 1000000) return null;
  return raw;
}

async function sendResendCode(apiKey, toEmail, code) {
  const from = process.env.RESEND_FROM_EMAIL?.trim() || "Comment Arena <onboarding@resend.dev>";
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from,
      to: [toEmail],
      subject: `Comment Arena Gate Code: ${code}`,
      text: `Your Comment Arena creator gate verification code is ${code}.\n\nIt expires in 10 minutes.`
    })
  });
  return response.ok;
}

export default async (req) => {
  if (req.method !== "POST") {
    return json(405, { error: "Method not allowed" }, { Allow: "POST" });
  }

  const adminToken = process.env.CREATOR_ADMIN_TOKEN?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL)?.trim();

  if (!adminToken || !serviceRoleKey || !supabaseUrl) {
    return json(503, { error: "Server configuration incomplete" });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body" });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json(400, { error: "Invalid request payload" });
  }

  const adminPassword = process.env.CREATOR_ADMIN_PASSWORD?.trim() || adminToken;
  const adminEmail = process.env.CREATOR_ADMIN_EMAIL?.trim();
  const resendApiKey = process.env.RESEND_API_KEY?.trim();

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  if (body.action === "request_code") {
    if (!safeEqual(body.password, adminPassword)) {
      return json(401, { error: "Invalid password" });
    }
    if (!adminEmail) {
      return json(503, { error: "CREATOR_ADMIN_EMAIL is not configured" });
    }

    if (resendApiKey) {
      const code = String(randomInt(100000, 1000000));
      const sent = await sendResendCode(resendApiKey, adminEmail, code).catch(() => false);
      if (!sent) {
        return json(502, { error: "Failed to send verification email" });
      }
      return json(200, {
        ok: true,
        delivery: "resend",
        maskedEmail: maskEmail(adminEmail),
        challengeToken: createOtpChallenge(adminToken, adminEmail, code)
      });
    }

    const { error } = await supabase.auth.signInWithOtp({
      email: adminEmail,
      options: { shouldCreateUser: true }
    });
    if (error) {
      return json(502, { error: error.message || "Failed to send verification email" });
    }
    return json(200, {
      ok: true,
      delivery: "supabase",
      maskedEmail: maskEmail(adminEmail)
    });
  }

  if (body.action === "verify_code") {
    if (!safeEqual(body.password, adminPassword)) {
      return json(401, { error: "Invalid password" });
    }
    if (!adminEmail) {
      return json(503, { error: "CREATOR_ADMIN_EMAIL is not configured" });
    }

    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!CODE_RE.test(code)) {
      return json(400, { error: "Enter the 6-digit email verification code" });
    }

    if (resendApiKey || body.challengeToken) {
      if (!verifyOtpChallenge(adminToken, adminEmail, code, body.challengeToken)) {
        return json(401, { error: "Invalid or expired verification code" });
      }
    } else {
      const { data, error } = await supabase.auth.verifyOtp({
        email: adminEmail,
        token: code,
        type: "email"
      });
      if (error || data?.user?.email?.toLowerCase() !== adminEmail.toLowerCase()) {
        return json(401, { error: "Invalid or expired verification code" });
      }
    }

    return json(200, { ok: true, ...createSessionToken(adminToken) });
  }

  if (!isAuthorized(req.headers.get("authorization") || "", adminToken)) {
    return json(401, { error: "Unauthorized" });
  }

  if (body.action === "check_session") {
    return json(200, { ok: true });
  }

  if (body.action === "increment_win") {
    const handle = parseHandle(body.handle);
    const episode = parseEpisode(body.episode);
    if (!handle || episode === null) {
      return json(400, { error: "Invalid handle or episode" });
    }

    const { data: existing, error: fetchError } = await supabase
      .from("leaderboard_entries")
      .select("id, wins")
      .eq("handle", handle)
      .maybeSingle();

    if (fetchError) {
      return json(500, { error: "Database operation failed" });
    }

    if (existing) {
      const patch = { wins: existing.wins + 1 };
      if (episode !== undefined) patch.last_episode = episode;
      const { data: updated, error: updateError } = await supabase
        .from("leaderboard_entries")
        .update(patch)
        .eq("id", existing.id)
        .select("*")
        .single();

      if (updateError) {
        return json(500, { error: "Database operation failed" });
      }
      return json(200, { ok: true, entry: updated });
    }

    const row = { handle, wins: 1 };
    if (episode !== undefined) row.last_episode = episode;
    const { data: inserted, error: insertError } = await supabase
      .from("leaderboard_entries")
      .insert(row)
      .select("*")
      .single();

    if (insertError) {
      return json(500, { error: "Database operation failed" });
    }
    return json(200, { ok: true, entry: inserted });
  }

  if (body.action === "set_entry") {
    const handle = parseHandle(body.handle);
    const episode = parseEpisode(body.episode);
    const wins = body.wins;
    if (!handle || episode === null || !Number.isInteger(wins) || wins < 0 || wins > 1000000) {
      return json(400, { error: "Invalid handle, wins, or episode" });
    }

    const row = { handle, wins };
    if (episode !== undefined) row.last_episode = episode;

    const { data: entry, error } = await supabase
      .from("leaderboard_entries")
      .upsert(row, { onConflict: "handle" })
      .select("*")
      .single();

    if (error) {
      return json(500, { error: "Database operation failed" });
    }
    return json(200, { ok: true, entry });
  }

  if (body.action === "delete_entry") {
    if (typeof body.id !== "string" || !UUID_RE.test(body.id)) {
      return json(400, { error: "Invalid entry id" });
    }

    const { data: deleted, error } = await supabase
      .from("leaderboard_entries")
      .delete()
      .eq("id", body.id)
      .select("id")
      .maybeSingle();

    if (error) {
      return json(500, { error: "Database operation failed" });
    }
    if (!deleted) {
      return json(404, { error: "Entry not found" });
    }
    return json(200, { ok: true, deletedId: deleted.id });
  }

  return json(400, { error: "Unsupported action" });
};
