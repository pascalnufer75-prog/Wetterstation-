/* Wetterstation – Live-Bild vom Haus, Wind-Kompass und Prognose */
"use strict";

const DEFAULT_LAT = 46.8, DEFAULT_LON = 8.2;  // Schweiz, nur für den Sonnenstand solange kein Standort gesetzt ist

// ====================================================================== Sonnenstand
function sunElevation(ms, lat, lon) {
  const rad = Math.PI / 180, d = ms / 86400000 - 10957.5;  // Tage seit J2000
  const g = (357.529 + 0.98560028 * d) * rad;
  const L = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const e = (23.439 - 0.00000036 * d) * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const h = (gmst * 15 + lon) * rad - ra;
  return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(h)) / rad;
}

// ====================================================================== Wetterlage aus den Messwerten
let FC = { nowCode: null, dayMax: null, nightMin: null };  // aus der Prognose (für Nächte und die Tageszeile)

function weatherState(c, s, recentRain) {
  const lat = +s.latitude || DEFAULT_LAT, lon = +s.longitude || DEFAULT_LON;
  const t = c.ts ? c.ts * 1000 : Date.now();
  const elev = sunElevation(t, lat, lon);
  const night = elev < -4, dusk = !night && elev < 4;
  const raining = (c.rain_rate || 0) > 0 || recentRain > 0;
  const snow = raining && c.temp_out !== undefined && c.temp_out <= 1;
  let fog = (c.hum_out || 0) >= 97 && c.dewpoint !== undefined && c.temp_out - c.dewpoint < 0.8;
  // Bewölkung: gemessene Strahlung im Vergleich zum klaren Himmel (nur tagsüber aussagekräftig),
  // nachts aus dem Wettercode der Prognose für die aktuelle Stunde
  let cloud = null;
  if (c.solar !== undefined && elev > 8) {
    const clear = 1000 * Math.pow(Math.sin(elev * Math.PI / 180), 1.15) * 0.92;
    cloud = Math.max(0, Math.min(1, 1 - c.solar / clear));
  } else if (FC.nowCode !== null) {
    const k = FC.nowCode;
    cloud = k <= 1 ? 0.1 : k === 2 ? 0.5 : k === 3 ? 0.9 : k === 45 || k === 48 ? 0.8 : 0.85;
    if ((k === 45 || k === 48) && (c.hum_out || 0) >= 94) fog = true;
  }
  if (raining) cloud = Math.max(cloud ?? 0, 0.85);
  const rate = c.rain_rate || (recentRain > 0 ? 1 : 0);
  let phrase = null;
  if (snow) phrase = rate > 2 ? "es schneit stark" : "es schneit";
  else if (raining) phrase = rate >= 8 ? "es regnet stark" : rate >= 2 ? "es regnet" : "es regnet leicht";
  else if (fog) phrase = "neblig";
  else if (cloud !== null) phrase = cloud < 0.2 ? (night ? "klar" : "sonnig") : cloud < 0.5 ? "leicht bewölkt" : cloud < 0.8 ? "bewölkt" : "bedeckt";
  const notes = [];
  if ((c.wind_gust || 0) >= 60) notes.push("stürmisch");
  else if ((c.wind_speed || 0) >= 25) notes.push("windig");
  if (c.temp_out !== undefined && c.temp_out < 0 && !snow) notes.push("Frost");
  const text = phrase ? phrase[0].toUpperCase() + phrase.slice(1) : night ? "Nacht" : "–";
  return { elev, night, dusk, raining, snow, fog, cloud, rate, phrase, notes, text, frost: (c.temp_out ?? 5) < 0 };
}

// ====================================================================== Illustration des Hauses
const scene = { st: null, c: {}, parts: [], raf: null, last: 0, built: false };

