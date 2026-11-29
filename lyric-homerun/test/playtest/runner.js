// テストプレイの自動判定 — cases.md(版4)の「自動」のケースを数値で判定し、「目視」のケースの画面を保存する。
// 使い方(?demo=1&debug=1 のページのコンソール。保存には別の端末で python lyric-homerun/tools/playtest-recv.py):
//   const R = await import('/test/playtest/runner.js'); const res = await R.run(); console.table(res)
//   await R.shots()   … 目視のケースの画面(連続フレームを含む)を保存
//   await R.perf()    … F4(表示中の枠で、3 秒のフレーム時間)
// 値の単位は CSS px・角度は rad(画面の右が 0、下向きが正)。ケースの期待は cases.md を正とする。
import { tally, pickPitch } from "../../app/src/judge.js";
import { generatePitches } from "../../app/src/chart.js";
import { carry, fence } from "../../app/src/carry.js";

const L = window.__LH;
if (!L || !L.api) throw new Error("?debug=1 で開いたページで使う(window.__LH.api が無い)");
const A = L.api, G = L.G;
const $ = (id) => document.getElementById(id);
const cv = $("stage");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LAYERS = ["bg", "crowd", "board", "hud", "beat", "pitcher", "batter", "balls", "wipe", "judge"];
const only = (...keep) => LAYERS.filter((k) => !keep.includes(k));
const PARTS = ["shadow", "trail", "negi", "star"];

// ---------------------------------------------------------------- 下ごしらえ
export async function setup() {
  if (G.mode === "ready") {
    $("startBtn").click();
    await sleep(900);
  }
  if (G.mode === "playing") {
    $("pauseBtn").click();
    await sleep(250);
  }
  $("overlay").hidden = true;
  G.offset = 0; // 補正 0 で消化する(cases.md 共通の前提)
  A.clear();
  A.hide([]);
}

