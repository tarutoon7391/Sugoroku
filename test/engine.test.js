// エンジンのテスト: node test/engine.test.js
"use strict";
const assert = require("assert");
const D = require("../public/data.js");
const { Game, CHANCE, LIFE } = require("../server/engine.js");

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { console.error("NG:", name); throw e; }
}
const mk = (n, o = {}) => {
  const players = Array.from({ length: n }, (_, i) => ({ pid: i + 1, name: "P" + (i + 1), piece: "🐶", color: "#000", cpu: true }));
  return new Game(Object.assign({ players, rounds: 15, seed: 1 }, o));
};
// 職業えらびを終わらせて、最初のサイコロ待ちにする
function ready(g, jobs) {
  g.start();
  for (const p of g.s.players) {
    const ch = g.s.pending.choices[p.pid];
    const want = jobs && jobs[p.pid];
    if (want) ch[0] = want;
    g.act(p.pid, { t: "job", i: 0 });
  }
  assert.strictEqual(g.s.pending.type, "roll");
  g.flush();
  return g;
}
const byPid = (g, pid) => g.s.players.find((p) => p.pid === pid);

// 全部 CPU で最後まで遊ぶ
function playOut(g, maxSteps = 20000) {
  g.start();
  let steps = 0;
  while (g.s.phase !== "over") {
    if (++steps > maxSteps) throw new Error("終わらない");
    if (g.s.autoIn != null) g.auto();
    else {
      const pids = g.pendingPids();
      assert.ok(pids.length, "入力待ちなのに誰もいない: " + g.s.phase);
      const id = g.s.pending.id;
      for (const pid of pids) { if (g.s.pending && g.s.pending.id === id) g.cpuAct(pid); }
      if (g.s.pending && g.s.pending.id === id && g.s.autoIn == null) throw new Error("CPU が動けない " + JSON.stringify(g.s.pending));
    }
    for (const p of g.s.players) {
      assert.ok(Number.isFinite(p.money), "お金が数でない");
      assert.ok(p.money >= 0, "お金がマイナス " + p.money);
      assert.ok(p.pos >= 0 && p.pos < 32);
    }
    g.s.own.forEach((o, i) => {
      if (!o) return;
      assert.strictEqual(D.BOARD[i].k, "prop");
      assert.ok(!byPid(g, o.pid).out, "破産した人の土地が残っている");
      assert.ok(o.lv >= 0 && o.lv <= 4);
    });
    g.flush();
  }
  return g;
}

test("盤面は32マス・土地18・グループ3つずつ", () => {
  assert.strictEqual(D.BOARD.length, 32);
  assert.strictEqual(D.BOARD.filter((s) => s.k === "prop").length, 18);
  for (let g = 0; g < 6; g++) assert.strictEqual(D.groupSquares(g).length, 3);
  for (const i of [0, 8, 16, 24]) assert.ok(D.BOARD[i].k !== "prop", "角は土地ではない");
});

test("CPUだけで最後まで遊べる(2〜6人・たくさんのシード)", () => {
  let bankrupts = 0, buys = 0;
  for (let seed = 1; seed <= 240; seed++) {
    const n = 2 + (seed % 5);
    const g = playOut(mk(n, { seed, rounds: [10, 15, 20, 30][seed % 4] }));
    const r = g.s.result;
    assert.strictEqual(r.length, n);
    assert.strictEqual(r[0].rank, 1);
    bankrupts += g.s.players.filter((p) => p.out).length;
    buys += g.s.own.filter(Boolean).length;
    const alive = r.filter((x) => !x.out);
    for (let k = 1; k < alive.length; k++) assert.ok(alive[k - 1].total >= alive[k].total, "順位が総資産順");
  }
  assert.ok(buys > 0);
  console.log(`  240ゲーム完走 / 破産 ${bankrupts} 人 / 最後に持たれていた土地 平均 ${(buys / 240).toFixed(1)}`);
});

test("ラウンド数どおりに終わる", () => {
  const g = mk(3, { rounds: 10, seed: 7 });
  playOut(g);
  assert.ok(g.s.round === 11 || g.s.players.filter((p) => !p.out).length <= 1);
});

test("土地を買う・レンタル料・ひとりじめで1.5倍", () => {
  const g = ready(mk(2));
  const [a, b] = g.s.players;
  g.s.own[1] = { pid: a.pid, lv: 0 };
  // b が だがし屋(100) に止まる
  b.pos = 1;
  g.s.turn = g.s.players.indexOf(b);
  const before = b.money;
  g.landProp(b, 1);
  assert.strictEqual(before - b.money, 30); // 100 × 0.25 = 25 → 10の位で四捨五入 30
  g.s.own[3] = { pid: a.pid, lv: 0 }; g.s.own[4] = { pid: a.pid, lv: 2 };
  assert.ok(g.mono(1));
  assert.strictEqual(g.rent(1), D.r10(100 * 0.25 * 1.5));
  assert.strictEqual(g.rent(4), D.r10(140 * 1.4 * 1.5));
});

