// Druckausgabe für Amazon KDP: das Archiv in drei Bänden, Format 6 × 9 Zoll.
//
// Warum drei Bände: Das Archiv umfasst rund 360.000 Wörter. Einspaltig im
// Taschenbuchformat wären das gut 1.000 Seiten, KDP druckt höchstens 828.
// Die Bände sind thematisch geschnitten (siehe VOLUMES) und nutzen dieselbe
// Teil-Zuordnung wie Website und A4-Buch (src/lib/parts.js).
//
// Satz: einspaltig, Blocksatz mit Silbentrennung, Schrift Source Serif 4 /
// Source Sans 3 (SIL Open Font License, Dateien in scripts/fonts, werden in
// das PDF eingebettet). Der Innenteil ist für Schwarzweißdruck ausgelegt; die
// wenigen Grautöne bleiben auch auf weißem oder cremefarbenem Papier lesbar.
// Emojis aus dem Blog werden im Druck weggelassen (Druckschriften haben dafür
// keine Zeichen).
//
// Ränder nach KDP-Vorgaben: Bundsteg 0,8 Zoll (gilt bis 700 Seiten), Außen-
// rand 0,5 Zoll, randabfallend wird nichts gedruckt. Seitenzahlen und
// Kolumnentitel stehen in den Seitenrandfeldern (@page-Randboxen, Chrome 131+).
//
// Ablauf je Band: Durchlauf 1 misst, auf welcher Seite jeder Teil und jeder
// Beitrag landet (unsichtbare Marken, Textauszug mit pdfjs-dist), Durchlauf 2
// setzt diese Seitenzahlen ins Inhaltsverzeichnis und prüft sie erneut.
// Danach entsteht der Umschlag (U4 + Rücken + U1) mit der Rückenbreite, die
// sich aus der tatsächlichen Seitenzahl ergibt.
//
// Aufruf:  node scripts/generate-book-kdp.mjs            (alle Bände)
//          BAND=2 node scripts/generate-book-kdp.mjs     (nur Band 2)
//          CHROME_PATH=/pfad/zu/chrome node scripts/...  (anderer Browser)
// Ausgabe: kdp/psycast-band-1-innenteil.pdf, kdp/psycast-band-1-umschlag.pdf, …

import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";
import { marked } from "marked";
import { classifyPart, PART_ORDER, PART_DESCRIPTIONS } from "../src/lib/parts.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const contentDir = path.join(root, "src/content/articles");
const fontDir = path.join(here, "fonts");
const outDir = path.join(root, "kdp");
const tmpDir = path.join(root, ".book-tmp");
mkdirSync(outDir, { recursive: true });
mkdirSync(tmpDir, { recursive: true });

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);
const CHROME_PATH = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!CHROME_PATH) throw new Error("Kein Chrome gefunden – bitte CHROME_PATH setzen.");

// ---------------------------------------------------------------------------
// Bände
// ---------------------------------------------------------------------------
const VOLUMES = [
  {
    nr: 1,
    title: "Aus der Praxis",
    subtitle: "Fallgeschichten, psychische Gesundheit und Beziehungen",
    parts: ["Fallgeschichten aus der Praxis", "Psychische Gesundheit & Krisen", "Beziehung, Bindung & Familie"],
    note:
      "Diagnostische Einschätzungen nach ICD in den Fallgeschichten geben die psychotherapeutische bzw. ärztliche Perspektive wieder und dienen der Aus- und Weiterbildung. Lebens- und Sozialberater:innen stellen keine Diagnosen; sie arbeiten bei Verdacht auf eine psychische Erkrankung mit Psychotherapie, Klinischer Psychologie und Medizin zusammen.",
    blurb:
      "Anonymisierte Fallgeschichten und Gesprächsanalysen aus Beratung, Supervision und Psychotherapie, dazu Grundlagen zu Belastung, Krise und Trauma sowie zu Bindung, Paarbeziehung und Familie.",
  },
  {
    nr: 2,
    title: "Haltung und Methoden",
    subtitle: "Menschenbild, Selbstmitgefühl, Mentaltraining und Werkzeuge",
    parts: ["Grundlagen & Menschenbild", "Selbstmitgefühl & innere Arbeit", "Mentaltraining, NLP & Coaching", "Methoden, Übungen & Tools"],
    blurb:
      "Das personzentrierte Menschenbild als Grundlage, Selbstmitgefühl und innere Arbeit mit praktischen Übungen, Mentaltraining, NLP und Hypnose sowie erprobte Werkzeuge für Einzel- und Gruppenarbeit.",
  },
  {
    nr: 3,
    title: "Beruf, Ausbildung und Gesellschaft",
    subtitle: "Lebensberatung, Praxisführung und Zeitfragen",
    parts: ["Lebensberatung & Ausbildung", "Unternehmensberatung, Marketing & KI", "Gesellschaft, Philosophie & Sonstiges"],
    blurb:
      "Berufsbild, rechtliche Grenzen und Ausbildung in der Lebens- und Sozialberatung, Supervision und Mediation, Selbstständigkeit, Marketing und künstliche Intelligenz in der Praxis, dazu philosophische und gesellschaftliche Perspektiven.",
  },
];

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
const TRIM_W = 6; // Zoll
const TRIM_H = 9;
const BLEED = 0.125;
const SPINE_PER_PAGE = 0.002252; // KDP, weißes Papier, Schwarzweiß (Zoll je Seite)
const MAX_PAGES = 700; // bis hierher reicht ein Bundsteg von 0,8 Zoll laut KDP