// Bilder des Hauses je nach Tageszeit (Mond, Sterne und Fensterlicht sind gemalt)
const ART = {
  tag: ["img/haus-tag.jpg", "img/haus-tag-hoch.jpg"], morgen: ["img/haus-morgen.jpg", "img/haus-morgen-hoch.jpg"], abend: ["img/haus-abend.jpg", "img/haus-abend-hoch.jpg"],
  nacht: ["img/haus-nacht.jpg", "img/haus-nacht-hoch.jpg"],   // quer, hoch (für schmale Bildschirme)
  // Wetterbilder haben Vorrang vor der Tageszeit (nur Hochformat, am Computer zugeschnitten)
  nebel: ["img/haus-nebel.jpg"], schnee: ["img/haus-schnee.jpg"], regen: ["img/haus-regen.jpg"],
};
// Bilder für andere Jahreszeiten (fehlt eines, erscheint das Herbstbild oben)
const ART_SEASON = {
  fruehling: { tag: ["img/fruehling-tag-hoch.jpg", "img/fruehling-tag-hoch.jpg"], morgen: ["img/fruehling-morgen-hoch.jpg", "img/fruehling-morgen-hoch.jpg"] },
  sommer: { tag: ["img/sommer-tag-hoch.jpg", "img/sommer-tag-hoch.jpg"] },
  winter: {},
};
// Echte Fotos vom Haus (liegen auf weitgereist.ch/jura). Fehlt eines, erscheint automatisch das gemalte Bild.
const REAL_BASE = "https://weitgereist.ch/jura/wp-content/themes/jurahuettli/assets/img/";
const REAL = {
  schneeDicht: ["winter"],                                 // viel Schnee, sonnig
  schneeDuenn: ["haus-winter"],                            // wenig Schnee, Raureif
  schneeTrueb: ["schneefall"],                             // Schnee, bewölkt (auch bei leichtem Schneefall)
  schnee: ["schneefall"],                                  // es schneit
  winterKalt: ["haus-winter", "winter-3"],                 // Frost, kein Schnee
  winterMild: ["winter-2", "winter-3"],
  winterTrueb: ["winter-2"],                               // bewölkt
  sommer: ["sommer", "sommer-2"],
  sommerTrueb: ["sommer-3"],
  herbst: ["haus-schnee"],
  // Frühling: noch kein Foto, dort gilt das gemalte Bild
};
const realFailed = new Set();   // Fotos, die nicht laden (dann nicht bei jedem Update neu versuchen)

/* Schneedecke schätzen (keine Schneehöhen-Messung): Niederschlag bei Tagesmittel unter ca. 2 °C zählt als Schnee,
   bei Plusgraden schmilzt die Decke (ca. 2.5 mm Wasser je Grad und Tag). Aus den Messwerten der letzten Wochen gerechnet. */
const SNOW = { swe: 0, at: 0, busy: false };
const CATCH = 1.6;   // Eichung: 2.1.2027 lagen laut bergfex 15-20 cm; die Messwerte ergaben nur ca. 10 mm Schneewasser (Regenmesser fängt Schnee schlecht auf)
function ensureSnow() {
  if (SNOW.busy || Date.now() - SNOW.at < 30 * 60e3 || typeof StaticBackend === "undefined" || !StaticBackend.DATA_URL) return;
  SNOW.busy = true;
  (async () => {
    try {
      const base = StaticBackend.DATA_URL;
      const idx = await (await fetch(base + "index.json")).json();
      const days = {};
      for (const m of (idx.months || []).slice(-2)) {
        const txt = await (await fetch(`${base}${m}.csv`)).text();
        const L = txt.trim().split("\n"), h = L[0].split(",");
        const iT = h.indexOf("temp_out"), iR = h.indexOf("rain_day"), iS = h.indexOf("ts");
        for (const l of L.slice(1)) {
          const c = l.split(","), t = parseFloat(c[iT]), r = parseFloat(c[iR]);
          const k = new Date(c[iS] * 1000).toLocaleDateString("sv-SE", { timeZone: "Europe/Zurich" });
          const d = days[k] || (days[k] = { rd: 0, s: 0, n: 0 });
          if (!isNaN(r)) d.rd = Math.max(d.rd, r);
          if (!isNaN(t)) { d.s += t; d.n++; }
        }
      }
      let swe = 0;
      for (const k of Object.keys(days).sort()) {
        const d = days[k]; if (!d.n) continue;
        const tm = d.s / d.n, f = Math.max(0, Math.min(1, (2 - tm) / 2.5));
        swe += d.rd * f * CATCH;
        swe = Math.max(0, swe - Math.max(0, tm) * 2.5);
      }
      SNOW.swe = swe; SNOW.at = Date.now();
      if (scene.st) updateHouseArt(scene.st, scene.c);
    } catch (e) { SNOW.at = Date.now() - 25 * 60e3; /* in 5 Minuten nochmals */ }
    SNOW.busy = false;
  })();
}

