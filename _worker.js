// MiraBella на Cloudflare Pages: каталог + Telegram-бот.
// Каталог (index.html) отдаётся как обычно, а адреса /.netlify/functions/*
// теперь обслуживает этот файл, поэтому сам каталог менять не нужно.
//
// Нужно в настройках проекта Cloudflare Pages:
//   База данных D1 с именем переменной  DB
//   Переменные: BOT_TOKEN (секрет), WEBHOOK_SECRET, ADMIN_IDS
//   Необязательно: CHANNEL (по умолчанию @mirabellauzb), BASE_SKU (по умолчанию 214)

const CATS = ["Серьги", "Кольца", "Браслеты", "Колье", "Комплекты", "Броши"];
const OLD_SITE = "https://mirabella-uz.netlify.app";

// ---------- хранилище (D1) ----------
let ready = false;
function makeStore(db) {
  const init = async () => {
    if (ready) return;
    await db.prepare("CREATE TABLE IF NOT EXISTS store (k TEXT PRIMARY KEY, v TEXT, b BLOB)").run();
    ready = true;
  };
  return {
    async get(k, type) {
      await init();
      const r = await db.prepare("SELECT v, b FROM store WHERE k = ?").bind(k).first();
      if (!r) return null;
      if (type === "arrayBuffer") {
        if (r.b == null) return null;
        return r.b instanceof ArrayBuffer ? r.b : new Uint8Array(r.b).buffer;
      }
      if (type === "json") { try { return JSON.parse(r.v); } catch { return null; } }
      return r.v;
    },
    async set(k, v) {
      await init();
      if (v instanceof ArrayBuffer) {
        await db.prepare("INSERT OR REPLACE INTO store (k, v, b) VALUES (?, NULL, ?)").bind(k, v).run();
      } else {
        await db.prepare("INSERT OR REPLACE INTO store (k, v, b) VALUES (?, ?, NULL)").bind(k, String(v)).run();
      }
    },
    async setJSON(k, obj) { return this.set(k, JSON.stringify(obj)); },
    async delete(k) { await init(); await db.prepare("DELETE FROM store WHERE k = ?").bind(k).run(); },
    async keys(prefix) {
      await init();
      const { results } = await db.prepare("SELECT k FROM store WHERE substr(k, 1, ?) = ? ORDER BY k")
        .bind(prefix.length, prefix).all();
      return results.map(r => r.k);
    },
  };
}

