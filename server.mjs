import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, extname } from "node:path";
import { randomUUID } from "node:crypto";

const root = import.meta.dirname;
const envFile = join(root, ".env.local");
if (!existsSync(envFile)) {
  console.error("Crie o arquivo .env.local com HF_CREDENTIALS=key-id:key-secret");
  process.exit(1);
}
for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) process.env[m[1]] ??= m[2].trim();
}

const BASE = "https://api.higgsfield.ai";
const PORT = 3140;
const FINAL = ["completed", "failed", "nsfw", "canceled"];
const MAX_CONCURRENT = 2;
const OUT = join(root, "geradas");
const DB = join(root, "heroes.json");
mkdirSync(OUT, { recursive: true });

const IMAGE_MODELS = [
  { id: "z-image/turbo", name: "Z-Image Turbo", vendor: "Alibaba", tag: "Recomendado", input: (prompt) => ({ prompt, aspect_ratio: "16:9", resolution: "2k" }) },
  { id: "higgsfield-ai/soul/v2/standard", name: "Soul 2", vendor: "Higgsfield", input: (prompt) => ({ prompt, aspect_ratio: "16:9", resolution: "1080p", batch_size: 1 }) },
  { id: "alibaba/qwen-image-3/text-to-image", name: "Qwen Image 3", vendor: "Alibaba", input: (prompt) => ({ prompt, aspect_ratio: "16:9" }) },
  { id: "recraft/v4.1/text-to-image", name: "Recraft V4.1", vendor: "Recraft", input: (prompt) => ({ prompt, aspect_ratio: "16:9" }) },
  { id: "ideogram/v4.0", name: "Ideogram 4.0", vendor: "Ideogram", input: (prompt) => ({ prompt, aspect_ratio: "16:9" }) },
  { id: "xai/grok-imagine-image-2.0", name: "Grok Imagine 2.0", vendor: "xAI", input: (prompt) => ({ prompt, aspect_ratio: "16:9" }) },
];

const VIDEO_MODELS = [
  { id: "kling-video/v3.0/std/image-to-video", name: "Kling 3.0", vendor: "Kuaishou", tag: "Loop perfeito", duration: 5, input: (prompt, image_url) => ({ prompt, image_url, last_image_url: image_url, duration: 5, sound: "off" }) },
  { id: "wan/v2.7/image-to-video", name: "Wan 2.7", vendor: "Alibaba", duration: 5, input: (prompt, image_url) => ({ prompt, image_url, duration: 5 }) },
  { id: "minimax/h3/image-to-video", name: "MiniMax H3", vendor: "MiniMax", duration: 5, input: (prompt, image_url) => ({ prompt, image_url, duration: 5 }) },
  { id: "lightricks/ltx-2.5/image-to-video/fast", name: "LTX 2.5 Fast", vendor: "Lightricks", duration: 6, input: (prompt, image_url) => ({ prompt, image_url, duration: 6 }) },
];

const ALL_MODELS = [...IMAGE_MODELS, ...VIDEO_MODELS];
const modelById = (id) => ALL_MODELS.find((m) => m.id === id);
const isImage = (id) => IMAGE_MODELS.some((m) => m.id === id);
const isVideo = (id) => VIDEO_MODELS.some((m) => m.id === id);

const prompts = {
  image: (prompt) => prompt,
  video: (motion) => motion || "Subtle slow ambient motion, soft light breathing across the scene, the camera stays almost still with a very subtle drift, calm seamless loop, no new objects appear, no text",
};

const inputFor = (kind, modelId, scene, imageUrl, motion) =>
  kind === "image" ? modelById(modelId).input(prompts.image(scene)) : modelById(modelId).input(prompts.video(motion), imageUrl);

