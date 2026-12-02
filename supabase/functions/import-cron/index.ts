// Supabase Edge Function "import-cron": the CSV files of each scraping run, sent by the PC that scrapes (SCP 2.0, src/puja_web.py).
// The PC reads and checks the file (the same rules as admin/js/import.js) and sends:
//   { step: "start", filename, total_rows }                       → { id }   a row in Admin → Import's history
//   { step: "rows", id, rows: [up to 50] }                        → { created, existing, done, errors, new_values }
//   { step: "finish", id, created, skipped, errors, new_values, csv? } → the totals and the file's copy
// 422 = something in these rows can't be saved (the PC looks for the row); any other error = try again later.
// Header x-import-key = the secret IMPORT_KEY (only good for this). Deploy with --no-verify-jwt, after supabase/auto-import.sql.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
// deno-lint-ignore-file no-explicit-any
const env = (k: string) => Deno.env.get(k) ?? "";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const auth = { apikey: env("SUPABASE_SERVICE_ROLE_KEY"), Authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}` };
const rest = async (path: string, method: string, body: unknown, prefer = "return=minimal") => {
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/${path}`, { method, body: JSON.stringify(body), headers: { ...auth, "Content-Type": "application/json", Prefer: prefer } });
  const text = await r.text();
  if (!r.ok) {
    const code = (() => { try { return String(JSON.parse(text).code || ""); } catch { return ""; } })();
    throw Object.assign(new Error(text.slice(0, 300)), { status: /^(22|23|54)/.test(code) ? 422 : 503 });   // SQLSTATE: bad data
  }
  return text ? JSON.parse(text) : null;
};
const hash = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
async function allowed(req: Request) {
  if (env("IMPORT_KEY").length < 32) return false;
  const [a, b] = await Promise.all([hash(req.headers.get("x-import-key") || ""), hash(env("IMPORT_KEY"))]);
  return a.reduce((d, x, i) => d | (x ^ b[i]), 0) === 0;
}
const MINE = "&created_by=is.null&status=eq.importing";   // only the imports opened here

Deno.serve(async (req) => {
  if (!(await allowed(req))) return json({ error: "Not allowed" }, 403);
  const b: any = await req.json().catch(() => ({}));
  try {
    if (b.step === "start") {
      await rest("rpc/auto_import_cover_issues", "POST", {}).catch((e) => console.error("cover issues", e.message));
      const [rec] = await rest("idea_imports?select=id", "POST", { filename: String(b.filename).slice(0, 200), total_rows: Number(b.total_rows) || 0, status: "importing" }, "return=representation");
      return json({ id: rec.id });
    }
    const id = Number(b.id);
    if (!Number.isInteger(id) || id < 1) return json({ error: "Bad request" }, 400);
    if (b.step === "rows") {
      if (!Array.isArray(b.rows) || b.rows.length > 50) return json({ error: "Bad request" }, 400);
      return json(await rest("rpc/auto_import_rows", "POST", { p_import_id: id, p_rows: b.rows }));
    }
    if (b.step === "finish") {
      const errors = Array.isArray(b.errors) ? b.errors : [], now = new Date().toISOString();
      const done = await rest(`idea_imports?select=id,filename&id=eq.${id}${MINE}`, "PATCH", {
        status: b.failed ? "failed" : "completed", rows_created: Number(b.created) || 0, rows_replaced: 0, rows_skipped: Number(b.skipped) || 0,
        error_count: errors.length, errors, new_values: b.new_values || {}, completed_at: now,
        ...(b.failed ? {} : { review_status: "approved", approved_at: now }),
      }, "return=representation");
      if (!done.length) return json({ error: "This import is not open" }, 409);
      if (b.csv) {   // a copy of the file, as Admin → Import keeps
        const path = `${id}/${String(done[0].filename).replace(/[^\w.\- ]+/g, "_")}`;
        const up = await fetch(`${env("SUPABASE_URL")}/storage/v1/object/imports/${encodeURI(path)}`, { method: "POST", body: b.csv, headers: { ...auth, "Content-Type": "text/csv", "x-upsert": "true" } });
        if (up.ok) await rest(`idea_imports?id=eq.${id}`, "PATCH", { file_path: path }); else console.error("copy", up.status);
      }
      return json({ ok: true });
    }
    return json({ error: "Bad request" }, 400);
  } catch (e: any) {
    console.error(b.step, e?.message);
    return json({ error: String(e?.message || e) }, e?.status || 500);
  }
});
