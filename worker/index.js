
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "authorization,content-type,x-telegram-bot-api-secret-token"
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });

const enc = s => encodeURIComponent(String(s));

async function sb(env, path, opts = {}) {
  const base = env.SUPABASE_URL.replace(/\/$/, "");
  const h = {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    "content-type": "application/json",
    ...(opts.headers || {})
  };
  return fetch(base + path, { ...opts, headers: h });
}

async function authUser(env, request) {
  const token = request.headers.get("authorization") || "";
  if (!token.startsWith("Bearer ")) return null;

  const r = await fetch(
    env.SUPABASE_URL.replace(/\/$/, "") + "/auth/v1/user",
    {
      headers: {
        apikey: env.SUPABASE_PUBLISHABLE_KEY,
        authorization: token
      }
    }
  );

  if (!r.ok) return null;
  return r.json();
}

async function isAdmin(env, userId) {
  const r = await sb(
    env,
    `/rest/v1/user_roles?select=role&user_id=eq.${enc(userId)}&role=eq.admin`
  );
  const a = await r.json().catch(() => []);
  return r.ok && a.length > 0;
}

async function telegram(env, method, payload) {
  const r = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    }
  );
  return r.json();
}

async function send(env, chat, text, extra = {}) {
  return telegram(env, "sendMessage", {
    chat_id: chat,
    text,
    parse_mode: "HTML",
    ...extra
  });
}

async function sessionGet(env, uid) {
  const r = await sb(
    env,
    `/rest/v1/telegram_sessions?select=*&telegram_user_id=eq.${enc(uid)}`
  );
  const a = await r.json().catch(() => []);
  return a[0] || null;
}

async function sessionSave(env, uid, chat, step, draft) {
  return sb(
    env,
    "/rest/v1/telegram_sessions?on_conflict=telegram_user_id",
    {
      method: "POST",
      headers: {
        prefer: "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify({
        telegram_user_id: uid,
        chat_id: chat,
        step,
        draft,
        updated_at: new Date().toISOString()
      })
    }
  );
}

async function sessionClear(env, uid) {
  return sb(
    env,
    `/rest/v1/telegram_sessions?telegram_user_id=eq.${enc(uid)}`,
    { method: "DELETE" }
  );
}

function kb(rows) {
  return {
    inline_keyboard: rows.map(r =>
      r.map(([text, callback_data]) => ({ text, callback_data }))
    )
  };
}

async function categoryId(env, name) {
  const slug = name.toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  let r = await sb(
    env,
    `/rest/v1/categories?select=id&slug=eq.${enc(slug)}`
  );

  let a = await r.json().catch(() => []);
  if (a[0]) return a[0].id;

  r = await sb(env, "/rest/v1/categories", {
    method: "POST",
    headers: { prefer: "return=representation" },
    body: JSON.stringify({
      name,
      slug,
      is_active: true
    })
  });

  a = await r.json().catch(() => []);
  if (!r.ok) throw Error(JSON.stringify(a));
  return a[0].id;
}

async function saveBotPost(env, draft) {
  const cat = await categoryId(env, draft.category);
  const editing = draft.edit_id;

  const payload = {
    title: draft.title,
    description: draft.description || "",
    thumbnail_url: draft.poster || null,
    category_id: cat,
    access_level: draft.access_level,
    status: draft.status,
    source_type: "authorized_external",
    playback_url: draft.stream_url,
    download_url: draft.download_url || null,
    rights_verified: !!draft.rights_confirmed,
    age_consent_verified: !!draft.age_consent_confirmed
  };

  let r, a, id;

  if (editing) {
    r = await sb(
      env,
      `/rest/v1/videos?id=eq.${enc(editing)}`,
      {
        method: "PATCH",
        headers: { prefer: "return=representation" },
        body: JSON.stringify(payload)
      }
    );
    a = await r.json().catch(() => []);
    id = editing;
  } else {
    r = await sb(env, "/rest/v1/videos", {
      method: "POST",
      headers: { prefer: "return=representation" },
      body: JSON.stringify(payload)
    });
    a = await r.json().catch(() => []);
    id = a[0]?.id;
  }

  if (!r.ok || !id) throw Error(JSON.stringify(a));
  return id;
}