function realArt(st, now, phase) {
  ensureSnow();
  if (phase === "nacht" || (!st.snow && (st.raining || st.fog))) return null;   // Regen, Nebel und Nacht sind gemalt
  const day = Math.floor(now / 864e5), pick = (a) => a[day % a.length];
  const trueb = (st.cloud ?? 0) >= 0.6, seas = season(now);
  const liegt = SNOW.swe >= 6;   // ab ca. 6 mm Schneewasser (einige cm) gilt: Schnee liegt
  let set = null;
  if (st.snow) set = REAL.schnee;
  else if (liegt) set = trueb ? REAL.schneeTrueb : SNOW.swe >= 15 ? REAL.schneeDicht : REAL.schneeDuenn;
  else if (seas === "winter") set = trueb ? REAL.winterTrueb : st.frost ? REAL.winterKalt : REAL.winterMild;
  else if (seas === "sommer") set = trueb ? REAL.sommerTrueb : REAL.sommer;
  else if (seas === "herbst") set = REAL.herbst;
  const url = set ? REAL_BASE + pick(set) + ".jpg" : null;
  return url && !realFailed.has(url) ? url : null;
}
const season = (d) => { const m = d.getMonth(); return m >= 2 && m <= 4 ? "fruehling" : m <= 7 && m >= 5 ? "sommer" : m >= 8 && m <= 10 ? "herbst" : "winter"; };
const weatherArt = (st) => st.snow ? "schnee" : st.raining ? "regen" : st.fog ? "nebel" : null;
const artPhase = (st, now) => st.elev < -6 ? "nacht" : st.elev < 10 ? (now.getHours() < 12 ? "morgen" : "abend") : "tag";
function artSrc(phase, now = new Date()) {
  // Fehlt Morgen/Abend einer Jahreszeit, passt deren Tagbild besser als das Herbstbild
  const S = ART_SEASON[season(now)] || {};
  const set = S[phase] || ((phase === "morgen" || phase === "abend") && S.tag) || ART[phase];
  const box = document.getElementById("sceneCard");
  const tall = box && box.clientWidth < box.clientHeight * 0.85;
  return tall && set[1] ? set[1] : set[0];
}

function updateHouseArt(st, c) {
  const box = document.getElementById("art");
  if (!box) return;
  const now = c.ts ? new Date(c.ts * 1000) : new Date();
  const phase = artPhase(st, now), wx = weatherArt(st), fallback = artSrc(wx || phase, now), real = realArt(st, now, phase), src = real || fallback;
  const cur = box.querySelector("img.on");
  if ((!cur || cur.getAttribute("src") !== src) && box.dataset.loading !== src) {
    box.dataset.loading = src;
    const img = new Image();
    img.alt = "Das Haus in Les Prés-d'Orvin";
    img.className = "art-img" + (src.includes("hoch") ? " tall" : "") + (wx ? " wx" : "");
    img.onerror = () => { if (real && src === real) realFailed.add(real); if (src !== fallback) { box.dataset.loading = fallback; img.src = fallback; } else delete box.dataset.loading; };
    img.onload = () => {
      if (img.naturalHeight > img.naturalWidth * 1.1) img.classList.add("tall");
      box.appendChild(img);
      requestAnimationFrame(() => requestAnimationFrame(() => img.classList.add("on")));   // sanft überblenden
      box.querySelectorAll("img").forEach((o) => { if (o !== img) { o.classList.remove("on"); setTimeout(() => o.remove(), 1800); } });
      delete box.dataset.loading;
      applyArtFilter(st);
    };
    img.src = src;
  }
  document.getElementById("sceneCard").dataset.phase = phase;
  // Wetter über dem Bild: Wolken, Regen, Nebel, Schnee, Frost
  const k = st.cloud ?? 0;
  const clouds = document.getElementById("ovClouds");
  clouds.style.opacity = wx ? 0 : (k * (phase === "nacht" ? 0.45 : 0.9)).toFixed(2);
  clouds.classList.toggle("dark", st.raining || k > 0.85 || phase === "nacht");
  document.getElementById("ovFog").style.opacity = 0;    // Nebel, Schnee und Regen sind gemalt
  document.getElementById("ovSnow").style.opacity = 0;
  document.getElementById("sceneCard").classList.toggle("frost", st.frost);
  document.getElementById("sceneCard").classList.toggle("fog", st.fog);
  applyArtFilter(st);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", { tag: "#2f7fd6", morgen: "#8b8fc4", abend: "#7a3f6a", nacht: "#0a1640" }[phase]);
}

/* Bewölkt: flacher und blasser, Regen: dunkler, Nebel: verwaschen */
function applyArtFilter(st) {
  const k = st.cloud ?? 0, wx = weatherArt(st);
  // Wetterbilder sind Tagesbilder: nachts abdunkeln; Tageszeitbilder bei Bewölkung flacher
  const f = wx ? `brightness(${st.night ? 0.5 : st.dusk ? 0.75 : 1}) saturate(${st.night ? 0.75 : 1})`
    : `saturate(${Math.max(0.35, 1 - k * 0.4 - (st.frost ? 0.1 : 0)).toFixed(2)}) brightness(${((st.night ? 0.78 : 1) - k * 0.12).toFixed(2)})`;
  document.querySelectorAll("#art img").forEach((i) => { i.style.filter = f; });
}
window.addEventListener("resize", () => { if (scene.st) updateHouseArt(scene.st, scene.c); });

