// オンラインの通しテスト: node test/smoke.js
// サーバーを速さ SPEED=0.02 で起動し、人間役3人 + CPU2人で最後まで遊ぶ。
// 途中で1人が切断 → 同じ席に再接続、ゲーム中の参加拒否、満員、キック、もう一度 も確認する
"use strict";
const assert = require("assert");
const { spawn } = require("child_process");
const path = require("path");
const WebSocket = require("ws");

const PORT = 3900 + Math.floor(Math.random() * 90);
const URL = `ws://127.0.0.1:${PORT}/ws`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
  env: Object.assign({}, process.env, { PORT: String(PORT), SPEED: "0.02" }), stdio: ["ignore", "pipe", "pipe"],
});
let srvErr = "";
srv.stderr.on("data", (d) => { srvErr += d; });

function client(name) {
  const c = { name, msgs: [], room: null, game: null, pid: null, token: null, code: null, errs: [], auto: false, acts: 0 };
  c.open = () => new Promise((res, rej) => {
    c.ws = new WebSocket(URL);
    c.ws.on("open", res);
    c.ws.on("error", rej);
    c.ws.on("message", (d) => {
      const m = JSON.parse(d);
      c.msgs.push(m);
      if (m.t === "joined") { c.pid = m.pid; c.token = m.token; c.code = m.code; }
      if (m.t === "room") c.room = m.room;
      if (m.t === "err") c.errs.push(m.code);
      if (m.t === "game") { c.game = m.s; if (c.auto) c.play(); }
    });
  });
  c.send = (o) => c.ws.send(JSON.stringify(o));
  // 自分の番なら適当に答える
  c.play = () => {
    const s = c.game, pd = s && s.pending;
    if (!pd || s.phase === "over") return;
    const mine = pd.pids ? pd.pids.includes(c.pid) && !pd.done[c.pid] : pd.pid === c.pid;
    if (!mine) return;
    c.acts++;
    if (pd.type === "job") c.send({ t: "act", a: { t: "job", i: Math.floor(Math.random() * 3) } });
    else if (pd.type === "roll") {
      const mineSq = s.own.findIndex((o) => o && o.pid === c.pid);
      if (mineSq >= 0 && Math.random() < 0.2) c.send({ t: "act", a: { t: "build", sq: mineSq } });
      c.send({ t: "act", a: { t: "roll" } });
    } else c.send({ t: "act", a: { t: Math.random() < 0.7 ? "yes" : "no" } });
  };
  return c;
}
async function until(fn, ms, what) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("時間切れ: " + what);
    await wait(20);
  }
}