// ---------- Telegram ----------
function bot(env) {
  const T = env.BOT_TOKEN;
  const API = `https://api.telegram.org/bot${T}`;
  const tg = (method, body) =>
    fetch(`${API}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) })
      .then(r => r.json()).catch(e => ({ ok: false, description: String(e) }));
  return { T, tg };
}
const fmt = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

function catFrom(s) {
  s = (s || "").toLowerCase();
  if (/комплект|сет\b|набор/.test(s)) return "Комплекты";
  if (/колье|чокер|ожерель|цепоч|кулон|подвеск/.test(s)) return "Колье";
  if (/брош/.test(s)) return "Броши";
  if (/браслет|кафф/.test(s)) return "Браслеты";
  if (/кольц|перстен/.test(s)) return "Кольца";
  if (/серьг|сереж|серёж|клипс|пусет/.test(s)) return "Серьги";
  return null;
}

function parse(text) {
  const lines = (text || "").split("\n").map(s => s.trim()).filter(Boolean);
  const f = {}; const rest = [];
  for (const l of lines) {
    const m = l.match(/^(название|категория|раздел|цена|описание|металл|цвет металла)\s*[:\-–—]\s*(.*)$/i);
    if (m) { const k = m[1].toLowerCase(); f[k.startsWith("цвет") ? "металл" : k === "раздел" ? "категория" : k] = m[2].trim(); }
    else if (/цена/i.test(l) && !f["цена"]) f["цена"] = l;
    else rest.push(l);
  }
  const skip = l => /заказать|@mirabella|инстаграм|телеграм|https?:\/\//i.test(l);
  const body = rest.filter(l => !skip(l));
  const name = (f["название"] || body.shift() || "Новинка").replace(/^[^\p{L}\p{N}«"]+/u, "").replace(/[^\p{L}\p{N}»"')]+$/u, "").trim();
  const desc = [f["описание"], ...body].filter(Boolean).join(" ").trim();
  let price = null;
  if (f["цена"]) {
    const nums = f["цена"].match(/\d[\d\s.,]*\d|\d/g);
    if (nums) { const v = parseInt(nums[nums.length - 1].replace(/\D/g, ""), 10); if (v > 0) price = v; }
  }
  const cat = (f["категория"] && (CATS.find(c => c.toLowerCase().startsWith(f["категория"].toLowerCase().slice(0, 4))) || catFrom(f["категория"])))
    || catFrom(name) || catFrom(desc) || "Серьги";
  const mt = (f["металл"] || name + " " + desc).toLowerCase();
  const metals = [];
  if (/золот/.test(mt)) metals.push("Золото");
  if (/серебр/.test(mt)) metals.push("Серебро");
  if (!metals.length) metals.push("Золото");
  return { name, cat, price, desc, metals };
}

const preview = p =>
  `Проверьте карточку:\n\n• Название: ${p.name}\n• Раздел: ${p.cat}\n• Цена: ${p.price ? fmt(p.price) + " сум" : "❗ не найдена"}\n• Металл: ${p.metals.join(", ")}\n• Описание: ${p.desc || "—"}`;

async function parts(store, key) {
  const out = [];
  for (const k of await store.keys(`draft/${key}/`)) {
    const v = await store.get(k, "json");
    if (v) out.push(v);
  }
  return out;
}

async function nextSku(store, base) {
  let max = base;
  for (const k of await store.keys("items/")) { const n = parseInt(k.split("MB-")[1], 10); if (n > max) max = n; }
  return "MB-" + String(max + 1).padStart(3, "0");
}

async function clearDraft(store, key) {
  for (const k of await store.keys(`draft/${key}/`)) await store.delete(k);
}

async function onMessage(m, store, env, B) {
  const { tg } = B;
  const say = (chat_id, text, extra = {}) => tg("sendMessage", { chat_id, text, ...extra });
  const ADMINS = (env.ADMIN_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
  if (m.chat.type !== "private") return;
  const uid = String(m.from.id);
  if (m.text && /^\/(start|id)/.test(m.text)) {
    return say(m.chat.id, ADMINS.includes(uid)
      ? "Здравствуйте! Пришлите фото новинки (можно альбомом до 10 фото) с подписью:\n\nНазвание\nКатегория: Серьги\nЦена: 140000\nОписание: …\n\nКоманды: /list — последние товары, /delete MB-215 — убрать из каталога."
      : `Ваш Telegram ID: ${uid}\nДобавьте его в переменную ADMIN_IDS в настройках Cloudflare, чтобы бот принимал от вас товары.`);
  }
  if (!ADMINS.includes(uid)) return say(m.chat.id, "Этот бот принимает товары только от администратора MiraBella.");

  if (m.text && m.text.startsWith("/list")) {
    const keys = (await store.keys("items/")).slice(-15);
    if (!keys.length) return say(m.chat.id, "Через бота пока ничего не добавлено.");
    const rows = [];
    for (const k of keys) { const it = await store.get(k, "json"); if (it) rows.push(`${it.sku} — ${it.name}${it.price ? ", " + fmt(it.price) + " сум" : ""}`); }
    return say(m.chat.id, rows.join("\n"));
  }
  if (m.text && m.text.startsWith("/delete")) {
    const sku = (m.text.match(/MB-\d+/i) || [""])[0].toUpperCase();
    const it = sku && await store.get(`items/${sku}`, "json");
    if (!it) return say(m.chat.id, "Не нашла такой артикул среди добавленных через бота. Пример: /delete MB-215");
    await store.delete(`items/${sku}`);
    for (const [k] of it.imgs) await store.delete(`img/${k}`);
    return say(m.chat.id, `${sku} убран из каталога. Пост в канале удалите вручную, если нужно.`);
  }

  const photo = m.photo && m.photo[m.photo.length - 1];
  if (!photo) {
    if (m.document) return say(m.chat.id, "Отправьте, пожалуйста, как фото (не файлом).");
    return say(m.chat.id, "Пришлите фото с подписью: название, цена, описание. /start — подсказка.");
  }
  const key = m.media_group_id ? "g" + m.media_group_id : "s" + m.message_id;
  await store.setJSON(`draft/${key}/${String(m.message_id).padStart(12, "0")}`, {
    file_id: photo.file_id, caption: m.caption || "", entities: m.caption_entities || null, mid: m.message_id
  });
  if (!m.caption) {
    if (!m.media_group_id) await say(m.chat.id, "Фото без подписи. Пришлите его ещё раз с подписью: название, цена, описание.");
    return;
  }
  const p = parse(m.caption);
  return say(m.chat.id, preview(p), {
    reply_to_message_id: m.message_id,
    reply_markup: { inline_keyboard: [[{ text: "✅ Опубликовать", callback_data: "pub:" + key }, { text: "✖️ Отмена", callback_data: "del:" + key }]] }
  });
}

async function onCallback(q, store, env, B) {
  const { tg, T } = B;
  const say = (chat_id, text, extra = {}) => tg("sendMessage", { chat_id, text, ...extra });
  const ADMINS = (env.ADMIN_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
  const CHANNEL = env.CHANNEL || "@mirabellauzb";
  const BASE = parseInt(env.BASE_SKU || "214", 10);
  const uid = String(q.from.id);
  const done = (text, alert = false) => tg("answerCallbackQuery", { callback_query_id: q.id, text, show_alert: alert });
  if (!ADMINS.includes(uid)) return done("Нет доступа", true);
  const [act, key] = (q.data || "").split(":");
  const edit = text => tg("editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text });

  if (act === "del") { await clearDraft(store, key); await edit("✖️ Отменено. Ничего не опубликовано."); return done("Отменено"); }
  if (act !== "pub") return done("");

  if (await store.get(`pubd/${key}`)) return done("Уже опубликовано", true);
  const ps = (await parts(store, key)).slice(0, 10);
  if (!ps.length) return done("Фото не найдены, пришлите пост заново", true);
  const capPart = ps.find(x => x.caption) || ps[0];
  const p = parse(capPart.caption);
  if (!p.price) return done("Не вижу цену. Пришлите пост заново со строкой «Цена: 140000».", true);
  await store.set(`pubd/${key}`, "1");
  await done("Публикую…");

  // 1) канал
  const cap = { caption: capPart.caption, ...(capPart.entities ? { caption_entities: capPart.entities } : {}) };
  const r = ps.length === 1
    ? await tg("sendPhoto", { chat_id: CHANNEL, photo: ps[0].file_id, ...cap })
    : await tg("sendMediaGroup", { chat_id: CHANNEL, media: ps.map((x, i) => ({ type: "photo", media: x.file_id, ...(i === 0 ? cap : {}) })) });
  if (!r.ok) {
    await store.delete(`pubd/${key}`);
    return say(q.message.chat.id, `❗ Не получилось отправить в канал: ${r.description || "ошибка"}.\nПроверьте, что бот — администратор канала ${CHANNEL} с правом публикации, и нажмите «Опубликовать» ещё раз.`);
  }

  // 2) каталог
  try {
    const sku = await nextSku(store, BASE);
    const imgs = [];
    for (let i = 0; i < ps.length; i++) {
      const f = await tg("getFile", { file_id: ps[i].file_id });
      if (!f.ok) continue;
      const buf = await (await fetch(`https://api.telegram.org/file/bot${T}/${f.result.file_path}`)).arrayBuffer();
      const k = `${sku}-${i}`;
      await store.set(`img/${k}`, buf);
      imgs.push([k, ""]);
    }
    if (!imgs.length) throw new Error("фото не скачались");
    const item = { sku, name: p.name, cats: [p.cat], style: "Классика", metals: p.metals, desc: p.desc, price: p.price, imgs, added: Date.now() };
    await store.setJSON(`items/${sku}`, item);
    await clearDraft(store, key);
    await edit(`✅ Готово!\n${sku} — ${p.name}, ${fmt(p.price)} сум\nОпубликовано в канале и добавлено в каталог (раздел «${p.cat}»).`);
  } catch (e) {
    await say(q.message.chat.id, `Пост в канале вышел, но в каталог товар не добавился: ${e.message}. Напишите Claude, пришлите этот текст.`);
  }
}

