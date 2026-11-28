// Список товаров, добавленных через бота (для страницы каталога)
import { getStore } from "@netlify/blobs";

export default async () => {
  const store = getStore("catalog");
  const { blobs } = await store.list({ prefix: "items/" });
  const items = [];
  for (const b of blobs) {
    const it = await store.get(b.key, { type: "json" });
    if (it) items.push(it);
  }
  items.sort((a, b) => (b.added || 0) - (a.added || 0));
  return new Response(JSON.stringify(items), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=30" }
  });
};
