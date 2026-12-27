'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const PORT = Number(process.env.PORT) || 3000;
const GAME_FILE = path.join(__dirname, 'index.html');
const CLIENT_FILE = path.join(__dirname, 'multiplayer.js');
const ROOM_TTL_MS = 30_000;
const MAX_PLAYERS = 4;
const MAX_REQUEST_BYTES = 512 * 1024;
const rooms = new Map();
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function json(res, status, data) {
  if (status === 204) {
    res.writeHead(204);
    res.end();
    return;
  }
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) {
    const error = new Error('Expected application/json');
    error.status = 415;
    throw error;
  }

  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) {
      const error = new Error('Request body too large');
      error.status = 413;
      throw error;
    }
  }

  try {
    return JSON.parse(body);
  } catch {
    const error = new Error('Invalid JSON');
    error.status = 400;
    throw error;
  }
}

function validName(value) {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim().slice(0, 20)
    : null;
}

function createCode() {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = Array.from(crypto.randomBytes(6), byte => ROOM_CHARS[byte % ROOM_CHARS.length]).join('');
    if (!rooms.has(code)) return code;
  }
  throw new Error('Could not allocate a room code');
}

function addPlayer(room, name) {
  const token = crypto.randomBytes(24).toString('hex');
  const player = { token, name, x: 0, z: 3, angle: 0, lastSeen: Date.now() };
  room.players.set(token, player);
  if (!room.hostToken) room.hostToken = token;
  return player;
}

function getRoom(code) {
  const room = rooms.get(code);
  if (!room) return null;

  const cutoff = Date.now() - ROOM_TTL_MS;
  for (const [token, player] of room.players) {
    if (player.lastSeen < cutoff) room.players.delete(token);
  }
  if (!room.players.size) {
    rooms.delete(code);
    return null;
  }
  if (!room.players.has(room.hostToken)) room.hostToken = room.players.keys().next().value;
  return room;
}

function publicPlayers(room, exceptToken) {
  return [...room.players.values()]
    .filter(player => player.token !== exceptToken)
    .map(({ token, name, x, z, angle }) => ({ id: token.slice(0, 8), name, x, z, angle }));
}

