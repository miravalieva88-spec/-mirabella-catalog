// Telegram-бот MiraBella: пост боту → канал + каталог
import { getStore } from "@netlify/blobs";

const T = process.env.BOT_TOKEN;
const API = `https://api.telegram.org/bot${T}`;
const ADMINS = (process.env.ADMIN_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
const CHANNEL = process.env.CHANNEL || "@mirabellauzb";
const SECRET = process.env.WEBHOOK_SECRET || "";
const BASE = parseInt(process.env.BASE_SKU || "214", 10);
const CATS = ["Серьги", "Кольца", "Браслеты", "Колье", "Комплекты", "Броши"];

const tg = (method, body) =>
  fetch(`${API}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    .then(r => r.json()).catch(e => ({ ok: false, description: String(e) }));
const say = (chat_id, text, extra = {}) => tg("sendMessage", { chat_id, text, ...extra });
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

export function parse(text) {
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
  const { blobs } = await store.list({ prefix: `draft/${key}/` });
  const out = [];
  for (const b of blobs.sort((a, c) => a.key.localeCompare(c.key))) {
    const v = await store.get(b.key, { type: "json" });
    if (v) out.push(v);
  }
  return out;
}

async function nextSku(store) {
  const { blobs } = await store.list({ prefix: "items/" });
  let max = BASE;
  for (const b of blobs) { const n = parseInt(b.key.split("MB-")[1], 10); if (n > max) max = n; }
  return "MB-" + String(max + 1).padStart(3, "0");
}

async function onMessage(m, store) {
  if (m.chat.type !== "private") return;
  const uid = String(m.from.id);
  if (m.text && /^\/(start|id)/.test(m.text)) {
    return say(m.chat.id, ADMINS.includes(uid)
      ? "Здравствуйте! Пришлите фото новинки (можно альбомом до 10 фото) с подписью:\n\nНазвание\nКатегория: Серьги\nЦена: 140000\nОписание: …\n\nКоманды: /list — последние товары, /delete MB-215 — убрать из каталога."
      : `Ваш Telegram ID: ${uid}\nДобавьте его в настройку ADMIN_IDS на Netlify, чтобы бот принимал от вас товары.`);
  }
  if (!ADMINS.includes(uid)) return say(m.chat.id, "Этот бот принимает товары только от администратора MiraBella.");

  if (m.text && m.text.startsWith("/list")) {
    const { blobs } = await store.list({ prefix: "items/" });
    const keys = blobs.map(b => b.key).sort().slice(-15);
    if (!keys.length) return say(m.chat.id, "Через бота пока ничего не добавлено.");
    const rows = [];
    for (const k of keys) { const it = await store.get(k, { type: "json" }); if (it) rows.push(`${it.sku} — ${it.name}${it.price ? ", " + fmt(it.price) + " сум" : ""}`); }
    return say(m.chat.id, rows.join("\n"));
  }
  if (m.text && m.text.startsWith("/delete")) {
    const sku = (m.text.match(/MB-\d+/i) || [""])[0].toUpperCase();
    const it = sku && await store.get(`items/${sku}`, { type: "json" });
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

async function clearDraft(store, key) {
  const { blobs } = await store.list({ prefix: `draft/${key}/` });
  for (const b of blobs) await store.delete(b.key);
}

async function onCallback(q, store) {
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
    const sku = await nextSku(store);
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

export default async (req) => {
  if (req.method !== "POST") return new Response("MiraBella bot is running");
  if (!SECRET || req.headers.get("x-telegram-bot-api-secret-token") !== SECRET) return new Response("forbidden", { status: 403 });
  const u = await req.json().catch(() => ({}));
  const store = getStore("catalog");
  try {
    if (u.message) await onMessage(u.message, store);
    else if (u.callback_query) await onCallback(u.callback_query, store);
  } catch (e) { console.error(e); }
  return new Response("ok");
};