test("買う → buy の入力待ち → yes で自分の土地", () => {
  const g = ready(mk(2));
  const p = g.cur();
  p.pos = 6;
  g.land();
  assert.strictEqual(g.s.pending.type, "buy");
  assert.strictEqual(g.s.pending.cost, 160);
  g.act(p.pid, { t: "yes" });
  assert.deepStrictEqual(g.s.own[6], { pid: p.pid, lv: 0 });
  assert.strictEqual(p.money, D.START_MONEY - 160);
  assert.strictEqual(g.s.phase, "end");
});

test("不動産屋は2割引・建築家は増築半額", () => {
  const g = ready(mk(2), { 1: "realtor", 2: "architect" });
  const re = byPid(g, 1), ar = byPid(g, 2);
  assert.strictEqual(g.buyPrice(re, 31), 400);
  assert.strictEqual(g.upCost(ar, 31, false), 130); // 250 × 0.5 = 125 → 130
  assert.strictEqual(g.upCost(ar, 31, true), 60);   // 62.5 → 60
  assert.strictEqual(g.upCost(re, 31, false), 250);
});

test("サイコロ前の増築と売却", () => {
  const g = ready(mk(2));
  const p = g.cur();
  g.s.own[31] = { pid: p.pid, lv: 0 };
  assert.ok(g.act(p.pid, { t: "build", sq: 31 }));
  assert.strictEqual(g.s.own[31].lv, 1);
  assert.strictEqual(p.money, D.START_MONEY - 250);
  assert.strictEqual(g.s.pending.type, "roll", "増築してもまだサイコロ待ち");
  assert.ok(!g.act(p.pid, { t: "build", sq: 1 }), "人の/空いている土地は増築できない");
  assert.ok(g.act(p.pid, { t: "sell", sq: 31 }));
  assert.strictEqual(g.s.own[31], null);
  assert.strictEqual(p.money, D.START_MONEY - 250 + 380); // 750 の半分 375 → 380
});

test("払えないと土地を売り、それでも足りないと破産・ゲーム終了", () => {
  const g = ready(mk(2));
  const [a, b] = g.s.players;
  g.s.own[31] = { pid: a.pid, lv: 4 }; // 500 × 3.2 = 1600
  b.money = 100;
  g.s.own[1] = { pid: b.pid, lv: 0 }; // 売ると 50
  b.pos = 31;
  g.s.turn = g.s.players.indexOf(b);
  g.landProp(b, 31);
  assert.ok(b.out);
  assert.strictEqual(g.s.own[1], null, "破産した人の土地は空き地にもどる");
  assert.strictEqual(a.money, D.START_MONEY + 150);
  g.checkEnd();
  assert.strictEqual(g.s.phase, "over");
  assert.strictEqual(g.s.result[0].pid, a.pid);
  assert.strictEqual(g.s.result[1].out, true);
});

test("レンタル料のあと買収できる(星4は不可)", () => {
  const g = ready(mk(2));
  const [a, b] = g.s.players;
  g.s.own[6] = { pid: a.pid, lv: 1 }; // 価値 160+80=240 → 買収 480
  b.pos = 6; g.s.turn = g.s.players.indexOf(b);
  g.landProp(b, 6);
  assert.strictEqual(g.s.pending.type, "buyout");
  assert.strictEqual(g.s.pending.cost, 480);
  const am = a.money;
  g.act(b.pid, { t: "yes" });
  assert.strictEqual(g.s.own[6].pid, b.pid);
  assert.strictEqual(g.s.own[6].lv, 1);
  assert.strictEqual(a.money, am + 480);
  g.s.own[7] = { pid: a.pid, lv: 4 };
  b.pos = 7; g.s.pending = null;
  g.landProp(b, 7);
  assert.notStrictEqual(g.s.pending && g.s.pending.type, "buyout");
});

test("医者: 病院で休まない・ほかの人の治療費をもらう", () => {
  const g = ready(mk(2), { 1: "doctor", 2: "office" });
  const doc = byPid(g, 1), pat = byPid(g, 2);
  g.hospital(doc);
  assert.strictEqual(doc.skip, 0);
  const dm = doc.money;
  g.hospital(pat);
  assert.strictEqual(pat.skip, 1);
  assert.strictEqual(doc.money, dm + 100);
});

test("給料日: 職業・昇給・銀行員の利息", () => {
  const g = ready(mk(2), { 1: "banker", 2: "office" });
  const bk = byPid(g, 1), of = byPid(g, 2);
  of.raise = 100;
  g.payday(of);
  assert.strictEqual(of.money, D.START_MONEY + 600);
  g.payday(bk);
  assert.strictEqual(bk.money, D.START_MONEY + 400 + 120); // 2400 × 5% = 120
  // スタートを通ると給料
  const p = g.cur(); p.pos = 30; const m = p.money;
  g.walk(p, 4, 0);
  assert.strictEqual(p.pos, 2);
  assert.ok(p.money > m);
});

