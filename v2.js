// The server plays the role of the "host": it runs every match and each phone is an equal guest.
const fs = require('fs'), path = require('path');
const COLS = 44, ROWS = 30, DT = 0.05, SPEED = 7.6;
const SEATS = [{ id: 'r0', team: 'red', x: 8.5, y: 15.5, fx: 1 }, { id: 'b0', team: 'blue', x: 35.5, y: 15.5, fx: -1 }];
const NEEDED = 2;   // rounds to win a match, same as the game
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = v => clamp(Number(v) || 0, -1, 1);
const send = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };


function createMatch(partyKey) {
const players = new Map();   // ws -> player
let hooks = [], grid, time, round = 1, wins = { blue: 0, red: 0 }, countdown = 0, resetIn = 0, fresh = true, pause = 0, matchOver = false, endReason = '';
const newCell = () => ({ s: 0, t: 0, team: null, trail: null });  // s: 0 ok, 1 warning, 2 void
function spawn(p) {
  const q = SEATS[p.seat];
  Object.assign(p, { x: q.x, y: q.y, vx: 0, vy: 0, faceX: q.fx, faceY: 0, walkPhase: 0, alive: true, falling: false,
    fallScale: 1, fallAngle: 0, carving: false, pulseCd: 0, dashCd: 0, dashTimer: 0, jumpCd: 0, jumpTimer: 0, jumpMax: 0.54, superLeap: false,
    knockTimer: 0, stunTimer: 0, hookCd: 0, buildCd: 0, buildUses: 3, still: 0, key: '', trail: [], mx: 0, my: 0 });
}
function reset() {
  grid = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, newCell));
  hooks = [];
  players.forEach(spawn);
  time = 150; countdown = 3; resetIn = 0; pause = 0; matchOver = false; fresh = true;
}
reset();

function join(ws) {
  const seat = players.size ? 1 - [...players.values()][0].seat : 0;
  const p = { seat, id: SEATS[seat].id, team: SEATS[seat].team };
  players.set(ws, p);
  send(ws, { type: 'lobby_sync', serverMatch: true, assignedId: p.id, modeSize: 1, selectedMap: 'orbit', playMode: partyKey ? 'private' : 'ranked', isPublic: !partyKey, realCount: players.size, requiredCount: 2 });
  if (players.size === 2) { round = 1; wins = { blue: 0, red: 0 }; reset(); }
}

// The opponent left: whoever stayed wins the match
function leave(ws) {
  if (!players.delete(ws) || players.size !== 1) return;
  const [other, p] = [...players][0];
  if (matchOver) return players.clear();   // already decided, keep the result on screen
  wins[p.team] = NEEDED;
  send(other, { type: 'round_end', phase: 'match_end', winnerTeam: p.team, reason: 'انسحب الخصم', round, blueWins: wins.blue, redWins: wins.red });
  players.clear();
}

function handle(ws, msg) {
  const p = players.get(ws);
  if (!p) return false;
  if (msg.type === 'ingame_chat') {   // no host here, so the server passes chat to the other player
    const out = { type: 'ingame_chat', msgId: String(msg.msgId || '').slice(0, 60), slotId: p.id, senderName: String(msg.senderName || '').slice(0, 30),
      senderCode: String(msg.senderCode || '').slice(0, 20), emoji: String(msg.emoji || '').slice(0, 8), text: String(msg.text || '').slice(0, 200) };
    players.forEach((_, other) => { if (other !== ws) send(other, out); });
  }
  if (msg.type === 'input') { p.mx = num(msg.mx); p.my = num(msg.my); }
  if (msg.type === 'action' && p.alive && !countdown && !p.stunTimer) {
    if (msg.action === 'hook' && !p.hookCd) throwHook(p, Number(msg.dx) || 0, Number(msg.dy) || 0);
    if (msg.action === 'build' && !p.buildCd && p.buildUses > 0) build(p);
    if (msg.action === 'carve') { p.carving = !p.carving; if (!p.carving) { if (p.trail.length >= 4) collapse(p); else clearTrail(p); } p.key = ''; }
    if (msg.action === 'jump' && !p.jumpTimer) { p.jumpTimer = p.jumpMax = 0.54; if (p.dashTimer) { p.superLeap = true; p.jumpTimer = p.jumpMax = 0.66; p.dashTimer = Math.max(p.dashTimer, 0.34); } }
    if (msg.action === 'dash' && !p.dashCd) { p.dashCd = 1.8; p.dashTimer = 0.25; if (p.jumpTimer) { p.superLeap = true; p.jumpTimer = Math.max(p.jumpTimer, 0.42); p.jumpMax = 0.55; p.dashTimer = 0.34; } }
    if (msg.action === 'pulse' && !p.pulseCd) {
      p.pulseCd = 3;
      players.forEach(o => {
        const dx = o.x - p.x, dy = o.y - p.y, d = Math.hypot(dx, dy);
        if (o === p || !o.alive || d >= 4.2 || d < 0.01) return;
        const f = (4.2 - d) * 5.5 + 13.5;
        Object.assign(o, { vx: dx / d * f, vy: dy / d * f, knockTimer: 0.34 });
        clearTrail(o);
      });
    }
  }
  return true;
}

function clearTrail(p) {
  p.trail.forEach(([r, c]) => { grid[r][c].trail = null; });
  p.trail = [];
}

