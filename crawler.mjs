// radar-lite crawler: fetch pages, extract signals, score. No external deps.
import fs from "node:fs";
const UA = "Mozilla/5.0 (compatible; RadarLite/1.0)";
const MAX_PAGES = parseInt(process.env.MAX_PAGES || "60", 10);
const CONC = parseInt(process.env.CONC || "6", 10);
const TODAY = new Date().toISOString().slice(0, 10);

async function get(url, timeout = 20000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), timeout);
  const t0 = Date.now();
  try {
    const r = await fetch(url, { headers: { "user-agent": UA, "accept-language": "ar,en;q=0.9" }, signal: c.signal, redirect: "follow" });
    const html = await r.text();
    return { ok: true, status: r.status, url: r.url || url, html, ms: Date.now() - t0, bytes: html.length };
  } catch (e) {
    return { ok: false, status: 0, url, html: "", ms: Date.now() - t0, err: String(e).slice(0, 60) };
  } finally { clearTimeout(t); }
}

function signals(html, url, base) {
  const h = html.slice(0, 400000);
  const t = h.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i);
  const d = h.match(/<meta[^>]+name=["']description["'][^>]*content=["']([\s\S]{0,400}?)["']/i);
  const rob = h.match(/<meta[^>]+name=["']robots["'][^>]*content=["']([^"']{0,120})["']/i);
  const can = h.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']{0,400})["']/i);
  const types = [];
  for (const m of (h.match(/"@type"\s*:\s*"([^"]{1,40})"/g) || []).slice(0, 12)) {
    const v = m.split('"')[3]; if (v && !types.includes(v)) types.push(v);
  }
  const body = h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const imgs = body.match(/<img\b[^>]*>/gi) || [];
  const noalt = imgs.filter(i => !/\balt\s*=\s*["'][^"']+["']/i.test(i)).length;
  const links = body.match(/<a\b[^>]*href=["']([^"']+)["']/gi) || [];
  const ext = links.filter(l => /href=["']https?:\/\//i.test(l)).length;
  const words = (body.replace(/<[^>]+>/g, " ").match(/[\p{L}\p{N}]{2,}/gu) || []).length;
  const expired = /(expired|منتهي|انتهى العرض|منتهية)/i.test(body);
  const faq = /(الأسئلة الشائعة|أسئلة شائعة|frequently asked|FAQ)/i.test(body);
  const yr = new Date().getFullYear().toString();
  return {
    url, title: t ? t[1].replace(/\s+/g, " ").trim() : "", tl: t ? t[1].trim().length : 0,
    dl: d ? d[1].trim().length : 0, noindex: rob ? /noindex/i.test(rob[1]) : false,
    canonical: can ? can[1] : "", h1: (h.match(/<h1[\s>]/gi) || []).length, h2: (h.match(/<h2[\s>]/gi) || []).length,
    imgs: imgs.length, noalt, links: links.length, ext, words, expired, faq,
    schema: types.join(","), hasArticle: types.some(x => /^(Article|BlogPosting|NewsArticle)$/i.test(x)),
    currentYear: body.includes(yr),
  };
}

function score(pages) {
  const n = pages.length || 1;
  const P = f => pages.filter(f).length / n;
  const issues = [];
  const add = (id, sev, pct) => { if (pct > 0) issues.push({ id, sev, pct: +(pct * 100).toFixed(1) }); };
  add("noindex", "high", P(p => p.noindex));
  add("canon_missing", "med", P(p => !p.canonical));
  add("canon_other", "med", P(p => p.canonical && p.canonical.replace(/\/$/, "") !== p.url.replace(/\/$/, "")));
  add("title_len", "med", P(p => !(p.tl >= 30 && p.tl <= 60)));
  add("meta_len", "low", P(p => !(p.dl >= 70 && p.dl <= 160)));
  add("h1", "high", P(p => p.h1 !== 1));
  add("links_in", "med", P(p => p.links < 3));
  add("thin", "high", P(p => p.words < 500));
  add("short", "low", P(p => p.words >= 500 && p.words < 1000));
  add("no_h2", "med", P(p => p.h2 < 3));
  add("img_alt", "med", P(p => p.noalt > 0));
  add("img_none", "med", P(p => p.imgs === 0));
  add("schema", "high", P(p => !p.hasArticle));
  add("faq", "med", P(p => !p.faq));
  add("expired", "high", P(p => p.expired));
  add("old_year", "med", P(p => !p.currentYear));
  const W = { critical: 15, high: 8, med: 3, low: 1 };
  let pen = 0;
  for (const i of issues) { i.pen = +(W[i.sev] * Math.min(1, (i.pct / 100) / 0.30)).toFixed(1); pen += i.pen; }
  issues.sort((a, b) => b.pen - a.pen);
  return { score: +Math.max(0, 100 - pen).toFixed(1), issues };
}

async function sitemapUrls(base) {
  const out = new Set();
  for (const p of ["/sitemap.xml", "/sitemap_index.xml", "/wp-sitemap.xml"]) {
    const r = await get(base + p, 15000);
    if (!r.ok || !r.html.includes("<")) continue;
    const locs = (r.html.match(/<loc>\s*([^<\s]+)\s*<\/loc>/gi) || []).map(s => s.replace(/<\/?loc>/gi, "").trim().replace(/&amp;/g, "&"));
    const subs = locs.filter(l => /\.xml(\.gz)?$/i.test(l)).slice(0, 3);
    locs.filter(l => !/\.(xml|jpg|png|webp|gif|pdf)$/i.test(l)).forEach(l => out.add(l.split("#")[0]));
    for (const s of subs) {
      const r2 = await get(s, 20000);
      if (!r2.ok) continue;
      (r2.html.match(/<loc>\s*([^<\s]+)\s*<\/loc>/gi) || []).map(v => v.replace(/<\/?loc>/gi, "").trim().replace(/&amp;/g, "&"))
        .filter(l => !/\.(xml|jpg|png|webp|gif|pdf)$/i.test(l)).forEach(l => out.add(l.split("#")[0]));
    }
    if (out.size) break;
  }
  return [...out];
}

function sample(urls, base, limit) {
  const host = new URL(base).host;
  const same = urls.filter(u => { try { return new URL(u).host === host; } catch { return false; } });
  const secs = same.filter(u => new URL(u).pathname.split("/").filter(Boolean).length <= 1);
  const arts = same.filter(u => new URL(u).pathname.split("/").filter(Boolean).length > 1);
  const out = [base + "/"];
  for (const s of secs.slice(0, 5)) if (!out.includes(s)) out.push(s);
  const need = Math.max(0, limit - out.length);
  const step = Math.max(1, Math.floor(arts.length / Math.max(1, need)));
  for (let i = 0; i < arts.length && out.length < limit; i += step) if (!out.includes(arts[i])) out.push(arts[i]);
  return out;
}

async function pool(items, n, fn) {
  const res = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; res[k] = await fn(items[k]); } }));
  return res;
}