async function hf(method, path, body) {
  const url = path.startsWith("http") ? path : `${BASE}/${path}`;
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Key ${process.env.HF_CREDENTIALS}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(json)}`);
  return json;
}

let running = 0;
const queue = [];
const acquire = () => (running < MAX_CONCURRENT ? (running++, Promise.resolve()) : new Promise((r) => queue.push(r)));
const release = () => { const next = queue.shift(); if (next) next(); else running--; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const heroes = existsSync(DB) ? JSON.parse(readFileSync(DB, "utf8")) : [];
const save = () => writeFileSync(DB, JSON.stringify(heroes, null, 2));
for (const hero of heroes.filter((h) => h.status === "running" || h.status === "ready")) {
  for (const step of hero.steps) if (step.status !== "ok") Object.assign(step, { status: "error", error: "servidor reiniciado" });
  Object.assign(hero, { status: hero.cost > 0 ? "done" : "error", error: hero.error ?? "servidor reiniciado" });
}
save();

async function estimate(modelId, body) {
  const response = await hf("POST", `estimate/${modelId}`, body);
  return { usd: Number(response.usd), call: { method: "POST", url: `${BASE}/estimate/${modelId}`, body, response } };
}

async function generate(hero, step, input) {
  step.status = "waiting";
  save();
  await acquire();
  try {
    step.status = "running";
    step.startedAt = Date.now();
    save();
    const submitted = await hf("POST", step.model, input);
    step.calls.push({ method: "POST", url: `${BASE}/${step.model}`, body: input, response: submitted });
    let status = submitted;
    for (let delay = 1500; !FINAL.includes(status.status); delay = Math.min(delay * 1.4, 6000)) {
      await sleep(delay);
      status = await hf("GET", submitted.status_url);
    }
    step.calls.push({ method: "GET", url: submitted.status_url, response: status });
    if (status.status !== "completed") throw new Error(`terminou como ${status.status}`);
    const remote = status.images?.[0]?.url ?? status.video?.url;
    const file = `${hero.id}-${step.kind}.${status.video ? "mp4" : "png"}`;
    writeFileSync(join(OUT, file), Buffer.from(await (await fetch(remote)).arrayBuffer()));
    Object.assign(step, { status: "ok", seconds: (Date.now() - step.startedAt) / 1000, file: `/geradas/${file}`, remote });
    save();
    return remote;
  } catch (e) {
    Object.assign(step, { status: "error", error: e.message, seconds: (Date.now() - (step.startedAt ?? Date.now())) / 1000 });
    save();
    throw e;
  } finally {
    release();
  }
}

const newStep = (kind, model, prompt) => ({ kind, model, prompt, status: "waiting", calls: [], usd: 0 });
const plan = (scene, models, motion) => [
  newStep("image", models.image, prompts.image(scene)),
  ...(models.video ? [newStep("video", models.video, prompts.video(motion))] : []),
];

async function quote(scene, models, motion) {
  const lines = await Promise.all(plan(scene, models, motion).map(async (s) => {
    const { usd, call } = await estimate(s.model, inputFor(s.kind, s.model, scene, "https://example.com/frame.png", motion));
    return { kind: s.kind, model: s.model, usd, discount: call.response.discount ?? null, call };
  }));
  return { lines, total: +lines.reduce((a, l) => a + l.usd, 0).toFixed(4) };
}

async function build(hero) {
  const [est, image, video] = hero.steps;
  Object.assign(est, { status: "running", startedAt: Date.now() });
  const q = await quote(hero.theme, hero.models, hero.motion);
  hero.steps.slice(1).forEach((s, i) => (s.usd = q.lines[i].usd));
  Object.assign(est, { status: "ok", usd: q.total, calls: q.lines.map((l) => l.call), seconds: (Date.now() - est.startedAt) / 1000 });
  save();

  const imageUrl = await generate(hero, image, inputFor("image", image.model, hero.theme));
  hero.cost = image.usd;
  hero.status = "ready";
  save();

  if (video) {
    await generate(hero, video, inputFor("video", video.model, hero.theme, imageUrl, hero.motion));
    hero.cost = +(hero.cost + video.usd).toFixed(4);
  }
  hero.status = "done";
  save();
}

function createHero(scene, models, copy, motion) {
  const hero = {
    id: randomUUID().slice(0, 8),
    type: "hero",
    ...copy,
    theme: scene,
    motion,
    models,
    createdAt: Date.now(),
    status: "running",
    cost: 0,
    steps: [newStep("estimate", "estimate"), ...plan(scene, models, motion)],
  };
  heroes.push(hero);
  save();
  build(hero).catch((e) => { hero.status = "error"; hero.error = e.message; save(); });
  return hero;
}

const prices = new Map();
async function catalog() {
  await Promise.all(ALL_MODELS.filter((m) => !prices.has(m.id)).map(async (m) => {
    const body = isVideo(m.id) ? m.input("pan", "https://example.com/a.png") : m.input("abstract background");
    try { prices.set(m.id, (await estimate(m.id, body)).usd); } catch { prices.set(m.id, null); }
  }));
  const times = {};
  for (const s of heroes.flatMap((h) => h.steps)) if (s.status === "ok" && s.kind !== "estimate") (times[s.model] ??= []).push(s.seconds);
  const view = (m) => ({
    id: m.id, name: m.name, vendor: m.vendor, tag: m.tag ?? null, duration: m.duration ?? null, usd: prices.get(m.id),
    avg: times[m.id] ? times[m.id].reduce((a, b) => a + b, 0) / times[m.id].length : null,
  });
  return { image: IMAGE_MODELS.map(view).filter((m) => m.usd != null), video: VIDEO_MODELS.map(view).filter((m) => m.usd != null) };
}

const TYPES = { ".html": "text/html; charset=utf-8", ".png": "image/png", ".mp4": "video/mp4", ".json": "application/json" };
const send = (res, code, body, type = "application/json") => {
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
};
const readBody = (req) => new Promise((ok) => { const chunks = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => { const d = Buffer.concat(chunks).toString("utf8"); ok(d ? JSON.parse(d) : {}); }); });
const clean = (s, max) => String(s ?? "").trim().slice(0, max);

createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, "http://localhost");
    if (pathname === "/") return send(res, 200, readFileSync(join(root, "index.html")), TYPES[".html"]);
    if (pathname.startsWith("/geradas/")) {
      const file = join(OUT, pathname.slice("/geradas/".length).replace(/[\\/]/g, ""));
      return existsSync(file) ? send(res, 200, readFileSync(file), TYPES[extname(file)]) : send(res, 404, {});
    }
    if (pathname === "/api/models") return send(res, 200, await catalog());
    if (pathname === "/api/heroes" && req.method === "GET") return send(res, 200, heroes);
    if ((pathname === "/api/heroes" || pathname === "/api/quote") && req.method === "POST") {
      const { prompt: scene, models = {}, copy: raw = {}, motion: rawMotion } = await readBody(req);
      const motion = models.video ? clean(rawMotion, 800) || null : null;
      if (!scene?.trim()) return send(res, 400, { error: "descreva o fundo" });
      if (!isImage(models.image) || (models.video && !isVideo(models.video))) return send(res, 400, { error: "modelo inválido" });
      const picked = { image: models.image, video: models.video || null };
      if (pathname === "/api/quote") return send(res, 200, await quote(clean(scene, 1500), picked, motion));
      const copy = {
        product: clean(raw.product, 40) || "Seu produto",
        headline: clean(raw.headline, 110) || "Uma frase que *vende* o produto",
        subtitle: clean(raw.subtitle, 180),
        badge: clean(raw.badge, 50),
        stats: (Array.isArray(raw.stats) ? raw.stats : []).map((t) => clean(t, 50)).filter(Boolean).slice(0, 3),
        tone: raw.tone === "light" ? "light" : "dark",
        layout: ["center", "left", "top"].includes(raw.layout) ? raw.layout : "bottom",
      };
      return send(res, 200, createHero(clean(scene, 1500), picked, copy, motion));
    }
    const one = pathname.match(/^\/api\/heroes\/([\w-]+)$/);
    if (one) {
      const hero = heroes.find((h) => h.id === one[1]);
      return hero ? send(res, 200, hero) : send(res, 404, {});
    }
    send(res, 404, {});
  } catch (e) {
    send(res, 500, { error: e.message });
  }
}).listen(PORT, () => console.log(`Hero Studio em http://localhost:${PORT}`));
