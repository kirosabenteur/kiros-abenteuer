'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const { after, before, test } = require('node:test');

let serverProcess;
let baseUrl;

before(async () => {
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore',
  });

  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch(baseUrl);
      if (response.ok) return;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  throw new Error('Multiplayer server did not start');
});

after(async () => {
  if (!serverProcess || serverProcess.exitCode !== null) return;
  serverProcess.kill('SIGTERM');
  await new Promise(resolve => serverProcess.once('exit', resolve));
});

async function post(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { response, data: response.status === 204 ? null : await response.json() };
}

test('serves the game with the multiplayer client injected', async () => {
  const response = await fetch(baseUrl);
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /src="\/multiplayer\.js"/);
  assert.equal((await fetch(`${baseUrl}/favicon.ico`)).status, 204);
});

test('creates a room and synchronizes player positions', async () => {
  const { response: created, data: host } = await post('/api/rooms', { name: 'Kiro' });
  assert.equal(created.status, 201);
  assert.match(host.code, /^[A-HJ-NP-Z2-9]{6}$/);

  const { response: joined, data: guest } = await post('/api/rooms/join', {
    code: host.code,
    name: 'Freund',
  });
  assert.equal(joined.status, 200);

  const { response: updated } = await post(`/api/rooms/${host.code}/update`, {
    token: guest.token,
    x: 12.5,
    z: -4,
    angle: 0.75,
  });
  assert.equal(updated.status, 204);

  const snapshot = await fetch(`${baseUrl}/api/rooms/${host.code}/state?token=${host.token}`);
  const state = await snapshot.json();
  assert.equal(snapshot.status, 200);
  assert.deepEqual(state.players, [{
    id: guest.token.slice(0, 8),
    name: 'Freund',
    x: 12.5,
    z: -4,
    angle: 0.75,
  }]);
});

test('rejects invalid positions, bad room codes, and rooms over capacity', async () => {
  const { data: host } = await post('/api/rooms', { name: 'Host' });
  const invalidPosition = await post(`/api/rooms/${host.code}/update`, {
    token: host.token,
    x: 'NaN',
    z: 0,
    angle: 0,
  });
  assert.equal(invalidPosition.response.status, 400);

  const badCode = await post('/api/rooms/join', { code: '??????', name: 'Guest' });
  assert.equal(badCode.response.status, 400);

  for (const name of ['Guest 1', 'Guest 2', 'Guest 3']) {
    const joined = await post('/api/rooms/join', { code: host.code, name });
    assert.equal(joined.response.status, 200);
  }
  const full = await post('/api/rooms/join', { code: host.code, name: 'Guest 4' });
  assert.equal(full.response.status, 409);
});

test('shares enemy health and defeats with everyone in the room', async () => {
  const { data: host } = await post('/api/rooms', { name: 'Host' });
  const { data: guest } = await post('/api/rooms/join', { code: host.code, name: 'Guest' });
  assert.equal(host.isHost, true);
  assert.equal(guest.isHost, false);

  const registered = await post(`/api/rooms/${host.code}/update`, {
    token: host.token,
    x: 0,
    z: 3,
    angle: 0,
    enemies: [{ id: '3:10:30:0:', x: 1, z: 3, hp: 12 }],
  });
  assert.equal(registered.response.status, 204);

  const firstHit = await post(`/api/rooms/${host.code}/attack`, {
    token: guest.token,
    id: '3:10:30:0:',
    damage: 5,
  });
  assert.deepEqual(firstHit.data, { hp: 7, dead: false });

  const defeat = await post(`/api/rooms/${host.code}/attack`, {
    token: guest.token,
    id: '3:10:30:0:',
    damage: 7,
  });
  assert.deepEqual(defeat.data, { hp: 0, dead: true });

  const stateResponse = await fetch(`${baseUrl}/api/rooms/${host.code}/state?token=${host.token}`);
  const state = await stateResponse.json();
  assert.equal(state.enemies.find(enemy => enemy.id === '3:10:30:0:').dead, true);
});
