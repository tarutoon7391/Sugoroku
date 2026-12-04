// すごろくタウン オンラインサーバー
// - public/ の静的ファイルを配信する
// - /ws の WebSocket で部屋(ルームコード4文字)を管理する。最大6人、CPU も入れられる
// - ゲームの進行はサーバーだけで行い(server/engine.js)、変化があるたびに全員へ状態と出来事を送る
// - 切断しても同じ席に戻れる(token)。いない人の番は CPU が代わりに進める
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const { Game } = require("./server/engine.js");

const PORT = Number(process.env.PORT) || 3000;
const SPEED = Number(process.env.SPEED) > 0 ? Number(process.env.SPEED) : 1; // テスト用: 小さくすると速く進む
const PUBLIC = path.join(__dirname, "public");
const MAX_PLAYERS = 6;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PIECES = ["🐶", "🐱", "🐰", "🐻", "🐼", "🦊", "🐸", "🐧"];
const COLORS = ["#ef5350", "#2f8fe8", "#43b05c", "#f2b600", "#a356d6", "#ff7f2a"];
const CPU_NAMES = ["ロボ太", "ピコ", "メカ子", "ボルト", "ギア", "チップ"];
const ROUND_CHOICES = [10, 15, 20, 30];
const THINK_CPU = 900, THINK_AWAY = 2500;

// ---------- 静的ファイル ----------
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".png": "image/png", ".ico": "image/x-icon", ".svg": "image/svg+xml", ".json": "application/json" };
const server = http.createServer((req, res) => {
  let url;
  try { url = decodeURIComponent((req.url || "/").split("?")[0]); } catch (e) { res.writeHead(400); res.end(); return; }
  if (url === "/healthz") { res.writeHead(200); res.end("ok"); return; }
  const file = path.normalize(path.join(PUBLIC, url === "/" ? "index.html" : url));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(data);
  });
});

// ---------- 部屋 ----------
const rooms = new Map();
let nextPid = 1;

