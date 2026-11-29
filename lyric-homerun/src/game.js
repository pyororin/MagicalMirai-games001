// とどけ!リリックホームラン(仮) — MVP 本体。描画・入力・進行。
// 設計: ../../docs/DESIGN.md。判定と投球生成は純関数(judge.js / chart.js)。
//
// 描画は「再生位置 pos」と「結果の記録 G.results」だけから毎フレーム組み立てる。
// 巻き戻されたら、その時刻より後の記録を捨てる(ontology: host-managed)。
import { SONGS, dataUrl } from "./songs.js?v=7";
import { DemoSource } from "./demo.js?v=7";
import { TextAliveSource } from "./textalive.js?v=7";
import { generatePitches, DIFFS } from "./chart.js?v=7";
import { carry, fence, wipeProject, wipeFlight, WIPE_T } from "./carry.js?v=7";
import { WIN, judge, isHomerun, direction, pickPitch, tally } from "./judge.js?v=7";
import { Sfx } from "./sfx.js?v=7";

export const BUILD = 7;

const qs = new URLSearchParams(location.search);
const IS_DEMO = qs.has("demo");
const AUTO = qs.has("auto") ? Number(qs.get("auto")) || 0 : null; // 自動で振る(検証用)。値 = わざとずらす ms
const DEBUG = qs.has("debug");
const $ = (id) => document.getElementById(id);

const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem("lh." + k);
      return v == null ? d : JSON.parse(v);
    } catch (e) {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem("lh." + k, JSON.stringify(v));
    } catch (e) {}
  },
};

const G = {
  mode: "loading", // loading | ready | playing | paused | result
  song: null,
  chart: null,
  pitched: new Map(), // "pi:ci" → 球の番号
  results: [], // 球の番号 → { res, dt, at }
  swings: [], // 素振りも含む、振った時刻(描画用)
  diff: store.get("diff", "EASY"),
  offset: store.get("offset", 0),
  songVol: store.get("songVol", 0.8),
  sfxVol: store.get("sfxVol", 0.7),
  songReady: false,
  timerReady: false,
  lastPos: 0,
  endAt: 0,
  loadStarted: 0,
};

const sfx = new Sfx();
sfx.volume = G.sfxVol;
const source = IS_DEMO
  ? new DemoSource(BUILD)
  : new TextAliveSource({ build: BUILD, mediaEl: $("media") });

// ---------------------------------------------------------------- 画面
const cv = $("stage");
const cx = cv.getContext("2d");
let W = 0, H = 0, S = 1, FW = 0, X0 = 0;
function resize() {
  const d = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth;
  H = window.innerHeight;
  cv.width = Math.round(W * d);
  cv.height = Math.round(H * d);
  cx.setTransform(d, 0, 0, d, 0, 0);
  S = Math.min(W / 390, H / 760);
  FW = Math.min(W, H * 0.62); // 遊ぶ範囲は縦長の柱。横長の画面では中央に置く
  X0 = (W - FW) / 2;
}
window.addEventListener("resize", resize);
resize();
const fx = (u) => X0 + u * FW;
const MOUND_V = 0.4, PLATE_V = 0.7;
const PITCHER_H = 0.14, BATTER_H = 0.24; // 身長(画面高に対する比。デザイン基本設計 §3 §4)
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const FONT = '"Hiragino Maru Gothic ProN","Hiragino Sans","Noto Sans JP","Yu Gothic",system-ui,sans-serif';
const font = (px, w = 800) => `${w} ${Math.round(px)}px ${FONT}`;
/** 決定的なゆらぎ(球の番号 → 0..1)。同じプレイ記録なら同じ絵になる。 */
const hash01 = (n) => {
  const x = Math.sin((n + 1) * 127.1) * 43758.5453;
  return x - Math.floor(x);
};

// 差し替え画像(data/art.json)。無ければコードで描いた仮の絵を使う
const ART = {};
fetch(dataUrl("data/art.json", BUILD), { cache: "no-cache" })
  .then((r) => (r.ok ? r.json() : {}))
  .then((j) => {
    // 打者の手元(ネギの付け根)。画像内の位置の比率 [左からx, 上からy]。右打ち。無ければ仮の絵の手元
    if (Array.isArray(j.batterHand) && j.batterHand.length === 2) ART.hand = j.batterHand;
    for (const k of ["background", "batter", "pitcher"]) {
      if (!j[k]) continue;
      const im = new Image();
      im.onload = () => (ART[k] = im);
      im.src = dataUrl(j[k], BUILD);
    }
  })
  .catch(() => {});

// ---------------------------------------------------------------- 曲
function beatAt(pos) {
  const b = G.song && G.song.beats;
  if (!b || !b.length || pos < b[0].t) return { phase: 0, idx: -1 };
  let lo = 0, hi = b.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (b[m].t <= pos) lo = m;
    else hi = m;
  }
  if (b[hi].t <= pos) lo = hi;
  const dur = lo < b.length - 1 ? b[lo + 1].t - b[lo].t : G.chart ? G.chart.beatMs : 500;
  return { phase: clamp((pos - b[lo].t) / (dur || 500), 0, 1), idx: lo };
}

function buildChart() {
  if (!G.song) return;
  G.chart = generatePitches(G.song, G.diff);
  G.pitched = new Map(G.chart.pitches.map((p) => [p.pi + ":" + p.ci, p.idx]));
  G.results = [];
  G.swings = [];
  const last = G.song.phrases[G.song.phrases.length - 1];
  G.endAt = last.e + 2500;
  $("chartInfo").textContent = `${G.chart.pitches.length}球中 ${G.chart.quota}本のホームランでクリア`;
}

function onSongReady(song) {
  G.song = song;
  G.songReady = true;
  buildChart();
  // クレジット: 曲名・制作者名と楽曲 URL(開発者規約。URL は文字のまま見せ、リンクにもする)
  const credit = $("songCredit");
  credit.textContent = ` 楽曲: ${song.title} / ${song.artist}`;
  if (song.url) {
    const a = document.createElement("a");
    a.href = song.url; a.target = "_blank"; a.rel = "noopener"; a.textContent = song.url;
    credit.append(" (", a, ")");
  }
  if (source.managed) {
    // ホスト(TextAlive)が再生を握る。再生位置に追従するだけ
    G.mode = "playing";
    $("overlay").hidden = true;
  } else if (G.mode === "loading") G.mode = "ready";
  updateStart();
}

function updateStart() {
  const ok = !!(G.songReady && (source.kind === "demo" || G.timerReady));
  $("startBtn").disabled = !ok;
  if (G.mode === "loading" || G.mode === "ready") {
    $("ovTitle").textContent = ok ? "READY" : "LOADING…";
    if (ok) {
      $("ovText").textContent = "";
      $("ovErr").hidden = true;
    } else if (G.songReady) $("ovText").textContent = "音源の準備を待っています…";
  }
}

function showError(msg) {
  $("ovTitle").textContent = "ERROR";
  const d = source.diag || [];
  $("ovErr").textContent = msg + (d.length ? "\n\n" + d.join("\n") : "");
  $("ovErr").hidden = false;
}

async function loadSelected() {
  const def = SONGS.find((s) => s.code === $("songPick").value) || SONGS[0];
  G.songReady = false;
  G.timerReady = false;
  G.song = null;
  G.chart = null;
  G.mode = "loading";
  G.loadStarted = performance.now();
  $("chartInfo").textContent = "";
  $("ovText").textContent = "楽曲を読み込んでいます…";
  updateStart();
  try {
    if (source.kind === "demo") onSongReady(await source.loadSong(def));
    else await source.loadSong(def); // 完了は onVideoReady → ready イベント
  } catch (e) {
    showError(String((e && e.message) || e));
  }
}

// ---------------------------------------------------------------- 進行
function showOverlay(kind) {
  $("overlay").hidden = false;
  $("pauseBtn").hidden = true;
  $("setup").hidden = kind !== "menu";
  $("result").hidden = kind !== "result";
  $("quitBtn").hidden = kind !== "paused";
  $("startBtn").textContent = kind === "paused" ? "つづける" : kind === "result" ? "もういちど" : "スタート";
  $("ovTitle").textContent = kind === "paused" ? "PAUSE" : kind === "result" ? "" : "READY";
}