function build(p) {
  p.buildUses--; p.buildCd = 1;
  const r = Math.floor(p.y), c = Math.floor(p.x);
  for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
    Object.assign(grid[clamp(r + dr, 0, ROWS - 1)][clamp(c + dc, 0, COLS - 1)], { s: 0, t: 0, team: null });
  }
}

function throwHook(p, dx, dy) {
  p.hookCd = 9;
  if (Math.hypot(dx, dy) <= 0.1) {   // no drag: aim at the nearest enemy, else straight ahead
    let best = 14;
    dx = p.faceX; dy = p.faceY;
    players.forEach(o => {
      const d = Math.hypot(o.x - p.x, o.y - p.y);
      if (o.alive && o.team !== p.team && d < best) { best = d; dx = o.x - p.x; dy = o.y - p.y; }
    });
  }
  const l = Math.hypot(dx, dy) || 1;
  dx /= l; dy /= l;
  p.faceX = dx; p.faceY = dy;
  hooks.push({ owner: p, ownerId: p.id, team: p.team, x: p.x + dx * 0.5, y: p.y + dy * 0.5, dx, dy, traveled: 0, state: 'out', target: null });
}

// Same speeds and ranges as the offline game
function moveHook(h) {
  const o = h.owner;
  if (!o.alive) return false;
  if (h.state === 'out') {
    const step = 36 * DT;
    h.x += h.dx * step; h.y += h.dy * step; h.traveled += step;
    for (const t of players.values()) {
      if (t.team === o.team || !t.alive || Math.hypot(t.x - h.x, t.y - h.y) >= 0.95) continue;
      Object.assign(h, { state: 'pull', target: t });
      Object.assign(t, { stunTimer: 0.35, knockTimer: 0.35, vx: 0, vy: 0, carving: false });
      clearTrail(t);
      return true;
    }
    if (h.traveled >= 13.5) h.state = 'back';
    return true;
  }
  const t = h.state === 'pull' ? h.target : h;
  if (h.state === 'pull' && !t.alive) return false;
  const dx = o.x - t.x, dy = o.y - t.y, d = Math.hypot(dx, dy);
  if (d < (h.state === 'pull' ? 1.35 : 0.9)) return false;
  const step = Math.min(h.state === 'pull' ? d - 1.3 : d, (h.state === 'pull' ? 33 : 40) * DT);
  t.x += dx / d * step; t.y += dy / d * step;
  if (h.state === 'pull') { h.x = t.x; h.y = t.y; t.knockTimer = t.stunTimer = 0.15; t.vx = t.vy = 0; t.dashTimer = 0;   // no leftover push against the rope
    if ((h.pulled = (h.pulled || 0) + DT) > 1) return false; }
  return true;
}

// Break the trail and everything it closes off from the edges and holes
function collapse(p) {
  const onTrail = new Set(p.trail.map(([r, c]) => r * COLS + c));
  const seen = new Set(), queue = [];
  const visit = (r, c) => {
    const k = r * COLS + c;
    if (r < 0 || r >= ROWS || c < 0 || c >= COLS || seen.has(k) || onTrail.has(k)) return;
    seen.add(k); queue.push([r, c]);
  };
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    if (!r || !c || r === ROWS - 1 || c === COLS - 1 || grid[r][c].s === 2) visit(r, c);
  }
  for (let i = 0; i < queue.length; i++) {
    const [r, c] = queue[i];
    if (grid[r][c].s === 2) continue;
    visit(r + 1, c); visit(r - 1, c); visit(r, c + 1); visit(r, c - 1);
  }
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const cell = grid[r][c];
    if (cell.s === 0 && !seen.has(r * COLS + c)) Object.assign(cell, { s: 1, t: 0.9, team: p.team, trail: null });
  }
  p.trail = [];
  p.carving = false;
}

function move(p) {
  for (const k of ['stunTimer', 'hookCd', 'buildCd', 'pulseCd', 'dashCd', 'dashTimer', 'jumpTimer', 'knockTimer']) p[k] = Math.max(0, p[k] - DT);
  if (!p.alive) { p.fallScale = Math.max(0, p.fallScale - DT * 2); p.fallAngle += DT * 8; p.falling = p.fallScale > 0; return; }
  if (!p.jumpTimer) p.superLeap = false;
  const len = Math.hypot(p.mx, p.my), k = len > 1 ? 1 / len : 1;
  if (len > 0.1) { p.faceX = p.mx / len; p.faceY = p.my / len; }
  if (p.dashTimer) { const v = p.superLeap ? 20 : 15.5; p.vx = p.faceX * v; p.vy = p.faceY * v; }
  else if (!p.knockTimer) { const v = p.stunTimer ? 2.2 : p.jumpTimer ? 9.2 : SPEED; p.vx = p.mx * k * v; p.vy = p.my * k * v; }
  p.x = clamp(p.x + p.vx * DT, 0.1, COLS - 0.1);
  p.y = clamp(p.y + p.vy * DT, 0.1, ROWS - 0.1);
  const speed = Math.hypot(p.vx, p.vy);
  p.walkPhase += speed * DT * 1.6;

  if (p.jumpTimer || p.dashTimer) return;    // in the air
  const r = Math.floor(p.y), c = Math.floor(p.x), cell = grid[r][c];
  if (cell.s === 2 || (cell.s === 1 && cell.team !== p.team)) {
    p.alive = false; p.falling = true; p.carving = false; clearTrail(p); return;
  }
  if (cell.s !== 0) return;
  // standing still and crumbling applies with or without carving
  p.still = speed < 0.75 ? p.still + DT : 0;
  if (p.still >= 5) { cell.s = 2; p.still = 0; return; }
  const key = r + ',' + c;
  if (key === p.key || !p.carving) return;
  p.key = key;
  const own = p.trail.findIndex(t => t[0] === r && t[1] === c);
  if (own !== -1) { if (p.trail.length - own >= 4) collapse(p); return; }
  p.trail.push([r, c]); cell.trail = p.team;
  const nearHole = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => !grid[r + a] || !grid[r + a][c + b] || grid[r + a][c + b].s === 2);
  if (nearHole && p.trail.length >= 4) collapse(p);
}

