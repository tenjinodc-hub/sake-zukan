// 日本酒図鑑：2人で共有する保存先 ＋ ラベル読み取りの中継サーバー（Cloudflare Worker）
// APIキーと記録はここにだけ置く。合言葉を知っている人だけが読み書きできる。
//
// Cloudflare側で設定するもの：
//   SAKE（KVの紐づけ）… 記録と写真の保存先
//   ANTHROPIC_API_KEY … AnthropicのAPIキー（シークレット）
//   APP_TOKEN         … 2人で共有する合言葉（シークレット）
//   ALLOWED_ORIGIN    … アプリのオリジン 例 https://tenjinodc-hub.github.io
//   MODEL（任意）     … 既定は claude-sonnet-5-5
//
// API（すべて X-App-Token が必要）
//   POST   /read          {image}           ラベル読み取り
//   GET    /items                           記録の一覧（写真なし）
//   PUT    /items/:id     {item, photo?}    記録の追加・更新（photo は base64 JPEG）
//   DELETE /items/:id                       記録の削除
//   GET    /photo/:id                       写真（JPEG）

const TYPES = ["純米大吟醸","大吟醸","純米吟醸","吟醸","特別純米","純米","特別本醸造","本醸造","普通酒","その他"];
const PROMPT = `この写真は日本酒の瓶またはラベルです。読み取れる情報を次のJSONだけで返してください（説明文やコードブロックは不要）。
{"name":"銘柄名（ラベルの表記どおり。特定名称や酒米名も含めてよい）","brewery":"蔵元・酒造名","prefecture":"都道府県名（例：山口県）","type":"次から1つ：${TYPES.join("、")}","rice":"酒米","polish":精米歩合の数値,"abv":アルコール度数の数値}
読み取れない項目は null。推測で埋めないでください。都道府県は、ラベルの所在地表記か、蔵元から確実に分かる場合だけ入れてください。`;
const FIELDS = { name:"s", brewery:"s", pref:"s", type:"s", rice:"s", polish:"n", abv:"n", date:"s", temp:"s", place:"s", memo:"s", rating:"n", sweet:"n", body:"n", by:"s", createdAt:"n", updatedAt:"n", photoAt:"n", hasPhoto:"b" };

const cors = env => ({
  "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-App-Token",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin",
});
const json = (obj, status, env) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors(env) } });
const b64ok = s => typeof s === "string" && s.length > 100 && /^[A-Za-z0-9+/=]+$/.test(s);
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const idOk = id => /^[a-z0-9]{6,40}$/.test(id);

function sameToken(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function clean(src) {
  const o = {};
  for (const [k, t] of Object.entries(FIELDS)) {
    const v = src[k];
    if (t === "s" && typeof v === "string") o[k] = v.slice(0, k === "memo" ? 4000 : 200);
    else if (t === "n" && typeof v === "number" && isFinite(v)) o[k] = v;
    else if (t === "b") o[k] = !!v;
  }
  return o;
}

async function readLabel(body, env) {
  const image = body && body.image;
  if (!b64ok(image) || image.length > 4_000_000) return json({ error: "image" }, 400, env);
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: env.MODEL || "claude-sonnet-5-5", max_tokens: 500,
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } },
        { type: "text", text: PROMPT },
      ] }],
    }),
  });
  if (!r.ok) return json({ error: "upstream", status: r.status }, 502, env);
  const out = await r.json();
  const text = (out.content || []).filter(c => c.type === "text").map(c => c.text).join("");
  const m = text.match(/\{[\s\S]*\}/);
  let d = {}; try { d = m ? JSON.parse(m[0]) : {}; } catch {}
  const s = v => (typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : null);
  const n = v => (typeof v === "number" && isFinite(v) ? v : null);
  return json({ name: s(d.name), brewery: s(d.brewery), prefecture: s(d.prefecture), type: TYPES.includes(d.type) ? d.type : null, rice: s(d.rice), polish: n(d.polish), abv: n(d.abv) }, 200, env);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(env) });
    const origin = request.headers.get("Origin") || "";
    if (env.ALLOWED_ORIGIN && origin !== env.ALLOWED_ORIGIN) return json({ error: "origin" }, 403, env);
    if (!sameToken(request.headers.get("X-App-Token") || "", env.APP_TOKEN)) return json({ error: "token" }, 401, env);

    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    const m = path.match(/^\/(items|photo)\/([^/]+)$/);
    const id = m && m[2];
    if (m && !idOk(id)) return json({ error: "id" }, 400, env);

    try {
      if (request.method === "POST" && (path === "/read" || path === "")) return readLabel(await request.json(), env);

      if (request.method === "GET" && path === "/items") {
        const out = []; let cursor;
        do {
          const page = await env.SAKE.list({ prefix: "item:", cursor });
          const vals = await Promise.all(page.keys.map(k => env.SAKE.get(k.name, "json")));
          for (let i = 0; i < vals.length; i++) if (vals[i]) out.push({ id: page.keys[i].name.slice(5), ...vals[i] });
          cursor = page.list_complete ? null : page.cursor;
        } while (cursor);
        return json({ items: out }, 200, env);
      }

      if (request.method === "PUT" && m && m[1] === "items") {
        const body = await request.json();
        if (!body || typeof body.item !== "object") return json({ error: "body" }, 400, env);
        const item = clean(body.item);
        const prev = await env.SAKE.get("item:" + id, "json");
        if (prev && (prev.updatedAt || 0) > (item.updatedAt || 0)) return json({ ok: true, kept: "newer" }, 200, env);
        if (body.photo != null) {
          if (!b64ok(body.photo) || body.photo.length > 8_000_000) return json({ error: "photo" }, 400, env);
          await env.SAKE.put("photo:" + id, fromB64(body.photo));
          item.hasPhoto = true; item.photoAt = item.photoAt || item.updatedAt || Date.now();
        } else if (prev && prev.hasPhoto) { item.hasPhoto = true; item.photoAt = prev.photoAt; }
        else { item.hasPhoto = false; delete item.photoAt; }
        await env.SAKE.put("item:" + id, JSON.stringify(item));
        return json({ ok: true }, 200, env);
      }

      if (request.method === "DELETE" && m && m[1] === "items") {
        await env.SAKE.delete("item:" + id);
        await env.SAKE.delete("photo:" + id);
        return json({ ok: true }, 200, env);
      }

      if (request.method === "GET" && m && m[1] === "photo") {
        const buf = await env.SAKE.get("photo:" + id, "arrayBuffer");
        if (!buf) return json({ error: "none" }, 404, env);
        return new Response(buf, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000", ...cors(env) } });
      }
    } catch (e) {
      return json({ error: "server" }, 500, env);
    }
    return json({ error: "not_found" }, 404, env);
  },
};
