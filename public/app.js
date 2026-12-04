// すごろくタウン — 画面
"use strict";
(() => {
  const D = window.SG;
  const { BOARD, GROUPS, JOBS } = D;
  const PIECES = ["🐶", "🐱", "🐰", "🐻", "🐼", "🦊", "🐸", "🐧"];
  const STAMPS = ["👍", "😂", "😱", "🎉", "💸", "🙏", "😤", "❤️"];
  const FACES = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  const $ = (q) => document.querySelector(q);
  const $$ = (q) => [...document.querySelectorAll(q)];
  const fmt = (n) => Math.round(n).toLocaleString("ja-JP") + "G";
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const r10 = D.r10;

  const st = {
    ws: null, me: null, code: null, token: null, room: null,
    g: null, screen: "scr-title", q: [], busy: false,
    disp: {}, pos: {}, rulesFrom: "scr-title", resultShown: false,
    sound: localStorage.getItem("sg_sound") !== "0",
    boardBuilt: false, timerId: null, turnId: null, sheet: null, cardT: null,
  };
  const P = (s, pid) => s && s.players.find((p) => p.pid === pid);
  const meP = () => P(st.g, st.me);

  // ---------- 画面の切りかえ ----------
  function show(id) {
    st.screen = id;
    $$(".screen").forEach((s) => s.classList.toggle("on", s.id === id));
    $("#menuDrop").classList.remove("on");
    if (id === "scr-game") requestAnimationFrame(layout);
  }
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg; t.classList.add("on");
    clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove("on"), 2600);
  }
  function confirmBox(text) {
    return new Promise((res) => {
      $("#confirmText").textContent = text;
      $("#confirm").classList.add("on");
      const done = (v) => { $("#confirm").classList.remove("on"); $("#confirmYes").onclick = $("#confirmNo").onclick = null; res(v); };
      $("#confirmYes").onclick = () => done(true);
      $("#confirmNo").onclick = () => done(false);
    });
  }
  function banner(text, ms = 1300) {
    const b = $("#banner");
    b.textContent = text; b.classList.add("on");
    clearTimeout(b._t); b._t = setTimeout(() => b.classList.remove("on"), ms);
  }

  // ---------- 音 ----------
  let ac = null;
  function sfx(k) {
    if (!st.sound) return;
    try {
      ac = ac || new (window.AudioContext || window.webkitAudioContext)();
      if (ac.state === "suspended") ac.resume();
      const tone = (f, t0, dur, type = "sine", vol = 0.07) => {
        const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + t0;
        o.type = type; o.frequency.value = f;
        g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur + 0.02);
      };
      switch (k) {
        case "hop": tone(640, 0, 0.06, "triangle", 0.05); break;
        case "roll": for (let i = 0; i < 7; i++) tone(260 + Math.random() * 320, i * 0.09, 0.04, "square", 0.025); break;
        case "coin": tone(988, 0, 0.08, "square", 0.035); tone(1319, 0.07, 0.15, "square", 0.035); break;
        case "pay": tone(330, 0, 0.12, "sawtooth", 0.035); tone(247, 0.1, 0.18, "sawtooth", 0.035); break;
        case "card": tone(523, 0, 0.1); tone(784, 0.08, 0.18); break;
        case "buy": tone(523, 0, 0.08, "triangle"); tone(659, 0.08, 0.08, "triangle"); tone(784, 0.16, 0.18, "triangle"); break;
        case "bad": tone(220, 0, 0.3, "sawtooth", 0.05); tone(165, 0.22, 0.45, "sawtooth", 0.05); break;
        case "turn": tone(880, 0, 0.1, "sine", 0.06); tone(1175, 0.1, 0.2, "sine", 0.06); break;
        case "fanfare": [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.13, 0.28, "triangle", 0.07)); break;
        case "click": tone(1200, 0, 0.03, "square", 0.02); break;
      }
    } catch (e) { /* 音が出せない環境 */ }
  }

  // ---------- 通信 ----------
  function connect(first) {
    closeWs();
    const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
    st.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify(first));
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch (err) { return; } onMsg(m); };
    ws.onclose = () => {
      if (st.ws !== ws) return;
      st.ws = null;
      if (st.code && st.token) {
        $("#reconnect").classList.add("on");
        setTimeout(() => { if (!st.ws && st.code && st.token) connect({ t: "rejoin", code: st.code, token: st.token }); }, 1500);
      } else if (!["scr-title", "scr-join", "scr-rules"].includes(st.screen)) {
        toast("接続が切れました"); show("scr-title");
      } else toast("サーバーにつながりませんでした");
    };
  }
  function closeWs() { if (st.ws) { const w = st.ws; st.ws = null; w.onclose = null; try { w.close(); } catch (e) { /* noop */ } } }
  function send(o) { if (st.ws && st.ws.readyState === 1) st.ws.send(JSON.stringify(o)); }
  function clearSess() { st.code = st.token = null; st.me = null; st.room = null; st.g = null; sessionStorage.removeItem("sg_sess"); $("#reconnect").classList.remove("on"); }
  function quit(msg) { clearSess(); closeWs(); show("scr-title"); if (msg) toast(msg); }

  function onMsg(m) {
    switch (m.t) {
      case "joined":
        st.me = m.pid; st.code = m.code; st.token = m.token;
        sessionStorage.setItem("sg_sess", JSON.stringify({ code: m.code, token: m.token }));
        $("#reconnect").classList.remove("on");
        break;
      case "room":
        st.room = m.room;
        renderRoom();
        if (m.room.status === "lobby" && st.screen !== "scr-room" && !(st.screen === "scr-rules" && st.rulesFrom === "scr-room")) {
          st.g = null; st.q = []; st.resultShown = false;
          show("scr-room");
        }
        if (st.screen === "scr-result") renderResultButtons();
        break;
      case "game": onGame(m); break;
      case "stamp": showStamp(m.pid, m.s); break;
      case "err":
        if (m.code === "norejoin" || m.code === "moved") { quit(m.msg); return; }
        toast(m.msg);
        if (["noroom", "playing", "full"].includes(m.code)) closeWs();
        break;
      case "kicked": quit("部屋から外されました"); break;
      case "closed": quit("部屋が閉じられました"); break;
    }
  }

  // ---------- タイトル ----------
  const nameVal = () => $("#inName").value.trim().slice(0, 8) || "プレイヤー";
  $("#inName").value = localStorage.getItem("sg_name") || "";
  $("#inName").addEventListener("change", () => localStorage.setItem("sg_name", $("#inName").value.trim()));
  const myPiece = () => localStorage.getItem("sg_piece") || "";
  $$("[data-go]").forEach((b) => b.addEventListener("click", () => {
    sfx("click");
    localStorage.setItem("sg_name", $("#inName").value.trim());
    const go = b.dataset.go;
    if (go === "title") show("scr-title");
    else if (go === "join") { show("scr-join"); setTimeout(() => $("#inCode").focus(), 300); }
    else if (go === "rules") { st.rulesFrom = "scr-title"; showRules(); }
    else if (go === "create") connect({ t: "create", name: nameVal(), piece: myPiece() });
    else if (go === "solo") connect({ t: "create", name: nameVal(), piece: myPiece(), cpu: 3 });
  }));
  $("#inCode").addEventListener("input", (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""); });
  $("#inCode").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#btnJoin").click(); });
  $("#btnJoin").addEventListener("click", () => {
    const code = $("#inCode").value.trim().toUpperCase();
    if (code.length !== 4) { toast("4文字のコードを入れてください"); return; }
    connect({ t: "join", code, name: nameVal(), piece: myPiece() });
  });

  // ---------- 待合室 ----------
  function renderRoom() {
    const r = st.room;
    if (!r) return;
    const host = r.host === st.me;
    $("#roomCode").textContent = r.code;
    $("#sCode").textContent = "ROOM " + r.code;
    const box = $("#slots");
    let html = "";
    for (let k = 0; k < 6; k++) {
      const p = r.players[k];
      if (!p) {
        html += host ? `<div class="slot empty"><button class="btn small" data-cpu="1">+ CPU を入れる</button></div>` : `<div class="slot empty">あき</div>`;
        continue;
      }
      const me = p.pid === st.me;
      const tags = [p.pid === r.host ? "ホスト" : "", p.cpu ? "CPU" : "", me ? "あなた" : "", !p.online ? "オフライン" : ""].filter(Boolean).join(" · ");
      html += `<div class="slot${me ? " me" : ""}${p.online ? "" : " offline"}" style="--c:${p.color}">
        <div class="pc-piece" ${me ? 'data-piece="1" title="タップで駒をかえる"' : ""}>${p.piece}</div>
        <div class="nm">${esc(p.name)}</div><div class="tags">${tags || "&nbsp;"}</div>
        ${host && !me ? `<button class="x" data-kick="${p.pid}" title="外す">✕</button>` : ""}
${me ? '<div class="pieceHint">駒をタップでかえる</div>' : ""}
      </div>`;
    }
    box.innerHTML = html;
    $$("#segRounds button").forEach((b) => b.classList.toggle("on", Number(b.dataset.r) === r.rounds));
    $("#segRounds").classList.toggle("locked", !host);
    const mins = Math.max(3, Math.round((r.rounds * r.players.length * 8) / 60));
    $("#roundHint").textContent = `目安 約${mins}分`;
    $("#btnStart").style.visibility = host ? "visible" : "hidden";
    $("#btnStart").disabled = r.players.length < 2;
    $("#roomMsg").textContent = !host ? "ホストのスタートを待っています" : r.players.length < 2 ? "CPU か友だちを入れてください" : "";
  }
  $("#slots").addEventListener("click", (e) => {
    const t = e.target.closest("[data-cpu],[data-kick],[data-piece]");
    if (!t) return;
    sfx("click");
    if (t.dataset.cpu) send({ t: "addCpu" });
    else if (t.dataset.kick) send({ t: "kick", pid: Number(t.dataset.kick) });
    else if (t.dataset.piece) {
      const r = st.room, mine = r.players.find((p) => p.pid === st.me);
      const used = new Set(r.players.filter((p) => p.pid !== st.me).map((p) => p.piece));
      let k = PIECES.indexOf(mine.piece);
      for (let n = 0; n < PIECES.length; n++) { k = (k + 1) % PIECES.length; if (!used.has(PIECES[k])) break; }
      localStorage.setItem("sg_piece", PIECES[k]);
      send({ t: "piece", piece: PIECES[k] });
    }
  });
  $("#segRounds").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || !st.room || st.room.host !== st.me) return;
    sfx("click");
    send({ t: "rounds", rounds: Number(b.dataset.r) });
  });
  $("#btnStart").addEventListener("click", () => { sfx("click"); send({ t: "start" }); });
  $("#btnLeaveRoom").addEventListener("click", () => { send({ t: "leave" }); quit(); });
  $("#btnCopy").addEventListener("click", async () => {
    const url = `${location.origin}/?room=${st.room ? st.room.code : ""}`;
    try { await navigator.clipboard.writeText(url); toast("招待リンクをコピーしました"); }
    catch (e) { toast(url); }
  });

  // ---------- 盤面 ----------
  function gridPos(i) {
    if (i <= 8) return [1, i + 1];
    if (i <= 16) return [i - 7, 9];
    if (i <= 24) return [9, 9 - (i - 16)];
    return [9 - (i - 24), 1];
  }
  function sideOf(i) {
    if (i % 8 === 0) return "corner";
    return i < 8 ? "top" : i < 16 ? "right" : i < 24 ? "bottom" : "left";
  }
  function buildBoard() {
    if (st.boardBuilt) return;
    st.boardBuilt = true;
    const board = $("#board");
    BOARD.forEach((sq, i) => {
      const [r, c] = gridPos(i);
      const el = document.createElement("div");
      el.className = `sq ${sideOf(i)} k-${sq.k}`;
      el.dataset.i = i;
      el.style.gridRow = r; el.style.gridColumn = c;
      const band = sq.k === "prop" ? `<div class="band" style="--gc:${GROUPS[sq.g].color}"></div>` : "";
      const sub = sq.k === "prop" ? fmt(sq.price) : "";
      el.innerHTML = `${band}<div class="ic">${sq.icon}</div><div class="nm">${sq.name}</div><div class="pr">${sub}</div>`;
      board.insertBefore(el, $("#center"));
    });
    $("#stamps").innerHTML = STAMPS.map((s, k) => `<button data-s="${k}">${s}</button>`).join("");
  }
  function sqEl(i) { return $(`.sq[data-i="${i}"]`); }
  const stars = (lv) => "★".repeat(lv);
  function renderSquare(i, o) {
    const el = sqEl(i);
    if (!el || BOARD[i].k !== "prop") return;
    const key = o ? `${o.pid}:${o.lv}` : "";
    if (el._key === key) return;
    el._key = key;
    const pr = el.querySelector(".pr");
    const owner = o && P(st.g, o.pid);
    if (o && owner) {
      el.classList.add("owned");
      el.style.setProperty("--oc", owner.color);
      pr.className = "pr own";
      pr.innerHTML = `${owner.piece}<span class="st">${stars(o.lv)}</span>`;
    } else {
      el.classList.remove("owned");
      pr.className = "pr";
      pr.textContent = fmt(BOARD[i].price);
    }
  }
  function flashSq(i) {
    const el = sqEl(i);
    if (!el) return;
    el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
  }
  function setOwn(i, o) {
    if (!st.g) return;
    st.g.own = st.g.own.slice();
    st.g.own[i] = o;
    renderSquare(i, o);
  }

  // 駒
  function tokenEl(pid) {
    let t = $(`.tk[data-pid="${pid}"]`);
    if (!t) {
      const p = P(st.g, pid);
      t = document.createElement("div");
      t.className = "tk";
      t.dataset.pid = pid;
      t.style.setProperty("--c", p ? p.color : "#888");
      t.textContent = p ? p.piece : "?";
      $("#tokens").appendChild(t);
    }
    return t;
  }
  function placeTokens(noAnim) {
    if (!st.g) return;
    const groups = {};
    for (const p of st.g.players) {
      const pos = st.pos[p.pid] != null ? st.pos[p.pid] : p.pos;
      (groups[pos] = groups[pos] || []).push(p);
    }
    const tks = parseFloat(getComputedStyle($("#board")).getPropertyValue("--tks")) || 26;
    for (const pos in groups) {
      const sq = sqEl(pos);
      if (!sq) continue;
      const list = groups[pos];
      const n = list.length;
      const cols = n <= 1 ? 1 : n <= 4 ? 2 : 3;
      const rows = Math.ceil(n / cols);
      const step = tks * 0.66;
      const corner = Number(pos) % 8 === 0;
      const cx = sq.offsetLeft + sq.offsetWidth / 2;
      const cy = sq.offsetTop + sq.offsetHeight * (corner ? 0.5 : 0.64);
      list.forEach((p, k) => {
        const r = Math.floor(k / cols), c = k % cols;
        const inRow = Math.min(cols, n - r * cols);
        const t = tokenEl(p.pid);
        if (noAnim) t.style.transition = "none";
        t.style.left = cx + (c - (inRow - 1) / 2) * step + "px";
        t.style.top = cy + (r - (rows - 1) / 2) * step + "px";
        t.classList.toggle("out", !!p.out);
        t.classList.toggle("cur", st.g.cur === p.pid && st.g.phase !== "over" && st.g.phase !== "jobs");
        t.textContent = p.piece;
        if (noAnim) { void t.offsetWidth; t.style.transition = ""; }
      });
    }
  }
  async function moveToken(pid, path, fast, jump) {
    const t = tokenEl(pid);
    $$(".sq.here").forEach((e) => e.classList.remove("here"));
    if (fast) { st.pos[pid] = path[path.length - 1]; placeTokens(true); return; }
    if (jump) {
      t.style.transition = "opacity .2s"; t.style.opacity = "0";
      await wait(220);
      st.pos[pid] = path[path.length - 1]; placeTokens(true);
      t.style.opacity = "1"; sfx("card");
      await wait(250); t.style.transition = "";
    } else {
      t.classList.add("moving");
      for (const pos of path) {
        st.pos[pid] = pos;
        placeTokens();
        t.classList.remove("hop"); void t.offsetWidth; t.classList.add("hop");
        sfx("hop");
        await wait(185);
      }
      t.classList.remove("moving");
    }
    const el = sqEl(st.pos[pid]);
    if (el) el.classList.add("here");
  }

  // ---------- 大きさ ----------
  function layout() {
    const W = innerWidth, H = innerHeight;
    let bs;
    if (H > W) bs = Math.min(W - 8, H * 0.6);
    else {
      const sideW = Math.min(360, Math.max(270, W * 0.27));
      bs = Math.min(H - 16, W - sideW - 36);
    }
    bs = Math.max(280, Math.floor(bs));
    document.documentElement.style.setProperty("--bs", bs + "px");
    $("#board").style.setProperty("--tks", Math.round(bs * 0.044) + "px");
    requestAnimationFrame(() => placeTokens(true));
  }
  addEventListener("resize", layout);

  // ---------- ゲームの状態 ----------
  function onGame(m) {
    if (m.sync || (!st.g && st.screen !== "scr-game")) {
      st.q = [];
      buildBoard();
      st.g = null;
      $("#tokens").innerHTML = "";
      $("#log").innerHTML = ""; $("#log").dataset.last = "";
      $$(".sq").forEach((e) => { e._key = undefined; });
      if (m.s.phase === "over") { st.resultShown = false; applyState(m.s, true); return; }
      if (st.screen !== "scr-game") show("scr-game");
      applyState(m.s, true);
      if (!m.sync) banner("ゲームスタート！");
      return;
    }
    st.q.push(m);
    if (!st.busy) runQueue();
  }
  async function runQueue() {
    st.busy = true;
    try {
      while (st.q.length) {
        const m = st.q.shift();
        const fast = st.q.length >= 2 || document.hidden;
        for (const e of m.ev) {
          try { await playEv(e, fast); } catch (err) { console.error(err); }
        }
        applyState(m.s, false);
      }
    } finally { st.busy = false; }
  }

  function applyState(s, instant) {
    st.g = s;
    for (const p of s.players) {
      st.disp[p.pid] = p.money;
      st.pos[p.pid] = p.pos;
    }
    s.own.forEach((o, i) => renderSquare(i, o));
    renderPlayers(s);
    placeTokens(instant);
    renderCenter(s);
    renderLog(s);
    if (st.sheet) renderSheet();
    if (s.phase === "over" && !st.resultShown) {
      st.resultShown = true;
      if (instant) showResult(s);
      else { banner("ゲーム終了！", 1600); sfx("fanfare"); setTimeout(() => showResult(st.g || s), 2000); }
    }
  }

  function salaryText(p) {
    const j = JOBS[p.job];
    if (j.random) return `給料 ${p.raise}〜${1200 + p.raise}`;
    return `給料 ${j.salary + p.raise}`;
  }
  function famText(p) {
    let t = "";
    if (p.partner) t += "💍";
    if (p.kids) t += "👶" + (p.kids > 1 ? p.kids : "");
    if (p.pets) t += "🐾" + (p.pets > 1 ? p.pets : "");
    return t;
  }
  function renderPlayers(s) {
    const html = s.players.map((p) => {
      const j = JOBS[p.job];
      const props = s.own.filter((o) => o && o.pid === p.pid).length;
      const badges = (p.cpu ? '<span class="badge">CPU</span>' : "") + (p.away && !p.cpu && !p.out ? '<span class="badge off">不在</span>' : "")
        + (p.skip && !p.out ? '<span class="badge skip">休み</span>' : "") + (p.out ? '<span class="badge">破産</span>' : "");
      return `<div class="pc${s.cur === p.pid && s.phase !== "jobs" && s.phase !== "over" ? " cur" : ""}${p.out ? " out" : ""}" data-pid="${p.pid}" style="--c:${p.color}">
        <div class="pi">${p.piece}</div>
        <div class="pm"><div class="pn">${esc(p.name)}${p.pid === st.me ? "<small>あなた</small>" : ""}${badges}</div>
          <div class="pj">${j.icon} ${j.name} · ${salaryText(p)}</div></div>
        <div class="pr"><div class="money">${p.out ? "—" : fmt(st.disp[p.pid])}</div><div class="ps">🏠${props} ${famText(p)}</div></div>
      </div>`;
    }).join("");
    $("#plist").innerHTML = html;
  }
  function bumpMoney(pid, d) {
    st.disp[pid] = (st.disp[pid] || 0) + d;
    const el = $(`.pc[data-pid="${pid}"] .money`);
    if (!el) return;
    el.textContent = fmt(st.disp[pid]);
    el.classList.remove("up", "down"); void el.offsetWidth;
    el.classList.add(d > 0 ? "up" : "down");
    clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove("up", "down"), 900);
  }
  function renderLog(s) {
    const box = $("#log");
    const last = Number(box.dataset.last || 0);
    const fresh = s.log.filter((l) => l.id > last);
    if (!fresh.length && box.childElementCount) return;
    if (!last || fresh.length >= 12) box.innerHTML = "";
    for (const l of fresh.slice(-12)) {
      const d = document.createElement("div");
      d.textContent = l.t;
      box.appendChild(d);
    }
    while (box.childElementCount > 14) box.firstElementChild.remove();
    if (s.log.length) box.dataset.last = s.log[s.log.length - 1].id;
  }

  // 中央
  function dieHTML(n) {
    const on = FACES[n] || [];
    return `<div class="die${n === 1 ? " red" : ""}">${[0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => `<i class="${on.includes(k) ? "on" : ""}"></i>`).join("")}</div>`;
  }
  function setDice(d) { $("#dice").innerHTML = d ? d.map(dieHTML).join("") : ""; }
  async function rollDice(d, fast) {
    if (fast) { setDice(d); return; }
    sfx("roll");
    const box = $("#dice");
    const t0 = performance.now();
    while (performance.now() - t0 < 760) {
      box.innerHTML = d.map(() => dieHTML(1 + Math.floor(Math.random() * 6))).join("");
      box.querySelectorAll(".die").forEach((e) => e.classList.add("rolling"));
      await wait(75);
    }
    setDice(d);
    box.querySelectorAll(".die").forEach((e) => e.classList.add("land"));
    await wait(160);
  }

  function renderCenter(s) {
    $("#cRound").textContent = s.phase === "jobs" ? "職業えらび" : `ラウンド ${Math.min(s.round, s.maxRounds)} / ${s.maxRounds}`;
    $("#cPot").textContent = `⛲ 募金箱 ${fmt(s.pot)}`;
    const cur = P(s, s.cur);
    $("#cTurn").innerHTML = s.phase === "jobs" ? "職業をえらぼう"
      : s.phase === "over" ? "ゲーム終了"
      : cur ? `<span class="pchip" style="--c:${cur.color}">${cur.piece}</span>${esc(cur.name)} のばん` : "";
    if (!st.busy || !$("#dice .rolling")) setDice(s.phase === "jobs" ? null : s.dice);
    renderPrompt(s);
    startTimer(s.pending);
  }

  function miniCard(i, s) {
    const sq = BOARD[i], g = GROUPS[sq.g], o = s.own[i];
    const owner = o && P(s, o.pid);
    const lv = o ? o.lv : 0;
    const rent = D.rentOf(sq.price, lv, o && monoOf(s, i), owner && owner.job === "owner");
    return `<div class="mini" style="--gc:${g.color}"><div class="mh"><span>${sq.icon} ${sq.name}</span><span>${g.name}</span></div>
      <div class="mb">${owner ? `持ち主 <b>${owner.piece} ${esc(owner.name)}</b><br>星 <b>${stars(lv) || "なし"}</b><br>` : ""}価格 <b>${fmt(sq.price)}</b><br>いまのレンタル料 <b>${fmt(rent)}</b></div></div>`;
  }
  function monoOf(s, i) {
    const o = s.own[i];
    return !!o && D.groupSquares(BOARD[i].g).every((j) => s.own[j] && s.own[j].pid === o.pid);
  }
  function jobCard(j, k) {
    const J = JOBS[j];
    return `<div class="job" data-a="job" data-i="${k}"><div class="ji">${J.icon}</div><div class="jn">${J.name}</div>
      <div class="js">${J.random ? "給料 0〜1200G" : `給料 ${J.salary}G`}</div><div class="jd">${J.desc}</div></div>`;
  }

  function renderPrompt(s) {
    const pr = $("#prompt");
    const pd = s.pending;
    if (s.phase === "over") { pr.innerHTML = `<div class="q">ゲーム終了！</div>`; closeSheet(); return; }
    if (!pd) { pr.innerHTML = ""; if (st.sheet && st.sheet.type === "build") closeSheet(); return; }
    const mine = pd.pids ? pd.pids.includes(st.me) && !pd.done[st.me] : pd.pid === st.me;
    const who = pd.pid != null ? P(s, pd.pid) : null;
    const wname = who ? `${who.piece} ${esc(who.name)}` : "";
    const waiting = (t) => `<div class="waiting">${t}<span class="dots"></span></div>`;
    const me = meP();
    let h = "";
    if (!(pd.type === "roll" && mine) && st.sheet && st.sheet.type === "build") closeSheet();
    // 自分に新しい選択が来たら、マスの情報は閉じて見えるようにする
    if (mine && st.promptId !== pd.id) { st.promptId = pd.id; if (st.sheet && st.sheet.type === "info" && pd.type !== "roll") closeSheet(); }
    switch (pd.type) {
      case "job":
        if (mine) {
          h = `<div class="q">${pd.start ? "職業をえらんでください" : "転職のチャンス！"}</div><div class="jobs">${pd.choices[st.me].map(jobCard).join("")}</div>`;
          if (pd.keep && me) h += `<div class="btns"><button class="btn" data-a="keep">今のまま(${JOBS[me.job].name})</button></div>`;
        } else if (pd.pids) {
          const left = pd.pids.filter((x) => !pd.done[x]).length;
          h = pd.done[st.me] ? waiting(`ほかの人が職業をえらんでいます(あと${left}人)`) : waiting("職業をえらんでいます");
        } else h = waiting(`${wname} が転職を考え中`);
        break;
      case "roll":
        if (mine) {
          const has = s.own.some((o) => o && o.pid === st.me);
          h = `<div class="q">あなたのばん！</div><div class="btns"><button class="btn primary" data-a="roll">🎲 サイコロをふる</button>${has ? '<button class="btn" data-a="sheet">🏗 増築・売却</button>' : ""}</div><div class="muted small">スペースキーでもふれます</div>`;
        } else h = waiting(`${wname} がサイコロをふるのを待っています`);
        break;
      case "buy":
        h = miniCard(pd.sq, s) + (mine
          ? `<div class="q">この土地を買いますか？</div><div class="btns"><button class="btn primary" data-a="yes">買う ${fmt(pd.cost)}</button><button class="btn" data-a="no">買わない</button></div>`
          : waiting(`${wname} が買うか考え中`));
        break;
      case "upgrade":
        h = miniCard(pd.sq, s) + (mine
          ? `<div class="q">自分の土地！ 半額で増築できます</div><div class="btns"><button class="btn primary" data-a="yes">増築する ${fmt(pd.cost)}</button><button class="btn" data-a="no">しない</button></div>`
          : waiting(`${wname} が増築するか考え中`));
        break;
      case "buyout": {
        const from = P(s, pd.from);
        h = miniCard(pd.sq, s) + (mine
          ? `<div class="q">${esc(from ? from.name : "")}の土地を買収できます</div><div class="btns"><button class="btn primary" data-a="yes">買収する ${fmt(pd.cost)}</button><button class="btn" data-a="no">しない</button></div>`
          : waiting(`${wname} が買収するか考え中`));
        break;
      }
      case "lottery":
        h = `<div class="q">🎫 宝くじ売り場</div><div>1等 ${fmt(D.LOTTERY.first)}・2等 ${fmt(D.LOTTERY.second)}</div>` + (mine
          ? `<div class="btns"><button class="btn primary" data-a="yes">買う ${fmt(pd.cost)}</button><button class="btn" data-a="no">買わない</button></div>`
          : waiting(`${wname} が宝くじを買うか考え中`));
        break;
    }
    pr.innerHTML = h;
    if (mine && pd.type === "roll" && st.turnId !== pd.id) { st.turnId = pd.id; sfx("turn"); }
  }
  $("#prompt").addEventListener("click", (e) => {
    const b = e.target.closest("[data-a]");
    if (!b || b.disabled) return;
    const a = b.dataset.a;
    sfx("click");
    if (a === "sheet") { openSheet({ type: "build" }); return; }
    const act = a === "job" ? { t: "job", i: Number(b.dataset.i) } : { t: a };
    send({ t: "act", a: act });
    $$("#prompt button, #prompt .job").forEach((x) => { x.disabled = true; x.style.pointerEvents = "none"; x.style.opacity = ".6"; });
    setTimeout(() => $$("#prompt button, #prompt .job").forEach((x) => { x.disabled = false; x.style.pointerEvents = ""; x.style.opacity = ""; }), 2500);
  });
  addEventListener("keydown", (e) => {
    if (st.screen !== "scr-game" || !st.g || e.repeat) return;
    const pd = st.g.pending;
    if ((e.code === "Space" || e.code === "Enter") && pd && pd.type === "roll" && pd.pid === st.me && !st.sheet) {
      e.preventDefault();
      const b = $('#prompt [data-a="roll"]');
      if (b && !b.disabled) b.click();
    }
  });

  function startTimer(pd) {
    const t = $("#timer"), bar = t.firstElementChild;
    if (!pd || pd.left == null) { t.classList.remove("show"); st.timerId = null; clearTimeout(st.lowT); return; }
    if (st.timerId === pd.id) return;
    st.timerId = pd.id;
    t.classList.add("show"); t.classList.remove("low");
    const frac = Math.max(0, Math.min(1, pd.left / (pd.limitMs || pd.left || 1)));
    bar.style.transition = "none"; bar.style.width = frac * 100 + "%"; void bar.offsetWidth;
    bar.style.transition = `width ${pd.left}ms linear`; bar.style.width = "0%";
    clearTimeout(st.lowT); st.lowT = setTimeout(() => t.classList.add("low"), Math.max(0, pd.left - 5000));
  }

  // 増築・売却 / マスのくわしい情報
  function openSheet(o) { st.sheet = o; renderSheet(); $("#sheet").classList.add("on"); }
  function closeSheet() { st.sheet = null; $("#sheet").classList.remove("on"); }
  function myRollPhase() { const pd = st.g && st.g.pending; return !!(pd && pd.type === "roll" && pd.pid === st.me); }
  function upCost(p, i) { return r10(D.upBase(BOARD[i].price) * (p.job === "architect" ? 0.5 : 1)); }
  function renderSheet() {
    const s = st.g, me = meP(), sh = $("#sheet");
    if (!s || !st.sheet) return;
    if (st.sheet.type === "build") {
      const list = s.own.map((o, i) => (o && o.pid === st.me ? i : -1)).filter((i) => i >= 0);
      if (!list.length || !me) { closeSheet(); return; }
      sh.innerHTML = `<div class="sh"><span>🏗 増築・売却 <span class="muted small">所持金 ${fmt(me.money)}</span></span><button class="close" data-close="1">とじる</button></div>
        <div class="blist">${list.map((i) => {
          const o = s.own[i], c = upCost(me, i), sell = r10(D.value(BOARD[i].price, o.lv) / 2);
          return `<div class="bitem"><span class="dot" style="--gc:${GROUPS[BOARD[i].g].color}"></span><span class="bn">${BOARD[i].icon}${BOARD[i].name} <span class="st">${stars(o.lv)}</span></span>
            <button class="up" data-up="${i}" ${o.lv >= D.MAX_LV || me.money < c ? "disabled" : ""}>${o.lv >= D.MAX_LV ? "最大" : "＋" + fmt(c)}</button>
            <button data-sell="${i}">売 ${fmt(sell)}</button></div>`;
        }).join("")}</div>
        <div class="muted small">増築すると星がふえてレンタル料が上がります。売ると価値の半分がもどります。</div>`;
      return;
    }
    // マスの情報
    const i = st.sheet.i, sq = BOARD[i];
    if (sq.k !== "prop") {
      sh.innerHTML = `<div class="sh"><span>${sq.icon} ${sq.name}</span><button class="close" data-close="1">とじる</button></div><div>${D.SQUARE_HELP[sq.k]}</div>`;
      return;
    }
    const o = s.own[i], owner = o && P(s, o.pid), mono = monoOf(s, i);
    const rows = D.RENT.map((_, lv) => `<tr class="${o && o.lv === lv ? "now" : ""}"><td>${lv ? stars(lv) : "星なし"}</td><td>${fmt(D.rentOf(sq.price, lv, mono, owner && owner.job === "owner"))}</td></tr>`).join("");
    let btns = "";
    if (o && o.pid === st.me && myRollPhase() && me) {
      const c = upCost(me, i);
      btns = `<div class="btns" style="display:flex;gap:6px"><button class="btn small" data-up="${i}" ${o.lv >= D.MAX_LV || me.money < c ? "disabled" : ""}>増築 ${fmt(c)}</button><button class="btn small ghost" data-sell="${i}">売る ${fmt(r10(D.value(sq.price, o.lv) / 2))}</button></div>`;
    }
    sh.innerHTML = `<div class="sh"><span>${sq.icon} ${sq.name} <span class="muted small">${GROUPS[sq.g].name}・${fmt(sq.price)}</span></span><button class="close" data-close="1">とじる</button></div>
      <div>${owner ? `持ち主: ${owner.piece} ${esc(owner.name)}${mono ? "(ひとりじめ中 ×1.5)" : ""}` : "空き地"}</div>
      <table class="rtable">${rows}</table>
      <div class="muted small">増築 1回 ${fmt(D.upBase(sq.price))}(止まったときは半額)・買収は価値の2倍</div>${btns}`;
  }
  $("#sheet").addEventListener("click", (e) => {
    const t = e.target.closest("[data-close],[data-up],[data-sell]");
    if (!t || t.disabled) return;
    sfx("click");
    if (t.dataset.close) closeSheet();
    else if (t.dataset.up) send({ t: "act", a: { t: "build", sq: Number(t.dataset.up) } });
    else if (t.dataset.sell) {
      const i = Number(t.dataset.sell);
      confirmBox(`${BOARD[i].name} を売りますか？`).then((ok) => { if (ok) send({ t: "act", a: { t: "sell", sq: i } }); });
    }
  });
  $("#board").addEventListener("click", (e) => {
    const sq = e.target.closest(".sq");
    if (!sq || !st.g) return;
    sfx("click");
    openSheet({ type: "info", i: Number(sq.dataset.i) });
  });

  // カード
  function showCard(e) {
    const c = $("#cardPop");
    const title = e.deck === "chance" ? "ハプニング" : e.deck === "life" ? "ライフ" : "宝くじ";
    const p = P(st.g, e.pid);
    c.className = "pop " + e.deck;
    c.innerHTML = `<div class="ch">${title}</div><div class="ci">${e.icon}</div><div class="ct">${esc(e.text)}</div>${p ? `<div class="cw">${p.piece} ${esc(p.name)}</div>` : ""}`;
    void c.offsetWidth;
    c.classList.add("on");
    clearTimeout(st.cardT);
    st.cardT = setTimeout(() => c.classList.remove("on"), 2300);
  }

  // 演出の位置
  function fxPoint(pid, where) {
    const fx = $("#fx").getBoundingClientRect();
    const el = where === "card" ? $(`.pc[data-pid="${pid}"] .money`) : $(`.tk[data-pid="${pid}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2 - fx.left, y: r.top - fx.top };
  }
  function floatAt(pid, text, cls, where) {
    const pt = fxPoint(pid, where);
    if (!pt || st.screen !== "scr-game") return;
    const f = document.createElement("div");
    f.className = "float " + cls;
    f.textContent = text;
    f.style.left = pt.x + "px"; f.style.top = pt.y + "px";
    $("#fx").appendChild(f);
    setTimeout(() => f.remove(), 1700);
  }
  function showStamp(pid, k) {
    if (st.screen !== "scr-game" || !STAMPS[k]) return;
    floatAt(pid, STAMPS[k], "stamp", "token");
    floatAt(pid, STAMPS[k], "stamp", "card");
  }
  $("#stamps").addEventListener("click", (e) => {
    const b = e.target.closest("[data-s]");
    if (b) send({ t: "stamp", s: Number(b.dataset.s) });
  });

  // ---------- 出来事の演出 ----------
  async function playEv(e, fast) {
    const s = st.g;
    const p = P(s, e.pid);
    switch (e.k) {
      case "start": banner("ゲームスタート！"); break;
      case "dice": await rollDice(e.d, fast); break;
      case "move": await moveToken(e.pid, e.path, fast, e.jump); break;
      case "money":
        bumpMoney(e.pid, e.d);
        if (!fast) {
          floatAt(e.pid, (e.d > 0 ? "+" : "") + fmt(e.d), e.d > 0 ? "plus" : "minus", "token");
          if (e.pid === st.me) sfx(e.d > 0 ? "coin" : "pay");
          await wait(110);
        }
        break;
      case "card": showCard(e); if (!fast) { sfx("card"); await wait(650); } break;
      case "buy": setOwn(e.sq, { pid: e.pid, lv: 0 }); flashSq(e.sq); if (!fast) { sfx("buy"); await wait(250); } break;
      case "build": {
        const o = s && s.own[e.sq];
        setOwn(e.sq, { pid: e.pid, lv: e.lv });
        flashSq(e.sq);
        if (!fast) { floatAt(e.pid, "★" + e.lv, "info", "token"); sfx("buy"); await wait(250); }
        void o;
        break;
      }
      case "buyout": {
        const o = s && s.own[e.sq];
        setOwn(e.sq, { pid: e.pid, lv: o ? o.lv : 0 });
        flashSq(e.sq);
        if (!fast) { banner(`💸 ${p ? p.name : ""} が ${BOARD[e.sq].name} を買収！`, 1100); sfx("buy"); await wait(400); }
        break;
      }
      case "sell": setOwn(e.sq, null); flashSq(e.sq); if (!fast) await wait(150); break;
      case "job": if (!fast && p) floatAt(e.pid, `${JOBS[e.job].icon} ${JOBS[e.job].name}`, "info", "card"); break;
      case "lottery":
        showCard({ deck: "lottery", icon: e.prize ? "🎊" : "🎫", text: e.prize ? `${e.rank}！ ${fmt(e.prize)} 当たり！` : "はずれ…", pid: e.pid });
        if (!fast) { sfx(e.prize ? "fanfare" : "pay"); await wait(700); }
        break;
      case "bankrupt":
        if (!fast) { banner(`💥 ${p ? p.name : ""} が破産…`, 1500); sfx("bad"); await wait(900); }
        break;
      case "skip": if (!fast) { floatAt(e.pid, "お休み💤", "info", "token"); await wait(300); } break;
      case "family": if (!fast) floatAt(e.pid, { partner: "💍 結婚", kid: "👶 誕生", pet: "🐾 家族" }[e.f] || "", "info", "card"); break;
      case "raise": if (!fast) floatAt(e.pid, `給料 +${e.d}`, "info", "card"); break;
      case "round": if (!fast && s && e.r === s.maxRounds) banner("最終ラウンド！"); break;
    }
  }

  // ---------- 結果 ----------
  function showResult(s) {
    if (!s.result) return;
    $("#ranking").innerHTML = s.result.map((r, k) => {
      const p = P(s, r.pid);
      if (!p) return "";
      const detail = r.out ? "破産" : `お金 ${fmt(r.money)} ・ 土地 ${fmt(r.land)} ・ 家族 ${r.family}人(+${fmt(r.famBonus)})`;
      return `<div class="rk r${r.rank}" style="--c:${p.color};animation-delay:${0.15 + k * 0.12}s">
        <div class="rn">${r.rank === 1 ? "👑" : r.rank}</div><div class="pi">${p.piece}</div>
        <div class="rm"><div class="rname">${esc(p.name)}${p.pid === st.me ? "(あなた)" : ""}</div><div class="rd">${detail}</div></div>
        <div class="rt">${r.out ? "—" : fmt(r.total)}</div></div>`;
    }).join("");
    renderResultButtons();
    show("scr-result");
  }
  function renderResultButtons() {
    const host = st.room && st.room.host === st.me;
    $("#btnAgain").style.visibility = host ? "visible" : "hidden";
    $("#resultMsg").textContent = host ? "" : "ホストが「もう一度」を押すと待合室にもどります";
  }
  $("#btnAgain").addEventListener("click", () => { sfx("click"); send({ t: "again" }); });
  $("#btnToTitle").addEventListener("click", () => { send({ t: "leave" }); quit(); });

  // ---------- メニュー ----------
  $("#btnMenu").addEventListener("click", (e) => { e.stopPropagation(); $("#menuDrop").classList.toggle("on"); });
  document.addEventListener("click", () => $("#menuDrop").classList.remove("on"));
  $("#menuDrop").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-m]");
    if (!b) return;
    if (b.dataset.m === "rules") { st.rulesFrom = "scr-game"; showRules(); }
    else if (b.dataset.m === "leave") {
      if (await confirmBox("ゲームから抜けますか？(あなたの番は CPU が進めます)")) { send({ t: "leave" }); quit(); }
    }
  });
  const soundIcon = () => { $("#btnSound").textContent = st.sound ? "🔊" : "🔇"; };
  $("#btnSound").addEventListener("click", () => { st.sound = !st.sound; localStorage.setItem("sg_sound", st.sound ? "1" : "0"); soundIcon(); sfx("click"); });
  soundIcon();

  // ---------- あそびかた ----------
  function showRules() { show("scr-rules"); }
  (function buildRules() {
    const kinds = ["start", "chance", "life", "job", "shop", "lottery", "park", "bonus", "hospital", "tax"];
    $("#ruleSquares").innerHTML = `<h3>マスの種類</h3><div class="rgrid">` +
      `<div><span class="ri">🏠</span><span><b>土地</b> 空き地なら買える。人の土地ならレンタル料。色が6種類あり、3つそろうとひとりじめ</span></div>` +
      kinds.map((k) => { const sq = BOARD.find((b) => b.k === k); return `<div><span class="ri">${sq.icon}</span><span><b>${sq.name}</b> ${D.SQUARE_HELP[k]}</span></div>`; }).join("") + "</div>";
    $("#ruleJobs").innerHTML = `<h3>職業</h3><div class="jgrid">` + Object.keys(JOBS).filter((j) => j !== "freeter").map((j) => {
      const J = JOBS[j];
      return `<div><b>${J.icon} ${J.name}</b> <span class="muted">${J.random ? "給料 0〜1200G" : `給料 ${J.salary}G`}</span><br>${J.desc}</div>`;
    }).join("") + `</div><p class="muted small">ジョブセンターのマスや「転職のチャンス」カードで転職できます。昇進・資格で給料が上がります。</p>`;
  })();
  $("#ruleTabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (!b) return;
    const k = Number(b.dataset.tab);
    $$("#ruleTabs button").forEach((x, i) => x.classList.toggle("on", i === k));
    $$("#ruleBody .tab").forEach((x, i) => x.classList.toggle("on", i === k));
  });
  $("#btnRulesBack").addEventListener("click", () => show(st.rulesFrom || "scr-title"));

  // ---------- 起動 ----------
  const params = new URLSearchParams(location.search);
  const sess = (() => { try { return JSON.parse(sessionStorage.getItem("sg_sess") || "null"); } catch (e) { return null; } })();
  if (sess && sess.code && sess.token) {
    st.code = sess.code; st.token = sess.token;
    show("scr-title");
    connect({ t: "rejoin", code: sess.code, token: sess.token });
  } else if (params.get("room")) {
    $("#inCode").value = params.get("room").toUpperCase().slice(0, 4);
    show("scr-join");
  } else show("scr-title");
  layout();
})();
