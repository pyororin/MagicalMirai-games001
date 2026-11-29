import test from "node:test";
import assert from "node:assert/strict";
import { carry, fence, zoneOf, FOUL_DEG, wipeProject, wipeFlight, WIPE, WIPE_T } from "../app/src/carry.js";
import { judge } from "../app/src/judge.js";

test("空振り・見逃しは飛ばない", () => {
  assert.equal(carry("whiff", 200), null);
  assert.equal(carry("look", 0), null);
});

test("ホームラン判定とフェンスが食い違わない(ずれを全部試す)", () => {
  for (let dt = -150; dt <= 150; dt += 1) {
    const res = judge(dt);
    const c = carry(res, dt, Math.abs(dt));
    assert.ok(c, `dt=${dt}`);
    if (res === "hit") assert.ok(c.dist < c.fence, `ヒットはフェンス手前 dt=${dt} dist=${c.dist} fence=${c.fence}`);
    else assert.ok(c.dist > c.fence, `HRはフェンスの向こう dt=${dt} dist=${c.dist} fence=${c.fence}`);
    assert.equal(c.homerun, res !== "hit");
  }
});

test("ジャストほど遠くへ飛ぶ(同じ側で比べる)", () => {
  const d = (dt) => carry(judge(dt), dt, 7).dist;
  assert.ok(d(0) > d(20));
  assert.ok(d(20) > d(44));
  assert.ok(d(50) > d(88)); // ホームランの中でも、ずれが小さいほど遠い
  assert.ok(carry("big", 0, 1).dist > carry("hr", 60, 1).dist);
  assert.ok(carry("hr", 60, 1).dist > carry("hit", 100, 1).dist);
});

test("早い→左(x<0)、遅い→右(x>0)、ジャストは真ん中", () => {
  assert.ok(carry("hr", -70, 3).x < 0);
  assert.ok(carry("hr", 70, 3).x > 0);
  assert.ok(Math.abs(carry("big", 0, 3).x) < 1e-9);
  assert.equal(carry("hr", -70, 3).zone, "レフト");
  assert.equal(carry("hr", 70, 3).zone, "ライト");
  assert.equal(carry("big", 0, 3).zone, "センター");
});

test("角度はファウルラインの内側、座標は距離と角度に一致する", () => {
  for (const dt of [-150, -90, -30, 0, 30, 90, 150]) {
    const c = carry(judge(dt), dt, 5);
    assert.ok(Math.abs(c.angle) <= FOUL_DEG + 1e-9);
    assert.ok(Math.abs(Math.hypot(c.x, c.y) - c.dist) < 1e-6);
    assert.ok(c.y > 0);
  }
});

test("フェンスはセンターが遠く、ライン際が近い", () => {
  assert.ok(fence(0) > fence(30));
  assert.ok(fence(30) > fence(45));
  assert.equal(fence(-30), fence(30));
});

test("同じ入力なら同じ結果(決定的)", () => {
  assert.deepEqual(carry("hr", 33, 12), carry("hr", 33, 12));
});

test("場所の呼び名", () => {
  assert.equal(zoneOf(-30), "レフト");
  assert.equal(zoneOf(0), "センター");
  assert.equal(zoneOf(30), "ライト");
  assert.match(carry("big", 0, 1).place, /最上段/);
  assert.match(carry("hr", 50, 1).place, /スタンドイン/);
});


test("ワイプ: センターは中央、左は左、右は右", () => {
  assert.ok(Math.abs(wipeProject(0, 100).u - 0.5) < 1e-9);
  assert.ok(wipeProject(-30, 100).u < 0.5);
  assert.ok(wipeProject(30, 100).u > 0.5);
});

test("ワイプ: 遠いほど地平線に近く(上に)、小さく見える。フェンスと打球が枠に収まる", () => {
  const near = wipeProject(0, 20), far = wipeProject(0, 160);
  assert.ok(far.v < near.v && far.v > WIPE.HORIZON);
  assert.ok(far.s < near.s);
  // フェンス(±45° まで)と、実際に起こりうるいちばん遠い打球(ずれを全部試す)が、枠に収まる
  const pts = [];
  for (const deg of [-45, -21, 0, 21, 45]) {
    const r = (deg * Math.PI) / 180, m = fence(deg);
    pts.push([Math.sin(r) * m, Math.cos(r) * m, `フェンス ${deg}°`]);
  }
  for (let dt = -150; dt <= 150; dt += 5) {
    const c = carry(judge(dt), dt, 3);
    pts.push([c.x, c.y, `打球 dt=${dt}`]);
  }
  for (const [x, y, label] of pts) {
    const p = wipeProject(x, y);
    assert.ok(p.u > 0 && p.u < 1 && p.v > WIPE.HORIZON && p.v < 1, `${label} → ${p.u},${p.v}`);
  }
});

test("ワイプ: 高いほど上に見える", () => {
  assert.ok(wipeProject(0, 80, 30).v < wipeProject(0, 80, 0).v);
});

test("ワイプ: 時間割(開く・飛ぶ・止める・閉じる)", () => {
  const c = carry("hr", 30, 1);
  assert.equal(wipeFlight(c, -1).open, 0);
  assert.ok(wipeFlight(c, 75).open > 0 && wipeFlight(c, 75).open < 1);
  assert.equal(wipeFlight(c, WIPE_T.open).open, 1);
  assert.equal(wipeFlight(c, 2000).open, 1);
  assert.ok(wipeFlight(c, 2700).open < 1);
  assert.equal(wipeFlight(c, WIPE_T.end + 1).open, 0);
  assert.equal(wipeFlight(c, 600).landed, false);
  const end = wipeFlight(c, WIPE_T.fly);
  assert.ok(end.landed && Math.abs(Math.hypot(end.x, end.y) - c.dist) < 1e-6 && end.z < 1e-9);  // 落ちた所 = carry の距離
  assert.ok(wipeFlight(c, 600).z > 5);                                                        // 途中は空中
});

test("ワイプ: ヒットは落ちたあと 3〜6m 転がる。ホームランは転がらない", () => {
  const h = carry("hit", 120, 2);
  const land = wipeFlight(h, WIPE_T.fly), stop = wipeFlight(h, WIPE_T.fly + WIPE_T.roll + 50);
  const extra = Math.hypot(stop.x, stop.y) - Math.hypot(land.x, land.y);
  assert.ok(extra >= 3 && extra <= 6, String(extra));
  assert.ok(stop.rolled && !land.rolled);
  const hr = carry("hr", 60, 2);
  assert.ok(Math.abs(Math.hypot(wipeFlight(hr, 2000).x, wipeFlight(hr, 2000).y) - hr.dist) < 1e-6);
});
