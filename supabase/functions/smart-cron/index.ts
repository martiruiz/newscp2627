// Supabase Edge Function "smart-cron": the AI labels of the new posts every 4 hours (the same request, model and rules as
// the GitHub Action "Smart filters": pipeline/library/smart-ai.mjs). pg_cron "scp-smart" (supabase/smart-dispatch.sql)
// calls it when there is something to do, one short step per call:
//   { "step": "send" }     → the next 100 ready posts (smart_ready) go to the Batch API
//   { "step": "collect" }  → the finished batches are written into the library, 200 posts per call
// The Action still runs on its own schedule: both use the table smart_batches, so a post already sent isn't sent again.
// Header x-cron-secret = the vault secret cron_secret (checked with the RPC cron_secret_ok). Secret: ANTHROPIC_API_KEY.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
// deno-lint-ignore-file no-explicit-any
import "./shim.ts";
import { VERSION, requestParams, parseAnswer, fetchImage, cost } from "../../../pipeline/library/smart-ai.mjs";

const SEND = 100, COLLECT = 200;
const HOLD = ["angle"];   // as smart-auto.mjs: not written into the library yet
const env = (k: string) => Deno.env.get(k) ?? "";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const rest = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/${path}`, { ...init, headers: { apikey: env("SUPABASE_SERVICE_ROLE_KEY"), Authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`, "Content-Type": "application/json", ...(init.headers || {}) } });
  const text = await r.text();
  if (!r.ok) throw new Error(`${path.split("?")[0]}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};
const rpc = (fn: string, args: unknown) => rest(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });
const patch = (path: string, row: unknown) => rest(path, { method: "PATCH", body: JSON.stringify(row), headers: { Prefer: "return=minimal" } });
const claude = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(path.startsWith("http") ? path : `https://api.anthropic.com/v1/messages/batches${path}`, { ...init, headers: { "x-api-key": env("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01", "Content-Type": "application/json" } });
  if (!r.ok) throw new Error(`Anthropic ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r;
};

async function send() {
  const ids: number[] = await rpc("smart_ready", { p_limit: SEND });
  if (!ids.length) return { sent: 0 };
  const posts: any[] = await rest(`content_ideas?select=id,url,title,published_at,media_type,cover_url,content_idea_tags(source,idea_catalog(category,name))&id=in.(${ids.join(",")})`);
  const requests = await Promise.all(posts.map(async (p) => {
    const tags: Record<string, string[]> = {};   // the import's tags only, as smart-auto.mjs
    for (const { source, idea_catalog: v } of p.content_idea_tags || []) if (v && source !== "ai") (tags[v.category] ||= []).push(v.name);
    return { custom_id: String(p.id), params: requestParams({ ...p, tags }, await fetchImage(p.cover_url)) };
  }));
  const b = await (await claude("", { method: "POST", body: JSON.stringify({ requests }) })).json();
  await rest("smart_batches", { method: "POST", body: JSON.stringify({ id: b.id, kind: "all", post_ids: posts.map((p) => p.id) }), headers: { Prefer: "return=minimal" } })
    .catch(async (e) => { await claude(`/${b.id}/cancel`, { method: "POST" }).catch(() => {}); throw e; });   // not noted: it would be sent (and paid) again
  return { batch: b.id, sent: posts.length };
}

async function collect() {
  const open: any[] = await rest("smart_batches?select=id,post_ids,labelled,usd&collected_at=is.null&kind=eq.all&order=created_at.desc");
  let labelled = 0, room = COLLECT;
  const notes: string[] = [];
  for (const b of open) {
    if (room <= 0) break;
    const info = await claude(`/${b.id}`).then((r) => r.json()).catch((e) => ({ processing_status: String(e.message || e) }));
    if (info.processing_status !== "ended") { notes.push(`${b.id}: ${info.processing_status}`); continue; }
    const left = new Map<number, string>();   // its posts still without labels (a post replaced by a later import isn't there any more)
    for (let i = 0; i < b.post_ids.length; i += 300)
      for (const x of await rest(`content_ideas?select=id,title&smart_at=is.null&id=in.(${b.post_ids.slice(i, i + 300).join(",")})`)) left.set(x.id, x.title || "");
    const rows: any[] = [];
    let usd = 0, more = false;
    for (const line of (await (await claude(info.results_url)).text()).split("\n")) {
      if (!line) continue;
      const r = JSON.parse(line), id = Number(r.custom_id);
      if (r.result.type !== "succeeded" || !left.has(id)) continue;
      if (room <= 0) { more = true; break; }
      room--;
      try {
        const labels = Object.fromEntries(Object.entries(parseAnswer(r.result.message, left.get(id))).filter(([k]) => !HOLD.includes(k)));
        rows.push({ id, version: VERSION, labels });
        usd += cost(r.result.message.usage, { batch: true });
      } catch { /* refused or cut: it stays without labels */ }
    }
    if (rows.length) await rpc("apply_smart_labels", { p_rows: rows });
    labelled += rows.length;
    await patch(`smart_batches?id=eq.${b.id}`, { labelled: (b.labelled || 0) + rows.length, usd: Number(b.usd || 0) + usd, ...(more ? {} : { collected_at: new Date().toISOString() }) });
  }
  return { labelled, done: room > 0, notes };   // done: nothing else is ready, the next look in 5 minutes
}

Deno.serve(async (req) => {
  if ((await rpc("cron_secret_ok", { p_secret: req.headers.get("x-cron-secret") || "" }).catch(() => false)) !== true) return json({ error: "Not allowed" }, 403);
  const { step } = await req.json().catch(() => ({}));
  try {
    const out: any = step === "send" ? await send() : await collect();
    const now = new Date().toISOString();
    // dispatched_at: the lock, let go · last_ok_at: Admin warns when it's 12 hours old (supabase/smart-health.sql)
    await patch("smart_status?id=eq.1", { dispatched_at: null, last_ok_at: now, ...(step !== "send" && out.done ? { checked_at: now } : {}) });
    console.log(step, JSON.stringify(out));
    return json(out);
  } catch (e) {   // the lock stays: the next try in 5 minutes
    console.error(step, String((e as Error)?.message || e));
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