const lay = () => A.layout();
function draw(pos, hide = []) {
  A.hide(hide);
  A.setPos(pos);
  A.render();
}
function pixels() {
  const d = cv.width / lay().W;
  return { d, w: cv.width, h: cv.height, data: cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data };
}
/** 条件に合う画素の範囲(CSS px)。region = {x0,y0,x1,y1}(CSS px)で探す範囲を絞る */
function scan(pred, region) {
  const im = pixels(), { d, w, h, data } = im;
  const r = region || { x0: 0, y0: 0, x1: w / d, y1: h / d };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0, sx = 0, sy = 0;
  for (let y = Math.max(0, Math.floor(r.y0 * d)); y < Math.min(h, Math.ceil(r.y1 * d)); y++) {
    for (let x = Math.max(0, Math.floor(r.x0 * d)); x < Math.min(w, Math.ceil(r.x1 * d)); x++) {
      const i = (y * w + x) * 4;
      if (pred(data[i], data[i + 1], data[i + 2], data[i + 3])) {
        n++;
        sx += x;
        sy += y;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return n ? { n, x0: x0 / d, y0: y0 / d, x1: (x1 + 1) / d, y1: (y1 + 1) / d, cx: sx / n / d, cy: sy / n / d } : { n: 0 };
}
/** 最下段の不透明な画素の中央(CSS px) */
function bottomRowCenter(region) {
  const b = scan((r, g, bl, a) => a > 128, region);
  if (!b.n) return null;
  const row = scan((r, g, bl, a) => a > 128, { x0: b.x0, y0: b.y1 - 1.5, x1: b.x1, y1: b.y1 });
  return (row.x0 + row.x1) / 2;
}
const opaque = (r, g, b, a) => a > 128;
const skin = (r, g, b, a) => a > 128 && Math.abs(r - 255) + Math.abs(g - 230) + Math.abs(b - 212) < 60 || (a > 128 && Math.abs(r - 246) + Math.abs(g - 201) + Math.abs(b - 178) < 60);
const red = (r, g, b, a) => a > 128 && r > 180 && g < 120 && b < 120;
const near = (v, want, tol) => Math.abs(v - want) <= tol;
// 背景の絵を置いた範囲(cover)。観客の位置の基準
// 背景は画面の高さに合わせ、柱の中央に置く(設計 §2。横長では左右に反転した絵をつなぐ)
const BG_W = () => { const im = L.ART.background, { W, H } = lay(); return im ? im.width * (H / im.height) : W; };
const BG_X = () => { const { fx0, fx1, W } = lay(); return L.ART.background ? (fx0 + fx1) / 2 - BG_W() / 2 : (W - BG_W()) / 2; };

/** となりの球と十分に離れた球(i)。gap = 前後の到達時刻の間(ms) */
function isolatedPitch(gap = 2600, from = 0) {
  const P = G.chart.pitches;
  for (let i = Math.max(1, from); i < P.length - 1; i++) {
    if (P[i].t - P[i - 1].t >= gap && P[i + 1].t - P[i].t >= gap && P[i].t > 3000) return i;
  }
  rec("前提", false, `前後 ${gap}ms 離れた球が無い(1 番で代用)`);
  return 1;
}
/** どの球からも届かない(pickPitch が -1 の)、拍の頭の時刻 */
function freeBeat(after = 3000) {
  for (const b of G.song.beats) {
    if (b.t < after) continue;
    if (pickPitch(G.chart.pitches, [], b.t) < 0 && G.chart.pitches.every((p) => Math.abs(p.t - b.t) >= 350)) return b.t;
  }
  return null;
}
function beatNear(t) {
  const b = G.song.beats;
  let k = 0;
  while (k < b.length - 2 && b[k].t < t) k++;
  return { t: b[k].t, half: b[k].t + (b[k + 1].t - b[k].t) / 2 };
}
function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
  return { d: Math.hypot(ax + vx * t - px, ay + vy * t - py), t };
}
const tip = (n) => ({ x: n.hx + Math.cos(n.a) * n.len, y: n.hy + Math.sin(n.a) * n.len });

// ---------------------------------------------------------------- ケース
const out = [];
function rec(id, ok, value, note = "") {
  out.push({ id, ok: !!ok, value: typeof value === "number" ? Math.round(value * 1000) / 1000 : value, note });
}

function caseA() {
  const { H, FW } = lay(), cx5 = A.layout().fx0 + FW * 0.5;
  const i = isolatedPitch(), p = G.chart.pitches[i], rel = A.release(i), fl = G.chart.flight;
  // A1 背景の絵の上で、ホームとマウンドの位置
  draw(rel - 1500, only("bg"));
  const plate = scan((r, g, b, a) => r > 245 && g > 245 && b > 240, { x0: A.layout().fx0 + FW * 0.4, y0: H * 0.62, x1: A.layout().fx0 + FW * 0.6, y1: H * 0.78 });
  const mound = scan((r, g, b, a) => r > 245 && g > 245 && b > 240, { x0: A.layout().fx0 + FW * 0.42, y0: H * 0.36, x1: A.layout().fx0 + FW * 0.58, y1: H * 0.44 }); // マウンドの白いプレート
  rec("A1", plate.n && near(plate.cy / H, 0.7, 0.015) && near((plate.cx - A.layout().fx0) / FW, 0.5, 0.02) && mound.n && near(mound.cy / H, 0.4, 0.015),
    `plate y=${(plate.cy / H).toFixed(3)} x=${((plate.cx - A.layout().fx0) / FW).toFixed(3)} mound y=${(mound.cy / H).toFixed(3)}`);
  // A2 縫い目(ほかの球が空中に無い時刻)
  const t2 = p.t - 450, b2 = A.ballState(i, t2);
  draw(t2, only("balls"));
  const box = { x0: b2.x - b2.rad, y0: b2.y - b2.rad, x1: b2.x + b2.rad, y1: b2.y + b2.rad };
  const inR = scan(red, box), allR = scan(red);
  rec("A2", inR.n >= 8 && allR.n === inR.n, `赤 球の中 ${inR.n} / 全体 ${allR.n}`);
  // A3 影と高さと大きさ
  const us = [0, 0.25, 0.5, 0.75, 1], st = us.map((u) => A.ballState(i, rel + u * fl));
  const mono = st.every((s, k) => k === 0 || (s.gy > st[k - 1].gy && s.rad > st[k - 1].rad));
  const h0 = (st[0].gy - st[0].y) / (H * A.layout().PITCHER_H), h1 = (st[4].gy - st[4].y) / (H * A.layout().BATTER_H);
  rec("A3", near(st[0].gy / H, 0.4, 0.01) && near(st[4].gy / H, 0.7, 0.01) && mono && h0 >= 0.5 && h0 <= 0.6 && near(h1, 0.45, 0.02),
    `影 ${(st[0].gy / H).toFixed(3)}→${(st[4].gy / H).toFixed(3)} 高さ 投手比 ${h0.toFixed(3)} 打者比 ${h1.toFixed(3)} 単調 ${mono}`);
  // A4 当たる点
  const cp = A.contactPoint(), want = H * 0.7 - H * A.layout().BATTER_H * 0.45, arr = A.ballState(i, p.t);
  rec("A4", near((cp.x - A.layout().fx0) / FW, 0.5, 0.02) && Math.abs(cp.y - want) <= H * A.layout().BATTER_H * 0.45 * 0.05 && cp.y < H * 0.65 && Math.hypot(arr.x - cp.x, arr.y - cp.y) <= 6,
    `当たる点 y=${(cp.y / H).toFixed(3)} 到達のずれ ${Math.hypot(arr.x - cp.x, arr.y - cp.y).toFixed(2)}px`);
  // A5 投球の動き
  const pp = (d) => A.pitcherPose(rel + d);
  const v = { m500: pp(-500).rot, m350: pp(-350).rot, m100: pp(-100).rot, p40: pp(40).rot, p100: pp(100).rot, p400: pp(400).rot, lift: pp(-200).lift };
  rec("A5", near(v.m500, 0, 1) && near(v.m350, -6, 1.5) && near(v.m100, -6, 1.5) && v.p40 > -6 && v.p40 < 8 && near(v.p100, 8, 1.5) && near(v.p400, 0, 1) && v.lift > 0, JSON.stringify(v));
  // A6 判定の文字: 柱の右端に右寄せ・50%・球の通り道より右・ワイプと交わらない・0.8 秒で消える
  const kinds = ["big", "hr", "hit", "whiff", "look"], dts = { big: 0, hr: 60, hit: 120, whiff: 200, look: 0 };
  const notes = [];
  let ok6 = true;
  const rightEdge = A.layout().fx0 + FW * 0.985, laneR = A.layout().fx0 + FW * 0.5 + A.contactPoint().r + 6;
  for (const res of kinds) {
    A.clear();
    const at = A.makeResult(i, res, dts[res]);
    draw(at + 150, only("judge"));
    const t = scan(opaque);
    A.snap(`a6-${res}.png`);
    const ws = A.wipeState(at + 150);
    const inter = ws.open && !(t.x1 < ws.rect.x || t.x0 > ws.rect.x + ws.rect.w || t.y1 < ws.rect.y || t.y0 > ws.rect.y + ws.rect.h);
    draw(at + 850, only("judge"));
    const gone = scan(opaque).n === 0;
    const ok = t.n && near(t.x1, rightEdge, 3 + 5 * A.layout().S) && near(((t.y0 + t.y1) / 2) / H, 0.5, 0.02) && t.x0 >= laneR && !inter && gone;
    ok6 = ok6 && ok;
    notes.push(`${res}:左${t.x0.toFixed(0)}/道${laneR.toFixed(0)} 右${t.x1.toFixed(0)}/${rightEdge.toFixed(0)} y${((t.y0 + t.y1) / 2 / H).toFixed(3)} 消${gone}`);
  }
  rec("A6", ok6, notes.join(" "), "色は a6-*.png を目視");
  // A7 スコア
  A.clear();
  const t0 = tally(G.chart.pitches, G.results);
  A.makeResult(i, "hr", 0);
  const t1 = tally(G.chart.pitches, G.results);
  rec("A7", t1.homeruns === t0.homeruns + 1 && t1.thrown === t0.thrown + 1, `ホームラン ${t0.homeruns}→${t1.homeruns} 投球 ${t0.thrown}→${t1.thrown}`);
  // A8 観客
  A.clear();
  const bt = beatNear(p.t - 4000);
  const c0 = A.crowd(bt.t), c5 = A.crowd(bt.half);
  const rows = {};
  for (const q of c0) (rows[q.wing + ":" + q.row] = rows[q.wing + ":" + q.row] || []).push(q);
  const perWing = [0, 1].map((w) => Object.keys(rows).filter((k) => k.startsWith(w + ":")).length);
  const perRow = Object.values(rows).map((r) => r.length);
  const adj = Object.values(rows).every((r) => r.every((q, k) => k === 0 || q.col !== r[k - 1].col));
  const center = c0.every((q) => { // 描く範囲(体の半径 1.15 rad とずらし)で、中央 38.5〜61.5% に入らない
    const ext = (q.rad * 1.15 + Math.abs(q.x - (BG_X() + BG_W() * q.u))) / BG_W();
    return q.wing === 0 ? q.u + ext <= 0.385 : q.u - ext >= 0.615;
  });
  const colors = new Set(c0.map((q) => q.col)).size;
  const lights = c0.filter((q) => q.light).length, gold = c0.filter((q) => q.light && q.light.gold).length;
  const swayDiff = c0.some((q, k) => q.light && Math.abs(q.light.sway - c5[k].light.sway) > 0.05);
  const hopOk = c5.some((q) => q.hop > 0) && c5.every((q) => q.hop <= 0.2 * 2 * 0.78 * q.rad + 1e-9); // 頭の直径(2×0.78×rad)の 2 割まで
  draw(bt.t, only("crowd"));
  const s1 = pixels().data.slice();
  draw(bt.t, only("crowd"));
  const s2 = pixels().data;
  let same = s1.length === s2.length;
  for (let k = 0; same && k < s1.length; k += 97) same = s1[k] === s2[k];
  rec("A8", perWing.every((n) => n >= 3 && n <= 4) && perRow.every((n) => n >= 10 && n <= 14) && adj && center && colors === 6 && lights > 0 && gold > 0 && gold < lights && swayDiff && hopOk && same,
    `段 ${perWing} 人 ${Math.min(...perRow)}〜${Math.max(...perRow)} 色 ${colors} 隣の色 ${adj} 中央空き ${center} ペンライト ${lights}(金 ${gold}) 揺れ ${swayDiff} 弾み ${hopOk} 同じ画素 ${same}`);
  // A11 抜けた球
  A.clear();
  A.makeResult(i, "look");
  const a11 = A.ballState(i, rel + 1.1 * fl), a13 = A.ballState(i, rel + 1.3 * fl);
  draw(rel + 1.45 * fl, only("balls"));
  const gone = scan(opaque).n;
  rec("A11", a11.gy > H * 0.7 && a13.gy > a11.gy && gone === 0, `影 1.1:${(a11.gy / H).toFixed(3)} 1.3:${(a13.gy / H).toFixed(3)} 1.45 の画素 ${gone}`);
  // A12 拍の輪
  A.clear();
  draw(bt.t, only("beat"));
  const ring = scan(opaque);
  const gray = scan((r, g, b, a) => a > 30 && Math.max(r, g, b) - Math.min(r, g, b) > 30).n;
  rec("A12", ring.n && near((ring.cx - A.layout().fx0) / FW, 0.7, 0.02) && near(ring.cy, cp.y, H * 0.02) && ring.cy < H * 0.65 && gray === 0,
    `輪 x=${((ring.cx - A.layout().fx0) / FW).toFixed(3)} y=${(ring.cy / H).toFixed(3)} 色のある画素 ${gray}`);
  A.clear();
}

function caseB() {
  const { H, FW, fx0 } = lay();
  const i = isolatedPitch(), p = G.chart.pitches[i];
  const bt = beatNear(p.t - 5000);
  A.clear();
  // B2 打者の絵だけ
  draw(bt.t, [...only("batter"), ...PARTS]);
  const bb = scan(opaque), band = scan(opaque, { x0: 0, y0: bb.y1 - H * 0.03, x1: lay().W, y1: bb.y1 }), bx = (band.x0 + band.x1) / 2;
  rec("B2", near(bb.y1 / H, 0.765, 0.01) && near((bb.y1 - bb.y0) / H, 0.24, 0.01) && near((bx - fx0) / FW, 0.2, 0.03),
    `下端 ${(bb.y1 / H).toFixed(3)} 高さ ${((bb.y1 - bb.y0) / H).toFixed(3)} 足元の中央 ${((bx - fx0) / FW).toFixed(3)}(期待 0.200)`);
  A.snap("b2.png");
  // B3 投手(投球の動きが無い時刻)
  const rel = A.release(i), tq = rel - 900;
  draw(tq, only("pitcher"));
  const pb = scan(opaque);
  rec("B3", near(pb.y1 / H, 0.4, 0.015) && near((pb.y1 - pb.y0) / H, 0.14, 0.01) && near(((pb.x0 + pb.x1) / 2 - fx0) / FW, 0.5, 0.02),
    `下端 ${(pb.y1 / H).toFixed(3)} 高さ ${((pb.y1 - pb.y0) / H).toFixed(3)} 中央 ${(((pb.x0 + pb.x1) / 2 - fx0) / FW).toFixed(3)} rot ${A.pitcherPose(tq).rot}`);
  A.snap("b3.png");
  // B4 ネギの付け根に拳がある(ネギを隠して、付け根のまわりの肌色を数える)
  const s0 = bt.t, res4 = [];
  let ok4 = true;
  for (const ms of [-1, 0, 40, 120, 250, 450]) {
    G.swings.length = 0;
    let pos = s0;
    if (ms >= 0) {
      G.swings.push(s0);
      pos = s0 + ms;
    }
    draw(pos, [...only("batter"), "negi", "trail", "star", "shadow"]);
    const n = A.negiPose(ms), h = A.poseHand(ms);
    const sk = scan(skin, { x0: n.hx - 12, y0: n.hy - 12, x1: n.hx + 12, y1: n.hy + 12 }).n;
    const dd = Math.hypot(h[0] - n.hx, h[1] - n.hy);
    const ok = sk >= 20; // 距離 dd は参考(同じ変形で出すので常に 0)
    ok4 = ok4 && ok;
    res4.push(`${ms}:${sk}/${dd.toFixed(1)}`);
    A.snap(`b4-${ms < 0 ? "stance" : ms}.png`);
  }
  rec("B4", ok4, `ms:肌色の画素/距離 ${res4.join(" ")}`);
  // B7 揺れ
  G.swings.length = 0;
  const top = (pos) => {
    draw(pos, [...only("batter"), ...PARTS]);
    return scan(opaque).y0;
  };
  const d0 = Math.abs(top(bt.t) - top(bt.half));
  G.swings.length = 0;
  G.swings.push(bt.t);
  const ta = top(bt.t + 100);
  G.swings.length = 0;
  G.swings.push(bt.half);
  const tb = top(bt.half + 100);
  G.swings.length = 0;
  rec("B7", d0 >= 1 && d0 <= 3 * lay().S && Math.abs(ta - tb) <= 0.5, `構えの差 ${d0.toFixed(2)}px 振っているときの差 ${Math.abs(ta - tb).toFixed(2)}px`);
}

function caseC() {
  const { H, FW } = lay();
  const cp = A.contactPoint();
  // C1〜C4 ネギ
  const n1 = A.negiPose(-1), t1 = tip(n1);
  rec("C1", t1.y < n1.hy && t1.x < n1.hx, `先 (${(t1.x - n1.hx).toFixed(1)}, ${(t1.y - n1.hy).toFixed(1)})`);
  const n0 = A.negiPose(0);
  rec("C2", Math.abs(n0.a - n0.aC) <= 0.6, `|a−aC| = ${Math.abs(n0.a - n0.aC).toFixed(3)}`);
  const n40 = A.negiPose(40), t40 = tip(n40), sd = segDist(cp.x, cp.y, n40.hx, n40.hy, t40.x, t40.y);
  rec("C3", sd.d <= cp.r && sd.t >= 0.5 && sd.t <= 1, `距離 ${sd.d.toFixed(2)}px 付け根から ${sd.t.toFixed(2)}`);
  let ok4 = true, prev = Infinity;
  const bad = [];
  for (let ms = 60; ms <= 320; ms += 20) {
    const n = A.negiPose(ms), t = tip(n);
    if (t.y > n.hy + 2) {
      ok4 = false;
      bad.push(ms);
    }
  }
  for (let ms = 40; ms <= 200; ms += 20) {
    const n = A.negiPose(ms);
    if (n.len > prev + 1e-9) ok4 = false;
    prev = n.len;
  }
  const r200 = A.negiPose(200).len / A.negiPose(200).L, r300 = A.negiPose(300).len / A.negiPose(300).L;
  ok4 = ok4 && near(r200, 0.62, 0.02) && near(r300, 0.62, 0.02);
  rec("C4", ok4, `下を指した時刻 [${bad}] 長さ 200:${r200.toFixed(3)} 300:${r300.toFixed(3)}`);
  // C5 ひねり
  const bp = (ms) => A.batterPose(ms);
  const z = (q) => near(q.rot, 0, 1e-6) && near(q.sx, 1, 1e-6) && near(q.dx, 0, 1e-6);
  const v = [-1, 20, 40, 120, 200, 300, 420, 520, 600].map(bp);
  const ok5 = z(v[0]) && v[1].rot > 0 && v[1].rot < 2.5 && near(v[2].rot, 2.5, 0.2) &&
    [v[4], v[5]].every((q) => near(q.rot, 5, 0.2) && near(q.sx, 0.92, 0.005) && near(q.dx, 0.025, 0.002)) &&
    v[6].rot > 0 && v[6].rot < 5 && z(v[7]) && z(v[8]);
  rec("C5", ok5, v.map((q) => q.rot.toFixed(2)).join(","));
  // C6 残像 / C7 星 / C9 素振り
  const i = isolatedPitch(), p = G.chart.pitches[i], bt = beatNear(p.t - 5000).t;
  G.swings.length = 0;
  G.swings.push(bt);
  // 残像は「残像を描いたとき」と「隠したとき」の画素の差で数える(絵の縁の半透明に左右されない)
  const diffCount = (pos) => {
    draw(pos, [...only("batter"), "negi", "star", "shadow"]);
    const a1 = pixels().data.slice();
    draw(pos, [...only("batter"), "negi", "star", "shadow", "trail"]);
    const a2 = pixels().data;
    let n = 0;
    for (let k = 3; k < a1.length; k += 4) if (Math.abs(a1[k] - a2[k]) > 8 || Math.abs(a1[k - 3] - a2[k - 3]) > 8) n++;
    return n;
  };
  G.swings.length = 0;
  G.swings.push(bt);
  const g80 = diffCount(bt + 80);
  draw(bt + 80, [...only("batter"), "negi", "star", "shadow"]);
  A.snap("c6-80.png");
  const g300 = diffCount(bt + 300);
  draw(bt + 300, [...only("batter"), "negi", "star", "shadow"]);
  A.snap("c6-300.png");
  rec("C6", g80 >= 50 && g300 === 0, `残像の差の画素 80ms:${g80} 300ms:${g300}`);
  A.clear();
  const reg = { x0: cp.x - 40, y0: cp.y - 40, x1: cp.x + 40, y1: cp.y + 40 };
  let at = A.makeResult(i, "hr", 0);
  draw(at + 60, [...only("batter"), "negi", "trail", "shadow"]);
  const starHr = scan(opaque, reg).n;
  A.snap("c7-hr.png");
  A.clear();
  at = A.makeResult(i, "whiff", 200);
  draw(at + 60, [...only("batter"), "negi", "trail", "shadow"]);
  const starWh = scan(opaque, reg).n;
  A.snap("c7-whiff.png");
  rec("C7", starHr >= 100 && starWh === 0, `当たる点のまわり ホームラン ${starHr} / 空振り ${starWh}`);
  A.clear();
  const free = freeBeat(); // どの球からも 350ms 以上離れ、pickPitch が -1 になる時刻
  const ta = tally(G.chart.pitches, G.results), log0 = A.sfxLog.length;
  L.swing(free, free - G.offset);
  const g9 = diffCount(free + 80);
  const tb = tally(G.chart.pitches, G.results);
  rec("C9", free != null && g9 >= 50 && A.sfxLog.slice(log0).includes("swing") && tb.thrown === ta.thrown && tb.homeruns === ta.homeruns && G.results.filter(Boolean).length === 0,
    `時刻 ${free} 残像の差 ${g9} 音 ${A.sfxLog.slice(log0)} 結果の数 ${G.results.filter(Boolean).length}`);
  A.clear();
}

function caseD() {
  const { H, FW, fx0, S } = lay();
  const i = isolatedPitch();
  const cp = A.contactPoint();
  // D1
  const d1 = {};
  for (const [res, dt] of [["big", 0], ["hr", 60], ["hit", 120], ["whiff", 200], ["look", 0]]) {
    A.clear();
    const at = A.makeResult(i, res, dt);
    d1[res] = A.wipeState(at + 500).open || 0;
  }
  rec("D1", d1.big === 1 && d1.hr === 1 && d1.hit === 1 && d1.whiff === 0 && d1.look === 0, JSON.stringify(d1));
  // D2
  A.clear();
  let at = A.makeResult(i, "hr", 60);
  const ws = A.wipeState(at + 500), r = ws.rect;
  const right = fx0 + FW * 0.985, wantW = Math.min(FW * 0.34, 170 * S);
  const relP = A.release(i);
  let hitP = false;
  const hits = [];
  for (const d of [-350, 0, 40, 100, 150, 250]) {
    draw(relP + d, only("pitcher"));
    const pb = scan(opaque);
    const q = { x0: pb.x0 - 6, x1: pb.x1 + 6, y0: pb.y0 - 6, y1: pb.y1 + 6 };
    const h = !(r.x > q.x1 || r.x + r.w < q.x0 || r.y > q.y1 || r.y + r.h < q.y0);
    if (h) hits.push(d);
    hitP = hitP || h;
  }
  const hitBall = r.x < fx0 + FW * 0.5 + cp.r;
  rec("D2", near(r.x + r.w, right, 2) && r.y >= H * 0.28 - 0.5 && r.y + r.h <= H * 0.47 && near(r.w, wantW, 1) && near(r.h, Math.min(H * 0.19, wantW * 0.75), 1) && !hitP && !hitBall,
    `右端 ${(r.x + r.w).toFixed(1)}/${right.toFixed(1)} 上 ${(r.y / H).toFixed(3)} 下 ${((r.y + r.h) / H).toFixed(3)} 幅 ${r.w.toFixed(1)}/${wantW.toFixed(1)} 左端 ${r.x.toFixed(1)} 投手と重なる時刻 [${hits}] 球の道 ${hitBall}`);
  // D3
  const d3 = [];
  let ok3 = true;
  for (const [res, dt] of [["hr", 60], ["hit", 120]]) {
    A.clear();
    at = A.makeResult(i, res, dt);
    const w = (s) => A.wipeState(at + s * 1000);
    const ok = w(0.14).open > 0 && w(0.14).open < 1 && w(0.16).open === 1 && !w(1.19).landed && w(1.19).t < 1 && w(1.21).landed &&
      (res === "hit" ? w(1.61).rolled : !w(1.61).rolled) && w(2.54).open === 1 && w(2.56).open < 1 && !w(2.81).open;
    ok3 = ok3 && ok;
    d3.push(`${res}:${ok}`);
  }
  rec("D3", ok3, d3.join(" "));
  // D4
  A.clear();
  at = A.makeResult(i, "hr", 60);
  const w06 = A.wipeState(at + 600), w20 = A.wipeState(at + 2000);
  draw(at + 600);
  A.snap("d4-06.png");
  draw(at + 2000);
  A.snap("d4-20.png");
  rec("D4", w06.shown > 0 && w06.shown < Math.round(w06.dist) && w20.shown === Math.round(w20.dist) && w20.dist > w20.c.fence && /スタンドイン/.test(w20.place),
    `0.6s ${w06.shown}m 2.0s ${w20.shown}m / 距離 ${w20.dist} フェンス ${w20.c.fence.toFixed(1)} ${w20.place}`);
  // D5
  const d5 = [];
  let ok5 = true;
  for (const [dt, want] of [[120, "手前に落ちた"], [145, "内野"]]) {
    A.clear();
    at = A.makeResult(i, "hit", dt);
    const a = A.wipeState(at + 1210), b = A.wipeState(at + 1700);
    const roll = b.ballM - a.ballM;
    const ok = b.place.includes(want) && b.dist < b.c.fence && roll >= 3 && roll <= 6 && b.shown === Math.round(b.dist);
    ok5 = ok5 && ok;
    d5.push(`${dt}:${b.place} 転がり ${roll.toFixed(2)}m 表示 ${b.shown}`);
    draw(at + 1700);
    A.snap(`d5-${dt}.png`);
  }
  rec("D5", ok5, d5.join(" / "));
  // D6
  const d6 = [];
  let ok6 = true;
  for (const [res, dt] of [["hr", -70], ["big", 0], ["hr", 70], ["hit", -150], ["hit", 150]]) {
    A.clear();
    at = A.makeResult(i, res, dt);
    const w = A.wipeState(at + 1300), c = w.c, ang = (Math.atan2(c.x, c.y) * 180) / Math.PI;
    let ok = Math.abs(ang) <= 42 + 1e-6;
    if (dt < 0) ok = ok && w.landU < 0.5;
    if (dt > 0) ok = ok && w.landU > 0.5;
    if (dt === 0) ok = ok && Math.abs(w.landU - 0.5) <= 0.1;
    if (res !== "hit") {
      const lx = A.landing(i).x - (fx0 + FW * 0.5);
      const side = Math.abs(lx) <= FW * 0.1 ? 0 : Math.sign(lx);
      ok = ok && side === (dt === 0 ? 0 : Math.sign(dt)) && (dt < 0 ? /レフト/ : dt > 0 ? /ライト/ : /センター/).test(w.place);
    }
    ok6 = ok6 && ok;
    d6.push(`${dt}:${w.landU.toFixed(2)}/${ang.toFixed(0)}°/${w.place}`);
  }
  rec("D6", ok6, d6.join(" "));
  // D7 となり合う2球(到達の間が 2.5 秒以下)。EASY には無いことがあるので HARD の譜面で行う
  const keep = G.chart;
  G.chart = generatePitches(G.song, "HARD");
  const P = G.chart.pitches;
  let j = -1;
  for (let k = 1; k < P.length - 1; k++) if (P[k + 1].t - P[k].t <= 2500 && P[k].t > 3000) { j = k; break; }
  A.clear();
  if (j >= 0) {
    A.makeResult(j, "hr", 0);
    const at2 = A.makeResult(j + 1, "hr", 30);
    const w = A.wipeState(at2 + 50);
    rec("D7", w.open > 0 && w.open < 1 && w.idx === j + 1 && w.dist === carry("hr", 30, P[j + 1].idx).dist, `HARD 球 ${j}→${j + 1} 間 ${P[j + 1].t - P[j].t}ms open ${w.open.toFixed(2)} idx ${w.idx}`);
  } else rec("D7", false, "条件に合う2球が無い");
  A.clear();
  G.chart = keep;
  // D8 巻き戻し
  A.clear();
  at = A.makeResult(i, "hr", 0);
  A.seek(at + 1000);
  const before = A.wipeState(at + 1000).open;
  A.seek(at - 2000);
  const back = A.wipeState(at - 2000).open;
  A.seek(at + 1000);
  const again = A.wipeState(at + 1000).open;
  rec("D8", before === 1 && !back && !again && G.results[i] && G.results[i].res === "look", `打った後 ${before} 戻す ${back || 0} もう一度進める ${again || 0}(${G.results[i] ? G.results[i].res : "なし"})`);
  A.clear();
}

function caseE() {
  const P = G.chart.pitches.slice(0, 5);
  const ok = P.every((p, i) => Math.abs(A.ballState(i, p.t).u - 1) < 1e-9 && p.t === p.chars[0].s && p.t === G.song.phrases[p.pi].chars[p.ci].s);
  rec("E2", ok, P.map((p) => p.t).join(","));
}

async function caseF() {
  const { W } = lay();
  rec("F2", Math.abs(cv.getBoundingClientRect().width - W) < 0.5, `表示幅 ${cv.getBoundingClientRect().width} / 画面 ${W}`);
  const html = await (await fetch("/app/index.html", { cache: "no-store" })).text();
  const js = await (await fetch("/app/src/game.js", { cache: "no-store" })).text();
  const b1 = /LH_BUILD\s*=\s*(\d+)/.exec(html)[1], b2 = /export const BUILD\s*=\s*(\d+)/.exec(js)[1];
  rec("F5", b1 === b2 && $("build").textContent.includes(`build ${b1}`) && !/混ざって/.test($("build").textContent), `LH_BUILD ${b1} / BUILD ${b2} / 画面 ${$("build").textContent}`);
}

function caseG() {
  const i = isolatedPitch();
  A.clear();
  const n = G.chart.pitches.length, k3 = Math.min(i, n - 3);
  A.makeResult(k3, "hit", 120);
  A.makeResult(k3 + 1, "whiff", 200);
  A.makeResult(k3 + 2, "look");
  rec("G1", tally(G.chart.pitches, G.results).homeruns === 0, "ヒット・空振り・見逃しで 0 本");
  A.clear();
  const g2 = ["EASY", "NORMAL", "HARD"].map((d, k) => {
    const c = generatePitches(G.song, d), r = [0.3, 0.5, 0.7][k];
    return { d, n: c.pitches.length, q: c.quota, ok: Math.abs(c.quota - c.pitches.length * r) <= 1 };
  });
  rec("G2", g2.every((x) => x.ok), g2.map((x) => `${x.d} ${x.q}/${x.n}`).join(" "), "ENCORE(80%)は未実装のため保留");
  // G4 押した瞬間に確定(離さない): 球の到達時刻で押し、pointerup を送らずに結果が付いているか
  const P = G.chart.pitches, k = isolatedPitch(2600, i + 3);
  A.clear();
  const mode0 = G.mode;
  G.mode = "playing";
  A.setPos(P[k].t);
  const src = L.source, getPos0 = src.getPosition.bind(src);
  src.getPosition = () => P[k].t; // 押した瞬間の曲の位置 = 到達時刻
  const posNow = src.getPosition();
  cv.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 700, pointerId: 1, pointerType: "touch", isPrimary: true }));
  src.getPosition = getPos0;
  const pressed = G.swings[G.swings.length - 1];
  const got = G.results[k];
  G.mode = mode0;
  rec("G4", pressed === posNow && got && got.res === "big" && got.dt === 0, `振った時刻 ${pressed} / 押した時刻 ${posNow} / 結果 ${got ? got.res + " " + got.dt + "ms" : "なし"}(pointerup は送っていない)`);
  A.clear();
}