async function start() {
  const ctx = sfx.unlock();
  if (source.kind === "demo" && ctx) source.bindAudio(ctx);
  source.setVolume(G.songVol);
  if (G.mode === "paused") {
    G.mode = "playing";
  } else {
    G.results = [];
    G.swings = [];
    G.lastPos = 0;
    G.mode = "playing";
    if (source.getPosition() > 0) await source.seek(0);
  }
  $("overlay").hidden = true;
  $("pauseBtn").hidden = false;
  await source.play();
}

function pause() {
  if (G.mode !== "playing" || source.managed) return;
  source.pause();
  G.mode = "paused";
  showOverlay("paused");
}

function quit() {
  source.pause();
  Promise.resolve(source.seek(0)).catch(() => {});
  G.results = [];
  G.swings = [];
  G.mode = "ready";
  showOverlay("menu");
  updateStart();
}

function finish() {
  if (G.mode !== "playing") return;
  if (!source.managed) source.pause();
  G.mode = "result";
  const t = tally(G.chart.pitches, G.results);
  const n = G.chart.pitches.length;
  const clear = t.homeruns >= G.chart.quota;
  $("rRank").textContent = clear ? "クリア!" : "ざんねん…";
  $("rScore").textContent = `ホームラン ${t.homeruns}本 / ノルマ ${G.chart.quota}本(${n}球)`;
  const bias = Math.round(t.bias);
  const lat = sfx.latencyMs();
  $("rDetail").textContent =
    `特大 ${t.big} ・ ホームラン ${t.hr} ・ ヒット ${t.hit} ・ 空振り ${t.whiff} ・ 見逃し ${t.look}\n` +
    `振りの傾向: ${Math.abs(bias) < 15 ? "ちょうどいい" : bias < 0 ? "早め" : "遅め"}(平均 ${bias > 0 ? "+" : ""}${bias}ms)` +
    (Math.abs(bias) >= 25 ? ` → せっていの補正を ${bias < 0 ? "＋" : "－"} にすると合います` : "") +
    (lat != null ? `\n端末の音の遅れ: 約${lat}ms` : "");
  showOverlay("result");
}

/** 振る。tJudge = 判定に使う曲時刻(補正済み)。 */
function swing(pos, tJudge) {
  G.swings.push(pos);
  if (G.swings.length > 8) G.swings.shift();
  const i = pickPitch(G.chart.pitches, G.results, tJudge);
  if (i < 0) return sfx.play("swing");
  const dt = tJudge - G.chart.pitches[i].t;
  const res = judge(dt);
  if (!res) return sfx.play("swing");
  G.results[i] = { res, dt, at: pos };
  sfx.play(res);
}

function onPress(e) {
  if (G.mode !== "playing") return;
  if (e) e.preventDefault();
  sfx.unlock();
  const pos = source.getPosition();
  swing(pos, pos - G.offset);
}

function update(pos) {
  if (pos < G.lastPos - 1500) {
    // 巻き戻し: その時刻より後の記録を捨てる
    for (let i = 0; i < G.results.length; i++) if (G.results[i] && G.chart.pitches[i].t > pos) G.results[i] = undefined;
    G.swings = G.swings.filter((t) => t <= pos);
  }
  G.lastPos = pos;
  const P = G.chart.pitches;
  for (let i = 0; i < P.length; i++) {
    if (P[i].t > pos + WIN.whiff) break;
    if (G.results[i]) continue;
    if (AUTO != null && pos >= P[i].t + AUTO + G.offset) swing(pos, P[i].t + AUTO);
    else if (pos - G.offset > P[i].t + WIN.hit) G.results[i] = { res: "look", dt: 0, at: P[i].t + WIN.hit + G.offset };
  }
  if (!source.managed && pos >= G.endAt) finish();
}

// ---------------------------------------------------------------- 描画(仮の絵)
const BG = { x: 0, y: 0, w: 0, h: 0 }; // 背景画像を置いた範囲(観客などを、絵に合わせて置くため)
/** 背景の絵の芝の色(左下の隅、いちばん多い色)。横長の左右のべた塗りに使う。 */
let GRASS = null;
function grassColor(im) {
  if (GRASS && GRASS.im === im) return GRASS.c;
  let c = "#D6E89A";
  try {
    const k = document.createElement("canvas");
    k.width = 24; k.height = 24;
    const g = k.getContext("2d");
    g.drawImage(im, 0, im.height * 0.9, im.width * 0.1, im.height * 0.1, 0, 0, 24, 24);
    const d = g.getImageData(0, 0, 24, 24).data, n = {};
    for (let i = 0; i < d.length; i += 4) { const key = `${d[i]},${d[i + 1]},${d[i + 2]}`; n[key] = (n[key] || 0) + 1; }
    c = `rgb(${Object.entries(n).sort((a, b) => b[1] - a[1])[0][0]})`;
  } catch (e) { /* 読み取れない環境では既定の芝の色 */ }
  GRASS = { im, c };
  return c;
}

function drawBackground(pos) {
  BG.x = 0; BG.y = 0; BG.w = W; BG.h = H;
  if (ART.background) {
    const im = ART.background;
    // 画面の高さに合わせ、柱の中央に置く(上下は切らない。マウンド 40%・ホーム 70% を保つ)。
    // 横長で左右が余るときは、左右を反転した同じ絵でつなぐ(設計 §2)
    const k = H / im.height;
    BG.w = im.width * k; BG.h = H; BG.x = fx(0.5) - BG.w / 2; BG.y = 0;
    cx.drawImage(im, BG.x, BG.y, BG.w, BG.h);
    // 左右に写すのはスタンド(上 25%)だけ。下は芝のべた塗り(内野を写すと野球場が3つ並んで見える)
    const STAND = 0.25;
    if (BG.x > 0 || BG.x + BG.w < W) {
      cx.fillStyle = grassColor(im);
      if (BG.x > 0) cx.fillRect(0, H * STAND, BG.x + 1, H);
      if (BG.x + BG.w < W) cx.fillRect(BG.x + BG.w - 1, H * STAND, W, H);
    }
    for (let n = 1; BG.x - (n - 1) * BG.w > 0 || BG.x + n * BG.w < W; n++) {
      for (const side of [-1, 1]) {
        const x0 = BG.x + side * n * BG.w;
        if (x0 + BG.w < 0 || x0 > W) continue;
        cx.save();
        if (n % 2) { // 奇数枚目は左右反転
          cx.translate(x0 + BG.w, 0);
          cx.scale(-1, 1);
          cx.drawImage(im, 0, 0, im.width, im.height * STAND, 0, 0, BG.w, BG.h * STAND);
        } else cx.drawImage(im, 0, 0, im.width, im.height * STAND, x0, 0, BG.w, BG.h * STAND);
        cx.restore();
      }
    }
    return;
  }
  const sky = cx.createLinearGradient(0, 0, 0, H * 0.36);
  sky.addColorStop(0, "#8FD3F4");
  sky.addColorStop(1, "#DDF3FB");
  cx.fillStyle = sky;
  cx.fillRect(0, 0, W, H * 0.37);
  // 雲
  cx.fillStyle = "rgba(255,255,255,.85)";
  for (const [u, v, r] of [[0.16, 0.2, 26], [0.8, 0.13, 32], [0.55, 0.26, 20]]) {
    const x = fx(u) + Math.sin(pos / 9000 + u * 9) * 8 * S, y = H * v;
    for (const [dx, k] of [[-1, 0.7], [0, 1], [1, 0.75]]) {
      cx.beginPath();
      cx.arc(x + dx * r * S * 0.9, y + (1 - k) * r * S * 0.5, r * S * k, 0, 7);
      cx.fill();
    }
  }
  // 遠くの丘と森
  cx.fillStyle = "#A8D68A";
  cx.beginPath();
  cx.moveTo(0, H * 0.37);
  for (let i = 0; i <= 8; i++) cx.quadraticCurveTo(W * (i - 0.5) / 8, H * (0.27 + 0.03 * ((i * 7) % 3)), W * i / 8, H * 0.33);
  cx.lineTo(W, H * 0.4);
  cx.lineTo(0, H * 0.4);
  cx.fill();
  cx.fillStyle = "#5FA862";
  const tw = Math.max(34 * S, W / 26);
  for (let x = -tw; x < W + tw; x += tw * 0.8) {
    const k = hash01(Math.round(x / tw) + 40);
    cx.beginPath();
    cx.arc(x, H * 0.355 - k * 8 * S, tw * (0.55 + k * 0.25), 0, 7);
    cx.fill();
  }
  // 草原
  const g = cx.createLinearGradient(0, H * 0.36, 0, H);
  g.addColorStop(0, "#9BD46B");
  g.addColorStop(1, "#6FB94C");
  cx.fillStyle = g;
  cx.fillRect(0, H * 0.36, W, H * 0.64);
  cx.fillStyle = "rgba(255,255,255,.08)";
  for (let i = 0; i < 6; i += 2) cx.fillRect(0, H * (0.36 + 0.107 * i), W, H * 0.107);
  // 土(マウンドと打席)
  cx.fillStyle = "#E3B878";
  cx.beginPath();
  cx.ellipse(fx(0.5), H * (MOUND_V + 0.012), FW * 0.13, H * 0.022, 0, 0, 7);
  cx.fill();
  cx.beginPath();
  cx.ellipse(fx(0.5), H * (PLATE_V + 0.02), FW * 0.4, H * 0.075, 0, 0, 7);
  cx.fill();
  // ホームベース
  const px = fx(0.5), py = H * PLATE_V, r = 15 * S;
  cx.fillStyle = "#fff";
  cx.strokeStyle = "#B98F55";
  cx.lineWidth = 2 * S;
  cx.beginPath();
  cx.moveTo(px - r, py - r * 0.5);
  cx.lineTo(px + r, py - r * 0.5);
  cx.lineTo(px + r, py + r * 0.15);
  cx.lineTo(px, py + r * 0.7);
  cx.lineTo(px - r, py + r * 0.15);
  cx.closePath();
  cx.fill();
  cx.stroke();
}