function renderScene(c, s, recentRain) {
  const st = weatherState(c, s, recentRain);
  scene.st = st; scene.c = c;
  if (!document.getElementById("sceneCard")) return;
  updateHouseArt(st, c);
  const h = new Date().getHours();
  document.getElementById("greeting").textContent = h < 5 ? "Gute Nacht" : h < 11 ? "Guten Morgen" : h < 17 ? "Guten Tag" : h < 22 ? "Guten Abend" : "Gute Nacht";
  const t = c.temp_out !== undefined && c.temp_out !== null ? nf(c.temp_out, 1) : "–";
  const place = (s.station_name || "").replace(/^Meine Wetterstation$/, "") || "am Haus";
  document.getElementById("headline").textContent = st.phrase ? `Es ist ${t}° und ${st.phrase}.` : `Es ist ${t}° ${place.startsWith("am") ? place : "in " + place}.`;
  renderDayline(st);
  initParticles();
  if (!scene.raf) scene.raf = requestAnimationFrame(drawScene);
}

function renderDayline(st = scene.st) {
  const el = document.getElementById("dayline");
  if (!el || !st) return;
  const td = typeof latestData !== "undefined" ? latestData?.today : null;
  const parts = FC.dayMax !== null ? [`Tag ${nf(FC.dayMax, 0)}°`, `Nacht ${nf(FC.nightMin, 0)}°`]
    : td?.temp_min ? [`Heute ${nf(td.temp_min.value, 1)}° bis ${nf(td.temp_max.value, 1)}°`] : [];
  el.textContent = [...parts, ...st.notes].join("  •  ");
}

function initParticles() {
  const cv = document.getElementById("sceneFx"), st = scene.st;
  if (!cv || !st) return;
  const w = cv.clientWidth, h = cv.clientHeight;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const month = new Date().getMonth();
  let n = 0, kind = null;
  if (st.snow) { kind = "snow"; n = Math.round(60 + Math.min(st.rate, 5) * 30); }
  else if (st.raining) { kind = "rain"; n = Math.round(70 + Math.min(st.rate, 15) * 25); }
  else if ((scene.c.wind_speed || 0) > 8 && !st.night && month >= 8 && month <= 10) { kind = "leaf"; n = Math.round(Math.min(scene.c.wind_speed, 50) / 2); }
  if (reduce) n = Math.round(n / 3);
  if (scene.parts.kind === kind && scene.parts.length === n) return;
  const r = Math.random;
  scene.parts = Array.from({ length: n }, () => ({ x: r() * w, y: r() * h, z: 0.4 + r() * 0.6, p: r() * 6.28 }));
  scene.parts.kind = kind;
}