/** G3 は結果の画面へ進むので、最後に走らせる */
function caseG3() {
  const P = G.chart.pitches, q = G.chart.quota;
  const runTo = (hrs) => {
    A.clear();
    P.forEach((p, k) => A.makeResult(k, k < hrs ? "hr" : "whiff", k < hrs ? 0 : 200));
    G.mode = "playing";
    A.seek(G.endAt + 10);
    return $("rRank").textContent;
  };
  A.clear();
  P.forEach((p, k) => k < q && A.makeResult(k, "hr", 0));
  const atQ = G.results[q - 1].at + 50;
  draw(atQ, only("hud"));
  const gold = scan((r, g, b, a) => a > 128 && r > 230 && g > 190 && b < 120).n;
  const r1 = runTo(q), r2 = runTo(q - 1);
  rec("G3", gold > 30 && r1 === "クリア!" && r2 === "ざんねん…", `ノルマ到達で金の画素 ${gold} / ちょうど: ${r1} / 1 本足りない: ${r2}`);
}

export async function run() {
  out.length = 0;
  await setup();
  caseA();
  caseB();
  caseC();
  caseD();
  caseE();
  await caseF();
  caseG();
  caseG3();
  A.hide([]);
  A.setPos(null);
  await fetch("http://127.0.0.1:8765/results.json", { method: "POST", body: JSON.stringify(out, null, 2) }).catch(() => {});
  return out.slice();
}

