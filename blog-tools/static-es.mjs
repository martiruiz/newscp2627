// The public pages in Spanish at /es/ (es/index.html, es/pricing.html…), so Google finds them in Spanish too. Each one is
// the English page translated here with the same dictionary js/i18n.js uses in the browser (js/i18n-es.js, same rules:
// text node by node, the same attributes, the same skipped tags), with <base href="../"> like /es/blog.html.
// Both pages get hreflang (between HREFLANG markers) and the English one data-page-lang="en", so js/i18n.js sends
// each visitor to the address of their language (Mexico / Argentina / Catalan stay on the English page, translated as it is drawn).
// Keep STATIC_ES in step with the list in js/i18n.js (pageIn).
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

export const STATIC_ES = ["index.html", "pricing.html", "jobs.html", "book-a-call.html", "contact.html", "signup.html", "sports-content-calendar.html",
  "content-criteria.html", "free-resources.html", "privacy.html", "terms.html", "sla.html"];

// ---- the dictionary and its lookup, as in js/i18n.js (load / lookup) ----
function dictionary(ROOT) {
  const box = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "js/i18n-es.js"), "utf8"), box);
  const exact = new Map(), patterns = [];
  const norm = (s) => s.replace(/\s+/g, " ").trim();
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const [k, v] of Object.entries(box.window.SCP_ES)) {
    const key = norm(k);
    if (/\{\w+\}/.test(key)) {
      const names = [];
      const src = escRe(key).replace(/\\\{(\w+)\\\}/g, (_, n) => { names.push(n);
        return /^(n|price|amount|date)$/.test(n) ? "([^\\d]{0,6}\\d.{0,20}?)" : n === "plan" ? "([A-Z0-9].*?)" : "(.+?)"; });
      patterns.push({ re: new RegExp(`^${src}$`), names, out: v, fixed: key.replace(/\{\w+\}/g, "").length });
    }
    exact.set(key, v);
  }
  patterns.sort((a, b) => b.fixed - a.fixed);
  const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (m, n) => (n in vars ? vars[n] : m));
  return (text) => {
    const key = norm(text);
    if (!key) return null;
    if (exact.has(key)) return exact.get(key);
    if (key.length > 300) return null;
    for (const p of patterns) {
      const m = p.re.exec(key);
      if (m) { const vars = {}; p.names.forEach((n, i) => { const v = m[i + 1]; vars[n] = exact.get(v) ?? v; }); return fill(p.out, vars); }
    }
    return null;
  };
}

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", mdash: "—", ndash: "–", hellip: "…", middot: "·", copy: "©", rarr: "→", larr: "←", euro: "€", times: "×" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : NAMED[e.toLowerCase()] ?? m);
const encText = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const encAttr = (s) => encText(s).replace(/"/g, "&quot;");

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea"]);   // their content is never page text
const SKIP = new Set(["script", "style", "noscript", "code", "pre", "textarea", "svg"]);
const ATTRS = ["placeholder", "aria-label", "title", "alt", "data-tip"];

// the page in Spanish: { html, missing } (missing = English phrases left as they are, for the build log)
function translate(html, lookup) {
  const missing = new Set();
  const tr = (raw, enc) => {
    const v = decode(raw);
    if (!/[A-Za-z]/.test(v)) return raw;
    const t = lookup(v);
    if (t == null) { missing.add(v.replace(/\s+/g, " ").trim()); return raw; }
    if (t === v.replace(/\s+/g, " ").trim()) return raw;
    return v.match(/^\s*/)[0] + enc(t) + v.match(/\s*$/)[0];
  };
  const attrs = (a, tag) => {
    a = a.replace(new RegExp(`(\\s(?:${ATTRS.join("|")})=")([^"]*)"`, "g"), (m, k, v) => `${k}${tr(v, encAttr)}"`);
    if (tag === "input" && /\stype="(submit|button)"/i.test(a)) a = a.replace(/(\svalue=")([^"]*)"/, (m, k, v) => `${k}${tr(v, encAttr)}"`);
    return a;
  };
  let out = "", i = 0, inBody = false;
  const stack = [];   // [tag, skipped]
  const skipping = () => stack.some((s) => s[1]);
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let m;
  while ((m = re.exec(html))) {
    const textRaw = html.slice(i, m.index);
    out += inBody && !skipping() ? tr(textRaw, encText) : textRaw;
    i = re.lastIndex;
    const [all, close, name, rest] = m;
    if (!name) { out += all; continue; }
    const tag = name.toLowerCase();
    if (close) {
      const at = stack.map((s) => s[0]).lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      out += all; continue;
    }
    if (tag === "body") inBody = true;
    const skip = SKIP.has(tag) || /\s(translate="no"|data-i18n-skip|contenteditable="true")/.test(rest);
    // the page's head: the title and description, as head() in js/i18n.js
    if (!inBody && tag === "meta" && /\s(name="description"|property="og:(title|description)")/.test(rest))
      out += `<${name}${rest.replace(/(\scontent=")([^"]*)"/, (x, k, v) => `${k}${tr(v, encAttr)}"`)}>`;
    else out += inBody && !skipping() && (!skip || tag === "textarea") ? `<${name}${attrs(rest, tag)}>` : all;
    if (tag === "title" && !inBody) {
      const end = html.indexOf("</title>", i);
      out += tr(html.slice(i, end), encText); i = end; re.lastIndex = end; continue;
    }
    if (RAW.has(tag)) { const end = html.toLowerCase().indexOf(`</${tag}`, i); out += html.slice(i, end); i = end; re.lastIndex = end; continue; }
    if (!VOID.has(tag) && !rest.trim().endsWith("/")) stack.push([tag, skip]);
  }
  out += html.slice(i);
  return { html: out, missing: [...missing] };
}

// ---- structured data of the home and pricing, in each page's own language: the FAQ that is on the page (FAQPage) and
// the product with the public plans' prices (SoftwareApplication; content/plans.json, from blog-tools/sync-db.mjs) ----
const LD_PAGES = ["index.html", "pricing.html"];
const plainText = (h) => decode(h.replace(/<(script|style|svg)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").replace(/ ([,.;:!?)])/g, "$1").trim();
function faqs(html) {
  const a = html.indexOf('data-faq-pane="faq"');
  if (a < 0) return [];
  const b = html.indexOf("data-faq-pane=", a + 20);
  return html.slice(a, b > 0 ? b : undefined).split('<div class="acc-item').slice(1).map((item) => {
    const q = plainText((item.match(/<span class="faq-q">([\s\S]*?)<\/span>/) || [, ""])[1]);
    const ans = plainText(item.slice(item.indexOf('class="acc-panel"') + 17).split(/<h3\b/)[0].replace(/^[^>]*>/, ""));
    return q && ans ? [q, ans] : null;
  }).filter(Boolean);
}
function pageLd(html, lang, { SITE, plans, pricingUrl }) {
  const desc = decode((html.match(/<meta name="description" content="([^"]*)"/) || [, ""])[1]);
  const q = faqs(html);
  const ld = [];
  if (plans.length) ld.push({ "@context": "https://schema.org", "@type": "SoftwareApplication", name: "Sports Content Playbook", url: `${SITE}/`,
    applicationCategory: "BusinessApplication", operatingSystem: "Web", inLanguage: lang, description: desc, publisher: { "@id": `${SITE}/#org` },
    offers: plans.map((p) => ({ "@type": "Offer", name: p.name, price: p.price_month, priceCurrency: "EUR", url: pricingUrl,
      priceSpecification: { "@type": "UnitPriceSpecification", price: p.price_month, priceCurrency: "EUR", billingDuration: "P1M", referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitText: "user" } } })) });
  if (q.length) ld.push({ "@context": "https://schema.org", "@type": "FAQPage", inLanguage: lang,
    mainEntity: q.map(([n, t]) => ({ "@type": "Question", name: n, acceptedAnswer: { "@type": "Answer", text: t } })) });
  return `<!-- PAGE-LD:START -->\n  <script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>\n  <!-- PAGE-LD:END -->`;
}
const withLd = (html, block) => html.replace(/\n?\s*<!-- PAGE-LD:START -->[\s\S]*?<!-- PAGE-LD:END -->/, "").replace("</head>", `  ${block}\n</head>`);

export function buildStaticEs({ ROOT, SITE, read, write }) {
  const plansFile = path.join(ROOT, "content/plans.json");
  const plans = fs.existsSync(plansFile) ? JSON.parse(fs.readFileSync(plansFile, "utf8")) : [];
  const lookup = dictionary(ROOT);
  const addr = (file, es) => `${SITE}/${es ? "es/" : ""}${file === "index.html" ? "" : file}`;
  const hreflang = (file, canonical) => `<!-- HREFLANG:START -->${canonical ? `\n  <link rel="canonical" href="${addr(file, false)}">` : ""}
  <link rel="alternate" hreflang="en" href="${addr(file, false)}">
  <link rel="alternate" hreflang="es" href="${addr(file, true)}">
  <link rel="alternate" hreflang="x-default" href="${addr(file, false)}">
  <!-- HREFLANG:END -->`;
  const withHreflang = (html, file) => {   // (and a canonical when the page has none)
    html = html.replace(/\n?\s*<!-- HREFLANG:START -->[\s\S]*?<!-- HREFLANG:END -->/, "");
    return html.replace("</head>", `  ${hreflang(file, !/rel="canonical"/.test(html.slice(0, html.indexOf("</head>"))))}\n</head>`);
  };
  const twins = new RegExp(`href="(${STATIC_ES.map((f) => f.replace(".", "\\.")).join("|")})([?#][^"]*)?"`, "g");
  const untranslated = [];
  fs.mkdirSync(path.join(ROOT, "es"), { recursive: true });
  for (const file of STATIC_ES) {
    let en = read(file).replace(/<html lang="en"[^>]*>/, '<html lang="en" data-page-lang="en">');
    en = withHreflang(en, file);
    if (LD_PAGES.includes(file)) en = withLd(en, pageLd(en, "en", { SITE, plans, pricingUrl: addr("pricing.html", false) }));
    write(file, en);
    const { html: es0, missing } = translate(en, lookup);
    const here = file === "index.html" ? "es/" : `es/${file}`;
    let es = es0.replace(/<html lang="en"[^>]*>/, '<html lang="es" data-page-lang="es">').replace("<head>", '<head>\n  <base href="../">')
      .replace(/(<link rel="canonical" href=")[^"]*"/, `$1${addr(file, true)}"`)
      .replace(/(<meta property="og:url" content=")[^"]*"/, `$1${addr(file, true)}"`)
      .replace(/(<link rel="alternate" hreflang="es" href=")[^"]*"/, `$1${addr(file, true)}"`)
      // links to the other Spanish pages stay in Spanish; "#section" stays on this page (the base would send it to the English one)
      .replace(twins, (m, f, q = "") => `href="${f === "index.html" ? "es/" : `es/${f}`}${q}"`)
      .replace(/href="#([^"]*)"/g, (m, h) => (h ? `href="${here}#${h}"` : m))
      // legal pages hold both languages: the Spanish one shows
      .replace(/(<[^>]*data-lang-block="en")(?![^>]*\shidden)([^>]*)>/g, "$1$2 hidden>")
      .replace(/(<[^>]*data-lang-block="es"[^>]*?)\s+hidden(?=[\s>])/g, "$1");
    // the home's latest posts: the Spanish cards in the page itself (not only in the <template> js/main.js swaps in)
    const esCards = (es.match(/<!-- HOME-BLOG-ES:START -->([\s\S]*?)<!-- HOME-BLOG-ES:END -->/) || [])[1];
    if (esCards) es = es.replace(/(<!-- HOME-BLOG:START -->)[\s\S]*?(<!-- HOME-BLOG:END -->)/, (m, a, b) => `${a}${esCards}${b}`);
    if (LD_PAGES.includes(file)) es = withLd(es, pageLd(es, "es", { SITE, plans, pricingUrl: addr("pricing.html", true) }));
    write(`es/${file}`, es);
    const head = es.slice(0, es.indexOf("</head>"));
    const t = (head.match(/<title>([\s\S]*?)<\/title>/) || [, ""])[1].trim(), d = (head.match(/<meta name="description" content="([^"]*)"/) || [, ""])[1];
    for (const [what, en1] of [["title", t], ["description", d]]) if (en1 && missing.includes(decode(en1).replace(/\s+/g, " ").trim())) untranslated.push(`${file} ${what}: ${en1}`);
  }
  // an English title or description (e.g. changed in Admin → SEO) isn't in js/i18n-es.js yet: the Spanish page keeps it in English
  if (untranslated.length) console.warn(`::warning::Add the Spanish to js/i18n-es.js:\n  ${untranslated.join("\n  ")}`);
  return STATIC_ES.map((f) => addr(f, true));
}