test("弁護士は税金半額・税金は募金箱 → 公園でもらえる", () => {
  const g = ready(mk(2), { 1: "lawyer", 2: "office" });
  const lw = byPid(g, 1), of = byPid(g, 2);
  g.s.own[31] = { pid: lw.pid, lv: 0 }; g.s.own[30] = { pid: of.pid, lv: 0 };
  g.s.turn = g.s.players.indexOf(lw); lw.pos = 29; g.land();
  assert.strictEqual(g.s.pot, 30); // 500 の10% = 50 → 半分 25 → 30
  g.s.turn = g.s.players.indexOf(of); of.pos = 29; g.land();
  assert.strictEqual(g.s.pot, 30 + 50);
  of.pos = 16; const m = of.money; g.land();
  assert.strictEqual(of.money, m + 80);
  assert.strictEqual(g.s.pot, 0);
});

test("すべてのカードが動く(どの状態からでも次へ進む)", () => {
  for (const [deck, list] of [["chance", CHANCE], ["life", LIFE]]) {
    list.forEach((c, idx) => {
      for (let seed = 1; seed <= 6; seed++) {
        const g = ready(mk(3, { seed }));
        const p = g.cur();
        p.pos = deck === "chance" ? 2 : 5;
        g.s.own[1] = { pid: p.pid, lv: 1 };
        g.applyCard(p, deck, idx);
        const evs = g.flush();
        assert.strictEqual(evs[0].k, "card", "最初にカードの出来事");
        assert.ok(evs[0].text && evs[0].text.length > 2);
        const s = g.s;
        assert.ok(s.autoIn != null || s.pending, `${deck}#${idx} のあと止まってしまう`);
        // 最後まで回しても壊れない
        let k = 0;
        while (s.phase !== "over" && k++ < 3000) {
          if (s.autoIn != null) g.auto();
          else { const id = s.pending.id; for (const pid of g.pendingPids()) if (s.pending && s.pending.id === id) g.cpuAct(pid); }
        }
        assert.strictEqual(s.phase, "over");
      }
    });
  }
});

test("結婚は1回だけ・家族ボーナスが総資産に入る", () => {
  const g = ready(mk(2));
  const p = g.cur();
  const marry = LIFE.findIndex((c) => c.icon === "💍");
  g.applyCard(p, "life", marry);
  assert.ok(p.partner);
  const other = g.s.players.find((q) => q !== p);
  assert.strictEqual(other.money, D.START_MONEY - 100);
  g.applyCard(p, "life", marry);
  assert.strictEqual(other.money, D.START_MONEY - 100, "2回目はご祝儀なし");
  g.finish();
  const row = g.s.result.find((r) => r.pid === p.pid);
  assert.strictEqual(row.family, 1);
  assert.strictEqual(row.total, row.money + row.land + 300);
});

test("お休みの番は飛ばされる・もう一度サイコロ", () => {
  const g = ready(mk(3));
  const [a, b, c] = g.s.players;
  b.skip = 1;
  g.s.turn = 0;
  g.endTurn(); g.auto(); // a → b(お休み)
  assert.strictEqual(g.cur(), b);
  assert.strictEqual(g.s.phase, "end");
  g.auto(); // → c
  assert.strictEqual(g.cur(), c);
  assert.strictEqual(g.s.pending.type, "roll");
  g.s.again = true; g.endTurn(); g.auto();
  assert.strictEqual(g.cur(), c, "もう一度なら同じ人");
});

test("職業えらびは全員そろってから始まる・ほかの人の番には操作できない", () => {
  const g = mk(3);
  g.start();
  const [a, b, c] = g.s.players;
  assert.ok(g.act(a.pid, { t: "job", i: 1 }));
  assert.ok(!g.act(a.pid, { t: "job", i: 2 }), "2回はえらべない");
  assert.ok(!g.act(b.pid, { t: "keep" }), "最初はキープできない");
  assert.ok(!g.act(b.pid, { t: "job", i: 5 }), "範囲外");
  assert.strictEqual(g.s.phase, "jobs");
  g.act(b.pid, { t: "job", i: 0 }); g.act(c.pid, { t: "job", i: 2 });
  assert.strictEqual(g.s.pending.type, "roll");
  const notMe = g.s.players.find((p) => p !== g.cur());
  assert.ok(!g.act(notMe.pid, { t: "roll" }));
  assert.ok(g.act(g.cur().pid, { t: "roll" }));
  assert.strictEqual(g.s.phase, "move");
});

test("時間切れは代わりに決める", () => {
  const g = mk(2);
  g.start();
  g.timeout();
  assert.strictEqual(g.s.pending.type, "roll");
  g.timeout();
  assert.strictEqual(g.s.phase, "move");
});

console.log(`engine: ${passed} tests OK`);