// ---------- адреса ----------
async function items(store) {
  const list = [];
  for (const k of await store.keys("items/")) { const it = await store.get(k, "json"); if (it) list.push(it); }
  list.sort((a, b) => (b.added || 0) - (a.added || 0));
  return new Response(JSON.stringify(list), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=30" }
  });
}

async function img(url, store) {
  const k = url.searchParams.get("k") || "";
  if (!/^MB-\d+-\d+$/.test(k)) return new Response("not found", { status: 404 });
  const buf = await store.get(`img/${k}`, "arrayBuffer");
  if (!buf) return new Response("not found", { status: 404 });
  return new Response(buf, { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, immutable" } });
}

async function tgHook(req, store, env) {
  if (req.method !== "POST") return new Response("MiraBella bot is running");
  const SECRET = env.WEBHOOK_SECRET || "";
  if (!SECRET || req.headers.get("x-telegram-bot-api-secret-token") !== SECRET) return new Response("forbidden", { status: 403 });
  const u = await req.json().catch(() => ({}));
  const B = bot(env);
  try {
    if (u.message) await onMessage(u.message, store, env, B);
    else if (u.callback_query) await onCallback(u.callback_query, store, env, B);
  } catch (e) { console.error(e); }
  return new Response("ok");
}

function checkKey(url, env, out) {
  if (!env.WEBHOOK_SECRET) { out.push("❌ Не задан WEBHOOK_SECRET в настройках Cloudflare"); return false; }
  if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) { out.push("❌ Неверный key в ссылке: он должен совпадать с WEBHOOK_SECRET"); return false; }
  return true;
}
const text = out => new Response(out.join("\n"), { headers: { "content-type": "text/plain; charset=utf-8" } });

// Одноразово: подключить бота к этому сайту.  /.netlify/functions/setup?key=<WEBHOOK_SECRET>
async function setup(url, env, store) {
  const out = [];
  const ok = (good, t) => out.push((good ? "✅ " : "❌ ") + t);
  ok(!!env.DB, env.DB ? "База данных DB подключена" : "Не подключена база данных D1 с именем DB");
  if (!env.BOT_TOKEN) ok(false, "Не задан BOT_TOKEN в настройках Cloudflare");
  if (!env.ADMIN_IDS) ok(false, "Не задан ADMIN_IDS");
  if (!checkKey(url, env, out) || !env.BOT_TOKEN) return text(out);
  if (env.DB) { await store.keys("items/"); ok(true, "Таблица в базе готова"); }
  const { tg } = bot(env);
  const me = await tg("getMe");
  ok(me.ok, me.ok ? `Бот найден: @${me.result.username}` : "Токен не подходит: " + me.description);
  if (me.ok) {
    const hook = `${url.origin}/.netlify/functions/tg`;
    const r = await tg("setWebhook", { url: hook, secret_token: env.WEBHOOK_SECRET, allowed_updates: ["message", "callback_query"], drop_pending_updates: true });
    ok(r.ok, r.ok ? `Бот подключён к сайту (${hook})` : "Не удалось подключить: " + r.description);
    const ch = env.CHANNEL || "@mirabellauzb";
    const mem = await tg("getChatMember", { chat_id: ch, user_id: me.result.id });
    const admin = mem.ok && mem.result.status === "administrator" && mem.result.can_post_messages !== false;
    ok(admin, admin ? `Бот — администратор канала ${ch}` : `Бот не администратор канала ${ch} с правом публикации — добавьте его`);
  }
  return text(out);
}

// Одноразово: перенести товары, добавленные через бота, со старого сайта Netlify.
// /.netlify/functions/migrate?key=<WEBHOOK_SECRET>
async function migrate(url, env, store) {
  const out = [];
  if (!env.DB) return text(["❌ Не подключена база данных D1 с именем DB"]);
  if (!checkKey(url, env, out)) return text(out);
  const from = url.searchParams.get("from") || OLD_SITE;
  let list;
  try { list = await (await fetch(`${from}/.netlify/functions/items`)).json(); }
  catch (e) { return text([`❌ Не удалось получить товары со старого сайта ${from}: ${e.message}`]); }
  if (!Array.isArray(list)) return text(["❌ Старый сайт вернул не список товаров"]);
  let n = 0;
  for (const it of list) {
    if (!it || !/^MB-\d+$/.test(it.sku) || !Array.isArray(it.imgs)) continue;
    let got = 0;
    for (const [k] of it.imgs) {
      if (await store.get(`img/${k}`, "arrayBuffer")) { got++; continue; }
      const r = await fetch(`${from}/.netlify/functions/img?k=${encodeURIComponent(k)}`);
      if (!r.ok) continue;
      await store.set(`img/${k}`, await r.arrayBuffer());
      got++;
    }
    await store.setJSON(`items/${it.sku}`, it);
    out.push(`✅ ${it.sku} — ${it.name} (фото: ${got} из ${it.imgs.length})`);
    n++;
  }
  out.push(n ? `Готово: перенесено товаров — ${n}.` : "Через бота на старом сайте товаров не было.");
  return text(out);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, "");
    const route = p.startsWith("/.netlify/functions/") ? p.slice(20) : p.startsWith("/api/") ? p.slice(5) : null;
    if (route) {
      if (!env.DB && route !== "setup") return new Response("database not connected", { status: 503 });
      const store = env.DB ? makeStore(env.DB) : null;
      if (route === "items") return items(store);
      if (route === "img") return img(url, store);
      if (route === "tg") return tgHook(req, store, env);
      if (route === "setup") return setup(url, env, store);
      if (route === "migrate") return migrate(url, env, store);
      return new Response("not found", { status: 404 });
    }
    return env.ASSETS.fetch(req);
  },
};