const encode = () => grid.map(row => row.map(c =>
  c.s === 2 ? '1' : c.s === 1 ? (c.team === 'blue' ? '2' : '3') : c.trail ? (c.trail === 'blue' ? '4' : '5') : '0').join('')).join('');

function tick() {
  if (players.size < 2) return;   // still waiting for an opponent
  const list = [...players.values()];
  if (pause) {   // the phones are showing the round or match result
    if ((pause = Math.max(0, pause - DT))) return;
    if (matchOver) { round = 1; wins = { blue: 0, red: 0 }; } else round++;
    reset();
  }
  {
    if (countdown) countdown = Math.max(0, countdown - DT);
    else {
      time = Math.max(0, time - DT);
      grid.forEach(row => row.forEach(c => { if (c.s === 1 && (c.t -= DT) <= 0) c.s = 2; }));
      list.forEach(move);
      hooks = hooks.filter(moveHook);
      const alive = list.filter(p => p.alive);
      if (!resetIn && (alive.length < 2 || !time)) {
        resetIn = 1.2;   // let the fall animation play first
        endReason = !time ? 'انتهى الوقت' : 'سقط الخصم';
      }
      if (resetIn && (resetIn -= DT) <= 0) {
        const winner = alive.length === 1 ? alive[0].team : 'draw';
        if (winner !== 'draw') wins[winner]++;
        matchOver = wins.blue >= NEEDED || wins.red >= NEEDED;
        pause = matchOver ? 15 : 4;
        players.forEach((_, ws) => send(ws, { type: 'round_end', phase: matchOver ? 'match_end' : 'round_end', winnerTeam: winner,
          reason: endReason, round: matchOver ? round : round + 1, blueWins: wins.blue, redWins: wins.red }));
        return;
      }
    }
  }
  const snap = {
    type: 'snapshot', forceStart: fresh, modeSize: 1, selectedMap: 'orbit', cols: COLS, rows: ROWS, phase: 'playing',
    roundCountdown: countdown, timeLeft: time, round, blueWins: wins.blue, redWins: wins.red,
    hooks: hooks.map(h => {
      const o = h.owner, d = Math.hypot(o.x - h.x, o.y - h.y) || 1, v = h.state === 'pull' ? 33 : 40;
      return { ownerId: h.ownerId, team: h.team, x: h.x, y: h.y,
        vx: h.state === 'out' ? h.dx * 36 : (o.x - h.x) / d * v, vy: h.state === 'out' ? h.dy * 36 : (o.y - h.y) / d * v };
    }), projectiles: [],
    players: list.map(({ trail, key, still, mx, my, seat, ...p }) => ({ ...p, name: 'لاعب ' + (seat + 1), skinId: '',
      invisTimer: 0, specialCd: 0,
      abilityUnlocked: true, moneyWalkTimer: 0, slowTimer: 0, speedBoostTimer: 0, silenceTimer: 0 }))
  };
  if (fresh) players.forEach((_, ws) => { ws.needStart = true; });
  fresh = false;
  const gridStr = encode();
  players.forEach((_, ws) => {
    if (ws.bufferedAmount > 8192) return;
    send(ws, ws.needStart || ws.lastGrid !== gridStr ? { ...snap, forceStart: !!ws.needStart, gridStr } : snap);
    ws.needStart = false;
    ws.lastGrid = gridStr;
  });
}

return { players, join, leave, handle, tick };
}

const matches = new Set();
const matchOf = ws => [...matches].find(m => m.players.has(ws));

function route(ws, msg) {
  if (msg.type === 'relay' && msg.payload && matchOf(ws)) msg = msg.payload;   // the game wraps what it sends
  const current = matchOf(ws);
  // 1v1 ranked is run by the server; everything else still goes to the old rooms in server.js
  if (msg.type === 'join_public' && msg.modeSize === 1) {
    if (current) return true;
    const key = msg.partyKey ? String(msg.partyKey).slice(0, 40) : undefined;
    let match = [...matches].find(m => m.players.size === 1 && m.key === key);
    if (!match) { matches.add(match = createMatch(key)); match.key = key; }
    match.join(ws);
    ws.on('close', () => { match.leave(ws); if (!match.players.size) matches.delete(match); });
    return true;
  }
  if (!current) return false;
  return current.handle(ws, msg);
}