// ---------------------------------------------------------------------------
// Inhalte laden
// ---------------------------------------------------------------------------
function parseArticle(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const data = {};
  if (!m) return { data, body: raw };
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\"/g, '"');
    data[kv[1]] = v;
  }
  return { data, body: raw.slice(m[0].length) };
}

// Emojis und Bildzeichen tragen im Blog Stimmung, im Druck erscheinen sie als
// leere Kästchen. Pfeile (→) und typografische Zeichen bleiben erhalten.
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{2B00}-\u{2BFF}\u{1F1E6}-\u{1F1FF}\u{23E9}-\u{23FA}\u{231A}\u{231B}\u{2328}\u{24C2}\u{3030}\u{303D}]\u{FE0F}?|\u{FE0F}|\u{200D}|\u{20E3}/gu;
const stripEmoji = (s) => {
  const E = `(?:${EMOJI.source})+`;
  return s
    // öffnende Fett-/Kursivmarke direkt vor einem Emoji: Emoji samt Leerraum weg, Marke bleibt gültig
    .replace(new RegExp(`(^|[\\s(>„"])(\\*{2,3}|_{2})[ \\t]*${E}[ \\t]*`, "gmu"), "$1$2")
    // Emoji vor Satzzeichen: samt Leerraum davor weg
    .replace(new RegExp(`[ \\t]*${E}(?=[.,;:!?])`, "gu"), "")
    // Emoji als Trenner zwischen Zeichen: durch Leerzeichen ersetzen (sonst kleben Wörter/Marken)
    .replace(new RegExp(`(?<=\\S)${E}(?=[\\p{L}„"*])`, "gu"), " ")
    .replace(EMOJI, "")
    .replace(/[【]/g, "[").replace(/[】]/g, "]").replace(/[ \t]{2,}/g, " ");
};

function cleanTitle(t) {
  return stripEmoji(t).replace(/\s+/g, " ").trim();
}