function drawScene(now) {
  scene.raf = requestAnimationFrame(drawScene);
  const cv = document.getElementById("sceneFx");
  if (!cv) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); initParticles(); }
  const dt = Math.min(0.05, (now - (scene.last || now)) / 1000);
  scene.last = now;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const c = scene.c, kind = scene.parts.kind;
  if (!kind) return;
  // Windrichtung: Wind aus Westen (270°) treibt nach rechts
  const dir = ((c.wind_dir ?? 270) * Math.PI) / 180;
  const wx = -Math.sin(dir) * Math.min(c.wind_speed || 0, 60) * 4;
  for (const p of scene.parts) {
    if (kind === "rain") {
      p.y += (650 + 250 * p.z) * dt; p.x += wx * dt;
      ctx.strokeStyle = `rgba(210,228,255,${0.25 + 0.4 * p.z})`;
      ctx.lineWidth = 1 + p.z;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - wx * 0.02, p.y - 14 * p.z); ctx.stroke();
    } else if (kind === "snow") {
      p.p += dt; p.y += (35 + 40 * p.z) * dt; p.x += (wx * 0.5 + Math.sin(p.p) * 12) * dt;
      ctx.fillStyle = `rgba(255,255,255,${0.5 + 0.5 * p.z})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, 1.2 + 2.2 * p.z, 0, 6.28); ctx.fill();
    } else if (kind === "leaf") {
      p.p += dt * 3; p.x += (wx * 0.9 + 15) * dt * p.z; p.y += (25 + Math.sin(p.p) * 30) * dt;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.p);
      ctx.fillStyle = `hsla(${25 + p.z * 20},85%,${45 + p.z * 10}%,0.9)`;
      ctx.beginPath(); ctx.ellipse(0, 0, 4 * p.z + 2, 2 * p.z + 1, 0, 0, 6.28); ctx.fill(); ctx.restore();
    }
    if (p.y > h + 20) { p.y = -20; p.x = Math.random() * w; }
    if (p.x > w + 30) p.x = -30; else if (p.x < -30) p.x = w + 30;
  }
}

// ====================================================================== Wind-Kompass
function renderWindCompass(c, trail, gustMax) {
  const box = document.getElementById("windCompass");
  if (!box) return;
  const R = 130, cx = 150, cy = 150, rad = (d) => ((d - 90) * Math.PI) / 180;
  const P = (r, d) => `${(cx + r * Math.cos(rad(d))).toFixed(1)},${(cy + r * Math.sin(rad(d))).toFixed(1)}`;
  let svg = `<svg viewBox="0 0 300 300" role="img" aria-label="Wind aus ${dirName(c.wind_dir)}, ${nf(c.wind_speed, 1)} km/h">`;
  svg += `<circle cx="${cx}" cy="${cy}" r="${R + 8}" class="wc-bg"/><circle cx="${cx}" cy="${cy}" r="${R - 26}" class="wc-inner"/>`;
  for (let d = 0; d < 360; d += 5) {
    const major = d % 30 === 0, inner = R - (major ? 14 : d % 10 === 0 ? 9 : 5);
    const [x1, y1] = P(R, d).split(","), [x2, y2] = P(inner, d).split(",");
    svg += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="wc-tick${major ? " major" : ""}"/>`;
  }
  const names = { 0: "N", 45: "NO", 90: "O", 135: "SO", 180: "S", 225: "SW", 270: "W", 315: "NW" };
  for (const [d, n] of Object.entries(names)) {
    const [x, y] = P(R - 27, +d).split(",");
    svg += `<text x="${x}" y="${+y + 4}" class="wc-label${n.length === 1 ? " card" : ""}">${n}</text>`;
  }
  // Spur der letzten Stunde (älter = blasser)
  trail.forEach((d, i) => {
    const [x, y] = P(R + 1, d).split(",");
    svg += `<circle cx="${x}" cy="${y}" r="4" class="wc-trail" style="opacity:${(0.15 + 0.6 * (i + 1) / trail.length).toFixed(2)}"/>`;
  });
  if (c.wind_dir !== undefined && c.wind_dir !== null) {
    const d = c.wind_dir;
    // Marker am Rand: woher der Wind kommt; Pfeil durch die Mitte: wohin er weht
    svg += `<g class="wc-arrow" style="transform:rotate(${d}deg)">
      <path d="M${cx} ${cy - R - 6} l-11 -0 l11 26 l11 -26 z" class="wc-from"/>
      <path d="M${cx} ${cy - R + 34} L${cx} ${cy + R - 40}" class="wc-shaft"/>
      <path d="M${cx} ${cy + R - 26} l-10 -18 l10 5 l10 -5 z" class="wc-head"/></g>`;
  }
  svg += `<circle cx="${cx}" cy="${cy}" r="52" class="wc-center"/>
    <text x="${cx}" y="${cy - 2}" class="wc-speed">${nf(c.wind_speed, 1)}</text>
    <text x="${cx}" y="${cy + 17}" class="wc-unit">km/h</text>
    <text x="${cx}" y="${cy + 34}" class="wc-gust">Böen ${nf(c.wind_gust, 0)}</text></svg>`;
  box.innerHTML = svg;
  document.getElementById("wcFrom").textContent = c.wind_dir === undefined ? "–" : `aus ${dirName(c.wind_dir)} (${nf(c.wind_dir, 0)}°)`;
  document.getElementById("wcBft").textContent = c.wind_speed === undefined ? "" : beaufort(c.wind_speed);
  document.getElementById("wcGustMax").textContent = gustMax ? `${nf(gustMax.value, 1)} km/h um ${fmtTime(gustMax.t)}` : "–";
}