function newCode() {
  for (;;) {
    let c = "";
    for (let i = 0; i < 4; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}
const cleanName = (s) => String(s || "").replace(/[\u0000-\u001f<>&"'`]/g, "").trim().slice(0, 8);
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const humans = (r) => r.players.filter((p) => !p.cpu);

function freeColor(r) { return COLORS.find((c) => !r.players.some((p) => p.color === c)) || COLORS[0]; }
function freePiece(r, want) {
  if (PIECES.includes(want) && !r.players.some((p) => p.piece === want)) return want;
  return PIECES.find((x) => !r.players.some((p) => p.piece === x)) || PIECES[0];
}

function addSeat(r, o) {
  const seat = { pid: nextPid++, name: o.name, cpu: !!o.cpu, piece: freePiece(r, o.piece), color: freeColor(r),
    token: o.cpu ? null : crypto.randomBytes(12).toString("hex"), ws: null, offAt: 0, left: false };
  r.players.push(seat);
  return seat;
}

function roomView(r) {
  return { code: r.code, host: r.host, status: r.status, rounds: r.rounds,
    players: r.players.map((p) => ({ pid: p.pid, name: p.name, piece: p.piece, color: p.color, cpu: p.cpu, online: p.cpu || !!p.ws })) };
}
function bcastRoom(r) { const v = roomView(r); for (const p of r.players) send(p.ws, { t: "room", room: v }); }

function gameView(r) {
  const v = r.game.view();
  for (const p of v.players) {
    const seat = r.players.find((x) => x.pid === p.pid);
    p.online = !seat || seat.cpu ? true : !!seat.ws;
    p.away = !!(seat && !seat.cpu && (!seat.ws || seat.left));
  }
  if (v.pending) { v.pending.left = Math.max(0, r.deadline - Date.now()); v.pending.limitMs = v.pending.limit * SPEED; }
  return v;
}
function bcastGame(r, ev) {
  const msg = JSON.stringify({ t: "game", s: gameView(r), ev });
  for (const p of r.players) if (p.ws && p.ws.readyState === 1) p.ws.send(msg);
}

// ゲームが変わったあと: 締め切りを決めて全員に送り、次のタイマーをかける
function step(r) {
  if (!r.game) return;
  const pd = r.game.s.pending;
  if (pd && pd.id !== r.pendId) { r.pendId = pd.id; r.deadline = Date.now() + pd.limit * SPEED; }
  bcastGame(r, r.game.flush());
  schedule(r);
}
function isBot(r, pid) {
  const seat = r.players.find((p) => p.pid === pid);
  return !seat || seat.cpu || !seat.ws || seat.left;
}
function schedule(r) {
  clearTimeout(r.timer); r.timer = null;
  const g = r.game;
  if (!g || g.s.phase === "over") return;
  if (g.s.autoIn != null) {
    r.timer = setTimeout(() => { g.auto(); step(r); }, g.s.autoIn * SPEED);
    return;
  }
  const pids = g.pendingPids();
  if (!pids.length) return;
  const bots = pids.filter((pid) => isBot(r, pid));
  if (bots.length) {
    const allCpu = bots.every((pid) => { const s = r.players.find((p) => p.pid === pid); return s && s.cpu; });
    const wait = (allCpu ? THINK_CPU : THINK_AWAY) + Math.random() * 400;
    r.timer = setTimeout(() => {
      const id = g.s.pending && g.s.pending.id;
      for (const pid of bots) {
        if (!g.s.pending || g.s.pending.id !== id) break;
        const seat = r.players.find((p) => p.pid === pid);
        g.cpuAct(pid, !(seat && seat.cpu));
      }
      step(r);
    }, wait * SPEED);
    return;
  }
  r.timer = setTimeout(() => { g.timeout(); step(r); }, Math.max(0, r.deadline - Date.now()));
}

function startGame(r) {
  r.status = "game";
  r.game = new Game({ players: r.players.map((p) => ({ pid: p.pid, name: p.name, piece: p.piece, color: p.color, cpu: p.cpu })), rounds: r.rounds });
  r.pendId = null;
  r.game.start();
  bcastRoom(r);
  step(r);
}

function backToLobby(r) {
  clearTimeout(r.timer); r.timer = null;
  r.status = "lobby"; r.game = null;
  r.players = r.players.filter((p) => p.cpu || (p.ws && !p.left));
  fixHost(r);
  bcastRoom(r);
}

function fixHost(r) {
  const h = r.players.find((p) => p.pid === r.host);
  if (h && !h.cpu && h.ws && !h.left) return;
  const n = humans(r).find((p) => p.ws && !p.left);
  if (n) r.host = n.pid;
}

function removeSeat(r, seat) {
  r.players = r.players.filter((p) => p !== seat);
  if (!humans(r).length) { closeRoom(r); return; }
  fixHost(r);
  bcastRoom(r);
}
function closeRoom(r) {
  clearTimeout(r.timer);
  for (const p of r.players) if (p.ws) { p.ws.seat = null; send(p.ws, { t: "closed" }); }
  rooms.delete(r.code);
}

// 席にこの接続をつなぐ
function attach(ws, r, seat) {
  if (seat.ws && seat.ws !== ws) { seat.ws.seat = null; send(seat.ws, { t: "err", msg: "別の画面から接続されました", code: "moved" }); try { seat.ws.close(); } catch (e) { /* noop */ } }
  seat.ws = ws; seat.offAt = 0;
  ws.seat = seat; ws.room = r;
  send(ws, { t: "joined", code: r.code, pid: seat.pid, token: seat.token });
  fixHost(r);
  bcastRoom(r);
  if (r.game) {
    send(ws, { t: "game", s: gameView(r), ev: [], sync: true });
    schedule(r); // 代わりに動かしていたタイマーをやめて、本人の入力を待つ
  }
}

// ---------- メッセージ ----------
function onMessage(ws, m) {
  const seat = ws.seat, r = ws.room && rooms.get(ws.room.code) === ws.room ? ws.room : null;
  switch (m.t) {
    case "create": {
      if (seat) return;
      const name = cleanName(m.name) || "プレイヤー";
      const room = { code: newCode(), host: 0, status: "lobby", rounds: 15, players: [], game: null, timer: null, pendId: null, deadline: 0 };
      const s = addSeat(room, { name, piece: m.piece });
      room.host = s.pid;
      rooms.set(room.code, room);
      for (let k = 0; k < Math.min(5, m.cpu | 0); k++) addCpu(room);
      attach(ws, room, s);
      return;
    }
    case "join": {
      if (seat) return;
      const room = rooms.get(String(m.code || "").toUpperCase().trim());
      if (!room) return send(ws, { t: "err", msg: "その部屋は見つかりません", code: "noroom" });
      if (room.status !== "lobby") return send(ws, { t: "err", msg: "その部屋はゲーム中です", code: "playing" });
      if (room.players.length >= MAX_PLAYERS) return send(ws, { t: "err", msg: "部屋がいっぱいです(6人まで)", code: "full" });
      const s = addSeat(room, { name: cleanName(m.name) || "プレイヤー", piece: m.piece });
      attach(ws, room, s);
      return;
    }
    case "rejoin": {
      if (seat) return;
      const room = rooms.get(String(m.code || ""));
      const s = room && room.players.find((p) => p.token && p.token === m.token && !p.left);
      if (!s) return send(ws, { t: "err", msg: "部屋がなくなりました", code: "norejoin" });
      attach(ws, room, s);
      return;
    }
  }
  if (!seat || !r) return;
  const isHost = r.host === seat.pid;
  switch (m.t) {
    case "leave":
      ws.seat = null; ws.room = null;
      if (r.status === "lobby") removeSeat(r, seat);
      else {
        seat.ws = null; seat.left = true; seat.token = null;
        if (!humans(r).some((p) => !p.left)) { closeRoom(r); return; }
        fixHost(r); bcastRoom(r); schedule(r);
        if (r.game) bcastGame(r, []);
      }
      return;
    case "piece":
      if (r.status !== "lobby" || !PIECES.includes(m.piece) || r.players.some((p) => p !== seat && p.piece === m.piece)) return;
      seat.piece = m.piece; bcastRoom(r); return;
    case "rounds":
      if (!isHost || r.status !== "lobby" || !ROUND_CHOICES.includes(m.rounds)) return;
      r.rounds = m.rounds; bcastRoom(r); return;
    case "addCpu":
      if (!isHost || r.status !== "lobby" || r.players.length >= MAX_PLAYERS) return;
      addCpu(r); bcastRoom(r); return;
    case "kick": {
      if (!isHost || r.status !== "lobby") return;
      const t = r.players.find((p) => p.pid === m.pid);
      if (!t || t === seat) return;
      if (t.ws) { send(t.ws, { t: "kicked" }); t.ws.seat = null; t.ws.room = null; }
      removeSeat(r, t);
      return;
    }
    case "start":
      if (!isHost || r.status !== "lobby" || r.players.length < 2) return;
      startGame(r); return;
    case "again":
      if (!isHost || r.status !== "game" || !r.game || r.game.s.phase !== "over") return;
      backToLobby(r); return;
    case "act":
      if (r.status !== "game" || !r.game) return;
      if (r.game.act(seat.pid, m.a)) step(r);
      return;
    case "stamp": {
      const now = Date.now();
      if (typeof m.s !== "number" || m.s < 0 || m.s > 7 || now - (seat.stampAt || 0) < 600) return;
      seat.stampAt = now;
      const msg = { t: "stamp", pid: seat.pid, s: m.s };
      for (const p of r.players) send(p.ws, msg);
      return;
    }
  }
}

function addCpu(r) {
  const used = new Set(r.players.map((p) => p.name));
  const name = CPU_NAMES.find((n) => !used.has(n)) || "CPU";
  addSeat(r, { name, cpu: true });
}

function onClose(ws) {
  const seat = ws.seat, r = ws.room;
  ws.seat = null;
  if (!seat || !r || rooms.get(r.code) !== r || seat.ws !== ws) return;
  seat.ws = null; seat.offAt = Date.now();
  if (r.status === "lobby") {
    // 再読みこみなら15秒以内に戻ってくる
    setTimeout(() => { if (rooms.get(r.code) === r && r.status === "lobby" && r.players.includes(seat) && !seat.ws) removeSeat(r, seat); }, 15000);
    fixHost(r); bcastRoom(r);
  } else {
    fixHost(r); bcastRoom(r);
    if (r.game) { bcastGame(r, []); schedule(r); }
  }
}

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 4096 });
wss.on("connection", (ws) => {
  ws.alive = true;
  ws.on("pong", () => { ws.alive = true; });
  ws.on("message", (data) => {
    let m;
    try { m = JSON.parse(data); } catch (e) { return; }
    if (!m || typeof m !== "object") return;
    try { onMessage(ws, m); } catch (e) { console.error("message error", e); }
  });
  ws.on("close", () => onClose(ws));
  ws.on("error", () => {});
});

// 25秒ごとに生存確認。人がいない部屋は待合室なら2分、ゲーム中なら5分で片づける
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    try { ws.ping(); } catch (e) { /* noop */ }
  }
  const now = Date.now();
  for (const r of rooms.values()) {
    const online = humans(r).some((p) => p.ws);
    if (online) r.emptyAt = 0;
    else if (!r.emptyAt) r.emptyAt = now;
    else if (now - r.emptyAt > (r.status === "game" ? 300000 : 120000)) closeRoom(r);
  }
}, 25000);

server.listen(PORT, () => console.log(`すごろくタウン http://localhost:${PORT}  (SPEED=${SPEED})`));
module.exports = { server };