async function handleTelegram(env, update) {
  const msg = update.message || update.edited_message;
  const cb = update.callback_query;
  const from = msg?.from || cb?.from;
  const chat = msg?.chat?.id || cb?.message?.chat?.id;

  if (!from || !chat) return;

  const allowed = (env.TELEGRAM_OWNER_IDS || "")
    .split(",")
    .map(x => x.trim())
    .filter(Boolean);

  if (!allowed.includes(String(from.id))) {
    await send(env, chat, "⛔ This bot is private. Owner access only.");
    return;
  }

  if (cb) {
    await telegram(env, "answerCallbackQuery", {
      callback_query_id: cb.id
    });

    const data = cb.data || "";
    const s = await sessionGet(env, from.id);

    if (!s) return send(env, chat, "Session expired. Send /new to begin.");

    const d = s.draft || {};

    if (data.startsWith("ad:")) {
      d.ad_enabled = data.split(":")[1] === "enable";

      const r = await sb(
        env,
        "/rest/v1/ad_slots?on_conflict=slot_key",
        {
          method: "POST",
          headers: {
            prefer: "resolution=merge-duplicates,return=minimal"
          },
          body: JSON.stringify({
            slot_key: d.slot_key,
            label: d.ad_label,
            ad_code: d.ad_code,
            is_enabled: d.ad_enabled,
            updated_at: new Date().toISOString()
          })
        }
      );

      await sessionClear(env, from.id);

      return send(
        env,
        chat,
        r.ok
          ? "✅ Ad slot saved and synced with website."
          : "Ad save failed: " + escHtml(await r.text())
      );
    }

    if (data.startsWith("access:")) {
      d.access_level = data.split(":")[1];
      await sessionSave(env, from.id, chat, "stream", d);
      return send(
        env,
        chat,
        "Send the browser-compatible MP4 / HLS / WebM stream URL."
      );
    }

    if (data === "legal:yes") {
      d.rights_confirmed = true;
      d.age_consent_confirmed = true;

      await sessionSave(env, from.id, chat, "status", d);

      return send(
        env,
        chat,
        "Choose publication status:",
        {
          reply_markup: kb([
            [
              ["Publish now", "status:published"],
              ["Save draft", "status:draft"]
            ]
          ])
        }
      );
    }

    if (data === "legal:no") {
      await sessionClear(env, from.id);
      return send(
        env,
        chat,
        "Cancelled. Do not publish content without verified adult age, consent and distribution rights."
      );
    }

    if (data.startsWith("status:")) {
      if (!d.rights_confirmed || !d.age_consent_confirmed) {
        return send(
          env,
          chat,
          "First confirm legal age/consent and distribution rights."
        );
      }

      d.status = data.split(":")[1];
      await sessionSave(env, from.id, chat, "confirm", d);

      return send(
        env,
        chat,
        `Confirm?\n<b>${escHtml(d.title)}</b>\nCategory: ${escHtml(d.category)}\nAccess: ${d.access_level}\nStatus: ${d.status}`,
        {
          reply_markup: kb([
            [
              ["Confirm", "confirm:yes"],
              ["Cancel", "confirm:no"]
            ]
          ])
        }
      );
    }

    if (data === "confirm:no") {
      await sessionClear(env, from.id);
      return send(env, chat, "Cancelled.");
    }

    if (data === "confirm:yes") {
      try {
        const id = await saveBotPost(env, d);
        await sessionClear(env, from.id);

        return send(
          env,
          chat,
          `✅ Saved successfully.\nPost ID: <code>${id}</code>\nWebsite: ${env.PUBLIC_SITE_URL}`
        );
      } catch (e) {
        return send(env, chat, "Save failed: " + escHtml(e.message));
      }
    }
  }

  if (!msg?.text) {
    return send(
      env,
      chat,
      "For poster, send an image URL in the poster step. Use /help."
    );
  }

  const text = msg.text.trim();

  if (text === "/start" || text === "/help") {
    return send(
      env,
      chat,
      "<b>Instahub Owner Bot</b>\n/new — create a post\n/edit POST_ID — edit a post\n/posts — latest posts\n/publish UUID /archive UUID — publish or archive\n/newplan /plans — manage membership plans\n/ad SLOT — configure an ad slot\n/categories — list categories\n/cancel — cancel current form\nOnly the configured Owner Telegram IDs can use this bot."
    );
  }

  if (text === "/cancel") {
    await sessionClear(env, from.id);
    return send(env, chat, "Cancelled.");
  }

  if (text === "/new") {
    await sessionSave(env, from.id, chat, "title", {});
    return send(env, chat, "Send post <b>title</b>.");
  }

  if (text === "/posts") {
    const r = await sb(
      env,
      "/rest/v1/videos?select=id,title,status,access_level&order=created_at.desc&limit=10"
    );

    const a = await r.json().catch(() => []);

    return send(
      env,
      chat,
      a.map(v =>
        `• ${escHtml(v.title)}\n<code>${v.id}</code> · ${v.status} · ${v.access_level}`
      ).join("\n\n") || "No posts yet."
    );
  }

  if (text === "/plans") {
    const r = await sb(
      env,
      "/rest/v1/plans?select=id,name,price_inr,duration_days,is_active&order=price_inr"
    );

    const a = await r.json().catch(() => []);

    return send(
      env,
      chat,
      a.map(v =>
        `• ${escHtml(v.name)} · ₹${v.price_inr} / ${v.duration_days} days · ${v.is_active ? "active" : "off"}`
      ).join("\n") || "No plans configured."
    );
  }

  if (text === "/categories") {
    const r = await sb(
      env,
      "/rest/v1/categories?select=name,is_active&order=name"
    );

    const a = await r.json().catch(() => []);

    return send(
      env,
      chat,
      a.map(v =>
        `• ${escHtml(v.name)} · ${v.is_active ? "active" : "hidden"}`
      ).join("\n") || "No categories."
    );
  }

  if (text === "/newplan") {
    await sessionSave(env, from.id, chat, "plan_name", {});
    return send(env, chat, "Send membership <b>plan name</b>.");
  }

  if (text.startsWith("/ad ")) {
    const key = text.slice(4).trim().toLowerCase();

    if (!/^[a-z0-9_]{2,40}$/.test(key)) {
      return send(
        env,
        chat,
        "Use /ad home_top (slot key: letters, numbers, underscore)."
      );
    }

    await sessionSave(env, from.id, chat, "ad_label", {
      slot_key: key
    });

    return send(env, chat, "Send ad placement label.");
  }

  if (text.startsWith("/archive ")) {
    const id = text.slice(9).trim();

    const r = await sb(
      env,
      `/rest/v1/videos?id=eq.${enc(id)}`,
      {
        method: "PATCH",
        headers: { prefer: "return=minimal" },
        body: JSON.stringify({ status: "archived" })
      }
    );

    return send(
      env,
      chat,
      r.ok ? "Post archived." : "Archive failed: " + escHtml(await r.text())
    );
  }

  if (text.startsWith("/publish ")) {
    const id = text.slice(9).trim();

    const r = await sb(
      env,
      `/rest/v1/videos?select=id,rights_verified,age_consent_verified&id=eq.${enc(id)}`
    );

    const a = await r.json().catch(() => []);

    if (
      !a[0] ||
      !a[0].rights_verified ||
      !a[0].age_consent_verified
    ) {
      return send(
        env,
        chat,
        "Cannot publish: post not found or verification flags missing."
      );
    }

    const u = await sb(
      env,
      `/rest/v1/videos?id=eq.${enc(id)}`,
      {
        method: "PATCH",
        headers: { prefer: "return=minimal" },
        body: JSON.stringify({ status: "published" })
      }
    );

    return send(
      env,
      chat,
      u.ok ? "Post is now public." : "Publish failed: " + escHtml(await u.text())
    );
  }

  if (text.startsWith("/edit ")) {
    const id = text.slice(6).trim();

    const r = await sb(
      env,
      `/rest/v1/videos?select=*,categories(name)&id=eq.${enc(id)}`
    );

    const a = await r.json().catch(() => []);

    if (!a[0]) return send(env, chat, "Post not found.");

    const v = a[0];

    const d = {
      edit_id: v.id,
      title: v.title,
      description: v.description || "",
      poster: v.thumbnail_url || "",
      category: v.categories?.name || "General",
      access_level: v.access_level,
      stream_url: v.playback_url || "",
      download_url: v.download_url || ""
    };

    await sessionSave(env, from.id, chat, "title", d);

    return send(
      env,
      chat,
      "Editing existing post. Send the new title, or /cancel."
    );
  }

  const s = await sessionGet(env, from.id);

  if (!s) return send(env, chat, "Send /new to create a post.");

  const d = s.draft || {};

  switch (s.step) {
    case "title":
      d.title = text;
      await sessionSave(env, from.id, chat, "description", d);
      return send(env, chat, "Send the post <b>description</b> (or type -).");

    case "description":
      d.description = text === "-" ? "" : text;
      await sessionSave(env, from.id, chat, "poster", d);
      return send(env, chat, "Send poster / thumbnail <b>image URL</b> (or type -).");

    case "poster":
      d.poster = text === "-" ? "" : text;
      await sessionSave(env, from.id, chat, "category", d);
      return send(env, chat, "Send category name. If it does not exist, it will be created.");

    case "category":
      d.category = text;
      await sessionSave(env, from.id, chat, "access", d);
      return send(
        env,
        chat,
        "Choose post access:",
        {
          reply_markup: kb([
            [
              ["Standard", "access:free"],
              ["Premium", "access:premium"]
            ]
          ])
        }
      );

    case "stream":
      if (!/^https:\/\//i.test(text)) {
        return send(env, chat, "Please send a valid HTTPS stream URL.");
      }

      d.stream_url = text;
      await sessionSave(env, from.id, chat, "download", d);
      return send(env, chat, "Send separate download URL (or type - to skip).");

    case "download":
      d.download_url = text === "-" ? "" : text;
      await sessionSave(env, from.id, chat, "legal", d);
      return send(
        env,
        chat,
        "Before publishing, confirm that every performer is an adult, informed consent is documented, and you have distribution rights. Do not publish illegal or non-consensual material.",
        {
          reply_markup: kb([
            [
              ["I confirm", "legal:yes"],
              ["Cancel", "legal:no"]
            ]
          ])
        }
      );

    case "plan_name":
      d.plan_name = text;
      await sessionSave(env, from.id, chat, "plan_desc", d);
      return send(env, chat, "Send plan description.");

    case "plan_desc":
      d.plan_desc = text;
      await sessionSave(env, from.id, chat, "plan_price", d);
      return send(env, chat, "Send plan price in INR (numbers only).");

    case "plan_price":
      if (!/^\d+$/.test(text) || Number(text) < 1) {
        return send(env, chat, "Enter a valid amount, numbers only.");
      }

      d.plan_price = Number(text);
      await sessionSave(env, from.id, chat, "plan_days", d);
      return send(env, chat, "Send duration in days.");

    case "plan_days": {
      if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > 3660) {
        return send(env, chat, "Enter 1 to 3660 days.");
      }

      const r = await sb(env, "/rest/v1/plans", {
        method: "POST",
        headers: { prefer: "return=representation" },
        body: JSON.stringify({
          name: d.plan_name,
          description: d.plan_desc,
          price_inr: d.plan_price,
          duration_days: Number(text),
          is_active: true
        })
      });

      const a = await r.json().catch(() => []);
      await sessionClear(env, from.id);

      return send(
        env,
        chat,
        r.ok
          ? "✅ Plan created and visible on the website."
          : "Plan save failed: " + escHtml(JSON.stringify(a))
      );
    }

    case "ad_label":
      d.ad_label = text;
      await sessionSave(env, from.id, chat, "ad_code", d);
      return send(
        env,
        chat,
        "Paste your ad network HTML/JS code (trusted provider only, max about 3500 characters)."
      );

    case "ad_code":
      if (text.length > 3500) {
        return send(env, chat, "Code is too long. Keep it under 3500 characters.");
      }

      d.ad_code = text;
      await sessionSave(env, from.id, chat, "ad_confirm", d);

      return send(
        env,
        chat,
        "Enable this ad slot?",
        {
          reply_markup: kb([
            [
              ["Enable", "ad:enable"],
              ["Save disabled", "ad:disable"]
            ]
          ])
        }
      );

    default:
      return send(env, chat, "Use /new, /newplan, /ad SLOT or /cancel.");
  }
}