/** 拍の輪(ホームの横。無彩色で、球と取り違えない。ontology: beat-visible-only-on-the-character) */
function drawBeat(pos) {
  const b = beatAt(pos);
  if (b.idx < 0) return;
  // 拍の輪は当たる点の右・同じ高さ(入力帯の外)。設計 §2
  const x = fx(0.5) + FW * 0.2, y = contactPoint().y;
  cx.strokeStyle = `rgba(255,255,255,${0.75 * (1 - b.phase)})`;
  cx.lineWidth = 3 * S;
  cx.beginPath();
  cx.arc(x, y, (8 + 12 * b.phase) * S, 0, 7);
  cx.stroke();
  cx.fillStyle = "rgba(255,255,255,.8)";
  cx.beginPath();
  cx.arc(x, y, 4 * S, 0, 7);
  cx.fill();
}

// ---------------------------------------------------------------- 打者・投手・当たる点の形
// 描画と、検証の口(?debug=1 の window.__LH.api)の両方がこの関数を使う(テストプレイのケースが描画と同じ値を測れるように)。
const BATTER_X = 0.3; // 打者の位置(柱の中央から左へ、柱幅の比)。ネギが当たる点まで届く距離にする(設計 §3)

/** 打者の足元(x, y)・身長 h・画像の幅 w・手元(ネギの付け根)hx, hy。ひねる前の構えの形。 */
function batterGeom() {
  const x = fx(0.5) - FW * BATTER_X, y = H * (PLATE_V + 0.065), h = H * BATTER_H;
  let w = h * 0.7, hx = x + h * 0.2, hy = y - h * 0.5;
  if (ART.batter) {
    w = (h * ART.batter.width) / ART.batter.height;
    if (ART.hand) {
      hx = x - w / 2 + w * ART.hand[0];
      hy = y - h + h * ART.hand[1];
    }
  }
  return { x, y, h, w, hx, hy };
}

/** 当たる点: ボールがホームの上・打者の腰の高さ(身長の 45%)に届く所(設計 §2b §3)。 */
function contactPoint() {
  return { x: fx(0.5), y: H * PLATE_V - H * BATTER_H * 0.45, r: 19 * S };
}

/** 押してから ms の、体のひねり。rot = 足元を支点に前へ倒れる角度(度)、sx = 横の縮み(腰と胸を回す)、dx = 体重移動(柱幅の比)。ms < 0 は構え。 */
function batterPose(ms) {
  let k = 0;
  if (ms >= 0 && ms < 40) k = (ms / 40) * 0.5;
  else if (ms >= 40 && ms < 200) k = 0.5 + 0.5 * ((ms - 40) / 160);
  else if (ms >= 200 && ms < 320) k = 1;
  else if (ms >= 320 && ms < 520) k = 1 - (ms - 320) / 200;
  return { rot: 5 * k, sx: 1 - 0.08 * k, dx: 0.025 * k };
}

/** 打者の絵の点を、ひねった後の画面の点にする。 */
function poseXform(g, bp) {
  const r = (bp.rot * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r), ox = g.x + bp.dx * FW;
  return (px, py) => {
    const x0 = (px - g.x) * bp.sx, y0 = py - g.y;
    return [ox + x0 * c - y0 * s, g.y + x0 * s + y0 * c];
  };
}

/**
 * 押してから ms のネギ。手元 (hx, hy)・角度 a(画面の右が 0、下向きが正)・画面での長さ len。
 * 構え: 後ろの肩の上で左上を指す。0ms: 当たりの手前(右下から来る)。40ms: 当たる点を通る。
 * 40〜200ms: 同じ向きに回り続けて前の肩の上へ巻きつく(奥へ向くので短く見える)。地面は指さない。320〜520ms: 構えに戻る。
 */
function negiPose(ms) {
  const g = batterGeom(), c = contactPoint();
  const [hx, hy] = poseXform(g, batterPose(ms))(g.hx, g.hy);
  const aC = Math.atan2(c.y - hy, c.x - hx);
  const L = clamp(Math.hypot(c.x - hx, c.y - hy) / 0.62, g.h * 0.4, g.h * 0.8); // 当たる点がネギの葉(先から 4 割)に来る長さ
  const REST = aC - 1.95, START = aC + 0.5, WRAP = aC - 2.6;
  let a = REST, len = L;
  if (ms >= 0 && ms < 40) a = lerp(START, aC, ms / 40);
  else if (ms >= 40 && ms < 200) {
    const t = 1 - (1 - (ms - 40) / 160) ** 2;
    a = lerp(aC, WRAP, t);
    len = L * lerp(1, 0.62, t);
  } else if (ms >= 200 && ms < 320) {
    a = WRAP;
    len = L * 0.62;
  } else if (ms >= 320 && ms < 520) {
    const t = (ms - 320) / 200;
    a = lerp(WRAP, REST, t);
    len = L * lerp(0.62, 1, t);
  }
  return { hx, hy, a, len, L, aC, START };
}

/** 投手の動き。rot = 足元を支点にした角度(度。負 = 後ろへ反る、正 = 前へ倒れ込む)、lift = 伸び上がり(px)。設計 §4 */
function pitcherPose(pos) {
  let rot = 0, lift = 0;
  if (G.chart) {
    for (const p of G.chart.pitches) {
      const d = pos - (p.t - G.chart.flight); // 放してからの時刻
      if (d > 400) continue;
      if (d < -500) break;
      if (d < -350) rot = -6 * ((d + 500) / 150);
      else if (d < 0) rot = -6;
      else if (d < 80) rot = lerp(-6, 8, d / 80);
      else if (d < 150) rot = 8;
      else rot = lerp(8, 0, (d - 150) / 250);
      lift = d < 0 ? 3 * S * clamp((d + 500) / 150, 0, 1) : 0;
      break;
    }
  }
  return { rot, lift };
}

