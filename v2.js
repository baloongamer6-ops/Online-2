// Stage 1: the server owns movement and tiles. Clients only send input.
const path = require('path');
const COLS = 20, ROWS = 14, SPEED = 5, DT = 0.05, MAX = 6;
const players = new Map();   // ws -> player
let grid, resetIn = 0, nextId = 1;

function reset() {
  grid = Array.from({ length: ROWS }, () => Array(COLS).fill(0)); // 0 ok, >0 cracking, -1 gone
  let i = 0;
  for (const p of players.values()) {
    Object.assign(p, { x: 2.5 + (i % 3) * 7, y: i < 3 ? 2.5 : 11.5, fx: 1, fy: 0, alive: true, cd: 0, mx: 0, my: 0 });
    i++;
  }
  resetIn = 0;
}
reset();

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = v => clamp(Number(v) || 0, -1, 1);   // never trust the client

function handle(ws, msg) {
  if (msg.type === 'v2_join') {
    if (players.has(ws)) return true;
    if (players.size >= MAX) { ws.send(JSON.stringify({ type: 'v2_full' })); return true; }
    const p = { id: nextId++, x: 2.5, y: 2.5, fx: 1, fy: 0, mx: 0, my: 0, cd: 0, alive: players.size < 2 };
    players.set(ws, p);
    ws.on('close', () => players.delete(ws));
    if (players.size <= 2) reset();   // later joiners wait for the next round
    ws.send(JSON.stringify({ type: 'v2_welcome', id: p.id }));
    return true;
  }
  if (msg.type === 'v2_input') {
    const p = players.get(ws);
    if (p) { p.mx = num(msg.mx); p.my = num(msg.my); if (msg.hit) p.hit = true; }
    return true;
  }
  return false;
}

function tick() {
  if (!players.size) return;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    if (grid[r][c] > 0) { grid[r][c] -= DT; if (grid[r][c] <= 0) grid[r][c] = -1; }
  }
  for (const p of players.values()) {
    const hit = p.hit; p.hit = false;
    if (!p.alive) continue;
    p.cd = Math.max(0, p.cd - DT);
    const len = Math.hypot(p.mx, p.my), k = len > 1 ? 1 / len : 1;
    p.x = clamp(p.x + p.mx * k * SPEED * DT, 0.05, COLS - 0.05);
    p.y = clamp(p.y + p.my * k * SPEED * DT, 0.05, ROWS - 0.05);
    if (len > 0.1) { p.fx = p.mx / len; p.fy = p.my / len; }
    if (hit && p.cd === 0) {                 // crack a 3x3 patch ahead
      p.cd = 1.2;
      const cx = Math.floor(p.x + p.fx * 2.5), cy = Math.floor(p.y + p.fy * 2.5);
      for (let r = cy - 1; r <= cy + 1; r++) for (let c = cx - 1; c <= cx + 1; c++) {
        if (grid[r] && grid[r][c] === 0) grid[r][c] = 0.8;
      }
    }
    if (grid[Math.floor(p.y)][Math.floor(p.x)] === -1) p.alive = false;
  }
  const all = [...players.values()];
  if (all.length > 1 && !resetIn && all.filter(p => p.alive).length <= 1) resetIn = 3;
  if (all.length === 1 && !all[0].alive && !resetIn) resetIn = 2;
  if (resetIn) { resetIn -= DT; if (resetIn <= 0) reset(); }
  const state = JSON.stringify({ type: 'v2_state', grid,
    players: all.map(p => ({ id: p.id, x: +p.x.toFixed(2), y: +p.y.toFixed(2), alive: p.alive })) });
  for (const ws of players.keys()) if (ws.readyState === 1 && ws.bufferedAmount < 65536) ws.send(state);
}

module.exports = (app) => {
  app.get('/v2', (_req, res) => res.sendFile(path.join(__dirname, 'v2.html')));
  setInterval(tick, DT * 1000);
  return handle;
};