// ====================================================================== Wetter-Symbole (farbig, als SVG)
const ICO = {
  sun: (x, y, r) => `<g stroke="#f8b712" stroke-width="2" stroke-linecap="round">${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => {
    const c = Math.cos((a * Math.PI) / 180), s = Math.sin((a * Math.PI) / 180);
    return `<line x1="${x + c * (r + 3)}" y1="${y + s * (r + 3)}" x2="${x + c * (r + 6)}" y2="${y + s * (r + 6)}"/>`;
  }).join("")}</g><circle cx="${x}" cy="${y}" r="${r}" fill="#f8b712"/>`,
  moon: (x, y, r) => `<path d="M${x + r * 0.3} ${y - r} A${r} ${r} 0 1 0 ${x + r} ${y + r * 0.35} A${r * 0.8} ${r * 0.8} 0 0 1 ${x + r * 0.3} ${y - r}Z" fill="#e9d98a"/>`,
  cloud: (x, y, s, fill) => `<path transform="translate(${x} ${y}) scale(${s})" d="M-9 6h17a6 6 0 0 0 .5-12 8 8 0 0 0-15.5 2.2A5 5 0 0 0-9 6z" fill="${fill}"/>`,
  drops: (n) => [...Array(n)].map((_, i) => `<line x1="${11 + i * 5}" y1="24" x2="${9.5 + i * 5}" y2="29" stroke="#3b82f6" stroke-width="2" stroke-linecap="round"/>`).join(""),
  flakes: (n) => [...Array(n)].map((_, i) => `<circle cx="${11 + i * 5}" cy="${26 + (i % 2) * 2}" r="1.6" fill="#7fb2e8"/>`).join(""),
  bolt: `<path d="M17 21l-4 6h3l-2 5 6-7h-3l2-4z" fill="#f8b712"/>`,
  fog: `<g stroke="#9aa3ad" stroke-width="2" stroke-linecap="round"><line x1="6" y1="20" x2="26" y2="20"/><line x1="9" y1="24" x2="23" y2="24"/><line x1="7" y1="28" x2="25" y2="28"/></g>`,
};
function wxIcon(code, night) {
  const body = night ? ICO.moon(14, 12, 7) : ICO.sun(13, 12, 5.5), light = "#d3d7de", dark = "#9ea6b2";
  let g;
  if (code === 0) g = night ? ICO.moon(16, 15, 9) : ICO.sun(16, 16, 7);
  else if (code === 1) g = body + ICO.cloud(21, 19, 0.75, light);
  else if (code === 2) g = body + ICO.cloud(18, 18, 1.0, light);
  else if (code === 3) g = ICO.cloud(13, 13, 0.8, dark) + ICO.cloud(18, 18, 1.0, light);
  else if (code === 45 || code === 48) g = ICO.cloud(16, 11, 0.9, light) + ICO.fog;
  else if (code >= 51 && code <= 67) g = ICO.cloud(16, 15, 1.05, code >= 63 ? dark : light) + ICO.drops(code >= 63 ? 3 : 2);
  else if (code >= 71 && code <= 77) g = ICO.cloud(16, 15, 1.05, light) + ICO.flakes(3);
  else if (code >= 80 && code <= 82) g = body + ICO.cloud(18, 16, 1.0, light) + ICO.drops(code === 80 ? 2 : 3);
  else if (code === 85 || code === 86) g = body + ICO.cloud(18, 16, 1.0, light) + ICO.flakes(3);
  else if (code >= 95) g = ICO.cloud(16, 14, 1.05, dark) + ICO.bolt;
  else g = ICO.cloud(16, 16, 1, light);
  return `<svg class="wx" viewBox="0 0 32 32" aria-hidden="true">${g}</svg>`;
}

// ====================================================================== Prognose (MeteoSchweiz-Modell ICON-CH über Open-Meteo)
const WMO = {
  0: "Klar", 1: "Überwiegend klar", 2: "Teilweise bewölkt", 3: "Bedeckt", 45: "Nebel", 48: "Reifnebel",
  51: "Leichter Niesel", 53: "Niesel", 55: "Starker Niesel", 56: "Gefrierender Niesel", 57: "Gefrierender Niesel",
  61: "Leichter Regen", 63: "Regen", 65: "Starker Regen", 66: "Gefrierender Regen", 67: "Gefrierender Regen",
  71: "Leichter Schneefall", 73: "Schneefall", 75: "Starker Schneefall", 77: "Schneegriesel",
  80: "Regenschauer", 81: "Regenschauer", 82: "Heftige Schauer", 85: "Schneeschauer", 86: "Schneeschauer",
  95: "Gewitter", 96: "Gewitter mit Hagel", 99: "Gewitter mit Hagel",
};
const DAYS = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
let forecastAt = 0;