/** いちばん新しい「pos 以前に振った」記録から何 ms たったか。振っていなければ -1(構え)。 */
function swingMs(pos) {
  let last = -1e9;
  for (let k = G.swings.length - 1; k >= 0; k--) {
    if (G.swings[k] <= pos) {
      last = G.swings[k];
      break;
    }
  }
  const d = pos - last;
  return d >= 0 && d <= 520 ? d : -1;
}

function drawPitcher(pos) {
  const x = fx(0.5), y = H * MOUND_V, h = H * PITCHER_H;
  const pp = pitcherPose(pos);
  if (ART.pitcher) {
    const im = ART.pitcher, w = (im.width * h) / im.height;
    cx.save();
    cx.translate(x, y);
    cx.rotate((pp.rot * Math.PI) / 180);
    cx.drawImage(im, -w / 2, -h - pp.lift, w, h);
    cx.restore();
    return;
  }
  // 仮の投手(画像が無いとき)
  cx.save();
  cx.translate(x, y);
  cx.rotate((pp.rot * Math.PI) / 180);
  cx.fillStyle = "#F4E3C1";
  cx.strokeStyle = "#7A5A3A";
  cx.lineWidth = 2 * S;
  cx.beginPath();
  cx.ellipse(0, -h * 0.32, h * 0.24, h * 0.3, 0, 0, 7);
  cx.fill();
  cx.stroke();
  cx.beginPath();
  cx.arc(0, -h * 0.76, h * 0.22, 0, 7);
  cx.fill();
  cx.stroke();
  cx.restore();
}

function drawBatter(pos) {
  const g = batterGeom();
  const ms = swingMs(pos);
  const b = beatAt(pos);
  const bob = ms < 0 ? Math.sin(b.phase * Math.PI) * 2 * S : 0;
  const bp = batterPose(ms);
  const on = (k) => !(G.hide && G.hide.has(k));
  if (on("shadow")) {
    cx.fillStyle = "rgba(0,0,0,.15)";
    cx.beginPath();
    cx.ellipse(g.x + bp.dx * FW, g.y, g.h * 0.3, g.h * 0.05, 0, 0, 7);
    cx.fill();
  }
  // 体(足元を支点に前へ倒し、横に縮めて、腰と胸を回したように見せる)
  cx.save();
  cx.translate(g.x + bp.dx * FW, g.y);
  cx.rotate((bp.rot * Math.PI) / 180);
  cx.scale(bp.sx, 1);
  if (ART.batter) {
    cx.drawImage(ART.batter, -g.w / 2, -g.h - bob, g.w, g.h);
  } else {
    cx.fillStyle = "#4A5560";
    cx.beginPath();
    cx.ellipse(0, -g.h * 0.42 - bob, g.h * 0.13, g.h * 0.2, 0, 0, 7);
    cx.fill();
    cx.fillStyle = "#33BDB2";
    cx.beginPath();
    cx.arc(0, -g.h * 0.8 - bob, g.h * 0.17, 0, 7);
    cx.fill();
  }
  cx.restore();
  const n = negiPose(ms);
  const hx = n.hx, hy = n.hy - bob;
  // 残像: 振っている 0〜200ms は、ネギの先が通った扇を半透明で(設計 §3)
  if (ms >= 0 && ms < 200 && on("trail")) {
    cx.fillStyle = `rgba(255,255,255,${0.42 * (1 - ms / 200)})`;
    cx.beginPath();
    cx.moveTo(hx, hy);
    cx.arc(hx, hy, n.len, n.START, n.a, true);
    cx.closePath();
    cx.fill();
  }
  // ネギ(白い根元を握り、緑の葉で打つ)
  const c = Math.cos(n.a), s = Math.sin(n.a), L = n.len;
  if (on("negi")) {
    cx.lineCap = "round";
    cx.strokeStyle = "#3B2A1A";
    cx.lineWidth = g.h * 0.075;
    cx.beginPath();
    cx.moveTo(hx, hy);
    cx.lineTo(hx + c * L, hy + s * L);
    cx.stroke();
    cx.strokeStyle = "#F7F7EC";
    cx.lineWidth = g.h * 0.05;
    cx.beginPath();
    cx.moveTo(hx, hy);
    cx.lineTo(hx + c * L * 0.5, hy + s * L * 0.5);
    cx.stroke();
    cx.strokeStyle = "#6CC04A";
    cx.beginPath();
    cx.moveTo(hx + c * L * 0.5, hy + s * L * 0.5);
    cx.lineTo(hx + c * L, hy + s * L);
    cx.stroke();
  }
  // 当たったとき: 当たる点に星(はじける光)
  for (let i = G.results.length - 1; i >= 0 && on("star"); i--) {
    const r = G.results[i];
    if (!r || r.res === "whiff" || r.res === "look") continue;
    const age = pos - r.at;
    if (age < 0 || age > 160) continue;
    const cp = contactPoint(), q = age / 160, R = (14 + 22 * q) * S;
    cx.save();
    cx.translate(cp.x, cp.y);
    cx.globalAlpha = 1 - q;
    cx.fillStyle = r.res === "big" ? "#FFD84A" : "#FFFFFF";
    cx.strokeStyle = "#3B2A1A";
    cx.lineWidth = 2 * S;
    cx.beginPath();
    for (let k = 0; k < 16; k++) {
      const rr = k % 2 ? R * 0.42 : R, ang = (k * Math.PI) / 8;
      cx.lineTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
    }
    cx.closePath();
    cx.fill();
    cx.stroke();
    cx.restore();
    break;
  }
}

/** 野球のボール: 白い丸に赤い縫い目(設計 §2b)。 */
function drawBaseball(x, y, r, fill = "#fff") {
  cx.fillStyle = fill;
  cx.strokeStyle = "#3B2A1A";
  cx.lineWidth = Math.max(1, 2 * S * Math.min(1, r / (12 * S)));
  cx.beginPath();
  cx.arc(x, y, r, 0, 7);
  cx.fill();
  cx.stroke();
  cx.save();
  cx.beginPath();
  cx.arc(x, y, r * 0.92, 0, 7);
  cx.clip();
  cx.strokeStyle = "#D9473B";
  cx.lineWidth = Math.max(1, r * 0.11);
  for (const side of [-1, 1]) {
    const ox = x + side * r * 1.3;
    cx.beginPath();
    cx.arc(ox, y, r * 0.95, side < 0 ? -0.75 : Math.PI - 0.75, side < 0 ? 0.75 : Math.PI + 0.75);
    cx.stroke();
    if (r > 7 * S) {
      for (const t of [-0.45, 0, 0.45]) {
        const ang = (side < 0 ? 0 : Math.PI) + t, px = ox + Math.cos(ang) * r * 0.95, py = y + Math.sin(ang) * r * 0.95;
        const nx = Math.cos(ang), ny = Math.sin(ang);
        cx.beginPath();
        cx.moveTo(px - nx * r * 0.13 - ny * r * 0.1, py - ny * r * 0.13 + nx * r * 0.1);
        cx.lineTo(px + nx * r * 0.13 - ny * r * 0.1, py + ny * r * 0.13 + nx * r * 0.1);
        cx.stroke();
      }
    }
  }
  cx.restore();
}

/**
 * 投げた球 p の、pos での位置。影は地面をマウンドからホームへ進み、球は投手の手元の高さから出て、
 * ホームの上・打者の腰の高さ(当たる点)に届く(設計 §2b)。u > 1 は手前(捕手の位置)へ抜ける。
 */
function ballPath(p, pos) {
  const C = G.chart, c = contactPoint();
  const u = (pos - (p.t - C.flight)) / C.flight;
  const g0 = H * MOUND_V, g1 = H * PLATE_V;
  const h0 = H * PITCHER_H * 0.55, h1 = g1 - c.y;
  const gy = lerp(g0, g1, u);
  const hgt = lerp(h0, h1, Math.min(u, 1)) * (u > 1 ? Math.max(0, 1 - (u - 1) * 2.5) : 1) + Math.sin(clamp(u, 0, 1) * Math.PI) * H * 0.012;
  return { u, x: c.x, y: gy - hgt, gy, rad: lerp(6, 19, Math.min(Math.max(u, 0), 1.1)) * S };
}

function textOf(p, pos, all) {
  let s = "";
  for (const c of p.chars) if (all || c.s <= pos) s += c.text;
  return s || p.chars[0].text;
}