/** 目視のケースの画面。A9・C8 は連続フレーム(jpg)、ほかは png */
export async function shots() {
  await setup();
  const i = isolatedPitch(), p = G.chart.pitches[i], rel = A.release(i);
  A.clear();
  const at = A.makeResult(i, "hr", 0);
  draw(at + 1000);
  await A.snap("a10.png");
  draw(at + 2000);
  await A.snap("e3.png");
  draw(p.t - 300);
  await A.snap("e4.png");
  for (let t = rel - 600, k = 0; t <= at + 1500; t += 1000 / 30, k++) {
    draw(t);
    await A.snap(`a9-${String(k).padStart(3, "0")}.jpg`);
  }
  A.clear();
  const bt = beatNear(p.t - 5000).t;
  G.swings.push(bt);
  for (let ms = 0, k = 0; ms <= 520; ms += 1000 / 60, k++) {
    draw(bt + ms);
    await A.snap(`c8-${String(k).padStart(3, "0")}.jpg`);
  }
  A.clear();
  draw(bt);
  await A.snap("b5.png");
  A.hide([]);
  A.setPos(null);
  return "ok";
}

/** F4: 表示中の枠で、投球とワイプを含む 3 秒のフレーム時間 */
export async function perf() {
  await setup();
  A.setPos(null);
  A.hide([]);
  const i = isolatedPitch();
  A.makeResult(i, "hr", 0);
  $("pauseBtn").hidden = false;
  $("startBtn").click(); // つづける
  await sleep(300);
  const ts = [];
  await new Promise((res) => {
    const t0 = performance.now();
    const f = (t) => {
      ts.push(t);
      if (t - t0 < 3000) requestAnimationFrame(f);
      else res();
    };
    requestAnimationFrame(f);
  });
  const d = ts.slice(1).map((t, k) => t - ts[k]).sort((a, b) => a - b);
  const med = d[Math.floor(d.length / 2)], p95 = d[Math.floor(d.length * 0.95)];
  $("pauseBtn").click();
  return { id: "F4", ok: med <= 17 && p95 <= 25, median: med, p95, frames: d.length, visible: document.visibilityState };
}