function escHtml(s) {
  return String(s ?? "").replace(/[&<>]/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;"
  }[c]));
}

async function playback(env, request, url) {
  const user = await authUser(env, request);

  if (!user) return json({ error: "Please login first." }, 401);

  const id = url.searchParams.get("id");
  if (!id) return json({ error: "Post ID required." }, 400);

  let r = await sb(
    env,
    `/rest/v1/videos?select=id,title,status,access_level,playback_url,download_url,source_type&id=eq.${enc(id)}&status=eq.published`
  );

  let a = await r.json().catch(() => []);
  const v = a[0];

  if (!r.ok) {
    return json({ error: "Database query failed.", details: a }, 500);
  }

  if (!v) {
    return json({ error: "Post not found or not published." }, 404);
  }

  if (v.access_level === "premium" && !(await isAdmin(env, user.id))) {
    r = await sb(
      env,
      `/rest/v1/subscriptions?select=id&user_id=eq.${enc(user.id)}&status=eq.active&ends_at=gt.${enc(new Date().toISOString())}&limit=1`
    );

    a = await r.json().catch(() => []);

    if (!r.ok) {
      return json({ error: "Could not verify membership.", details: a }, 500);
    }

    if (!a.length) {
      return json({
        error: "Premium membership required.",
        plans: "/plans.html"
      }, 402);
    }
  }

  if (!v.playback_url) {
    return json({ error: "Stream URL is not configured on this video." }, 404);
  }

  let stream;
  try {
    stream = new URL(v.playback_url);
  } catch {
    return json({ error: "Saved playback URL is invalid." }, 400);
  }

  if (stream.protocol !== "https:") {
    return json({ error: "Playback URL must use HTTPS." }, 400);
  }

  return json({
    title: v.title,
    streamUrl: v.playback_url,
    downloadUrl: v.download_url || null,
    provider: v.source_type || "configured source"
  });
}

