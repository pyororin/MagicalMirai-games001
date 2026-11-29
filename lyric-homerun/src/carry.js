// 打球の飛距離と落下位置(純関数)。結果ウィンドウ(「どこまで届いたか」)の元データ。
// 座標: ホームが原点。+y が センター方向、+x が ライト方向(メートル)。
// 方向は judge.direction と同じ向き(早い=左=引っ張り、遅い=右=流し)。
// ホームラン判定は judge.js が決める(タイミングだけ)。ここではそれと必ず食い違わないように距離を決める:
//   特大・ホームラン … フェンス(fence)より遠く / ヒット … フェンスの手前。
import { direction } from "./judge.js?v=7";

export const FOUL_DEG = 42; // 打球の最大角(ファウルラインの手前)
export const FENCE_LINE = 98; // フェンスまでの距離: ライン際(m)
export const FENCE_CENTER = 120; // 同: センター(m)

/** その角度(度)でのフェンスまでの距離(m)。ライン際が近く、センターが遠い。 */
export function fence(angleDeg) {
  const k = Math.min(1, Math.abs(angleDeg) / 45);
  return FENCE_LINE + (FENCE_CENTER - FENCE_LINE) * (1 - k * k);
}

const hash01 = (n) => {
  const x = Math.sin((n + 1) * 91.7) * 24634.6345;
  return x - Math.floor(x);
};

export function zoneOf(angleDeg) {
  return angleDeg < -14 ? "レフト" : angleDeg > 14 ? "ライト" : "センター";
}

/**
 * @param {"big"|"hr"|"hit"|"whiff"|"look"} res
 * @param {number} dt ずれ(ms)。負は早い
 * @param {number} idx 球の番号(同じ記録なら同じ絵になる揺らぎ用)
 * @returns {null | {dist:number, angle:number, x:number, y:number, fence:number, homerun:boolean, zone:string, place:string}}
 */
export function carry(res, dt, idx = 0) {
  if (res !== "big" && res !== "hr" && res !== "hit") return null;
  const angle = direction(dt) * FOUL_DEG;
  const f = fence(angle);
  const a = Math.abs(dt);
  let dist;
  if (res === "big") dist = f + 8 + (Math.max(0, 45 - a) / 45) * 35;
  else if (res === "hr") dist = f + 1 + (Math.max(0, 90 - a) / 45) * 7;
  else dist = f * 0.25 + (Math.max(0, 150 - a) / 60) * f * 0.5;
  // 小さな揺らぎ(±1.5%)。クラスの境目は越えない
  dist *= 1 + (hash01(idx) - 0.5) * 0.03;
  if (res === "hit") dist = Math.min(dist, f - 1);
  else dist = Math.max(dist, f + 0.5);
  dist = Math.round(dist * 10) / 10; // 座標も、この丸めた距離から出す
  const rad = (angle * Math.PI) / 180;
  const zone = zoneOf(angle);
  let place;
  if (res === "big") place = `${zone}・スタンド最上段`;
  else if (res === "hr") place = `${zone}・スタンドイン`;
  else place = dist < f * 0.4 ? "内野" : `${zone}・手前に落ちた`;
  return {
    dist,
    angle,
    x: Math.sin(rad) * dist,
    y: Math.cos(rad) * dist,
    fence: f,
    homerun: res !== "hit",
    zone,
    place,
  };
}

// ---------------------------------------------------------------- 打球のワイプ(外野のカメラ)
// ホームの後ろの高い所から外野を見るカメラ。地面の点 (x, y)[m] と高さ z[m] を、ワイプの中の位置 (u, v)(0〜1)にする。
// u: 左右(0.5 がセンター)、v: 上下(上が 0)。遠いほど地平線(HORIZON)に近づき、小さく見える(s)。
export const WIPE = { HORIZON: 0.2, BACK: 60, CAM_H: 26, GAIN: 2.0, SIDE: 0.86 };

export function wipeProject(x, y, z = 0) {
  const d = y + WIPE.BACK;
  return {
    u: 0.5 + (WIPE.SIDE * x) / d,
    v: WIPE.HORIZON + (WIPE.GAIN * (WIPE.CAM_H - z)) / d,
    s: WIPE.BACK / d,
  };
}

/** ワイプの時間割(ms)。開く → 飛ぶ → 落ちた所で止める → 閉じる。設計 §6 */
export const WIPE_T = { open: 150, fly: 1200, roll: 400, closeAt: 2550, end: 2800 };
const ROLL_M = 4.5; // ヒットが落ちてから転がる距離(m。設計: 3〜6m)

/**
 * 打ってから age ms の、ワイプの中のボール。c = carry() の結果。
 * 時刻は打った瞬間を 0 とする(設計 §6)。ヒットは落ちたあと WIPE_T.roll ms のあいだ転がる(ROLL_M)。
 * @returns {{t:number, x:number, y:number, z:number, landed:boolean, rolled:boolean, open:number}}
 */
export function wipeFlight(c, age) {
  const t = Math.max(0, Math.min(1, age / WIPE_T.fly));
  let k = t + 0.35 * t * (1 - t); // 地面の上の進み具合。はじめ速く、落ちる前に少しゆるむ(k(1) = 1)
  let rolled = false;
  if (!c.homerun && age > WIPE_T.fly) {
    const q = Math.min(1, (age - WIPE_T.fly) / WIPE_T.roll);
    k = 1 + (ROLL_M / c.dist) * (1 - (1 - q) * (1 - q));
    rolled = q >= 1;
  }
  const apex = c.dist * (c.homerun ? 0.2 : 0.14); // 頂点の高さ(m)。ワイプの枠から出ない高さ
  const z = 4 * apex * t * (1 - t);
  let open = 1;
  if (age < WIPE_T.open) open = age / WIPE_T.open;
  else if (age > WIPE_T.closeAt) open = Math.max(0, 1 - (age - WIPE_T.closeAt) / (WIPE_T.end - WIPE_T.closeAt));
  return { t, x: c.x * k, y: c.y * k, z, landed: t >= 1, rolled, open: age > WIPE_T.end || age < 0 ? 0 : open };
}