/** 球に載せる文字。長いことばは頭の数文字だけ(全文は掲示板にある)。 */
function ballLabel(p) {
  const t = textOf(p, 0, true);
  return t.length > 5 ? t.slice(0, 4) + "…" : t;
}

/** 角丸の四角を path にする。古い Safari(16 未満)などには roundRect が無いので、arcTo で代わりに描く。 */
function rrect(x, y, w, h, r) {
  if (cx.roundRect) return cx.roundRect(x, y, w, h, r);
  r = Math.min(r, w / 2, h / 2);
  cx.moveTo(x + r, y);
  cx.arcTo(x + w, y, x + w, y + h, r);
  cx.arcTo(x + w, y + h, x, y + h, r);
  cx.arcTo(x, y + h, x, y, r);
  cx.arcTo(x, y, x + w, y, r);
  cx.closePath();
}

function outlined(text, x, y, fill, stroke, lw) {
  cx.lineJoin = "round";
  cx.strokeStyle = stroke;
  cx.lineWidth = lw;
  cx.strokeText(text, x, y);
  cx.fillStyle = fill;
  cx.fillText(text, x, y);
}

/** スタンド(空)に届いたことばの位置。打球の方向と球の番号で決まる。 */
function landing(p, r, order) {
  const dir = direction(r.dt);
  return {
    x: fx(0.5) + dir * FW * 0.34 + (hash01(p.idx) - 0.5) * FW * 0.14,
    y: H * (0.155 + 0.027 * (order % 5)),
  };
}

function drawBalls(pos) {
  const C = G.chart, P = C.pitches;
  const px = fx(0.5), y1 = contactPoint().y; // 打ち返したことばは、当たる点から飛ぶ
  cx.textAlign = "center";
  cx.textBaseline = "middle";
  let hrOrder = 0, hrTotal = 0;
  // 記録は「描く時刻より前のもの」だけを使う(打つ前の球を打球として描かない。巻き戻しや検証で時刻を戻したときも整合する)
  const resAt = (i) => (G.results[i] && G.results[i].at <= pos ? G.results[i] : undefined);
  for (let i = 0; i < P.length; i++) if (resAt(i) && isHomerun(resAt(i).res)) hrTotal++;
  for (let i = 0; i < P.length; i++) {
    const p = P[i], r = resAt(i);
    const rel = p.t - C.flight;
    if (rel > pos) break;
    const hit = r && r.res !== "look" && r.res !== "whiff";
    if (!hit) {
      // 飛んでくる球(まだ声になっていない=輪郭だけ)。空振り・見逃しはそのまま手前(捕手の位置)へ抜ける
      const bp = ballPath(p, pos), u = bp.u;
      if (u > 1.4) continue;
      const rad = bp.rad, y = bp.y;
      const al = u > 1 ? clamp(1 - (u - 1) / 0.4, 0, 1) : 1;
      cx.globalAlpha = al;
      cx.fillStyle = "rgba(0,0,0,.18)"; // 地面の影
      cx.beginPath();
      cx.ellipse(px, bp.gy, rad * 0.9, rad * 0.3, 0, 0, 7);
      cx.fill();
      drawBaseball(px, y, rad, r ? "#CFCFC8" : "#fff");
      cx.font = font(lerp(13, 27, Math.min(u, 1)) * S);
      outlined(ballLabel(p), px, y - rad - lerp(10, 20, Math.min(u, 1)) * S, r ? "#B8B8B0" : "#fff", r ? "#77776F" : "#3B2A1A", 4 * S);
      cx.globalAlpha = 1;
      continue;
    }
    const hr = isHomerun(r.res);
    const dir = direction(r.dt);
    const el = pos - r.at;
    const col = r.res === "big" ? "#FFD84A" : hr ? "#33BDB2" : "#fff";
    if (hr) {
      const order = hrOrder++;
      const L = landing(p, r, order);
      const u = clamp(el / 1000, 0, 1);
      const cxm = (px + L.x) / 2, cym = -H * 0.05;
      const k = 1 - u;
      const x = k * k * px + 2 * k * u * cxm + u * u * L.x;
      const y = k * k * y1 + 2 * k * u * cym + u * u * L.y;
      const age = hrTotal - 1 - order; // 新しいほど 0
      const settled = u >= 1;
      cx.globalAlpha = settled ? (age < 10 ? 1 : 0.5) : 1;
      const fs = (settled ? (r.res === "big" ? 17 : 14) : lerp(26, 16, u)) * S;
      cx.font = font(fs);
      const t = textOf(p, pos, false);
      const w = cx.measureText(t).width / 2 + 4;
      const tx = clamp(x, w, W - w);
      if (!settled) {
        cx.fillStyle = "#fff";
        cx.strokeStyle = "#3B2A1A";
        cx.lineWidth = 2 * S;
        cx.beginPath();
        cx.arc(x, y + fs * 0.9, lerp(12, 4, u) * S, 0, 7);
        cx.fill();
        cx.stroke();
      } else if (el < 1500) {
        // 届いた瞬間のきらめき
        const q = (el - 1000) / 500;
        cx.strokeStyle = `rgba(255,255,255,${1 - q})`;
        cx.lineWidth = 3 * S;
        cx.beginPath();
        cx.arc(tx, y, (10 + 30 * q) * S, 0, 7);
        cx.stroke();
      }
      outlined(t, tx, y, col, "#3B2A1A", 4 * S);
      cx.globalAlpha = 1;
    } else {
      // ヒット: 内野に落ちて消える
      if (el > 1800) continue;
      const u = clamp(el / 600, 0, 1);
      const x = px + dir * FW * 0.28 * u, y = lerp(y1, H * 0.5, u) - Math.sin(u * Math.PI) * H * 0.06;
      cx.globalAlpha = clamp((1800 - el) / 600, 0, 1);
      cx.font = font(17 * S);
      outlined(textOf(p, pos, false), x, y, col, "#3B2A1A", 4 * S);
      cx.globalAlpha = 1;
    }
  }
}

const LABEL = { big: "特大ホームラン!", hr: "ホームラン!", hit: "ヒット", whiff: "からぶり", look: "みのがし" };
function drawJudge(pos) {
  let last = null;
  for (let i = G.results.length - 1; i >= 0; i--) {
    const r = G.results[i];
    if (r && r.at <= pos && (!last || r.at > last.at)) last = r;
    if (r && pos - r.at > 3000) break;
  }
  if (!last) return;
  const el = pos - last.at;
  if (el < 0 || el > 800) return;
  const hr = isHomerun(last.res);
  // 柱の右端に右寄せ、ワイプの下(50%)。球の通り道(柱の中央 ± 当たる点の半径 + 6px)より右に収める(設計 §2)
  cx.textAlign = "right";
  cx.textBaseline = "middle";
  cx.globalAlpha = clamp((800 - el) / 250, 0, 1);
  const x = fx(0.985), y = H * 0.5, room = x - (fx(0.5) + contactPoint().r + 6);
  let fs = (hr ? 22 : 18) * S * (1 + 0.1 * Math.max(0, 1 - el / 120));
  cx.font = font(fs);
  const tw = cx.measureText(LABEL[last.res]).width + 10 * S; // 縁取りの分
  if (tw > room) cx.font = font((fs *= room / tw));
  outlined(LABEL[last.res], x, y, last.res === "big" ? "#FFD84A" : hr ? "#fff" : "#F0EDE2", hr ? "#E0563B" : "#5B4A3A", 5 * S);
  if (last.res !== "look" && last.res !== "big") {
    cx.font = font(13 * S, 700);
    const s = (last.dt < 0 ? "はやい" : "おそい") + (DEBUG ? ` ${Math.round(last.dt)}ms` : "");
    outlined(s, x, y + fs * 0.9, "#fff", "#5B4A3A", 4 * S);
  }
  cx.globalAlpha = 1;
}