// Cartoon ninja with jointed knees, elbows and ankles; loose parts swing on springs
function buildNinja3D(skin, team, isHuman) {
  const T = THREE;
  const teamColor = team === 'blue' ? 0x18b7f0 : 0xf43f5e;
  const mat = (color, roughness = 0.6) => new T.MeshStandardMaterial({ color, roughness, metalness: 0.05, emissive: color, emissiveIntensity: 0.12 });
  const suit = mat(0x283556), dark = mat(0x151c30), accent = mat(teamColor, 0.5), face = mat(0xf6c7a3), wrap = mat(0xd9dee8), metal = mat(0xb8c4d6, 0.3), gold = mat(0xfbbf24, 0.35);
  const ink = new T.MeshBasicMaterial({ color: 0x101522 }), white = new T.MeshBasicMaterial({ color: 0xffffff });
  const group = (parent, x = 0, y = 0, z = 0) => { const g = new T.Group(); g.position.set(x, y, z); parent.add(g); return g; };
  const mesh = (parent, geo, m, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1) => { const o = new T.Mesh(geo, m); o.position.set(x, y, z); o.scale.set(sx, sy, sz); parent.add(o); return o; };
  const ball = (p, r, m, x, y, z, sx, sy, sz) => mesh(p, new T.SphereGeometry(r, 18, 14), m, x, y, z, sx, sy, sz);
  const tube = (p, top, bottom, h, m, x, y, z) => mesh(p, new T.CylinderGeometry(top, bottom, h, 14), m, x, y, z);
  const box = (p, w, h, d, m, x, y, z) => mesh(p, new T.BoxGeometry(w, h, d), m, x, y, z);
  const ring = (p, r, thick, m, x, y, z) => { const o = mesh(p, new T.TorusGeometry(r, thick, 10, 24), m, x, y, z); o.rotation.x = Math.PI / 2; return o; };

  const root = new T.Group();
  const bodyGroup = group(root);

  const leg = side => {
    const hip = group(bodyGroup, side * 0.115, 0.36, 0);
    ball(hip, 0.092, suit);
    tube(hip, 0.092, 0.075, 0.14, suit, 0, -0.07, 0);
    const knee = group(hip, 0, -0.14, 0);
    ball(knee, 0.076, suit);
    tube(knee, 0.075, 0.064, 0.13, suit, 0, -0.065, 0);
    ring(knee, 0.072, 0.014, wrap, 0, -0.055, 0);
    ring(knee, 0.069, 0.014, wrap, 0, -0.092, 0);
    const ankle = group(knee, 0, -0.13, 0);
    ball(ankle, 0.092, dark, 0, -0.012, 0.038, 1, 0.66, 1.4);
    return { hip, knee, ankle };
  };
  const L = leg(-1), R = leg(1);

  const torso = group(bodyGroup, 0, 0.5, 0);
  tube(torso, 0.15, 0.2, 0.3, suit, 0, 0.02, 0);
  ball(torso, 0.15, suit, 0, 0.17, 0, 1, 0.6, 1);
  ball(torso, 0.2, suit, 0, -0.13, 0, 1, 0.45, 1);
  [-1, 1].forEach(s => { box(torso, 0.035, 0.21, 0.02, wrap, s * 0.045, 0.085, 0.172).rotation.set(-0.16, 0, s * 0.42); });
  tube(torso, 0.195, 0.203, 0.065, accent, 0, -0.08, 0);
  ball(torso, 0.042, accent, 0.07, -0.08, 0.195);
  const sashTails = [0.045, 0.105].map((x, i) => {
    const p = group(torso, x, -0.1, 0.2);
    box(p, 0.048, 0.15 - i * 0.03, 0.016, accent, 0, -0.07 + i * 0.015, 0);
    return p;
  });

  const sword = group(torso, 0, 0.05, -0.21);
  const blade = group(sword); blade.rotation.z = -0.7;
  box(blade, 0.062, 0.46, 0.045, dark, 0, -0.03, 0);
  box(blade, 0.12, 0.025, 0.07, gold, 0, 0.215, 0);
  tube(blade, 0.028, 0.028, 0.15, accent, 0, 0.3, 0);
  ball(blade, 0.034, gold, 0, 0.385, 0);

  const arm = side => {
    const shoulder = group(bodyGroup, side * 0.235, 0.65, 0);
    ball(shoulder, 0.085, suit);
    tube(shoulder, 0.08, 0.064, 0.12, suit, side * 0.012, -0.06, 0);
    const elbow = group(shoulder, side * 0.024, -0.12, 0);
    ball(elbow, 0.066, suit);
    tube(elbow, 0.064, 0.056, 0.11, dark, 0, -0.055, 0);
    ring(elbow, 0.062, 0.013, wrap, 0, -0.052, 0);
    ring(elbow, 0.06, 0.013, wrap, 0, -0.085, 0);
    const hand = group(elbow, 0, -0.12, 0);
    ball(hand, 0.07, face, 0, -0.02, 0);
    ball(hand, 0.028, face, -side * 0.052, -0.005, 0.03);
    return { shoulder, elbow, hand };
  };
  const A = arm(-1), B = arm(1);

  const headGroup = group(bodyGroup, 0, 0.99, 0);
  ball(headGroup, 0.35, suit);
  ball(headGroup, 0.27, face, 0, -0.005, 0.135, 1, 0.66, 0.86);
  ball(headGroup, 0.3, dark, 0, -0.14, 0.085, 0.98, 0.5, 0.96);
  const blinkLids = [-1, 1].map(s => {
    ball(headGroup, 0.058, white, s * 0.098, 0.012, 0.345, 0.95, 1.12, 0.35);
    ball(headGroup, 0.037, ink, s * 0.09, 0.008, 0.364, 0.95, 1.15, 0.35);
    ball(headGroup, 0.013, white, s * 0.09 + 0.014, 0.028, 0.378);
    box(headGroup, 0.115, 0.022, 0.03, ink, s * 0.1, 0.09, 0.362).rotation.z = s * 0.24;
    const lid = ball(headGroup, 0.062, face, s * 0.096, 0.012, 0.37, 1, 0.01, 0.45);
    lid.visible = false;
    return lid;
  });
  tube(headGroup, 0.322, 0.352, 0.09, accent, 0, 0.155, 0);
  box(headGroup, 0.19, 0.078, 0.03, metal, 0, 0.155, 0.345);
  ball(headGroup, 0.022, gold, 0, 0.155, 0.362, 1, 1, 0.5);
  const tuft = group(headGroup, 0, 0.33, 0.04);
  mesh(tuft, new T.CylinderGeometry(0.004, 0.06, 0.13, 10), dark, 0, 0.055, 0);

  const tailPivot = group(headGroup, -0.2, 0.15, -0.28);
  ball(tailPivot, 0.055, accent);
  const clothRibbons = [[0.1, 0.075, -0.3, 0.55, 0], [0.09, 0.062, -0.75, 0.8, 1.45]].map(([len, width, baseZ, baseY, phase]) => {
    let parent = tailPivot;
    const segs = [0, 1, 2, 3].map(i => {
      const pivot = group(parent, i ? -len : -0.02, 0, 0);
      if (!i) pivot.rotation.set(0.08, baseY, baseZ);
      box(pivot, len * 1.08, width * (1 - i * 0.14), 0.014, accent, -len / 2, 0, 0);
      parent = pivot;
      return { pivot, baseZ: i ? 0 : baseZ, baseY: i ? 0 : baseY };
    });
    return { segs, phase, velLift: 0, curLift: 0 };
  });

  if (!window._ninjaShadow) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d'), rad = g.createRadialGradient(64, 64, 10, 64, 64, 60);
    rad.addColorStop(0, 'rgba(0,0,0,0.7)'); rad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rad; g.fillRect(0, 0, 128, 128);
    window._ninjaShadow = new T.CanvasTexture(c);
  }
  const flat = (geo, m, y, z = 0) => { const o = mesh(root, geo, m, 0, y, z); o.rotation.x = -Math.PI / 2; return o; };
  const shadowMesh = flat(new T.CircleGeometry(0.52, 24), new T.MeshBasicMaterial({ map: window._ninjaShadow, transparent: true, depthWrite: false }), 0.015);
  const ringMat = new T.MeshBasicMaterial({ color: isHuman ? 0x00f0ff : teamColor, transparent: true, opacity: isHuman ? 0.95 : 0.72, side: T.DoubleSide, depthWrite: false });
  const groundRing = flat(new T.RingGeometry(0.42, 0.53, 28), ringMat, 0.025);
  let aimArrow = null;
  if (isHuman) {
    const s = new T.Shape();
    s.moveTo(0, 0.22); s.lineTo(-0.14, -0.1); s.lineTo(0, -0.02); s.lineTo(0.14, -0.1); s.closePath();
    aimArrow = mesh(bodyGroup, new T.ShapeGeometry(s), new T.MeshBasicMaterial({ color: 0x00f0ff, side: T.DoubleSide, depthWrite: false }), 0, 0.03, 0.68);
    aimArrow.rotation.x = -Math.PI / 2;
  }
  const dashAura = ring(bodyGroup, 0.55, 0.045, new T.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 }), 0, 0.55, 0);
  dashAura.visible = false;

  // Speed: glue the still pieces of each joint together (same look, far fewer draw calls)
  if (T.BufferGeometry) {
    const keep = new Set([...blinkLids, shadowMesh, groundRing, aimArrow, dashAura]);
    const groups = [];
    const walk = o => { groups.push(o); o.children.forEach(walk); };
    walk(bodyGroup);
    groups.forEach(g => {
      const byMat = new Map();
      g.children.forEach(o => {
        if (!o.isMesh || o.children.length || keep.has(o)) return;
        if (!byMat.has(o.material)) byMat.set(o.material, []);
        byMat.get(o.material).push(o);
      });
      byMat.forEach((list, material) => {
        if (list.length < 2) return;
        const parts = list.map(o => {
          o.updateMatrix();
          const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
          return geo.applyMatrix4(o.matrix);
        });
        const merged = new T.BufferGeometry();
        ['position', 'normal', 'uv'].forEach(name => {
          const data = new Float32Array(parts.reduce((n, p) => n + p.attributes[name].array.length, 0));
          let at = 0;
          parts.forEach(p => { data.set(p.attributes[name].array, at); at += p.attributes[name].array.length; });
          merged.setAttribute(name, new T.BufferAttribute(data, name === 'uv' ? 2 : 3));
        });
        list.forEach(o => g.remove(o));
        g.add(new T.Mesh(merged, material));
      });
    });
  }

  // Physics: runs right before each render, after the game has posed hips and shoulders
  const spring = (k, damp) => { let x = 0, v = 0; return (target, dt) => { v += ((target - x) * k - v * damp) * dt; x += v * dt; return x; }; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const sp = { speed: spring(120, 12), bob: spring(160, 9), sway: spring(70, 6), sword: spring(90, 5), tuft: spring(110, 5), elbowL: spring(200, 16), elbowR: spring(200, 16) };
  let last = 0, px = 0, pz = 0, py = 0;
  const animate = () => {
    const now = performance.now() / 1000, dt = clamp(now - last, 0.001, 0.033);
    const x = root.position.x, z = root.position.z, y = bodyGroup.position.y;
    const jumped = !last || Math.hypot(x - px, z - pz) > 2;   // first frame or respawn
    const speed = sp.speed(jumped ? 0 : clamp(Math.hypot(x - px, z - pz) / dt / 8, 0, 1.6), dt);
    const bob = sp.bob(jumped ? 0 : clamp((y - py) / dt, -4, 4) * 0.12, dt);
    last = now; px = x; pz = z; py = y;
    const step = L.hip.rotation.x - R.hip.rotation.x;
    [L, R].forEach(({ hip, knee, ankle }) => {
      const h = hip.rotation.x;
      knee.rotation.x = Math.abs(h) > 1.2 ? 0.15 : clamp(-h * 0.9, 0, 1.3) + clamp(h * 0.7, 0, 0.9);
      ankle.rotation.x = Math.abs(h) > 1.2 ? 0 : -(h + knee.rotation.x) * 0.6;
    });
    [[A, sp.elbowL], [B, sp.elbowR]].forEach(([arm, s]) => {
      const a = arm.shoulder.rotation.x;
      const bend = Math.abs(a) > 2 ? -0.2 : -0.3 - clamp(speed * 0.6 + Math.abs(a) * 0.3, 0, 0.9);
      arm.elbow.rotation.x = s(bend, dt);
      arm.hand.rotation.x = (bend - arm.elbow.rotation.x) * 0.6;
    });
    const breathe = Math.sin(now * 3);
    torso.rotation.set(speed * 0.12, step * 0.08, 0);
    torso.scale.set(1, 1 + breathe * 0.015, 1);
    const sway = sp.sway(step * 0.25, dt);
    sword.rotation.set(sp.sword(speed * 0.18 + bob, dt), 0, sway * 0.5);
    sashTails.forEach((p, i) => p.rotation.set(-speed * 0.7 - Math.abs(bob) + Math.sin(now * 7 + i * 2) * 0.08 * (0.3 + speed), 0, sway + (i ? 0.2 : -0.05)));
    tuft.rotation.set(sp.tuft(-speed * 0.6 + bob * 1.5, dt), 0, sway * 0.6 + breathe * 0.04);
  };
  const update = root.updateMatrixWorld;
  root.updateMatrixWorld = function (force) { animate(); update.call(this, force); };

  return { root, bodyGroup, torso, leftLegPivot: L.hip, rightLegPivot: R.hip, leftArmPivot: A.shoulder, rightArmPivot: B.shoulder,
    headGroup, tailPivot, clothRibbons, shadowMesh, groundRing, ringMat, aimArrow, dashAura, blinkLids,
    baseTorsoY: 0.5, baseArmY: 0.65, baseHeadY: 0.99, skinId: skin.id };
}