async function loadForecast(s, force) {
  const card = document.getElementById("forecastCard");
  if (!card) return;
  const lat = +s.latitude, lon = +s.longitude;
  if (!lat || !lon) {
    card.querySelector(".fc-body").innerHTML = `<p class="muted">Für die Prognose fehlt der Standort. Trage in <code>config.json</code> <code>latitude</code> und <code>longitude</code> ein.</p>`;
    return;
  }
  if (!force && Date.now() - forecastAt < 30 * 60e3) return;
  const elev = +s.elevation ? `&elevation=${+s.elevation}` : "";  // Höhe des Hauses statt Geländemodell
  const base = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}${elev}` +
    "&hourly=temperature_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max" +
    "&timezone=Europe%2FZurich&forecast_days=5";
  let data = null, model = "MeteoSchweiz ICON-CH2";
  for (const [url, name] of [[base + "&models=meteoswiss_icon_ch2", "MeteoSchweiz ICON-CH2"], [base, "Open-Meteo (bestes Modell)"]]) {
    try {
      const r = await fetch(url);
      if (r.ok) { data = await r.json(); model = name; break; }
    } catch (e) { /* nächster Versuch */ }
  }
  if (!data || !data.hourly) {
    card.querySelector(".fc-body").innerHTML = `<p class="muted">Prognose zurzeit nicht erreichbar.</p>`;
    return;
  }
  forecastAt = Date.now();
  renderForecast(data, model, s, lat, lon);
}

function renderForecast(data, model, s, lat, lon) {
  const H = data.hourly, D = data.daily, now = Date.now();
  const k = s.roof_area * s.runoff_coefficient;
  const times = H.time.map((t) => new Date(t).getTime());
  const start = Math.max(0, times.findIndex((t) => t > now - 3600e3));
  FC = { nowCode: H.weather_code[start], dayMax: D.temperature_2m_max[0], nightMin: D.temperature_2m_min[0] };
  // Stundenstreifen: nächste 24 Stunden
  let hours = "";
  for (let i = start; i < Math.min(times.length, start + 24); i++) {
    const night = sunElevation(times[i], lat, lon) < -4, mm = H.precipitation[i] || 0;
    hours += `<div class="hr${i === start ? " now" : ""}" title="${WMO[H.weather_code[i]] || ""}">
      <span class="h">${i === start ? "Jetzt" : pad(new Date(times[i]).getHours())}</span><span class="t">${nf(H.temperature_2m[i], 0)}°</span>
      ${wxIcon(H.weather_code[i], night)}
      <span class="p">${mm >= 0.1 ? `<svg viewBox="0 0 10 12"><path d="M5 1s4 4.5 4 7a4 4 0 0 1-8 0c0-2.5 4-7 4-7z"/></svg>${nf(mm, 1)}` : ""}</span></div>`;
  }
  const strip = document.getElementById("hourly");
  if (strip) { strip.innerHTML = hours; strip.hidden = false; }
  const next24 = H.precipitation.slice(start, start + 24).reduce((a, b) => a + (b || 0), 0);
  let days = "";
  for (let i = 0; i < D.time.length; i++) {
    const d = new Date(D.time[i] + "T12:00"), mm = D.precipitation_sum[i] || 0;
    days += `<div class="fc-d" title="${WMO[D.weather_code[i]] || ""}"><b>${i === 0 ? "Heute" : DAYS[d.getDay()]}</b>${wxIcon(D.weather_code[i], false)}
      <span class="cold">${nf(D.temperature_2m_min[i], 0)}°</span><span class="fc-bar"><i style="--a:${(D.temperature_2m_min[i] + 10) / 45};--b:${(D.temperature_2m_max[i] + 10) / 45}"></i></span>
      <span class="warm">${nf(D.temperature_2m_max[i], 0)}°</span>
      <span class="fc-mm">${mm >= 0.1 ? `${nf(mm, 1)} mm · <b>${nf(mm * k, 0)} L</b>` : "trocken"}</span></div>`;
  }
  const total = D.precipitation_sum.reduce((a, b) => a + (b || 0), 0);
  document.querySelector("#forecastCard .fc-body").innerHTML =
    `<div class="fc-tank">Erwarteter Zufluss in den Regentank: <b>${nf(next24 * k, 0)} L</b> in 24 h · <b>${nf(total * k, 0)} L</b> in 5 Tagen</div>
     <div class="fc-days">${days}</div>
     <p class="muted small">Modell: ${model}, via Open-Meteo · <a href="https://www.meteoschweiz.admin.ch/lokalprognose" target="_blank" rel="noopener">Lokalprognose bei MeteoSchweiz</a></p>`;
  if (scene.c && typeof latestData !== "undefined" && latestData) renderScene(scene.c, latestData.settings, scene.c.rain_mm || 0);
}

// ====================================================================== Sonne & Mond (SunCalc, im Browser berechnet)
const PHASES = [[0.03, "Neumond"], [0.22, "Zunehmende Sichel"], [0.28, "Erstes Viertel"], [0.47, "Zunehmender Mond"],
  [0.53, "Vollmond"], [0.72, "Abnehmender Mond"], [0.78, "Letztes Viertel"], [0.97, "Abnehmende Sichel"], [1.01, "Neumond"]];
const phaseName = (p) => PHASES.find(([lim]) => p < lim)[1];
const hm = (d) => (d && !isNaN(d) ? fmtTime(d) : "–");
const dur = (ms) => `${Math.floor(ms / 3600e3)} h ${pad(Math.round((ms % 3600e3) / 60e3))} min`;

/* Mondscheibe: beleuchteter Teil für Phase p (0 Neumond, 0.5 Vollmond), Nordhalbkugel: zunehmend rechts hell */
function moonSvg(p, size = 72) {
  const r = 30, c = 36, f = (1 - Math.cos(2 * Math.PI * p)) / 2;  // beleuchteter Anteil
  const rx = Math.abs(1 - 2 * f) * r, waxing = p < 0.5;
  const outer = waxing ? 1 : 0, term = waxing ? (f < 0.5 ? 0 : 1) : (f < 0.5 ? 1 : 0);
  const lit = f < 0.01 ? "" : f > 0.99 ? `<circle cx="${c}" cy="${c}" r="${r}" class="moon-lit"/>` :
    `<path d="M${c} ${c - r} A${r} ${r} 0 0 ${outer} ${c} ${c + r} A${rx.toFixed(2)} ${r} 0 0 ${term} ${c} ${c - r}Z" class="moon-lit"/>`;
  return `<svg viewBox="0 0 72 72" width="${size}" height="${size}" aria-hidden="true"><circle cx="${c}" cy="${c}" r="${r}" class="moon-dark"/>${lit}</svg>`;
}

function nextPhase(target, from) {  // nächster Zeitpunkt, an dem die Mondphase target (0 oder 0.5) erreicht
  let prev = SunCalc.getMoonIllumination(from).phase;
  for (let t = from.getTime() + 3600e3; t < from.getTime() + 31 * DAY; t += 3600e3) {
    const p = SunCalc.getMoonIllumination(new Date(t)).phase;
    const crossed = target === 0 ? p < prev : prev < 0.5 && p >= 0.5;
    if (crossed) return new Date(t);
    prev = p;
  }
  return null;
}

function renderSkyCard(s) {
  const box = document.getElementById("skyCard");
  if (!box || !window.SunCalc) return;
  const lat = +s.latitude || DEFAULT_LAT, lon = +s.longitude || DEFAULT_LON, now = new Date();
  const t = SunCalc.getTimes(now, lat, lon), ty = SunCalc.getTimes(new Date(now - DAY), lat, lon);
  const day = t.sunset - t.sunrise, diff = Math.round((day - (ty.sunset - ty.sunrise)) / 60e3);
  // Sonnenbogen: Position zwischen Auf- und Untergang
  const frac = Math.max(0, Math.min(1, (now - t.sunrise) / day)), up = now > t.sunrise && now < t.sunset;
  const ang = Math.PI * (1 - frac), sx = 110 + 90 * Math.cos(ang), sy = 100 - 80 * Math.sin(ang);
  const sunArc = `<svg viewBox="0 0 220 118" class="sun-arc" aria-hidden="true">
      <path d="M20 100 A90 80 0 0 1 200 100" class="arc-bg"/>
      ${up ? `<path d="M20 100 A90 80 0 0 1 ${sx.toFixed(1)} ${sy.toFixed(1)}" class="arc-done"/>` : ""}
      <line x1="8" y1="100" x2="212" y2="100" class="arc-horizon"/>
      ${up ? `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="9" class="arc-sun"/>` : ""}
      <text x="20" y="116" class="arc-t">${hm(t.sunrise)}</text><text x="200" y="116" class="arc-t">${hm(t.sunset)}</text></svg>`;
  const m = SunCalc.getMoonIllumination(now), mt = SunCalc.getMoonTimes(now, lat, lon);
  const mp = SunCalc.getMoonPosition(now, lat, lon);
  const full = nextPhase(0.5, now), neu = nextPhase(0, now);
  const dd = (d) => (d ? `${DAYS[d.getDay()]} ${pad(d.getDate())}.${pad(d.getMonth() + 1)}.` : "–");
  box.querySelector(".sky-body").innerHTML = `
    <div class="sky-col">
      ${sunArc}
      <dl class="info sky-info">
        <dt>Sonnenaufgang</dt><dd>${hm(t.sunrise)}</dd><dt>Sonnenuntergang</dt><dd>${hm(t.sunset)}</dd>
        <dt>Tageslänge</dt><dd>${dur(day)} <span class="muted small">(${diff >= 0 ? "+" : ""}${diff} min)</span></dd>
        <dt>Dämmerung</dt><dd>${hm(t.dawn)} / ${hm(t.dusk)}</dd>
        <dt>Sonnenhöhe</dt><dd>${nf(sunElevation(now.getTime(), lat, lon), 1)}°</dd>
      </dl>
    </div>
    <div class="sky-col">
      <div class="moon-row">${moonSvg(m.phase, 84)}<div><div class="moon-name">${phaseName(m.phase)}</div>
        <div class="muted">${nf(m.fraction * 100, 0)} % beleuchtet</div></div></div>
      <dl class="info sky-info">
        <dt>Mondaufgang</dt><dd>${mt.rise ? hm(mt.rise) : mt.alwaysUp ? "ganzer Tag sichtbar" : "–"}</dd>
        <dt>Monduntergang</dt><dd>${mt.set ? hm(mt.set) : mt.alwaysDown ? "nicht sichtbar" : "–"}</dd>
        <dt>Jetzt</dt><dd>${mp.altitude > 0 ? `${nf((mp.altitude * 180) / Math.PI, 0)}° über dem Horizont` : "unter dem Horizont"}</dd>
        <dt>Nächster Vollmond</dt><dd>${dd(full)}</dd><dt>Nächster Neumond</dt><dd>${dd(neu)}</dd>
      </dl>
    </div>`;
  renderSceneMoon(lat, lon, now, m, mp);
}

/* Mond und Sterne sind in den Nachtbildern gemalt; die Karte "Sonne & Mond" zeigt die echte Phase. */
function renderSceneMoon() {}