async function createMember(env, request) {
  const user = await authUser(env, request);

  if (!user || !(await isAdmin(env, user.id))) {
    return json({ error: "Admin permission required." }, 403);
  }

  const b = await request.json();

  if (!b.email || !b.password || String(b.password).length < 10) {
    return json({
      error: "Valid email and a password of at least 10 characters are required."
    }, 400);
  }

  const r = await fetch(
    env.SUPABASE_URL.replace(/\/$/, "") + "/auth/v1/admin/users",
    {
      method: "POST",
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        email: b.email,
        password: b.password,
        email_confirm: true,
        user_metadata: {
          display_name: b.displayName || ""
        }
      })
    }
  );

  const j = await r.json().catch(() => ({}));

  if (!r.ok) {
    return json({
      error: j.msg || j.message || "Could not create account."
    }, 400);
  }

  const role = await sb(env, "/rest/v1/user_roles", {
    method: "POST",
    headers: {
      prefer: "resolution=ignore-duplicates,return=minimal"
    },
    body: JSON.stringify({
      user_id: j.id,
      role: "member"
    })
  });

  if (!role.ok) {
    return json({
      error: "Account created but member role insert failed: " + await role.text()
    }, 500);
  }

  return json({ id: j.id, email: j.email });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors });
    }

    if (url.pathname === "/api/health") {
      const required = [
        "SUPABASE_URL",
        "SUPABASE_PUBLISHABLE_KEY",
        "SUPABASE_SERVICE_ROLE_KEY"
      ];
      const missing = required.filter(key => !env[key]);

      return json({
        ok: missing.length === 0,
        service: "Instahub API",
        version: "3",
        configured: {
          supabaseUrl: !!env.SUPABASE_URL,
          publishableKey: !!env.SUPABASE_PUBLISHABLE_KEY,
          serviceRoleKey: !!env.SUPABASE_SERVICE_ROLE_KEY,
          telegramBot: !!env.TELEGRAM_BOT_TOKEN,
          telegramOwners: !!env.TELEGRAM_OWNER_IDS,
          telegramWebhookSecret: !!env.TELEGRAM_WEBHOOK_SECRET,
          publicSiteUrl: !!env.PUBLIC_SITE_URL
        },
        missing
      }, missing.length ? 503 : 200);
    }

    if (url.pathname === "/") {
      return json({
        ok: true,
        service: "Instahub Worker",
        health: "/api/health"
      });
    }

    if (url.pathname === "/api/playback" && request.method === "GET") {
      return playback(env, request, url);
    }

    if (url.pathname === "/api/admin/users" && request.method === "POST") {
      return createMember(env, request);
    }

    if (url.pathname === "/telegram/webhook" && request.method === "POST") {
      const secret = request.headers.get("x-telegram-bot-api-secret-token");

      if (!env.TELEGRAM_WEBHOOK_SECRET || secret !== env.TELEGRAM_WEBHOOK_SECRET) {
        return new Response("Forbidden", {
          status: 403,
          headers: cors
        });
      }

      try {
        const update = await request.json();
        await handleTelegram(env, update);
      } catch (e) {
        console.error("Telegram webhook:", e);
      }

      return new Response("OK", { headers: cors });
    }

    return json({ error: "Not found" }, 404);
  }
};
