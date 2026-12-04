// すごろくタウン — ゲームの進行(サーバーだけで動かす)
// - 状態は this.s。プレイヤーの操作は act()、時間で進む部分は auto()、時間切れは timeout()
// - 進め方の目安: s.autoIn(ミリ秒)があれば、その時間のあとに auto() を呼ぶ。s.pending があれば誰かの入力待ち
// - 画面用の出来事(サイコロ・移動・お金の増減など)は this.out にたまり、flush() で取り出す
"use strict";
const D = require("../public/data.js");
const { BOARD, GROUPS, JOBS, r10 } = D;

const N = BOARD.length;
// 演出の時間(ミリ秒)。ブラウザのアニメより少し長くしてある
const TIME = { dice: 1100, hop: 210, land: 450, read: 2300, end: 700, pay: 1300, skip: 1600 };
// 入力の制限時間(ミリ秒)
const LIMIT = { roll: 40000, decide: 20000, job: 25000 };
const JOB_POOL = Object.keys(JOBS).filter((k) => k !== "freeter");
// CPU が職業をえらぶときの好み
const JOB_SCORE = { freeter: 200, office: 500, doctor: 640, realtor: 470, architect: 470, lawyer: 560,
  idol: 580, banker: 540, traveler: 480, owner: 520 };
const PARK = BOARD.findIndex((s) => s.k === "park");
const HOSPITAL = BOARD.findIndex((s) => s.k === "hospital");

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const famCount = (p) => (p.partner ? 1 : 0) + p.kids + p.pets;

// ---------- カード ----------
// t: 文章(関数なら引く人に合わせて変わる) / f: 効果。移動や選択で次の進行を自分で決めたら true を返す
const CHANCE = [
  { icon: "🏁", t: "スタートへすすむ", f: (g, p) => g.walkTo(p, 0, TIME.read) },
  { icon: "⛲", t: "公園へすすむ", f: (g, p) => g.walkTo(p, PARK, TIME.read) },
  { icon: "↩️", t: "3マスもどる", f: (g, p) => g.back(p, 3, TIME.read) },
  { icon: "🚩", t: "いちばん近い空き地へすすむ", f: (g, p) => {
    for (let k = 1; k < N; k++) {
      const i = (p.pos + k) % N;
      if (BOARD[i].k === "prop" && !g.s.own[i]) return g.walkTo(p, i, TIME.read);
    }
    g.log("空き地がなかった");
    return false;
  } },
  { icon: "👛", t: "落とし物をとどけてお礼をもらった +200G", f: (g, p) => { g.gain(p, 200, "お礼"); } },
  { icon: "🚓", t: (g, p) => `スピード違反で罰金 ${p.job === "lawyer" ? 75 : 150}G`, f: (g, p) => { g.pay(p, p.job === "lawyer" ? 75 : 150, "pot", "罰金"); } },
  { icon: "🚧", t: "道路工事にまきこまれた 1回休み", f: (g, p) => { p.skip = 1; } },
  { icon: "🧃", t: "みんなにジュースをおごる 1人50G", f: (g, p) => { g.giveAll(p, 50, "おごり"); } },
  { icon: "🎉", t: "人気者になった！ みんなから50Gずつもらう", f: (g, p) => { g.collect(p, 50, "プレゼント"); } },
  { icon: "🛠️", t: "建物の修理代 星1つにつき40G", f: (g, p) => {
    const stars = g.ownedBy(p.pid).reduce((a, i) => a + g.s.own[i].lv, 0);
    if (stars > 0) g.pay(p, stars * 40, "pot", "修理代"); else g.log("建物がないので修理代なし");
  } },
  { icon: "💼", t: "転職のチャンス！", f: (g, p) => g.offerJob(p) },
  { icon: "🎲", t: "もう一度サイコロをふれる", f: (g) => { g.s.again = true; } },
  { icon: "🤧", t: "かぜをひいた 病院へ", f: (g, p) => g.jump(p, HOSPITAL, TIME.read) },
  { icon: "💴", t: "臨時ボーナス！ 給料の半分をもらう", f: (g, p) => {
    const base = JOBS[p.job].random ? 600 : JOBS[p.job].salary;
    g.gain(p, r10((base + p.raise) / 2), "ボーナス");
  } },
  { icon: "🌪️", t: "ふしぎな風がふいた！ いちばんお金持ちの人が、いちばん少ない人に200Gわたす", f: (g) => {
    const act = g.active().slice().sort((a, b) => b.money - a.money);
    const rich = act[0], poor = act[act.length - 1];
    if (rich && poor && rich !== poor) g.pay(rich, 200, poor, "ふしぎな風");
  } },
  { icon: "🌀", t: "ワープゾーン！ どこかのマスへ飛ばされる", f: (g, p) => {
    let t = p.pos;
    while (t === p.pos) t = Math.floor(g.rand() * N);
    return g.walkTo(p, t, TIME.read);
  } },
];

