// Одноразовая настройка: подключает бота к сайту.
// Откройте https://<ваш-сайт>/.netlify/functions/setup?key=<WEBHOOK_SECRET>
const T = process.env.BOT_TOKEN;
const API = `https://api.telegram.org/bot${T}`;
const tg = (m, b) => fetch(`${API}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b || {}) }).then(r => r.json());

export default async (req) => {
  const url = new URL(req.url);
  const out = [];
  const ok = (good, text) => out.push((good ? "✅ " : "❌ ") + text);
  if (!T) ok(false, "Не задан BOT_TOKEN в настройках Netlify");
  if (!process.env.WEBHOOK_SECRET) ok(false, "Не задан WEBHOOK_SECRET");
  if (!process.env.ADMIN_IDS) ok(false, "Не задан ADMIN_IDS (пока можно пропустить: напишите боту /start, он пришлёт ваш ID)");
  if (process.env.WEBHOOK_SECRET && url.searchParams.get("key") !== process.env.WEBHOOK_SECRET) {
    ok(false, "Неверный key в ссылке: он должен совпадать с WEBHOOK_SECRET");
  } else if (T) {
    const me = await tg("getMe");
    ok(me.ok, me.ok ? `Бот найден: @${me.result.username}` : "Токен не подходит: " + me.description);
    if (me.ok) {
      const hook = `${url.origin}/.netlify/functions/tg`;
      const r = await tg("setWebhook", { url: hook, secret_token: process.env.WEBHOOK_SECRET, allowed_updates: ["message", "callback_query"], drop_pending_updates: true });
      ok(r.ok, r.ok ? `Бот подключён к сайту (${hook})` : "Не удалось подключить: " + r.description);
      const ch = process.env.CHANNEL || "@mirabellauzb";
      const mem = await tg("getChatMember", { chat_id: ch, user_id: me.result.id });
      const admin = mem.ok && mem.result.status === "administrator" && mem.result.can_post_messages !== false;
      ok(admin, admin ? `Бот — администратор канала ${ch}` : `Бот не администратор канала ${ch} с правом публикации — добавьте его`);
    }
  }
  return new Response(out.join("\n"), { headers: { "content-type": "text/plain; charset=utf-8" } });
};