const esc = (s) => (s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const articles = readdirSync(contentDir)
  .filter((f) => f.endsWith(".md"))
  .map((f) => {
    const { data, body } = parseArticle(readFileSync(path.join(contentDir, f), "utf8"));
    const title = cleanTitle(data.title ?? f);
    return {
      slug: f.replace(/\.md$/, ""),
      title,
      sortKey: title.replace(/^[^A-Za-zÄÖÜäöü0-9]+/, "").toLowerCase(),
      year: (data.publishDate ?? "").slice(0, 4),
      part: classifyPart(data.category ?? "", data.title ?? f),
      body,
    };
  });

const missing = PART_ORDER.filter((p) => !VOLUMES.some((v) => v.parts.includes(p)));
if (missing.length) throw new Error("Teile ohne Band: " + missing.join(", "));

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------
const fontUrl = (f) => pathToFileURL(path.join(fontDir, f)).href;
const fontFaces = [
  ["Source Serif 4", "source-serif-4", [400, 600, 700], ["normal", "italic"]],
  ["Source Sans 3", "source-sans-3", [400, 600], ["normal"]],
]
  .flatMap(([family, file, weights, styles]) =>
    weights.flatMap((w) =>
      styles.flatMap((st) =>
        ["latin", "latin-ext"].map(
          (sub) => `@font-face{font-family:"${family}";font-style:${st};font-weight:${w};font-display:block;
            src:url("${fontUrl(`${file}-${sub}-${w}-${st}.woff2`)}") format("woff2");
            unicode-range:${sub === "latin" ? "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD" : "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF"};}`,
        ),
      ),
    ),
  )
  .join("\n");

function interiorCss(vol, insideIn) {
  const outside = 0.5;
  return `
${fontFaces}
@page {
  size: ${TRIM_W}in ${TRIM_H}in;
  margin: 0.7in ${outside}in 0.75in ${insideIn}in;
  @bottom-center { content: counter(page); font: 8.5pt "Source Serif 4", serif; color: #333; }
}
@page :left {
  margin-left: ${outside}in; margin-right: ${insideIn}in;
  @top-left { content: "psycast · Band ${vol.nr}"; font: 7.5pt "Source Sans 3", sans-serif; letter-spacing: 1.2pt; text-transform: uppercase; color: #555; vertical-align: bottom; padding-bottom: 0.18in; }
}
@page :right {
  margin-left: ${insideIn}in; margin-right: ${outside}in;
  @top-right { content: "${vol.title}"; font: 7.5pt "Source Sans 3", sans-serif; letter-spacing: 1.2pt; text-transform: uppercase; color: #555; vertical-align: bottom; padding-bottom: 0.18in; }
}
@page plain {
  @bottom-center { content: none; }
  @top-left { content: none; }
  @top-right { content: none; }
}
* { box-sizing: border-box; }
html { font-family: "Source Serif 4", "DejaVu Serif", "Apple Symbols", serif; font-size: 10pt; color: #111; }
body { margin: 0; line-height: 1.42; font-kerning: normal; font-variant-numeric: oldstyle-nums proportional-nums;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }
p { margin: 0; }
.plain { page: plain; }
.recto { break-before: right; }
.newpage { break-before: page; }

/* Titelei */
.half-title { padding-top: 2.4in; text-align: center; }
.half-title .series { font: 600 8pt "Source Sans 3", sans-serif; letter-spacing: 3pt; text-transform: uppercase; color: #444; }
.half-title h1 { font-weight: 400; font-size: 22pt; margin: 0.18in 0 0; line-height: 1.2; }
.volumes { padding-top: 2.6in; font-size: 9pt; color: #333; }
.volumes h2 { font: 600 7.5pt "Source Sans 3", sans-serif; letter-spacing: 2pt; text-transform: uppercase; margin: 0 0 0.12in; color: #444; }
.volumes p { margin: 0 0 0.06in; }
.title-page { padding-top: 1.5in; text-align: center; }
.title-page .series { font: 600 8.5pt "Source Sans 3", sans-serif; letter-spacing: 3.2pt; text-transform: uppercase; color: #444; }
.title-page h1 { font-weight: 400; font-size: 28pt; line-height: 1.15; margin: 0.25in 0 0.15in; }
.title-page .sub { font-style: italic; font-size: 12.5pt; color: #333; margin: 0 auto; max-width: 3.8in; line-height: 1.35; }
.title-page .rule { width: 0.8in; height: 0.6pt; background: #111; margin: 0.4in auto; }
.title-page .author { font-size: 13pt; }
.title-page .pub { font: 600 8pt "Source Sans 3", sans-serif; letter-spacing: 2.4pt; text-transform: uppercase; color: #444; margin-top: 0.08in; }
.imprint { padding-top: 3.2in; font-size: 7.8pt; line-height: 1.5; color: #222; }
.imprint p { margin: 0 0 0.07in; }
.imprint .gap { margin-top: 0.16in; }
.preface h2, .toc h2, .about h2 { font-weight: 400; font-size: 17pt; margin: 0.5in 0 0.25in; }
.preface p, .about p { text-align: justify; hyphens: auto; margin: 0 0 0.09in; }
.preface .note { margin-top: 0.2in; padding-top: 0.08in; border-top: 0.5pt solid #999; font-size: 8.5pt; font-style: italic; }

/* Inhaltsverzeichnis */
.toc-part { margin: 0.16in 0 0.05in; display: flex; align-items: baseline; gap: 0.08in;
  font: 600 8.5pt "Source Sans 3", sans-serif; letter-spacing: 0.6pt; text-transform: uppercase; break-after: avoid; }
.toc-part .r { min-width: 0.36in; }
.toc-part .n { flex: 1 1 auto; }
.toc-list { list-style: none; margin: 0; padding: 0; }
.toc-list li { display: flex; align-items: baseline; gap: 0.06in; font-size: 8.6pt; line-height: 1.3; padding: 0.02in 0 0.02in 0.44in; break-inside: avoid; }
.toc-list .t { flex: 0 1 auto; }
.toc-list .d { flex: 1 1 auto; border-bottom: 0.5pt dotted #888; min-width: 0.15in; transform: translateY(-0.03in); }
.pn { font-variant-numeric: lining-nums tabular-nums; flex: 0 0 auto; }

/* Teil-Trennseiten */
.part { page: plain; break-before: right; break-after: page; padding-top: 2.2in; text-align: center; }
.part .r { font: 600 9pt "Source Sans 3", sans-serif; letter-spacing: 3.5pt; text-transform: uppercase; color: #444; }
.part h2 { font-weight: 400; font-size: 22pt; line-height: 1.2; margin: 0.18in auto 0.2in; max-width: 3.9in; }
.part .rule { width: 0.6in; height: 0.6pt; background: #111; margin: 0 auto 0.25in; }
.part .desc { font-size: 9.2pt; font-style: italic; color: #333; max-width: 3.6in; margin: 0 auto; line-height: 1.45; }
.part .count { font: 8pt "Source Sans 3", sans-serif; color: #555; margin-top: 0.2in; letter-spacing: 0.6pt; }

/* Beiträge */
.article + .article { margin-top: 0.34in; }
.art-head { break-inside: avoid; break-after: avoid; border-top: 1.2pt solid #111; padding-top: 0.08in; margin-bottom: 0.14in; }
.art-head .eyebrow { font: 600 6.8pt "Source Sans 3", sans-serif; letter-spacing: 1.4pt; text-transform: uppercase; color: #555; margin-bottom: 0.05in; }
.art-head h3 { font-weight: 600; font-size: 13.5pt; line-height: 1.22; margin: 0; hyphens: manual; }
.body { text-align: justify; hyphens: auto; -webkit-hyphens: auto; hyphenate-limit-chars: 6 3 3; orphans: 3; widows: 3; }
.body > :first-child { margin-top: 0; }
.body p { margin: 0 0 0.075in; }
.body h1, .body h2, .body h3, .body h4, .body h5, .body h6 {
  text-align: left; hyphens: manual; break-after: avoid; break-inside: avoid; line-height: 1.25; }
.body :is(h1,h2,h3,h4,h5,h6) + * { break-before: avoid; }
.body h1, .body h2 { font-size: 11pt; font-weight: 600; margin: 0.17in 0 0.06in; }
.body h3 { font-size: 10.4pt; font-weight: 600; margin: 0.15in 0 0.05in; }
.body h4 { font-size: 10pt; font-weight: 600; font-style: italic; margin: 0.12in 0 0.04in; }
.body h5, .body h6 { font-size: 10pt; font-weight: 400; font-style: italic; margin: 0.1in 0 0.03in; }
.body ul, .body ol { margin: 0 0 0.08in; padding-left: 0.2in; text-align: left; }
.body li { margin: 0 0 0.03in; break-inside: avoid; }
.body li > p { margin: 0 0 0.03in; }
.body ul { list-style: none; }
.body ul > li { position: relative; }
.body ul > li::before { content: "–"; position: absolute; left: -0.14in; color: #444; }
.body strong { font-weight: 600; }
.body a { color: inherit; text-decoration: none; }
.body .src { font-size: 7.6pt; color: #555; white-space: nowrap; }
.body blockquote { margin: 0.08in 0 0.1in 0.12in; padding-left: 0.12in; border-left: 1.2pt solid #999;
  font-style: italic; text-align: left; break-inside: avoid; }
.body blockquote p:last-child { margin-bottom: 0; }
.body hr { border: none; text-align: center; margin: 0.12in 0; height: 0.16in; }
.body hr::after { content: "· · ·"; letter-spacing: 3pt; color: #555; font-size: 9pt; }
.body table { width: 100%; border-collapse: collapse; margin: 0.08in 0 0.12in; font-size: 8pt; text-align: left; break-inside: avoid; }
.body th, .body td { border-bottom: 0.5pt solid #999; padding: 0.03in 0.05in; vertical-align: top; }
.body th { font-weight: 600; border-bottom: 1pt solid #111; }
.body pre { white-space: pre-wrap; font-size: 8pt; text-align: left; }
/* Nichts darf breiter als der Satzspiegel werden – sonst verkleinert Chrome den ganzen Band. */
.body, .body * { overflow-wrap: anywhere; max-width: 100%; }
.body table { table-layout: fixed; }
.body img, .body svg, .body iframe { max-width: 100%; height: auto; }
.body code { font-family: inherit; }

/* Über den Autor */
.about { break-before: right; }

/* Unsichtbare Messmarken (Monospace ohne Ligaturen, damit pdfjs sie findet) */
.mk { position: absolute; font: 1px "Courier New", monospace; color: #fff; white-space: nowrap; font-variant-ligatures: none; }
`;
}

// Quellenangaben aus KI-Recherchen stehen im Blog als nackte Domain-Links
// („[gwg-ev.org](http://gwg-ev.org)“). Im Druck werden sie als kleine,
// eingeklammerte Quellenhinweise gesetzt, damit sie nicht wie Fließtext wirken.
// Spaltenbreiten nach Inhalt: Textmenge je Spalte, mindestens so breit wie das längste Wort (8 pt, Satzspiegel 4,7 Zoll).
function fitTables(html) {
  return html.replace(/<table>([\s\S]*?)<\/table>/g, (m, inner) => {
    const rows = [...inner.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((r) =>
      [...r[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((c) => c[1].replace(/<br\s*\/?>/g, " \n ").replace(/<[^>]+>/g, "").replace(/&\w+;/g, "x")));
    const n = Math.max(...rows.map((r) => r.length));
    const cols = Array.from({ length: n }, (_, i) => rows.map((r) => r[i] ?? ""));
    const word = cols.map((c) => Math.min(1.3, 0.12 + 0.062 * Math.max(...c.flatMap((t) => t.split(/[\s\/–-]+/).map((w) => w.length)))));
    const load = cols.map((c) => Math.sqrt(c.reduce((x, t) => x + t.length, 1)));
    const need = word.reduce((x, y) => x + y, 0), rest = Math.max(0, 4.7 - need), sum = load.reduce((x, y) => x + y, 0);
    const w = word.map((x, i) => x + (rest * load[i]) / sum), total = w.reduce((x, y) => x + y, 0);
    return `<table><colgroup>${w.map((x) => `<col style="width:${((100 * x) / total).toFixed(1)}%">`).join("")}</colgroup>${inner}</table>`;
  });
}

function printLinks(html) {
  // Auf Papier sind Links unsichtbar: Adresse bei Belegen (Jahreszahl, „Quelle“) und bei der Psychotherapie-Liste mitdrucken.
  html = html.replace(/<a href="https:\/\/(doi\.org\/[^"]+)">([^<]*\d{4}[a-z]?)<\/a>/g, (m, u, t) => /10\.\d{4}/.test(t) ? t : `${t}, ${u.replace(/[\/.]/g, "$&<wbr>")}`);
  html = html.replace(/<a href="https:\/\/([^"]+)">Quelle<\/a>/g, "$1");
  html = html.replace(/<a href="https:\/\/(psychotherapie\.ehealth\.gv\.at)\/?">([^<]*)<\/a>/g, (m, u, t) => (t === u ? m : `${t} (${u})`));
  return html.replace(/<a href="https?:\/\/([^"\/]+)\/?">\1<\/a>/g, '<span class="src">($1)</span>');
}

function articleHtml(a, part, id) {
  const html = fitTables(printLinks(marked.parse(stripEmoji(a.body || ""))));
  return `<section class="article">
  <div class="art-head"><span class="mk">§A${id}§</span>
    <p class="eyebrow">Teil ${part.roman} · ${esc(part.name)}${a.year ? ` · ${a.year}` : ""}</p>
    <h3>${esc(a.title)}</h3>
  </div>
  <div class="body">${html}</div>
</section>`;
}

function buildInterior(vol, parts, pageNo, insideIn) {
  const totalArticles = parts.reduce((n, p) => n + p.articles.length, 0);
  const others = VOLUMES.map((v) => `<p>Band ${v.nr}: ${esc(v.title)}</p>`).join("");
  const toc = parts
    .map(
      (p) => `<div class="toc-part"><span class="r">${p.roman}</span><span class="n">${esc(p.name)}</span><span class="pn">${pageNo.get(`P${p.idx}`) ?? "000"}</span></div>
<ul class="toc-list">${p.articles
        .map((a) => `<li><span class="t">${esc(a.title)}</span><span class="d"></span><span class="pn">${pageNo.get(`A${a.id}`) ?? "000"}</span></li>`)
        .join("")}</ul>`,
    )
    .join("\n");
  const body = parts
    .map(
      (p) => `<section class="part"><span class="mk">§P${p.idx}§</span>
  <div class="r">Teil ${p.roman}</div><h2>${esc(p.name)}</h2><div class="rule"></div>
  <p class="desc">${esc(PART_DESCRIPTIONS[p.name] ?? "")}</p>
  <p class="count">${p.articles.length} Beiträge</p></section>
${p.articles.map((a) => articleHtml(a, p, a.id)).join("\n")}`,
    )
    .join("\n");
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>psycast Band ${vol.nr}</title>
<style>${interiorCss(vol, insideIn)}</style></head><body>
<section class="plain half-title"><div class="series">psycast · Band ${vol.nr}</div><h1>${esc(vol.title)}</h1></section>
<section class="plain newpage volumes"><h2>Das Archiv-Buch in drei Bänden</h2>${others}</section>
<section class="plain recto title-page">
  <div class="series">psycast · Das Archiv-Buch · Band ${vol.nr}</div>
  <h1>${esc(vol.title)}</h1>
  <p class="sub">${esc(vol.subtitle)}</p>
  <div class="rule"></div>
  <div class="author">Thomas Laggner</div>
  <div class="pub">Counselorakademie</div>
</section>
<section class="plain newpage imprint">
  <p>Thomas Laggner: psycast. Das Archiv-Buch, Band ${vol.nr}: ${esc(vol.title)}</p>
  <p>© ${new Date().getFullYear()} Thomas Laggner. Alle Rechte vorbehalten.</p>
  <p class="gap">Thomas Laggner, Wiener Straße 17/2, 2442 Unterwaltersdorf, Österreich<br>office@thomaslaggner.at · www.thomaslaggner.at</p>
  <p class="gap">Die Beiträge erschienen zuerst im Blog der ABC-Counselorakademie (counselorakademie.com) und sind im psycast-Archiv gesichert. Für diese Ausgabe wurden sie thematisch neu geordnet, sprachlich durchgesehen und gesundheitsbezogene Aussagen mit dem Forschungsstand von Dezember 2026 abgeglichen.</p>
  <p>Fallgeschichten sind anonymisiert; Namen und Details wurden verändert.</p>
  <p class="gap">Die Inhalte dienen der Information, Reflexion und Weiterbildung. Sie ersetzen keine Psychotherapie, ärztliche Behandlung, Diagnostik oder Krisenhilfe. In akuten Krisen: Telefonseelsorge 142 (kostenlos, rund um die Uhr), Rettung 144.</p>
  <p class="gap">Gesetzt aus der Source Serif 4 und der Source Sans 3 (SIL Open Font License).</p>
</section>
<section class="plain recto preface">
  <h2>Über dieses Buch</h2>
  <p>Über mehrere Jahre sind im Blog der Counselorakademie Beiträge aus der täglichen Arbeit in Beratung, Psychotherapie, Supervision, Mediation und Ausbildung entstanden. Das psycast-Archiv sichert sie dauerhaft. Für das Buch wurden sie aus den ursprünglichen Blog-Kategorien in zehn thematische Teile überführt und auf drei Bände verteilt.</p>
  <p>Dieser Band enthält ${totalArticles} Beiträge in ${parts.length} Teilen: ${esc(vol.blurb)}</p>
  <p>Die Beiträge stehen innerhalb jedes Teils alphabetisch und lassen sich einzeln lesen. Die Jahreszahl im Kopf jedes Beitrags nennt das Jahr der Erstveröffentlichung.</p>
  ${vol.note ? `<p>${esc(vol.note)}</p>` : ""}
  <p class="note">Gesundheitsbezogene Aussagen wurden für diese Ausgabe mit Übersichtsarbeiten und Primärquellen abgeglichen; wo die Studienlage unsicher ist, steht das im Text.</p>
</section>
<section class="plain recto toc"><h2>Inhalt</h2>${toc}</section>
${body}
<section class="plain about"><h2>Über den Autor</h2>
  <p>Thomas Laggner ist eingetragener Psychotherapeut (personzentrierter Ansatz), eingetragener Mediator, Supervisor sowie Lebens- und Sozialberater und Unternehmensberater in Niederösterreich. Seit mehr als dreißig Jahren begleitet er Menschen in Beratung, Therapie und Ausbildung.</p>
  <p>2012 gründete er die ABC-Counselorakademie, die heute als eigenständiger Verein Lehrgänge in Mediation und Supervision anbietet. Seine Praxis führt er in Unterwaltersdorf.</p>
</section>
</body></html>`;
}

// ---------------------------------------------------------------------------
// Rendern und Messen
// ---------------------------------------------------------------------------
let browser;
async function getBrowser() {
  if (!browser) {
    browser = await puppeteer.launch({ executablePath: CHROME_PATH, headless: true, protocolTimeout: 0, args: ["--no-sandbox"] });
  }
  return browser;
}

async function renderPdf(html, name, opts = {}) {
  const htmlPath = path.join(tmpDir, `${name}.html`);
  const pdfPath = opts.out ?? path.join(tmpDir, `${name}.pdf`);
  writeFileSync(htmlPath, html, "utf8");
  const b = await getBrowser();
  const page = await b.newPage();
  page.setDefaultTimeout(0);
  await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "networkidle0", timeout: 0 });
  await page.evaluate(() => document.fonts.ready);
  // Messung: Ragt etwas über den Satzspiegel hinaus, verkleinert Chrome beim Drucken
  // den ganzen Band. Dann abbrechen statt ein zu klein gesetztes PDF zu liefern.
  await page.emulateMediaType("print");
  const zuBreit = await page.evaluate(() => {
    const out = [];
    for (const body of document.querySelectorAll(".body")) {
      const r = body.getBoundingClientRect().right + 1;
      for (const el of body.querySelectorAll("*")) {
        if (el.getBoundingClientRect().right > r) { out.push(`${el.tagName}: ${(el.textContent || "").trim().slice(0, 60)}`); break; }
      }
    }
    return out;
  });
  if (zuBreit.length) throw new Error(`Inhalt breiter als der Satzspiegel (${zuBreit.length}):\n` + zuBreit.slice(0, 10).join("\n"));
  await page.pdf({ path: pdfPath, timeout: 0, printBackground: true, preferCSSPageSize: true, tagged: true, ...opts.pdf });
  await page.close();
  return pdfPath;
}

async function measure(pdfPath) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(pdfPath)), verbosity: 0 }).promise;
  const pageNo = new Map();
  for (let i = 1; i <= doc.numPages; i++) {
    const text = (await (await doc.getPage(i)).getTextContent()).items.map((it) => it.str).join("");
    for (const m of text.matchAll(/§([AP]\d+)§/g)) if (!pageNo.has(m[1])) pageNo.set(m[1], i);
  }
  return { pageNo, numPages: doc.numPages };
}

// ---------------------------------------------------------------------------
// Umschlag (randabfallend: U4 | Rücken | U1)
// ---------------------------------------------------------------------------
function coverHtml(vol, parts, numPages) {
  const spine = numPages * SPINE_PER_PAGE;
  const W = 2 * TRIM_W + spine + 2 * BLEED;
  const H = TRIM_H + 2 * BLEED;
  const spineText = numPages >= 100; // KDP: Rückentext erst ab 79 Seiten, darunter zu schmal
  const partList = parts.map((p) => `<li><span>${p.roman}</span>${esc(p.name)}</li>`).join("");
  return {
    W,
    H,
    spine,
    html: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>
${fontFaces}
@page { size: ${W}in ${H}in; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { width: ${W}in; height: ${H}in; font-family: "Source Serif 4", serif; color: #f4f1e9;
  -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.wrap { position: relative; width: 100%; height: 100%; overflow: hidden;
  background: radial-gradient(3.4in 3.4in at ${BLEED + TRIM_W + spine + 4.6}in 7.4in, rgba(184,122,91,.32), transparent 70%),
              linear-gradient(160deg, #12332e 0%, #1b4a42 50%, #2f6f68 100%); }
.panel { position: absolute; top: ${BLEED}in; height: ${TRIM_H}in; width: ${TRIM_W}in; padding: 0.75in 0.6in 0.6in; }
.back { left: ${BLEED}in; }
.front { left: ${BLEED + TRIM_W + spine}in; }
.spine { position: absolute; top: 0; left: ${BLEED + TRIM_W}in; width: ${spine}in; height: 100%;
  background: #b87a5b; display: flex; align-items: center; justify-content: center; }
.spine-text { transform: rotate(90deg); white-space: nowrap; font-size: ${Math.min(10, spine * 72 * 0.42).toFixed(1)}pt; color: #fff; letter-spacing: 0.8pt; }
.spine-text b { font-weight: 600; }
.eyebrow { font: 600 7.6pt "Source Sans 3", sans-serif; letter-spacing: 3pt; text-transform: uppercase; color: rgba(244,241,233,.85); }
.rule { width: 0.9in; height: 2pt; background: #d99a76; margin: 0.12in 0 0.42in; }
.front h1 { font-weight: 400; font-size: 46pt; line-height: 1; letter-spacing: -1pt; color: #fff; }
.front .band { font: 600 10pt "Source Sans 3", sans-serif; letter-spacing: 3pt; text-transform: uppercase; color: #e9c9b4; margin: 0.32in 0 0.1in; }
.front h2 { font-weight: 400; font-size: 22pt; line-height: 1.15; color: #fff; }
.front .sub { font-style: italic; font-size: 11.5pt; line-height: 1.4; color: #e9c9b4; margin-top: 0.16in; max-width: 4.3in; }
.front .foot { position: absolute; left: 0.6in; right: 0.6in; bottom: 0.6in; border-top: 0.6pt solid rgba(244,241,233,.35); padding-top: 0.14in; }
.front .author { font-size: 14pt; color: #fff; }
.front .pub { font: 600 7.6pt "Source Sans 3", sans-serif; letter-spacing: 2.4pt; text-transform: uppercase; color: rgba(244,241,233,.8); margin-top: 0.04in; }
.motif { position: absolute; right: -1.3in; bottom: -1.5in; width: 5.6in; height: 5.6in; border-radius: 50%; border: 1.6pt solid rgba(244,241,233,.18); }
.motif::before, .motif::after { content: ""; position: absolute; border-radius: 50%; border: 1.6pt solid rgba(244,241,233,.14); }
.motif::before { inset: 0.65in; } .motif::after { inset: 1.3in; border-color: rgba(217,154,118,.5); }
.back .lead { font-style: italic; font-size: 12.5pt; line-height: 1.45; color: #fff; margin-bottom: 0.2in; }
.back .txt { font-size: 9.6pt; line-height: 1.55; color: rgba(244,241,233,.92); margin-bottom: 0.14in; }
.back .lt { font: 600 7pt "Source Sans 3", sans-serif; letter-spacing: 2pt; text-transform: uppercase; color: #e9c9b4; margin: 0.18in 0 0.08in; }
.back ul { list-style: none; }
.back li { font-size: 9.4pt; line-height: 1.45; margin-bottom: 0.04in; padding-left: 0.32in; position: relative; }
.back li span { position: absolute; left: 0; color: #d99a76; font: 600 8pt "Source Sans 3", sans-serif; top: 0.02in; }
.back .note { position: absolute; left: 0.6in; bottom: 0.6in; width: 2.9in; font-size: 7.4pt; line-height: 1.45; color: rgba(244,241,233,.75); }
/* Freifläche für den Barcode, den KDP unten rechts auf der Rückseite einsetzt */
.barcode-zone { position: absolute; right: 0.25in; bottom: 0.25in; width: 2.1in; height: 1.3in; }
</style></head><body><div class="wrap">
<div class="panel back">
  <p class="eyebrow">psycast · Das Archiv-Buch</p><div class="rule"></div>
  <p class="lead">Ein Nachschlagewerk aus der täglichen Praxis von Beratung und Psychotherapie, gesammelt, geordnet und durchgesehen.</p>
  <p class="txt">${esc(vol.blurb)}</p>
  <p class="txt">Gedacht für Lebens- und Sozialberatung, Psychotherapie, Supervision, Mediation und Coaching: zum Nachschlagen, zum Vorbereiten, zum Weiterdenken.</p>
  <p class="lt">In diesem Band</p><ul>${partList}</ul>
  <p class="note">Die Inhalte dienen Information, Reflexion und Weiterbildung. Sie ersetzen keine Psychotherapie, ärztliche Behandlung oder Krisenhilfe.</p>
  <div class="barcode-zone"></div>
</div>
<div class="spine">${spineText ? `<div class="spine-text"><b>psycast</b> · Band ${vol.nr} · ${esc(vol.title)} · Thomas Laggner</div>` : ""}</div>
<div class="panel front"><div class="motif"></div>
  <p class="eyebrow">Counselorakademie · Archivausgabe</p><div class="rule"></div>
  <h1>psycast</h1>
  <p class="band">Band ${vol.nr}</p>
  <h2>${esc(vol.title)}</h2>
  <p class="sub">${esc(vol.subtitle)}</p>
  <div class="foot"><div class="author">Thomas Laggner</div><div class="pub">Counselorakademie</div></div>
</div>
</div></body></html>`,
  };
}