/** 掲示板: いまのフレーズ。投げられる文字だけ色を付ける(ontology: lyric-color-must-match-the-chart) */
function drawBoard(pos) {
  const bx = fx(0.5), bw = Math.min(FW * 0.94, 560 * S), by = H * 0.055, bh = H * 0.062;
  cx.fillStyle = "#FFF8E7";
  cx.strokeStyle = "#3B2A1A";
  cx.lineWidth = 3 * S;
  cx.beginPath();
  rrect(bx - bw / 2, by, bw, bh, 10 * S);
  cx.fill();
  cx.stroke();
  const phs = G.song.phrases;
  let pi = -1;
  for (let i = 0; i < phs.length; i++) {
    if (phs[i].e + 600 >= pos) {
      if (phs[i].s - 2500 <= pos) pi = i;
      break;
    }
  }
  if (pi < 0) return;
  const chars = phs[pi].chars;
  let fs = 21 * S;
  cx.font = font(fs);
  const full = chars.map((c) => c.text).join("");
  const tw = cx.measureText(full).width;
  if (tw > bw - 20 * S) {
    fs *= (bw - 20 * S) / tw;
    cx.font = font(fs);
  }
  cx.textAlign = "left";
  cx.textBaseline = "middle";
  let x = bx - cx.measureText(full).width / 2;
  const y = by + bh / 2;
  chars.forEach((c, ci) => {
    const w = cx.measureText(c.text).width;
    const idx = G.pitched.get(pi + ":" + ci);
    const sung = c.s <= pos;
    if (idx != null) {
      const r = G.results[idx];
      cx.fillStyle = r ? (isHomerun(r.res) ? "#33BDB2" : "#B8B0A0") : "#E0563B";
      cx.fillRect(x, y + fs * 0.62, w, 3 * S);
      cx.fillStyle = r ? (isHomerun(r.res) ? "#1E8F86" : "#9A9284") : "#E0563B";
    } else cx.fillStyle = sung ? "#3B2A1A" : "#B9AB93";
    cx.fillText(c.text, x, y);
    x += w;
  });
}

function drawHud() {
  const t = tally(G.chart.pitches, G.results);
  const n = G.chart.pitches.length;
  cx.textBaseline = "middle";
  cx.textAlign = "right";
  cx.font = font(15 * S);
  const done = t.homeruns >= G.chart.quota;
  outlined(`ホームラン ${t.homeruns} / ノルマ ${G.chart.quota}`, W - 10, H * 0.028, done ? "#FFD84A" : "#fff", "#3B2A1A", 4 * S);
  cx.textAlign = "left";
  cx.font = font(12 * S, 700);
  outlined(`のこり ${n - t.thrown}球`, 54, H * 0.028, "#fff", "#3B2A1A", 3.5 * S);
  if (G.song) {
    cx.textAlign = "center";
    cx.font = font(10 * S, 700);
    cx.fillStyle = "rgba(255,255,255,.9)";
    cx.fillText(`♪ ${G.song.title} / ${G.song.artist}`, fx(0.5), H - 9);
  }
}


// ---------------------------------------------------------------- 観客(ライブ会場)
// デザイン基本設計 §5。スタンドの左右の翼に、顔のない丸い頭と体の観客。ペンライトが拍で揺れる。
// 位置・色・揺れの位相は番号から決める(同じプレイなら同じ絵)。背景画像に合わせて、画像の範囲(BG)から座標を取る。
const CROWD_COLORS = ["#F7A8B8", "#8FB8E8", "#F7D86A", "#9EDCCB", "#FFFFFF", "#C9A8E8"];
/** 観客の並び(描画と検証の口の両方が使う)。人ごとに位置・半径・弾み・服の色・ペンライトの角度(無ければ null)。 */
function crowdPeople(pos) {
  const b = G.chart && G.mode !== "loading" && G.mode !== "ready" ? beatAt(pos) : { phase: (performance.now() % 600) / 600 };
  let hr = 0;
  if (G.chart) for (let i = 0; i < G.results.length; i++) if (G.results[i] && isHomerun(G.results[i].res)) hr++;
  const lights = clamp(0.3 + hr * 0.04, 0.3, 1); // ボルテージ: 連続ホームランでペンライトが増える
  const out = [];
  for (let wing = 0; wing < 2; wing++) {
    const u0 = wing === 0 ? 0.015 : 0.63, u1 = wing === 0 ? 0.37 : 0.985; // 中央(0.385〜0.615)はステージ前で空ける(体の端まで含めて)
    for (let r = 0; r < 4; r++) {
      const v = 0.168 + r * 0.021; // 画像内の高さの比
      const n = 11 + (r % 2); // 1 段 11〜12 人(設計 §5: 10〜14)
      let prevCol = -1;
      const rad = BG.w * (0.0095 + r * 0.0009);
      for (let c = 0; c < n; c++) {
        const id = wing * 400 + r * 40 + c;
        const u = lerp(u0, u1, (c + 0.5 + (r % 2) * 0.35 - 0.17) / n);
        let ci = Math.floor(hash01(id + 3) * CROWD_COLORS.length);
        if (ci === prevCol) ci = (ci + 1) % CROWD_COLORS.length; // 隣どうし同じ服の色にしない
        prevCol = ci;
        out.push({
          wing, row: r, u, rad, col: CROWD_COLORS[ci],
          x: BG.x + BG.w * u + (hash01(id) - 0.5) * rad * 0.6,
          y: BG.y + BG.h * v + (hash01(id + 90) - 0.5) * rad * 0.4,
          hop: Math.max(0, Math.sin((b.phase + hash01(id + 7) * 0.15) * Math.PI)) * rad * 0.18, // 拍で小さく弾む
          light: hash01(id + 11) < lights ? { sway: Math.sin((b.phase + hash01(id + 21)) * Math.PI * 2) * 0.55 + (hash01(id + 5) - 0.5) * 0.3, gold: hash01(id + 31) >= 0.8 } : null,
        });
      }
    }
  }
  return out;
}

function drawCrowd(pos) {
  for (const p of crowdPeople(pos)) {
    const { x, y, rad, hop } = p;
    cx.lineWidth = Math.max(1, rad * 0.16);
    cx.strokeStyle = "#3B2A1A";
    cx.fillStyle = p.col; // 体
    cx.beginPath();
    cx.arc(x, y + rad * 1.55 - hop, rad * 1.15, Math.PI, 0);
    cx.closePath();
    cx.fill();
    cx.stroke();
    cx.fillStyle = "#F7D9C4"; // 頭
    cx.beginPath();
    cx.arc(x, y - hop, rad * 0.78, 0, 7);
    cx.fill();
    cx.stroke();
    if (p.light) { // ペンライト
      const lx = x + rad * 0.9, ly = y + rad * 0.4 - hop;
      cx.strokeStyle = p.light.gold ? "#FFD84A" : "#33BDB2";
      cx.lineWidth = Math.max(1.5, rad * 0.32);
      cx.lineCap = "round";
      cx.beginPath();
      cx.moveTo(lx, ly);
      cx.lineTo(lx + Math.sin(p.light.sway) * rad * 1.9, ly - Math.cos(p.light.sway) * rad * 1.9);
      cx.stroke();
    }
  }
}

// ---------------------------------------------------------------- 打球のワイプ(外野のカメラ)
// 設計 §6。メインの画面は内野。打ったあと、ボールが外野のどこまで飛んだかを、テレビ中継のようなワイプで見せる。
// 結果(G.results)から毎フレーム求めるので、曲の巻き戻しでも整合する。位置の計算は carry.js(純関数)。
const STAND_COLORS = ["#F7C3B8", "#BFD0E8", "#FBE59A", "#BFE0C8", "#D7C7EC"];

