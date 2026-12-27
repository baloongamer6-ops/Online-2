// The server plays the role of the "host": it runs every match and each phone is an equal guest.
const fs = require('fs'), path = require('path');
const COLS = 44, ROWS = 30, DT = 0.05, SPEED = 7.6;
const SEATS = [{ id: 'r0', team: 'red', x: 8.5, y: 15.5, fx: 1 }, { id: 'b0', team: 'blue', x: 35.5, y: 15.5, fx: -1 }];
const NEEDED = 2;   // rounds to win a match, same as the game
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = v => clamp(Number(v) || 0, -1, 1);
const send = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };


function createMatch() {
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
  send(ws, { type: 'lobby_sync', assignedId: p.id, modeSize: 1, selectedMap: 'orbit', playMode: 'ranked', isPublic: true, realCount: players.size, requiredCount: 2 });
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
  if (h.state === 'pull') { h.x = t.x; h.y = t.y; t.knockTimer = t.stunTimer = 0.15; }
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
    let match = [...matches].find(m => m.players.size === 1);
    if (!match) matches.add(match = createMatch());
    match.join(ws);
    ws.on('close', () => { match.leave(ws); if (!match.players.size) matches.delete(match); });
    return true;
  }
  if (!current) return false;
  return current.handle(ws, msg);
}

// Serve the real game, set to join this server as a guest
function page() {
  let html = fs.readFileSync(path.join(__dirname, 'fracture-arena.html'), 'utf8');
  const boot = `setTimeout(() => {
        settings.serverUrl = location.origin;
      }, 1500);
      let fxGrid = [], fxPlayers = {}, quietUntil = 0, lastPhase = '';
      setInterval(() => {
        const was = lastPhase;
        lastPhase = state.phase;
        if (state.net.role !== 'guest' || was !== 'playing' || state.phase === 'playing') return;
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