// ---------------------------------------------------------------------------
// Ablauf
// ---------------------------------------------------------------------------
const only = process.env.BAND ? Number(process.env.BAND) : null;
const report = [];
let partIdx = 0;
let artId = 0;
for (const vol of VOLUMES) {
  const parts = vol.parts.map((name) => {
    const idx = partIdx++;
    const list = articles
      .filter((a) => a.part === name)
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey, "de"))
      .map((a) => ({ ...a, id: artId++ }));
    return { name, idx, roman: ROMAN[PART_ORDER.indexOf(name)], articles: list };
  });
  if (only && vol.nr !== only) continue;
  const inside = 0.8;
  console.log(`Band ${vol.nr}: ${parts.reduce((n, p) => n + p.articles.length, 0)} Beiträge – Durchlauf 1 …`);
  const pass1 = await renderPdf(buildInterior(vol, parts, new Map(), inside), `kdp-band-${vol.nr}-pass1`);
  const m1 = await measure(pass1);
  console.log(`  ${m1.numPages} Seiten, ${m1.pageNo.size} Marken gefunden – Durchlauf 2 …`);
  const out = path.join(outDir, `psycast-band-${vol.nr}-innenteil.pdf`);
  await renderPdf(buildInterior(vol, parts, m1.pageNo, inside), `kdp-band-${vol.nr}`, { out });
  const m2 = await measure(out);
  const expected = parts.length + parts.reduce((n, p) => n + p.articles.length, 0);
  const moved = [...m1.pageNo].filter(([k, v]) => m2.pageNo.get(k) !== v).length;
  if (m2.numPages > MAX_PAGES) throw new Error(`Band ${vol.nr}: ${m2.numPages} Seiten – Bundsteg für über ${MAX_PAGES} Seiten zu klein.`);
  // KDP verlangt eine gerade Seitenzahl nicht, rundet aber auf; die Rückenbreite folgt der PDF-Seitenzahl.
  const cover = coverHtml(vol, parts, m2.numPages);
  const coverOut = path.join(outDir, `psycast-band-${vol.nr}-umschlag.pdf`);
  await renderPdf(cover.html, `kdp-band-${vol.nr}-umschlag`, { out: coverOut });
  report.push({
    band: vol.nr,
    titel: vol.title,
    beitraege: expected - parts.length,
    seiten: m2.numPages,
    marken: `${m2.pageNo.size}/${expected}`,
    tocAbweichungen: moved,
    umschlag: `${cover.W.toFixed(3)} × ${cover.H.toFixed(3)} Zoll, Rücken ${cover.spine.toFixed(3)} Zoll`,
  });
}
await browser?.close();
console.table(report);
writeFileSync(path.join(outDir, "bericht.json"), JSON.stringify(report, null, 2));
for (const r of report) {
  if (r.tocAbweichungen) console.warn(`Achtung Band ${r.band}: ${r.tocAbweichungen} Seitenzahlen haben sich im zweiten Durchlauf verschoben.`);
  if (!r.marken.startsWith(r.marken.split("/")[1])) console.warn(`Achtung Band ${r.band}: nicht alle Marken gefunden (${r.marken}).`);
}