const LIFE = [
  { icon: "💍", t: (g, p) => (p.partner ? "結婚記念日のディナー 150G" : "結婚！ みんなからご祝儀100Gずつ"), f: (g, p) => {
    if (p.partner) { g.pay(p, 150, null, "ディナー"); return; }
    p.partner = true; g.ev("family", { pid: p.pid, f: "partner" });
    g.collect(p, 100, "ご祝儀");
  } },
  { icon: "👶", t: (g, p) => (p.kids >= 4 ? "こどもたちが運動会で大活躍 +100G" : "赤ちゃん誕生！ みんなからお祝い50Gずつ"), f: (g, p) => {
    if (p.kids >= 4) { g.gain(p, 100, "運動会"); return; }
    p.kids++; g.ev("family", { pid: p.pid, f: "kid" });
    g.collect(p, 50, "お祝い");
  } },
  { icon: "📈", t: "昇進！ 給料が100Gアップ", f: (g, p) => { p.raise += 100; g.ev("raise", { pid: p.pid, d: 100 }); } },
  { icon: "✈️", t: (g, p) => `家族旅行 1人100G(${1 + famCount(p)}人分)`, f: (g, p) => { g.pay(p, 100 * (1 + famCount(p)), null, "旅行"); } },
  { icon: "📜", t: "資格をとった！ 200G払って 給料が150Gアップ", f: (g, p) => {
    g.pay(p, 200, null, "資格");
    if (!p.out) { p.raise += 150; g.ev("raise", { pid: p.pid, d: 150 }); }
  } },
  { icon: "💡", t: "発明が大ヒット！ +600G", f: (g, p) => { g.gain(p, 600, "発明"); } },
  { icon: "🏃", t: "マラソン大会で完走 記念に+200G", f: (g, p) => { g.gain(p, 200, "マラソン"); } },
  { icon: "🚗", t: "車を買った 300G", f: (g, p) => { g.pay(p, 300, null, "車"); } },
  { icon: "🐾", t: (g, p) => (p.pets >= 3 ? "ペットたちのごはん代 100G" : "ペットを家族にむかえた 100G"), f: (g, p) => {
    if (p.pets < 3) { p.pets++; g.ev("family", { pid: p.pid, f: "pet" }); }
    g.pay(p, 100, null, "ペット");
  } },
  { icon: "🔨", t: (g, p) => (g.upgradable(p).length ? "家のリフォーム！ 自分の土地を1つ無料で増築" : "家のリフォーム… 増築できる土地がないので +100G"), f: (g, p) => {
    const c = g.upgradable(p).sort((a, b) => BOARD[b].price - BOARD[a].price)[0];
    if (c == null) { g.gain(p, 100, "リフォーム"); return; }
    g.s.own[c].lv++; g.ev("build", { pid: p.pid, sq: c, lv: g.s.own[c].lv, free: true });
    g.log(`${BOARD[c].name} が星${g.s.own[c].lv}になった`);
  } },
  { icon: "🎂", t: "誕生日パーティ！ みんなから50Gずつ", f: (g, p) => { g.collect(p, 50, "誕生日"); } },
  { icon: "🦴", t: "骨折して入院 病院へ", f: (g, p) => g.jump(p, HOSPITAL, TIME.read) },
  { icon: "📊", t: "投資にチャレンジ！ サイコロが偶数なら+500G、奇数なら-300G", f: (g, p) => {
    const d = 1 + Math.floor(g.rand() * 6);
    g.ev("dice", { pid: p.pid, d: [d] });
    if (d % 2 === 0) { g.log(`サイコロ ${d}！ 投資成功`); g.gain(p, 500, "投資"); }
    else { g.log(`サイコロ ${d}… 投資失敗`); g.pay(p, 300, null, "投資"); }
  } },
  { icon: "🎁", t: "同窓会の福引きで当たり +300G", f: (g, p) => { g.gain(p, 300, "福引き"); } },
];

