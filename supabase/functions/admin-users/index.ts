// Edge Function: admin-users
// ------------------------------------------------------------
// Creates, deletes and resets employee logins. Runs on the Supabase
// server with the service-role key, so public sign-up can stay OFF.
// Only admins (public.users.role = 'admin') may call it.
//
// Deploy:  supabase functions deploy admin-users
// (SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are
//  provided automatically by Supabase.)
//
// Actions (POST JSON body):
//   { action: "create", name, email, role }     -> { id, password }
//   { action: "delete", userId }                -> { ok: true }
//   { action: "reset_password", userId }        -> { password }
// ------------------------------------------------------------

import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const ROLES = ["admin", "mitarbeiter"] as const;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// 12 characters from a crypto-random source
function generateTempPassword(): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const all = upper + lower + digits + "!@#$%";
  const pick = (set: string) => {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return set[buf[0] % set.length];
  };
  // Guarantee upper + lower + digit (app password rules)
  const chars = [pick(upper), pick(lower), pick(digits)];
  while (chars.length < 12) chars.push(pick(all));
  // Shuffle
  for (let i = chars.length - 1; i > 0; i--) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const j = buf[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // 1) Who is calling?
  const authHeader = req.headers.get("Authorization") ?? "";
  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: { user: caller }, error: callerError } = await userClient.auth.getUser();
  if (callerError || !caller) return json({ error: "Nicht angemeldet" }, 401);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

  // 2) Caller must be admin
  const { data: callerRow } = await admin
    .from("users")
    .select("role")
    .eq("id", caller.id)
    .maybeSingle();
  if (callerRow?.role !== "admin") return json({ error: "Nur Admins" }, 403);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Ungültige Anfrage" }, 400);
  }

  const action = body.action;

  // ---------- create ----------
  if (action === "create") {
    const name = String(body.name ?? "").trim();
    const email = String(body.email ?? "").trim().toLowerCase();
    const role = String(body.role ?? "");
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: "Name oder E-Mail fehlt/ungültig" }, 400);
    }
    if (!ROLES.includes(role as typeof ROLES[number])) {
      return json({ error: "Ungültige Rolle" }, 400);
    }

    const password = generateTempPassword();
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name, password_changed: false },
    });
    if (createError || !created.user) {
      return json({ error: createError?.message ?? "Login konnte nicht erstellt werden" }, 400);
    }

    const { error: rowError } = await admin.from("users").upsert({
      id: created.user.id,
      name,
      email,
      role,
      password_changed: false,
    });
    if (rowError) {
      // Roll back the login so no orphan account stays behind
      await admin.auth.admin.deleteUser(created.user.id);
      return json({ error: rowError.message }, 400);
    }

    return json({ id: created.user.id, password });
  }

  // ---------- delete ----------
  if (action === "delete") {
    const userId = String(body.userId ?? "");
    if (!userId) return json({ error: "userId fehlt" }, 400);
    if (userId === caller.id) return json({ error: "Du kannst dich nicht selbst löschen" }, 400);

    // Deleting the login also deletes public.users (ON DELETE CASCADE)
    const { error } = await admin.auth.admin.deleteUser(userId);
    if (error) return json({ error: error.message }, 400);
    // In case the row has no FK link (older data): remove it explicitly
    await admin.from("users").delete().eq("id", userId);
    return json({ ok: true });
  }

  // ---------- reset_password ----------
  if (action === "reset_password") {
    const userId = String(body.userId ?? "");
    if (!userId) return json({ error: "userId fehlt" }, 400);
    if (userId === caller.id) return json({ error: "Eigenes Passwort bitte im Profil ändern" }, 400);

    const { data: target } = await admin.auth.admin.getUserById(userId);
    if (!target?.user) return json({ error: "Benutzer nicht gefunden" }, 404);

    const password = generateTempPassword();
    const { error } = await admin.auth.admin.updateUserById(userId, {
      password,
      user_metadata: { ...target.user.user_metadata, password_changed: false },
    });
    if (error) return json({ error: error.message }, 400);
    await admin.from("users").update({ password_changed: false }).eq("id", userId);

    return json({ password });
  }

  return json({ error: "Unbekannte Aktion" }, 400);
});