function publicEnemies(room) {
  return [...room.enemies.values()].map(enemy => ({ ...enemy }));
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/kiros-abenteuer-offline.html')) {
      const html = fs.readFileSync(GAME_FILE, 'utf8');
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(html.replace('</body>', '<script src="/multiplayer.js"></script></body>'));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/multiplayer.js') {
      res.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
      });
      res.end(fs.readFileSync(CLIENT_FILE));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'POST' && !sameOrigin(req)) {
      json(res, 403, { error: 'Cross-origin request denied' });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/rooms') {
      const body = await readJson(req);
      const name = validName(body.name);
      if (!name) return json(res, 400, { error: 'Enter a player name' });

      const code = createCode();
      const room = { players: new Map(), hostToken: null, enemies: new Map() };
      const player = addPlayer(room, name);
      rooms.set(code, room);
      return json(res, 201, { code, token: player.token, name: player.name, isHost: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/rooms/join') {
      const body = await readJson(req);
      const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
      const name = validName(body.name);
      if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) return json(res, 400, { error: 'Invalid room code' });
      if (!name) return json(res, 400, { error: 'Enter a player name' });

      const room = getRoom(code);
      if (!room) return json(res, 404, { error: 'Room not found or expired' });
      if (room.players.size >= MAX_PLAYERS) return json(res, 409, { error: 'Room is full (maximum 4 players)' });

      const player = addPlayer(room, name);
      return json(res, 200, { code, token: player.token, name: player.name, isHost: false });
    }

    const match = url.pathname.match(/^\/api\/rooms\/([A-HJ-NP-Z2-9]{6})\/(state|update|attack|leave)$/);
    if (match) {
      const [, code, action] = match;
      const room = getRoom(code);
      if (!room) return json(res, 404, { error: 'Room not found or expired' });

      if (action === 'state' && req.method === 'GET') {
        const token = url.searchParams.get('token');
        const player = room.players.get(token);
        if (!player) return json(res, 401, { error: 'Player session expired' });
        player.lastSeen = Date.now();
        return json(res, 200, {
          players: publicPlayers(room, token),
          enemies: publicEnemies(room),
          isHost: player.token === room.hostToken,
        });
      }

      if (action === 'update' && req.method === 'POST') {
        const body = await readJson(req);
        const player = room.players.get(body.token);
        if (!player) return json(res, 401, { error: 'Player session expired' });
        if (![body.x, body.z, body.angle].every(Number.isFinite)) {
          return json(res, 400, { error: 'Invalid player position' });
        }
        player.x = Math.max(-750, Math.min(750, body.x));
        player.z = Math.max(-630, Math.min(630, body.z));
        player.angle = Math.max(-Math.PI * 2, Math.min(Math.PI * 2, body.angle));
        player.lastSeen = Date.now();
        if (body.enemies !== undefined) {
          if (player.token !== room.hostToken) return json(res, 403, { error: 'Only the room host can sync enemies' });
          if (!Array.isArray(body.enemies) || body.enemies.length > 1000) {
            return json(res, 400, { error: 'Invalid enemy snapshot' });
          }
          for (const enemy of body.enemies) {
            if (typeof enemy.id !== 'string' || !/^[0-9a-z:_-]{1,80}$/i.test(enemy.id)
                || ![enemy.x, enemy.z, enemy.hp].every(Number.isFinite) || enemy.hp < 0) {
              return json(res, 400, { error: 'Invalid enemy snapshot' });
            }
            const current = room.enemies.get(enemy.id);
            if (current) {
              current.x = Math.max(-750, Math.min(750, enemy.x));
              current.z = Math.max(-630, Math.min(630, enemy.z));
              current.hp = Math.min(current.hp, enemy.hp);
              current.dead ||= current.hp <= 0;
            } else {
              room.enemies.set(enemy.id, {
                id: enemy.id,
                x: Math.max(-750, Math.min(750, enemy.x)),
                z: Math.max(-630, Math.min(630, enemy.z)),
                hp: enemy.hp,
                dead: enemy.hp <= 0,
              });
            }
          }
        }
        return json(res, 204, null);
      }

      if (action === 'attack' && req.method === 'POST') {
        const body = await readJson(req);
        const player = room.players.get(body.token);
        if (!player) return json(res, 401, { error: 'Player session expired' });
        if (typeof body.id !== 'string' || !/^[0-9a-z:_-]{1,80}$/i.test(body.id)
            || !Number.isFinite(body.damage) || body.damage <= 0 || body.damage > 100) {
          return json(res, 400, { error: 'Invalid attack' });
        }
        const enemy = room.enemies.get(body.id);
        if (!enemy) return json(res, 404, { error: 'Enemy is not synchronized yet' });
        if (Math.hypot(player.x - enemy.x, player.z - enemy.z) > 30) {
          return json(res, 403, { error: 'Enemy is too far away' });
        }
        if (!enemy.dead) {
          enemy.hp = Math.max(0, enemy.hp - body.damage);
          enemy.dead = enemy.hp === 0;
        }
        player.lastSeen = Date.now();
        return json(res, 200, { hp: enemy.hp, dead: enemy.dead });
      }

      if (action === 'leave' && req.method === 'POST') {
        const body = await readJson(req);
        const leaving = room.players.get(body.token);
        if (!leaving) return json(res, 401, { error: 'Player session expired' });
        room.players.delete(body.token);
        if (room.hostToken === body.token) {
          room.hostToken = room.players.keys().next().value || null;
        }
        if (!room.players.size) rooms.delete(code);
        return json(res, 200, { ok: true });
      }
    }

    json(res, 404, { error: 'Not found' });
  } catch (error) {
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    if (error.status) {
      json(res, error.status, { error: error.message });
      return;
    }
    console.error(error);
    json(res, 500, { error: 'Internal server error' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Kiros Abenteuer multiplayer server listening on port ${PORT}`);
});