class Game {
  // players: [{ pid, name, piece, color, cpu }]
  constructor({ players, rounds = 15, seed = Date.now() }) {
    this.rand = mulberry32(seed >>> 0);
    this.out = [];
    this.pendId = 0;
    this.decks = { chance: [], life: [] };
    this.s = {
      phase: "ready", round: 1, maxRounds: rounds, turn: 0,
      players: players.map((p) => ({
        pid: p.pid, name: p.name, piece: p.piece, color: p.color, cpu: !!p.cpu,
        pos: 0, money: D.START_MONEY, job: "freeter", raise: 0,
        partner: false, kids: 0, pets: 0, skip: 0, out: false, outAt: 0,
      })),
      own: BOARD.map(() => null), // { pid, lv }
      pot: 0, dice: null, pending: null, autoIn: null, again: false,
      log: [], logId: 0, outCount: 0, result: null,
    };
  }

  // ---------- 小物 ----------
  ev(k, o) { this.out.push(Object.assign({ k }, o)); }
  flush() { const e = this.out; this.out = []; return e; }
  log(t) {
    const s = this.s;
    s.log.push({ id: ++s.logId, t });
    if (s.log.length > 40) s.log.shift();
  }
  P(pid) { return this.s.players.find((p) => p.pid === pid); }
  cur() { return this.s.players[this.s.turn]; }
  active() { return this.s.players.filter((p) => !p.out); }
  others(p) { return this.active().filter((q) => q !== p); }
  shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(this.rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  ownedBy(pid) { return this.s.own.map((o, i) => (o && o.pid === pid ? i : -1)).filter((i) => i >= 0); }
  upgradable(p) { return this.ownedBy(p.pid).filter((i) => this.s.own[i].lv < D.MAX_LV); }
  mono(i) {
    const o = this.s.own[i];
    if (!o) return false;
    return D.groupSquares(BOARD[i].g).every((j) => this.s.own[j] && this.s.own[j].pid === o.pid);
  }
  sqValue(i) { const o = this.s.own[i]; return D.value(BOARD[i].price, o ? o.lv : 0); }
  landValue(p) { return this.ownedBy(p.pid).reduce((a, i) => a + this.sqValue(i), 0); }
  buyPrice(p, i) { return r10(BOARD[i].price * (p.job === "realtor" ? 0.8 : 1)); }
  upCost(p, i, half) { return r10(D.upBase(BOARD[i].price) * (half ? 0.5 : 1) * (p.job === "architect" ? 0.5 : 1)); }
  rent(i) {
    const o = this.s.own[i];
    const owner = this.P(o.pid);
    return D.rentOf(BOARD[i].price, o.lv, this.mono(i), owner && owner.job === "owner");
  }
  buyoutPrice(p, i) { return r10(this.sqValue(i) * 2 * (p.job === "realtor" ? 0.8 : 1)); }
  pickJobs(n, exclude) { return this.shuffle(JOB_POOL.filter((j) => j !== exclude)).slice(0, n); }

  // 入力待ちのプレイヤー(職業えらびは全員いっしょ)
  pendingPids() {
    const pd = this.s.pending;
    if (!pd) return [];
    if (pd.pids) return pd.pids.filter((pid) => !pd.done[pid] && this.P(pid) && !this.P(pid).out);
    return [pd.pid];
  }

  // ---------- お金 ----------
  gain(p, amt, why) {
    amt = Math.round(amt);
    if (amt <= 0) return;
    p.money += amt;
    this.ev("money", { pid: p.pid, d: amt, why });
  }
  // to: プレイヤー / "pot"(募金箱) / null(銀行)。払えなければ土地を売り、それでも足りなければ破産
  pay(p, amt, to, why) {
    amt = Math.max(0, Math.round(amt));
    if (amt === 0 || p.out) return 0;
    if (p.money < amt) this.liquidate(p, amt);
    const paid = Math.min(amt, Math.max(0, p.money));
    p.money -= paid;
    if (paid > 0) this.ev("money", { pid: p.pid, d: -paid, why });
    if (to === "pot") this.s.pot += paid;
    else if (to && paid > 0) { to.money += paid; this.ev("money", { pid: to.pid, d: paid, why }); }
    if (paid < amt) this.bankrupt(p);
    return paid;
  }
  liquidate(p, need) {
    while (p.money < need) {
      const list = this.ownedBy(p.pid).sort((a, b) => this.sqValue(a) - this.sqValue(b));
      if (!list.length) break;
      this.sellSq(p, list[0], true);
    }
  }
  sellSq(p, i, forced) {
    const amt = r10(this.sqValue(i) / 2);
    this.s.own[i] = null;
    this.ev("sell", { pid: p.pid, sq: i, forced: !!forced });
    this.log(`${p.name} は ${BOARD[i].name} を売った(+${amt}G)`);
    this.gain(p, amt, "売却");
  }
  bankrupt(p) {
    const s = this.s;
    p.out = true;
    p.outAt = ++s.outCount;
    p.money = 0;
    p.skip = 0;
    for (const i of this.ownedBy(p.pid)) s.own[i] = null;
    this.ev("bankrupt", { pid: p.pid });
    this.log(`💥 ${p.name} は破産してしまった…`);
  }
  collect(p, amt, why) { for (const q of this.others(p)) this.pay(q, amt, p, why); }
  giveAll(p, amt, why) { for (const q of this.others(p)) { if (p.out) break; this.pay(p, amt, q, why); } }
  payday(p) {
    const j = JOBS[p.job];
    const sal = (j.random ? Math.floor(this.rand() * 13) * 100 : j.salary) + p.raise;
    this.log(`${p.name} 給料日！ +${sal}G`);
    this.gain(p, sal, "給料");
    if (p.job === "banker") {
      const it = Math.min(300, r10(p.money * 0.05));
      if (it > 0) this.gain(p, it, "利息");
    }
  }

  // ---------- 進行 ----------
  setPending(o, limit) {
    const s = this.s;
    s.autoIn = null;
    s.pending = Object.assign({ id: ++this.pendId, limit }, o);
  }
  ask(p, o) { this.s.phase = "wait"; this.setPending(Object.assign({ pid: p.pid }, o), o.type === "job" ? LIMIT.job : LIMIT.decide); return true; }
  wait(ms, phase) { const s = this.s; s.pending = null; s.phase = phase; s.autoIn = ms; }
  endTurn(ms) { this.wait(ms == null ? TIME.end : ms, "end"); return true; }

  start() {
    const s = this.s;
    this.shuffle(s.players);
    const choices = {};
    for (const p of s.players) choices[p.pid] = this.pickJobs(3);
    s.phase = "jobs";
    this.setPending({ type: "job", pids: s.players.map((p) => p.pid), choices, done: {}, start: true }, LIMIT.job);
    this.log("ゲームスタート！ まずは職業をえらぼう");
    this.ev("start", {});
  }

  beginTurns() {
    const s = this.s;
    s.turn = 0; s.round = 1;
    this.log(`ラウンド 1 / ${s.maxRounds}`);
    this.startTurn();
  }

  startTurn() {
    const p = this.cur();
    if (p.skip > 0) {
      p.skip--;
      this.log(`${p.name} はお休み…`);
      this.ev("skip", { pid: p.pid });
      return this.wait(TIME.skip, "end");
    }
    this.s.phase = "wait";
    this.setPending({ type: "roll", pid: p.pid }, LIMIT.roll);
  }

  nextTurn() {
    const s = this.s;
    const p = this.cur();
    if (s.again && !p.out) {
      s.again = false;
      this.log(`${p.name} はもう一度！`);
      s.phase = "wait";
      return this.setPending({ type: "roll", pid: p.pid }, LIMIT.roll);
    }
    s.again = false;
    const n = s.players.length;
    let j = s.turn;
    do {
      j = (j + 1) % n;
      if (j === 0) {
        s.round++;
        if (s.round > s.maxRounds) return this.finish();
        this.log(`ラウンド ${s.round} / ${s.maxRounds}`);
        this.ev("round", { r: s.round });
      }
    } while (s.players[j].out);
    s.turn = j;
    this.startTurn();
  }

  // ---------- 移動 ----------
  roll(p) {
    const s = this.s;
    const d = [1 + Math.floor(this.rand() * 6), 1 + Math.floor(this.rand() * 6)];
    s.dice = d;
    s.pending = null;
    this.ev("dice", { pid: p.pid, d });
    this.log(`${p.name} 🎲 ${d[0]}+${d[1]}=${d[0] + d[1]}`);
    this.walk(p, d[0] + d[1], TIME.dice);
  }
  walk(p, n, pre) {
    const path = [];
    let pos = p.pos, passed = false;
    for (let k = 0; k < n; k++) { pos = (pos + 1) % N; path.push(pos); if (pos === 0) passed = true; }
    p.pos = pos;
    this.ev("move", { pid: p.pid, path });
    if (passed) this.payday(p);
    if (p.job === "traveler") this.gain(p, n * 10, "旅人");
    this.wait((pre || 0) + n * TIME.hop + TIME.land, "move");
    return true;
  }
  walkTo(p, target, pre) { return this.walk(p, (target - p.pos + N) % N || N, pre); }
  back(p, n, pre) {
    const path = [];
    let pos = p.pos;
    for (let k = 0; k < n; k++) { pos = (pos + N - 1) % N; path.push(pos); }
    p.pos = pos;
    this.ev("move", { pid: p.pid, path });
    this.wait((pre || 0) + n * TIME.hop + TIME.land, "move");
    return true;
  }
  jump(p, target, pre) {
    p.pos = target;
    this.ev("move", { pid: p.pid, path: [target], jump: true });
    this.wait((pre || 0) + 3 * TIME.hop + TIME.land, "move");
    return true;
  }

  // ---------- 止まったマス ----------
  land() {
    const s = this.s;
    const p = this.cur();
    if (!p || p.out) return this.endTurn();
    const i = p.pos, sq = BOARD[i];
    switch (sq.k) {
      case "start":
        this.log(`${p.name} スタートにぴったり！`);
        this.gain(p, 200, "ぴったり");
        return this.endTurn(TIME.pay);
      case "prop": return this.landProp(p, i);
      case "chance": case "life": return this.drawCard(p, sq.k);
      case "tax": {
        let amt = r10(this.landValue(p) * 0.1);
        if (p.job === "lawyer") amt = r10(amt / 2);
        if (amt <= 0) { this.log(`${p.name} は土地がないので税金なし`); return this.endTurn(); }
        this.log(`${p.name} 固定資産税 ${amt}G`);
        this.pay(p, amt, "pot", "税金");
        return this.endTurn(TIME.pay);
      }
      case "shop": {
        const amt = p.job === "lawyer" ? 100 : 200;
        this.log(`${p.name} はショッピングで ${amt}G 使った`);
        this.pay(p, amt, "pot", "お買い物");
        return this.endTurn(TIME.pay);
      }
      case "bonus": {
        const amt = (s.dice ? s.dice[0] + s.dice[1] : 7) * 30;
        this.log(`${p.name} 臨時収入 +${amt}G`);
        this.gain(p, amt, "臨時収入");
        return this.endTurn(TIME.pay);
      }
      case "lottery":
        if (p.money >= D.LOTTERY.cost) return this.ask(p, { type: "lottery", sq: i, cost: D.LOTTERY.cost });
        this.log(`${p.name} はお金が足りず宝くじを買えない`);
        return this.endTurn();
      case "job": return this.offerJob(p);
      case "park":
        if (s.pot > 0) {
          this.log(`${p.name} は募金箱の ${s.pot}G をもらった！`);
          this.gain(p, s.pot, "募金箱");
          s.pot = 0;
          return this.endTurn(TIME.pay);
        }
        this.log(`${p.name} は公園でひと休み`);
        return this.endTurn();
      case "hospital":
        this.hospital(p);
        return this.endTurn(TIME.pay);
    }
    return this.endTurn();
  }

  hospital(p) {
    if (p.job === "doctor") { this.log(`医者の ${p.name} は元気！ 休まない`); return; }
    const doc = this.others(p).find((q) => q.job === "doctor");
    this.log(`${p.name} は入院… 治療費100Gで1回休み`);
    this.pay(p, 100, doc || null, "治療費");
    if (!p.out) p.skip = 1;
  }

  landProp(p, i) {
    const s = this.s;
    const sq = BOARD[i], o = s.own[i];
    if (!o) {
      const cost = this.buyPrice(p, i);
      if (p.money >= cost) return this.ask(p, { type: "buy", sq: i, cost });
      this.log(`${p.name} はお金が足りず ${sq.name} を買えない`);
      return this.endTurn();
    }
    if (o.pid === p.pid) {
      if (o.lv < D.MAX_LV) {
        const cost = this.upCost(p, i, true);
        if (p.money >= cost) return this.ask(p, { type: "upgrade", sq: i, cost });
      }
      this.log(`${p.name} は自分の ${sq.name} でひと休み`);
      return this.endTurn();
    }
    const owner = this.P(o.pid);
    const rent = this.rent(i);
    this.log(`${p.name} → ${owner.name} に ${sq.name} のレンタル料 ${rent}G`);
    this.pay(p, rent, owner, "レンタル料");
    const o2 = s.own[i];
    if (!p.out && o2 && o2.pid === owner.pid && o2.lv < D.MAX_LV) {
      const cost = this.buyoutPrice(p, i);
      if (p.money >= cost) return this.ask(p, { type: "buyout", sq: i, cost, from: owner.pid });
    }
    return this.endTurn(TIME.pay);
  }

  drawCard(p, deck) {
    if (!this.decks[deck].length) this.decks[deck] = this.shuffle((deck === "chance" ? CHANCE : LIFE).map((_, i) => i));
    const idx = this.decks[deck].pop();
    return this.applyCard(p, deck, idx);
  }
  applyCard(p, deck, idx) {
    const c = (deck === "chance" ? CHANCE : LIFE)[idx];
    const text = typeof c.t === "function" ? c.t(this, p) : c.t;
    this.ev("card", { pid: p.pid, deck, icon: c.icon, text });
    this.log(`${deck === "chance" ? "❓" : "💖"} ${p.name}:${text}`);
    const flow = c.f(this, p);
    if (!flow) this.endTurn(TIME.read);
    return true;
  }

  offerJob(p) {
    return this.ask(p, { type: "job", choices: { [p.pid]: this.pickJobs(3, p.job) }, keep: true });
  }

  // ---------- 操作 ----------
  act(pid, a) {
    const s = this.s;
    if (s.phase === "over" || !a || typeof a !== "object") return false;
    const p = this.P(pid);
    const pd = s.pending;
    if (!p || p.out || !pd) return false;
    let ok = false;
    if (pd.type === "job") ok = this.chooseJob(p, pd, a);
    else if (pd.pid !== pid) return false;
    else if (pd.type === "roll") {
      if (a.t === "roll") { this.roll(p); ok = true; }
      else if (a.t === "build") ok = this.build(p, a.sq);
      else if (a.t === "sell") ok = this.sell(p, a.sq);
    } else if (a.t === "yes" || a.t === "no") ok = this.decide(p, pd, a.t === "yes");
    this.checkEnd();
    return ok;
  }

  chooseJob(p, pd, a) {
    const mine = pd.pids ? pd.pids.includes(p.pid) && !pd.done[p.pid] : pd.pid === p.pid;
    const ch = pd.choices[p.pid];
    if (!mine || !ch) return false;
    if (a.t === "keep") {
      if (pd.start) return false;
      this.log(`${p.name} は ${JOBS[p.job].name} のまま`);
      this.endTurn();
      return true;
    }
    if (a.t !== "job" || !Number.isInteger(a.i) || !ch[a.i]) return false;
    p.job = ch[a.i];
    this.ev("job", { pid: p.pid, job: p.job });
    this.log(`${p.name} は ${JOBS[p.job].name} になった`);
    if (pd.start) {
      pd.done[p.pid] = true;
      if (!this.pendingPids().length) this.beginTurns();
    } else this.endTurn();
    return true;
  }

  decide(p, pd, yes) {
    const s = this.s;
    const i = pd.sq;
    const name = i != null ? BOARD[i].name : "";
    let ms = TIME.end;
    if (pd.type === "buy") {
      if (yes && !s.own[i] && p.money >= pd.cost) {
        this.pay(p, pd.cost, null, "土地");
        s.own[i] = { pid: p.pid, lv: 0 };
        this.ev("buy", { pid: p.pid, sq: i });
        this.log(`${p.name} は ${name} を買った(${pd.cost}G)`);
        if (this.mono(i)) this.log(`🎊 ${GROUPS[BOARD[i].g].name} をひとりじめ！ レンタル料1.5倍`);
      } else this.log(`${p.name} は ${name} を買わなかった`);
    } else if (pd.type === "upgrade") {
      const o = s.own[i];
      if (yes && o && o.pid === p.pid && o.lv < D.MAX_LV && p.money >= pd.cost) {
        this.pay(p, pd.cost, null, "増築");
        o.lv++;
        this.ev("build", { pid: p.pid, sq: i, lv: o.lv });
        this.log(`${p.name} は ${name} を増築！ 星${o.lv}`);
      } else this.log(`${p.name} は増築しなかった`);
    } else if (pd.type === "buyout") {
      const o = s.own[i];
      const owner = this.P(pd.from);
      if (yes && o && o.pid === pd.from && o.lv < D.MAX_LV && p.money >= pd.cost && owner) {
        this.pay(p, pd.cost, owner, "買収");
        o.pid = p.pid;
        this.ev("buyout", { pid: p.pid, sq: i, from: pd.from });
        this.log(`💸 ${p.name} は ${owner.name} から ${name} を買収した(${pd.cost}G)`);
        if (this.mono(i)) this.log(`🎊 ${GROUPS[BOARD[i].g].name} をひとりじめ！ レンタル料1.5倍`);
      }
    } else if (pd.type === "lottery") {
      if (yes && p.money >= D.LOTTERY.cost) {
        this.pay(p, D.LOTTERY.cost, null, "宝くじ");
        const x = this.rand();
        const prize = x < 0.06 ? D.LOTTERY.first : x < 0.26 ? D.LOTTERY.second : 0;
        const rank = prize === D.LOTTERY.first ? "1等" : prize ? "2等" : "はずれ";
        this.ev("lottery", { pid: p.pid, rank, prize });
        this.log(`🎫 ${p.name} の宝くじは… ${rank}${prize ? ` ${prize}G！` : ""}`);
        if (prize) this.gain(p, prize, "宝くじ");
        ms = TIME.read;
      } else this.log(`${p.name} は宝くじを買わなかった`);
    } else return false;
    this.endTurn(ms);
    return true;
  }

  // サイコロをふる前の増築・売却
  build(p, i) {
    const s = this.s;
    const o = Number.isInteger(i) ? s.own[i] : null;
    if (!o || o.pid !== p.pid || o.lv >= D.MAX_LV) return false;
    const cost = this.upCost(p, i, false);
    if (p.money < cost) return false;
    this.pay(p, cost, null, "増築");
    o.lv++;
    this.ev("build", { pid: p.pid, sq: i, lv: o.lv });
    this.log(`${p.name} は ${BOARD[i].name} を増築！ 星${o.lv}`);
    return true;
  }
  sell(p, i) {
    const o = Number.isInteger(i) ? this.s.own[i] : null;
    if (!o || o.pid !== p.pid) return false;
    this.sellSq(p, i, false);
    return true;
  }

  auto() {
    const s = this.s;
    if (s.autoIn == null || s.phase === "over") return;
    s.autoIn = null;
    if (s.phase === "move") this.land();
    else if (s.phase === "end") this.nextTurn();
    this.checkEnd();
  }

  // 時間切れ: CPU と同じ考え方で代わりに決める(増築はしない)
  timeout() {
    const pd = this.s.pending;
    if (!pd) return;
    for (const pid of this.pendingPids()) {
      if (this.s.pending !== pd) break;
      this.cpuAct(pid, true);
    }
  }

  checkEnd() {
    const s = this.s;
    if (s.phase !== "over" && s.phase !== "ready" && s.players.length > 1 && this.active().length <= 1) this.finish();
  }

  finish() {
    const s = this.s;
    s.phase = "over"; s.pending = null; s.autoIn = null;
    const rows = s.players.map((p) => {
      const land = this.landValue(p);
      const fam = famCount(p);
      return { pid: p.pid, money: p.money, land, family: fam, famBonus: fam * D.FAMILY_BONUS,
        total: p.out ? 0 : p.money + land + fam * D.FAMILY_BONUS, out: p.out, outAt: p.outAt };
    });
    rows.sort((a, b) => (a.out - b.out) || (a.out ? b.outAt - a.outAt : b.total - a.total));
    rows.forEach((r, k) => {
      const prev = rows[k - 1];
      r.rank = prev && !r.out && !prev.out && prev.total === r.total ? prev.rank : k + 1;
    });
    s.result = rows;
    this.log("ゲーム終了！");
    this.ev("over", {});
  }

  // ---------- CPU ----------
  cpuAct(pid, human) {
    const s = this.s;
    const p = this.P(pid), pd = s.pending;
    if (!p || p.out || !pd) return false;
    if (pd.type === "job") {
      const ch = pd.choices[pid];
      if (!ch || (pd.done && pd.done[pid])) return false;
      let best = 0, bv = -1e9;
      ch.forEach((j, k) => { const v = JOB_SCORE[j] + this.rand() * 120; if (v > bv) { bv = v; best = k; } });
      if (pd.keep && JOB_SCORE[p.job] + 60 >= bv) return this.act(pid, { t: "keep" });
      return this.act(pid, { t: "job", i: best });
    }
    if (pd.pid !== pid) return false;
    if (pd.type === "roll") {
      if (!human) this.cpuBuild(p);
      return this.act(pid, { t: "roll" });
    }
    const left = p.money - pd.cost;
    const r = s.round;
    let yes = false;
    if (pd.type === "buy") yes = left >= (this.completes(p, pd.sq) ? 50 : 150 + r * 20);
    else if (pd.type === "upgrade") yes = left >= 400 + r * 30;
    else if (pd.type === "buyout") yes = this.completes(p, pd.sq) && left >= 500 + r * 20;
    else if (pd.type === "lottery") yes = p.money >= 600;
    return this.act(pid, { t: yes ? "yes" : "no" });
  }
  // その土地を手に入れるとグループがそろうか
  completes(p, i) {
    return D.groupSquares(BOARD[i].g).every((j) => j === i || (this.s.own[j] && this.s.own[j].pid === p.pid));
  }
  cpuBuild(p) {
    for (let k = 0; k < 3; k++) {
      const list = this.upgradable(p)
        .map((i) => ({ i, m: this.mono(i) }))
        .filter((c) => c.m || p.money > 3000)
        .sort((a, b) => (b.m - a.m) || (BOARD[b.i].price - BOARD[a.i].price));
      if (!list.length) return;
      const c = list[0].i;
      if (p.money - this.upCost(p, c, false) < 900 + this.s.round * 40) return;
      this.build(p, c);
    }
  }

  // ---------- 画面に送る形 ----------
  view() {
    const s = this.s;
    return {
      phase: s.phase, round: s.round, maxRounds: s.maxRounds, turn: s.turn,
      cur: s.players[s.turn] ? s.players[s.turn].pid : null,
      players: s.players.map((p) => Object.assign({}, p)),
      own: s.own, pot: s.pot, dice: s.dice,
      pending: s.pending ? JSON.parse(JSON.stringify(s.pending)) : null,
      log: s.log.slice(-30), result: s.result,
    };
  }
}

module.exports = { Game, TIME, LIMIT, CHANCE, LIFE, mulberry32 };