function lagMeter() {
  if (!/[?&]fps/.test(location.search)) return;
  let frames = 0, worstFrame = 0, lastFrame = performance.now(), worstNet = null, lastNet = 0;
  const Real = window.WebSocket;
  window.WebSocket = class extends Real {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', () => {
        const now = performance.now(), gap = now - lastNet;
        if (lastNet && gap < 2000) worstNet = Math.max(worstNet || 0, gap);   // longer gaps are round breaks
        lastNet = now;
      });
    }
  };
  const count = now => { frames++; worstFrame = Math.max(worstFrame, now - lastFrame); lastFrame = now; requestAnimationFrame(count); };
  requestAnimationFrame(count);
  let box, since = performance.now();
  setInterval(() => {
    if (!document.body) return;
    if (!box) {
      box = document.body.appendChild(document.createElement('div'));
      box.id = 'lag-meter';
      box.style.cssText = 'position:fixed;top:2px;left:50%;transform:translateX(-50%);z-index:999;background:#000;color:#4ade80;font:11px monospace;padding:2px 6px;pointer-events:none;direction:ltr;white-space:nowrap';
    }
    const now = performance.now();
    box.textContent = 'FPS ' + Math.round(frames * 1000 / (now - since)) + ' | frame ' + Math.round(worstFrame) + 'ms | net ' + (worstNet === null ? '-' : Math.round(worstNet) + 'ms');
    frames = 0; worstFrame = 0; worstNet = null; since = now;
  }, 1000);
}