/** いま見せる打球(いちばん新しい当たり)と、ワイプの枠・進み具合。打っていなければ open = 0。 */
function wipeState(pos) {
  if (!G.chart) return { open: 0 };
  let li = -1;
  for (let i = 0; i < G.results.length; i++) {
    const r = G.results[i];
    if (!r || r.at > pos || r.res === "whiff" || r.res === "look") continue;
    if (li < 0 || r.at > G.results[li].at) li = i;
  }
  if (li < 0) return { open: 0 };
  const r = G.results[li];
  const c = carry(r.res, r.dt, G.chart.pitches[li].idx);
  const age = pos - r.at, f = wipeFlight(c, age);
  if (f.open <= 0) return { open: 0 };
  const w = Math.min(FW * 0.34, 170 * S), h = Math.min(H * 0.19, w * 0.75); // 柱の 34%。倒れ込む投手と 6px 以上離す(設計 §6)
  return {
    open: f.open, rect: { x: fx(0.985) - w, y: H * 0.28, w, h },
    t: f.t, landed: f.landed, rolled: f.rolled,
    shown: Math.round(c.dist * Math.min(1, f.t)), dist: c.dist, place: c.place,
    landU: wipeProject(c.x, c.y, 0).u, ballM: Math.hypot(f.x, f.y), res: r.res, c, f, age, idx: li,
  };
}

function drawWipe(pos) {
  const ws = wipeState(pos);
  if (!ws.open) return;
  const { x, y, w, h } = ws.rect, c = ws.c, f = ws.f;
  const P = (mx, my, mz = 0) => {
    const p = wipeProject(mx, my, mz);
    return [p.u * w, p.v * h, p.s];
  };
  const deg = (d) => (d * Math.PI) / 180;
  const along = (dist, z, a0 = -62, a1 = 62, step = 4) => {
    const pts = [];
    for (let a = a0; a <= a1; a += step) pts.push(P(Math.sin(deg(a)) * dist(a), Math.cos(deg(a)) * dist(a), z));
    return pts;
  };
  const poly = (pts, fill) => {
    cx.fillStyle = fill;
    cx.beginPath();
    pts.forEach(([px, py], i) => (i ? cx.lineTo(px, py) : cx.moveTo(px, py)));
    cx.closePath();
    cx.fill();
  };
  cx.save();
  cx.translate(x + w, y); // 右上の角から開く
  cx.scale(ws.open, ws.open);
  cx.translate(-w, 0);
  cx.save();
  cx.beginPath();
  rrect(0, 0, w, h, 12 * S);
  cx.clip();
  // 空と芝
  cx.fillStyle = "#BFE6F2";
  cx.fillRect(0, 0, w, h);
  const wall0 = along(fence, 0), wall1 = along(fence, 4);
  poly([...wall0, [w + 20, h + 20], [-20, h + 20]], "#D6EBA0");
  // 芝の刈り目と内野の土・ファウルライン
  cx.strokeStyle = "rgba(120,160,70,.25)";
  cx.lineWidth = 3 * S;
  for (const m of [45, 75]) {
    const pts = along(() => m, 0, -45, 45, 5);
    cx.beginPath();
    pts.forEach(([px, py], i) => (i ? cx.lineTo(px, py) : cx.moveTo(px, py)));
    cx.stroke();
  }
  poly([P(0, 0), ...along(() => 30, 0, -45, 45, 5)], "#F0D2A2");
  cx.strokeStyle = "#FFFFFF";
  cx.lineWidth = 1.6 * S;
  for (const sg of [-1, 1]) {
    const [ax, ay] = P(0, 0), [bx, by] = P(sg * Math.sin(deg(45)) * 98, Math.cos(deg(45)) * 98);
    cx.beginPath();
    cx.moveTo(ax, ay);
    cx.lineTo(bx, by);
    cx.stroke();
  }
  // フェンス(壁)と、その向こうのスタンド(段ごとに高くなる)
  poly([...wall1, ...wall0.slice().reverse()], "#5E8C6A");
  const landA = Math.atan2(c.x, c.y);
  for (let i = 0; i < 6; i++) {
    const r0 = along((a) => fence(a) + 4 + i * 7, 4 + i * 4), r1 = along((a) => fence(a) + 11 + i * 7, 8 + i * 4);
    poly([...r0, ...r1.slice().reverse()], STAND_COLORS[i % STAND_COLORS.length]);
    // 観客(丸い頭)。ホームランが落ちた近くは跳ねる
    for (let a = -58, k = 0; a <= 58; a += 6, k++) {
      const d = fence(a) + 8 + i * 7;
      const near = c.homerun && ws.landed && Math.abs(deg(a) - landA) < deg(14) && ws.age - WIPE_T.fly < 1200;
      const hop = near ? Math.abs(Math.sin((ws.age - WIPE_T.fly) / 90 + k)) * 3 : 0;
      const [px, py, sc] = P(Math.sin(deg(a)) * d, Math.cos(deg(a)) * d, 6 + i * 4 + hop);
      cx.fillStyle = CROWD_COLORS[(i * 3 + k) % CROWD_COLORS.length];
      cx.beginPath();
      cx.arc(px, py, Math.max(1.2, 3.2 * S * sc), 0, 7);
      cx.fill();
    }
  }
  // フェンスの距離の数字
  cx.textAlign = "center";
  cx.textBaseline = "middle";
  cx.font = font(9 * S, 800);
  for (const a of [-45, 0, 45]) { // 左右のライン際(45°)と、センター
    const [px, py] = P(Math.sin(deg(a)) * fence(a), Math.cos(deg(a)) * fence(a), 2);
    outlined(String(Math.round(fence(a))), px - Math.sign(a) * 11 * S, py, "#FFFFFF", "#2E4A36", 3 * S);
  }
  // 打球: 軌跡(点)・影・ボール。落ちた所(ホームラン)は光る
  cx.fillStyle = "rgba(255,255,255,.85)";
  for (let q = 0.06; q < Math.min(f.t, 1); q += 0.08) {
    const g = wipeFlight(c, q * WIPE_T.fly), [px, py, sc] = P(g.x, g.y, g.z);
    cx.beginPath();
    cx.arc(px, py, Math.max(1, 1.6 * S * sc), 0, 7);
    cx.fill();
  }
  const [sx, sy, ss] = P(f.x, f.y, 0);
  cx.fillStyle = "rgba(0,0,0,.25)";
  cx.beginPath();
  cx.ellipse(sx, sy, Math.max(2, 6 * S * ss), Math.max(1, 2 * S * ss), 0, 0, 7);
  cx.fill();
  if (ws.landed && c.homerun) {
    const q = Math.min(1, (ws.age - WIPE_T.fly) / 600);
    cx.strokeStyle = `rgba(255,216,74,${1 - q})`;
    cx.lineWidth = 3 * S;
    cx.beginPath();
    cx.arc(sx, sy, (6 + 26 * q) * S * Math.max(0.5, ss), 0, 7);
    cx.stroke();
  }
  const [bx, by, bs] = P(f.x, f.y, f.z);
  drawBaseball(bx, by, Math.max(3 * S, 8 * S * bs));
  cx.restore();
  // 札・距離・場所
  cx.textAlign = "left";
  cx.font = font(10 * S, 800);
  const chipW = cx.measureText("だきゅう").width + 14 * S;
  cx.fillStyle = "#FFF8E7";
  cx.strokeStyle = "#3B2A1A";
  cx.lineWidth = 2 * S;
  cx.beginPath();
  rrect(7 * S, 7 * S, chipW, 18 * S, 6 * S);
  cx.fill();
  cx.stroke();
  cx.fillStyle = "#3B2A1A";
  cx.fillText("だきゅう", 14 * S, 16.5 * S);
  cx.textAlign = "center";
  cx.font = font(21 * S, 900);
  outlined(`${ws.shown} m`, w / 2, h - 26 * S, c.homerun ? "#1E8F86" : "#3B2A1A", "#FFFFFF", 5 * S);
  if (ws.landed) {
    cx.font = font(10 * S, 800);
    outlined(c.place, w / 2, h - 10 * S, "#3B2A1A", "#FFFFFF", 4 * S);
  }
  cx.strokeStyle = "#3B2A1A";
  cx.lineWidth = 3.5 * S;
  cx.beginPath();
  rrect(0, 0, w, h, 12 * S);
  cx.stroke();
  cx.restore();
}

function frame() {
  requestAnimationFrame(frame); // 先に次を予約する(途中で例外や return があってもループが死なない)
  drawFrame();
}