(async () => {
  // サーバーの起動を待つ
  for (let k = 0; k < 100; k++) {
    try { const c = client("probe"); await c.open(); c.ws.close(); break; } catch (e) { await wait(100); }
  }
  const A = client("A"), B = client("B"), C = client("C"), X = client("X"), Y = client("Y");
  await A.open(); A.send({ t: "create", name: "あかね<b>", piece: "🐻" });
  await until(() => A.room, 2000, "部屋をつくる");
  assert.strictEqual(A.room.players[0].name, "あかねb", "名前の記号は消える");
  assert.strictEqual(A.room.players[0].piece, "🐻");
  const code = A.code;
  assert.ok(/^[A-Z2-9]{4}$/.test(code));

  await B.open(); B.send({ t: "join", code, name: "ぶん", piece: "🐻" });
  await C.open(); C.send({ t: "join", code: code.toLowerCase(), name: "ちか" });
  await until(() => A.room.players.length === 3, 2000, "3人そろう");
  assert.notStrictEqual(A.room.players[1].piece, "🐻", "同じ駒は使えない");
  A.send({ t: "rounds", rounds: 10 });
  B.send({ t: "rounds", rounds: 30 }); // ホスト以外は変えられない
  A.send({ t: "addCpu" }); A.send({ t: "addCpu" });
  await until(() => B.room && B.room.players.length === 5 && B.room.rounds === 10, 2000, "CPU追加とラウンド数");
  B.send({ t: "piece", piece: "🐧" });
  await until(() => A.room.players.find((p) => p.pid === B.pid).piece === "🐧", 2000, "駒をかえる");

  // 6人目で満員 → 7人目は入れない → キック
  await X.open(); X.send({ t: "join", code, name: "えっくす" });
  await until(() => A.room.players.length === 6, 2000, "6人");
  await Y.open(); Y.send({ t: "join", code, name: "わい" });
  await until(() => Y.errs.includes("full"), 2000, "満員");
  A.send({ t: "kick", pid: X.pid });
  await until(() => A.room.players.length === 5 && X.msgs.some((m) => m.t === "kicked"), 2000, "キック");
  const noroom = client("Z"); await noroom.open(); noroom.send({ t: "join", code: "QQQQ", name: "z" });
  await until(() => noroom.errs.includes("noroom"), 2000, "ない部屋");

  // スタート(ホスト以外は無視される)
  B.send({ t: "start" });
  await wait(100);
  assert.strictEqual(A.room.status, "lobby");
  for (const c of [A, B, C]) c.auto = true;
  A.send({ t: "start" });
  await until(() => A.game && B.game && C.game, 3000, "ゲーム開始");
  assert.strictEqual(A.game.players.length, 5);
  assert.strictEqual(A.game.maxRounds, 10);
  assert.strictEqual(A.game.phase, "jobs");
  for (const c of [A, B, C]) c.play();

  // ゲーム中は入れない
  const late = client("late"); await late.open(); late.send({ t: "join", code, name: "おそい" });
  await until(() => late.errs.includes("playing"), 2000, "ゲーム中の参加拒否");

  // スタンプ
  A.send({ t: "stamp", s: 3 });
  await until(() => B.msgs.some((m) => m.t === "stamp" && m.pid === A.pid && m.s === 3), 2000, "スタンプ");

  // ラウンド3になったら C が切断 → しばらく CPU が代わりに動く → 再接続
  await until(() => A.game.round >= 3, 60000, "ラウンド3");
  const cTok = C.token, cPid = C.pid;
  C.auto = false; C.ws.close();
  await until(() => A.game.players.find((p) => p.pid === cPid).away === true, 3000, "不在になる");
  const r0 = A.game.round;
  await until(() => A.game.round >= r0 + 1 || A.game.phase === "over", 60000, "不在の人がいても進む");
  const C2 = client("C2");
  await C2.open(); C2.send({ t: "rejoin", code, token: cTok });
  await until(() => C2.game && C2.pid === cPid, 3000, "再接続");
  const syncMsg = C2.msgs.find((m) => m.t === "game");
  assert.ok(syncMsg.sync, "再接続で今の状態がとどく");
  C2.auto = true; C2.play();
  const bad = client("bad"); await bad.open(); bad.send({ t: "rejoin", code, token: "nope" });
  await until(() => bad.errs.includes("norejoin"), 2000, "まちがったトークン");

  // 最後まで
  await until(() => A.game.phase === "over" && B.game.phase === "over" && C2.game.phase === "over", 180000, "ゲーム終了");
  const res = A.game.result;
  assert.strictEqual(res.length, 5);
  assert.strictEqual(res[0].rank, 1);
  const owned = A.game.own.filter(Boolean).length;
  console.log(`  ラウンド ${A.game.round - 1}/${A.game.maxRounds} で終了 / 1位 ${A.game.players.find((p) => p.pid === res[0].pid).name} ${res[0].total}G / 土地 ${owned} / 人間の操作 A${A.acts} B${B.acts} C${C.acts + C2.acts}`);
  assert.ok(A.acts > 3 && B.acts > 3, "人間役も操作できた");

  // もう一度 → 待合室へ(ホスト以外は無視)
  B.send({ t: "again" });
  await wait(100);
  assert.strictEqual(B.room.status, "game");
  A.send({ t: "again" });
  await until(() => B.room.status === "lobby" && C2.room.status === "lobby", 2000, "待合室にもどる");
  assert.strictEqual(B.room.players.length, 5);

  // ホストが抜けると次の人がホスト
  A.send({ t: "leave" });
  await until(() => B.room.players.length === 4 && B.room.host !== A.pid, 2000, "ホスト交代");
  assert.ok([B.pid, C2.pid].includes(B.room.host));

  assert.ok(!/Error/.test(srvErr), "サーバーのエラー: " + srvErr);
  console.log("smoke: ALL OK");
  for (const c of [A, B, C2, X, Y, late, bad, noroom]) try { c.ws.close(); } catch (e) { /* noop */ }
  srv.kill();
  process.exit(0);
})().catch((e) => {
  console.error("smoke: NG", e);
  console.error(srvErr);
  srv.kill();
  process.exit(1);
});