// Serve the real game, set to join this server as a guest
function page() {
  let html = fs.readFileSync(path.join(__dirname, 'fracture-arena.html'), 'utf8');
  const boot = `setTimeout(() => {
        settings.serverUrl = location.origin;
        ['input-setup-name', 'input-prof-name'].forEach(id => {
          const field = document.getElementById(id);
          if (field && field.parentElement) field.parentElement.style.display = 'none';
        });
        if (profile.cloudUsername && profile.name !== profile.cloudUsername.slice(0, 16)) {
          profile.name = profile.cloudUsername.slice(0, 16);
          saveProfile();
          syncLobbyUI();
        }
        const urlBox = typeof inputServerUrl !== 'undefined' && inputServerUrl;
        if (urlBox && urlBox.parentElement) urlBox.parentElement.style.display = 'none';
      }, 1500);
      let fxGrid = [], fxPlayers = {}, quietUntil = 0, lastPhase = '';
      setInterval(() => {
        const was = lastPhase;
        lastPhase = state.phase;
        if (state.net.role !== 'guest' || was !== 'playing' || !['round_end', 'match_end', 'victory_arena'].includes(state.phase)) return;
        const hero = state.players.find(p => p.alive && !p.falling);
        if (state.phase === 'round_end') Sound.play(hero && hero.isHuman ? 'win' : 'lose');
        if (!hero) return;
        for (let n = 0; n < 4; n++) setTimeout(() => {
          spawnParticles(hero.x, hero.y, n % 2 ? '#38bdf8' : '#facc15', 22);
          state.shockwaves.push({ x: hero.x, y: hero.y, radius: 0.3, maxRadius: 4, color: '#facc15', life: 0.32 });
        }, n * 300);
      }, 60);
      setInterval(() => {
        if (state.net.role !== 'guest' || state.phase !== 'playing' || !state.grid.length) return;   // offline and bot games have their own effects
        let gone = 0, cracked = 0;
        state.grid.forEach((row, r) => row.forEach((cell, c) => {
          const i = r * row.length + c, was = fxGrid[i];
          fxGrid[i] = cell.status;
          if (was && was !== cell.status) {
            if (cell.status === 'void') { if (gone++ % 4 === 0 && gone < 24) spawnParticles(c + 0.5, r + 0.5, '#fbbf24', 2); }
            else if (cell.status === 'warning') cracked++;
          }
        }));
        if (cracked) Sound.play('click');
        if (gone && Date.now() > quietUntil) { quietUntil = Date.now() + 700; Sound.play('break'); state.shake = 3; }
        state.players.forEach(p => {
          const was = fxPlayers[p.id];
          if (was) {
            if (p.falling && !was.falling) { Sound.play('fall'); spawnParticles(p.x, p.y, '#f87171', 20); addFloatingText(p.x, p.y - 0.6, '💀', '#fff'); }
            if (p.pulseCd > was.pulseCd + 1) { state.shockwaves.push({ x: p.x, y: p.y, radius: 0.2, maxRadius: 3.8, color: '#38bdf8', life: 0.32 }); if (!p.isHuman) Sound.play('pulse'); }
            if (p.jumpTimer > was.jumpTimer + 0.2) spawnParticles(p.x, p.y, '#e2e8f0', 8);
            if (p.dashTimer > was.dashTimer + 0.1) spawnParticles(p.x, p.y, '#38bdf8', 12);
            if (p.buildUses < was.buildUses) {
              for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
                const tr = Math.max(0, Math.min(state.grid.length - 1, Math.floor(p.y) + dr)), tc = Math.max(0, Math.min(state.grid[0].length - 1, Math.floor(p.x) + dc));
                state.grid[tr][tc].buildFlash = 1;
                spawnParticles(tc + 0.5, tr + 0.5, '#a78bfa', 4);
              }
              if (p.isHuman) addFloatingText(p.x, p.y - 0.7, 'بناء 25 مربعاً! (' + p.buildUses + ' متبقي)', '#c4b5fd');
              else Sound.play('build');
            }
            if (p.stunTimer > 0 && !(was.stun > 0)) { Sound.play('hook_hit'); spawnParticles(p.x, p.y, '#facc15', 14); }
            if (p.isHuman && p.carving && (Math.floor(p.x) !== Math.floor(was.x) || Math.floor(p.y) !== Math.floor(was.y))) Sound.play('carve');
          }
          fxPlayers[p.id] = { falling: p.falling, pulseCd: p.pulseCd, jumpTimer: p.jumpTimer, dashTimer: p.dashTimer, buildUses: p.buildUses, stun: p.stunTimer, x: p.x, y: p.y };
        });
      }, 90);
      `;
  // the game only fades screen shake on the host, so guests need it too
  // hide network delay: keep the button state and don't drag the local player back to old positions
  const patches = [
    // the account name is the player name
    ['profile.cloudUsername = data.username;', 'profile.cloudUsername = data.username; profile.name = data.username.slice(0, 16);'],
    // a party of two in 1v1: the leader's start moves both phones to a server match, so neither one is the host
    ['function startNewMatch() {', `function startNewMatch() {
        if (state.net.role === 'host' && !state.net.isPublic && state.modeSize === 1 && Object.keys(state.net.remoteSlots || {}).length === 1) {
          const partyKey = 'p' + Math.random().toString(36).slice(2, 12);
          netSend({ type: 'v2_party_go', key: partyKey });
          setTimeout(() => connectWsServer({ type: 'join_public', modeSize: 1, partyKey }, 'guest'), 600);
          return;
        }`],
    ['function handleNetMessage(msg, sourceConn, bcSenderKey) {', `function handleNetMessage(msg, sourceConn, bcSenderKey) {
        if (msg && msg.type === 'v2_party_go' && state.net.role === 'guest') {
          connectWsServer({ type: 'join_public', modeSize: 1, partyKey: msg.key }, 'guest');
          return;
        }`],
    // leaving a server match must not leave the player sitting in a "party" lobby
    ["msg.type === 'lobby_sync') {", "msg.type === 'lobby_sync') { state.net.serverMatch = !!msg.serverMatch;"],
    ['function openLobby() {', 'function openLobby() { if (state.net.serverMatch) leaveRoom(); [state.particles, state.shockwaves, state.hooks, state.floatingTexts].forEach(a => { if (a) a.length = 0; });'],
    // invites must register on this server from the first moment, not on the old one saved in the game
    ['function initPresenceWs() {', 'function initPresenceWs() { settings.serverUrl = location.origin;'],
    // the server's seat decides which side this phone is on, so win/lose can't get swapped
    ['function getLocalTeam() {', "function getLocalTeam() { if (state.net.role === 'guest' && state.net.myPlayerId) return state.net.myPlayerId.startsWith('r') ? 'red' : 'blue';"],
    ['const oldX = p.x,', 'p.isHuman = sp.id === myId; const oldX = p.x,'],
    ["if (!msg.forceStart && (state.phase === 'match_end'", "if (msg.forceStart) state.net._lastRoundEndKey = null; if (!msg.forceStart && (state.phase === 'match_end'"],
    ["if (actionName === 'carve') { Sound.play('click'); toggleCarve(human); }",
     "if (actionName === 'carve') { Sound.play('click'); toggleCarve(human); human.netCarve = { v: human.carving, until: Date.now() + 900 }; }"],
    ['p.netX = sp.x;', 'if (p.netCarve) { if (sp.carving === p.netCarve.v || Date.now() > p.netCarve.until) p.netCarve = null; else p.carving = p.netCarve.v; } p.netX = sp.x;'],
    ['if (err > 2.8) {', 'const moving = Math.hypot(localMx, localMy) > 0.08; p.idle = moving ? 0 : (p.idle || 0) + dt; if (err > 5) {'],
    ['const soft = 1 - Math.exp(-7 * dt);', 'const soft = 1 - Math.exp(-(p.knockTimer > 0 ? 20 : moving ? (err > 1.5 ? 4 : 0.5) : (p.idle > 0.35 ? 8 : 0)) * dt);']
  ];
  for (const [a, b] of patches) html = html.replace(a, () => b);
  html = html.replace("'⏳ بانتظار القائد...'", "'⏳ مباراة جديدة بعد شوي...'");
  // new ninja model (the function above is sent to the phone as is)
  const sig = 'function buildDefault3DCharacter(skin, team, isHuman) {';
  if (html.includes(sig)) html = html.replace(sig, () => buildNinja3D.toString() + '\n      ' + sig + " if (!skin || skin.id === 'ninja') return buildNinja3D(skin || { id: 'ninja' }, team, isHuman);");
  // short landscape phones: move the MVP card to the corner so it doesn't cover the characters
  html = html.replace('</head>', () => `<style>@media (max-height: 520px) {
    #result-mvp-card { position: absolute; top: 8px; left: 8px; margin: 0; width: 27vw; max-width: 230px; padding: 5px 6px; }
    #result-mvp-card div { font-size: 10px; line-height: 1.5; gap: 3px; margin-top: 3px; }
    #result-mvp-card span { font-size: 9px; padding: 1px 5px; }
    #result-main-title { font-size: 30px; line-height: 1.1; }
  }</style></head>`);
  // solid (not see-through) game controls
  html = html.replace('</head>', () => `<style>
    .ff-circle-btn { background: #0f172a !important; }
    .ff-pull-btn { background: radial-gradient(circle, #9d174d 0%, #0f172a 100%) !important; }
    #joystick-base { background: #1e293b !important; }
    #joystick-knob { opacity: 1 !important; }
    .ff-circle-btn, .ff-pull-btn, #joystick-base { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }
    .hud-item:not(#touch-special) { opacity: 1 !important; }
  </style></head>`);
  // lag meter, only when the link ends with ?fps
  html = html.replace('</head>', () => '<script>(' + lagMeter.toString() + ')()</script></head>');
  // some menu elements don't exist in the page; without ?. the round/match result handler crashes halfway
  html = html.replace(/\b(elModalInstr|elModeRow|elDiffRow)\.classList\./g, '$1?.classList.');
  return html.replace('function updateGuestVisuals(dt) {', m => m + ' if (state.shake > 0) state.shake = Math.max(0, state.shake - dt * 28); state.hooks.forEach(h => { h.x += (h.vx || 0) * dt; h.y += (h.vy || 0) * dt; }); state.grid.forEach(row => row.forEach(c => { if (c.buildFlash > 0) c.buildFlash = Math.max(0, c.buildFlash - dt * 2.5); if (state.phase !== \'playing\' && c.dropAnim > 0) c.dropAnim = Math.max(0, c.dropAnim - dt * 3); }));')
    .replace('function connectWsServer(', () => boot + 'function connectWsServer(')
    .replace('p.speedBoostTimer > 0 ? 7.8 : (p.slowTimer > 0 ? 3.2 : 5.6)', 'p.speedBoostTimer > 0 ? 7.8 : (p.slowTimer > 0 ? 3.2 : p.dashTimer > 0 ? (p.superLeap ? 20 : 15.5) : p.jumpTimer > 0 ? 9.2 : 7.6)');
}

module.exports = (app) => {
  const html = page();
  app.get('/v2', (_req, res) => res.type('html').send(html));
  setInterval(() => matches.forEach(m => { m.tick(); if (!m.players.size) matches.delete(m); }), DT * 1000);
  return route;
};