/** 1 フレーム描く。検証のとき(?debug=1)は、時刻を固定(G.debugPos)し、層を隠せる(G.hide)。 */
function drawFrame() {
  const playing = G.mode === "playing";
  const live = G.chart && (playing || G.mode === "paused" || G.mode === "result");
  const fixed = G.debugPos != null;
  const pos = fixed ? G.debugPos : live ? source.getPosition() : 0;
  if (playing && G.chart && !fixed) update(pos);
  const on = (k) => !(G.hide && G.hide.has(k));
  cx.clearRect(0, 0, W, H);
  if (on("bg")) drawBackground(live ? pos : performance.now());
  if (on("crowd")) drawCrowd(live || fixed ? pos : performance.now());
  if (on("pitcher")) drawPitcher(pos);
  if (G.chart && G.song && G.mode !== "loading" && G.mode !== "ready") {
    if (on("beat")) drawBeat(pos);
    if (on("board")) drawBoard(pos);
    if (on("hud")) drawHud();
    if (on("batter")) drawBatter(pos);
    if (on("balls")) drawBalls(pos);
    if (on("wipe")) drawWipe(pos);
    if (on("judge")) drawJudge(pos);
  } else if (on("batter")) drawBatter(0);
}

// ---------------------------------------------------------------- 起動
// 検証用: ?debug=1 のときだけ、状態をコンソールから見られるようにする(テストプレイで途中の姿を止めて確かめるため)
// 描画と同じ関数を返す(テストプレイのケース lyric-homerun/test/playtest/cases.md の「検証の口」)
if (DEBUG) {
  const sfxLog = [];
  const play0 = sfx.play.bind(sfx);
  sfx.play = (name, ...rest) => {
    sfxLog.push(name);
    return play0(name, ...rest);
  };
  G.hide = new Set();
  G.debugPos = null;
  window.__LH = {
    G, source, swing, ART,
    api: {
      setPos: (ms) => (G.debugPos = ms),
      render: () => drawFrame(),
      makeResult(i, res, dt = 0) {
        const p = G.chart.pitches[i];
        const at = p.t + (res === "look" ? WIN.hit : dt) + G.offset;
        G.results[i] = { res, dt: res === "look" ? 0 : dt, at };
        if (res !== "look") {
          G.swings.push(at);
          G.swings.sort((a, b) => a - b);
        }
        return at;
      },
      clear() {
        G.results.length = 0;
        G.swings.length = 0;
      },
      hide: (names) => (G.hide = new Set(names || [])),
      async snap(name) {
        const body = name.endsWith(".jpg") ? cv.toDataURL("image/jpeg", 0.85) : cv.toDataURL("image/png");
        const r = await fetch("http://127.0.0.1:8765/" + name, { method: "POST", body });
        return r.status;
      },
      contactPoint, batterGeom, batterPose, negiPose, pitcherPose, wipeState,
      crowd: (pos) => crowdPeople(pos),
      poseHand: (ms) => poseXform(batterGeom(), batterPose(ms))(batterGeom().hx, batterGeom().hy),
      pitcherGeom() {
        const h = H * PITCHER_H, w = ART.pitcher ? (h * ART.pitcher.width) / ART.pitcher.height : h * 0.5;
        return { x: fx(0.5), y: H * MOUND_V, h, w };
      },
      release: (i) => G.chart.pitches[i].t - G.chart.flight,
      ballState: (i, pos) => ballPath(G.chart.pitches[i], pos),
      update: (pos) => update(pos),
      finish: () => finish(),
      /** 巻き戻しと同じ処理を通して ms へ移る(それより後の記録は捨てる)。描く時刻も ms に固定する */
      seek(ms) {
        G.debugPos = ms;
        update(ms);
        drawFrame();
      },
      /** メイン画面で、ホームランのことばがスタンドに残る位置(drawBalls と同じ landing) */
      landing(i) {
        let order = 0;
        for (let k = 0; k < i; k++) if (G.results[k] && isHomerun(G.results[k].res)) order++;
        return landing(G.chart.pitches[i], G.results[i], order);
      },
      layout: () => ({ W, H, S, FW, X0, fx0: fx(0), fx1: fx(1), MOUND_V, PLATE_V, BATTER_H, PITCHER_H, BATTER_X }),
      sfxLog,
    },
  };
}

function boot() {
  $("build").textContent = `build ${BUILD}${IS_DEMO ? " demo" : ""}`;
  if (window.LH_BUILD !== BUILD) $("build").textContent += ` (HTML=${window.LH_BUILD} 版が混ざっています。再読み込みしてください)`;
  $("demoLink").href = IS_DEMO ? "?" : "?demo=1";
  $("demoLink").textContent = IS_DEMO ? "実楽曲版(TextAlive)へ" : "デモ(TextAlive 無し・合成伴奏)";

  const pick = $("songPick");
  for (const s of SONGS) pick.add(new Option(s.title, s.code));
  pick.value = store.get("song", SONGS[0].code);
  if (!pick.value) pick.value = SONGS[0].code;
  pick.addEventListener("change", () => {
    store.set("song", pick.value);
    loadSelected();
  });

  const setDiff = (d) => {
    G.diff = DIFFS[d] ? d : "EASY";
    store.set("diff", G.diff);
    for (const b of $("diffRow").children) b.setAttribute("aria-pressed", String(b.dataset.diff === G.diff));
    if (G.song && G.mode !== "playing") buildChart();
  };
  for (const b of $("diffRow").children) b.addEventListener("click", () => setDiff(b.dataset.diff));
  setDiff(G.diff);

  const bind = (id, key, fmt, apply) => {
    const el = $(id), out = $(id + "V");
    el.value = G[key];
    const upd = () => {
      G[key] = Number(el.value);
      out.textContent = fmt(G[key]);
      store.set(key, G[key]);
      if (apply) apply(G[key]);
    };
    el.addEventListener("input", upd);
    upd();
  };
  bind("offset", "offset", (v) => (v > 0 ? "+" : "") + v + "ms");
  bind("songVol", "songVol", (v) => Math.round(v * 100) + "%", (v) => source.setVolume(v));
  bind("sfxVol", "sfxVol", (v) => Math.round(v * 100) + "%", (v) => {
    sfx.volume = v;
    if (sfx.out) sfx.out.gain.value = v;
  });

  $("startBtn").addEventListener("click", () => start().catch((e) => showError("再生を開始できません: " + e)));
  $("quitBtn").addEventListener("click", quit);
  $("pauseBtn").addEventListener("click", pause);
  cv.addEventListener("pointerdown", onPress);
  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    if (e.code === "Space" || e.code === "Enter") {
      if (G.mode === "playing") onPress(e);
    } else if (e.code === "Escape") pause();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
  });

  if (source.kind === "demo") {
    loadSelected();
  } else {
    source.onDiag = () => {};
    source.on("error", (m) => showError(m));
    source.on("appReady", (app) => {
      if (app.managed) $("setup").hidden = true;
      if (!app.songUrl) loadSelected();
    });
    source.on("mediaChange", () => {
      G.songReady = false;
      G.timerReady = false;
      G.loadStarted = performance.now();
      if (G.mode !== "playing") G.mode = "loading";
      updateStart();
    });
    source.on("ready", (song) => onSongReady(song));
    source.on("timerReady", () => {
      G.timerReady = true;
      updateStart();
    });
    source.on("end", () => {
      if (G.mode === "playing" && !source.managed) finish();
    });
    G.loadStarted = performance.now();
    source.init();
    // 見張り: 15秒で経過を出し、45秒で失敗として表示(ontology: watchdog-marks-slow-load-as-error)
    setInterval(() => {
      if (G.mode !== "loading" || !G.loadStarted) return;
      const el = performance.now() - G.loadStarted;
      if (G.songReady && G.timerReady) return;
      if (el > 45000) showError(G.songReady ? "音源の準備が終わりません(45秒)。ページを開き直してください。" : "楽曲の読み込みが終わりません(45秒)。通信環境を確認してください。");
      else if (el > 15000) $("ovText").textContent = "時間がかかっています… " + (source.diag || []).slice(-1).join("");
    }, 1000);
  }
  requestAnimationFrame(frame);
}

// 検証用の覗き窓(ontology: headless-verification-hooks)
window.__lh = { G, source, sfx, finish };
boot();
