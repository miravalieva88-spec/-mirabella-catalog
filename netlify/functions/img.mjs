// Фото товаров, добавленных через бота
import { getStore } from "@netlify/blobs";

export default async (req) => {
  const k = new URL(req.url).searchParams.get("k") || "";
  if (!/^MB-\d+-\d+$/.test(k)) return new Response("not found", { status: 404 });
  const buf = await getStore("catalog").get(`img/${k}`, { type: "arrayBuffer" });
  if (!buf) return new Response("not found", { status: 404 });
  return new Response(buf, { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, immutable" } });
};