async function audit(domain) {
  const base = "https://" + domain.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const home = await get(base + "/");
  if (!home.ok) return { domain, fatal: "home did not load: " + (home.err || home.status) };
  const urls = await sitemapUrls(base);
  const urls2 = urls.length >= 5 ? urls : [base + "/", ...(home.html.match(/href=["']([^"'#]+)["']/gi) || []).map(x => x.replace(/^href=["']|["']$/g, "")).filter(h => h.startsWith("/") || h.includes(domain)).slice(0, 200).map(h => h.startsWith("http") ? h : base + h)];
  const list = sample(urls2, base, MAX_PAGES);
  const pages = [];
  await pool(list, CONC, async (u) => {
    const r = await get(u);
    if (r.ok && r.html) pages.push({ ...signals(r.html, r.url, base), status: r.status, ms: r.ms, bytes: r.bytes });
  });
  const s = score(pages);
  return { domain, pages: pages.length, sampled: list.length, sitemap_urls: urls.length, median_ms: pages.map(p => p.ms).sort((a, b) => a - b)[Math.floor(pages.length / 2)] || null, ...s };
}

const sites = (process.env.SITES || process.env.SITE_LIST || "").split(/[\s,]+/).filter(Boolean);
if (!sites.length) { console.log("no sites: set SITES or SITE_LIST"); process.exit(1); }
const out = [];
for (const d of sites) {
  const r = await audit(d);
  out.push(r);
  console.log(`${d} score=${r.score ?? "-"} pages=${r.pages ?? 0}/${r.sampled ?? 0} sitemap=${r.sitemap_urls ?? 0} ms=${r.median_ms ?? "-"} top=${(r.issues || [])[0] ? r.issues[0].id + " " + r.issues[0].pct + "%" : "-"}`);
}
fs.writeFileSync("results.json", JSON.stringify({ at: new Date().toISOString(), results: out }, null, 1));
