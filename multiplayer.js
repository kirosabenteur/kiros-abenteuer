'use strict';

(() => {
  const style = document.createElement('style');
  style.textContent = `
    #mpOpen{grid-column:1/-1}
    #mpPanel{position:absolute;inset:0;z-index:4;background:#0b1430f5;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:10px;padding:20px;box-sizing:border-box}
    #mpPanel[hidden]{display:none}
    #mpPanel h2{margin:0;color:#ffd76a}
    #mpPanel p{margin:0;max-width:420px}
    #mpPanel input{box-sizing:border-box;width:min(300px,90%);border:2px solid #ffd76a;border-radius:10px;padding:10px;font:700 18px system-ui;text-align:center}
    #mpPanel button{min-width:220px}
    #mpMessage{min-height:1.5em;color:#fff}
    #mpBadge{position:absolute;z-index:1;top:calc(8px + env(safe-area-inset-top,0px));left:50%;transform:translateX(-50%);background:#000b;color:#fff;border:1px solid #ffd76a;border-radius:10px;padding:5px 10px;font:700 13px system-ui}
    #mpBadge[hidden]{display:none}
  `;
  document.head.append(style);

  const openButton = document.createElement('button');
  openButton.id = 'mpOpen';
  openButton.textContent = '👥 Koop mit Raum-Code';
  document.getElementById('main').append(openButton);

  const panel = document.createElement('div');
  panel.id = 'mpPanel';
  panel.hidden = true;
  panel.innerHTML = `
    <h2>Koop-Spiel</h2>
    <p>Teile den Raum-Code mit bis zu drei Freunden. Spieler und Gegner sind gemeinsam sichtbar; Quests und Inventar bleiben persönlich.</p>
    <input id="mpName" maxlength="20" placeholder="Dein Spielername" autocomplete="nickname">
    <button id="mpCreate">Raum erstellen</button>
    <input id="mpCode" maxlength="6" placeholder="RAUM-CODE" autocomplete="off" autocapitalize="characters">
    <button id="mpJoin">Mit Code beitreten</button>
    <button id="mpLeave" hidden>Raum verlassen</button>
    <p id="mpMessage" role="status" aria-live="polite"></p>
    <button id="mpBack">Zurück</button>
  `;
  document.getElementById('menu').append(panel);

  const badge = document.createElement('button');
  badge.id = 'mpBadge';
  badge.hidden = true;
  badge.title = 'Klicken, um den Raum-Code zu kopieren';
  document.getElementById('w').append(badge);

  const nameInput = document.getElementById('mpName');
  const codeInput = document.getElementById('mpCode');
  const message = document.getElementById('mpMessage');
  const leaveButton = document.getElementById('mpLeave');
  const otherPlayers = new Map();
  const defeatedEnemies = new Set();
  const pendingAttacks = [];
  let session = null;
  let syncing = false;
  let cooperativeGameStarted = false;

  function destroyAvatar(avatar) {
    sc.remove(avatar);
    avatar.traverse(object => {
      if (object.geometry) object.geometry.dispose();
      const materials = Array.isArray(object.material)
        ? object.material
        : object.material ? [object.material] : [];
      for (const material of materials) {
        if (material.map) material.map.dispose();
        material.dispose();
      }
    });
  }

  async function request(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: options.body ? { 'content-type': 'application/json' } : undefined,
    });
    if (response.status === 204) return null;
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  }

  function displayPanel() {
    document.getElementById('main').hidden = true;
    document.getElementById('sub').hidden = true;
    panel.hidden = false;
    leaveButton.hidden = !session;
    message.textContent = session
      ? `Verbunden · Raum-Code: ${session.code} · Teile den Code mit deinen Freunden.`
      : '';
  }

  function showMenu() {
    panel.hidden = true;
    document.getElementById('main').hidden = false;
  }

  async function startRoom(path, body) {
    message.textContent = 'Verbinde mit dem Server …';
    try {
      const data = await request(path, { method: 'POST', body: JSON.stringify(body) });
      session = data;
      cooperativeGameStarted = true;
      defeatedEnemies.clear();
      pendingAttacks.length = 0;
      seed = 11;
      reset();
      assignEnemyIds();
      paint();
      state = 'play';
      document.getElementById('menu').hidden = true;
      badge.hidden = false;
      leaveButton.hidden = false;
      message.textContent = `Raum-Code: ${session.code}`;
      syncPlayers();
    } catch (error) {
      message.textContent = error.message;
    }
  }

  function getEnemyId(enemy) {
    if (!enemy.netId) {
      enemy.netId = [
        enemy.i,
        Math.round(enemy.x * 10),
        Math.round(enemy.z * 10),
        enemy.boss ? 1 : 0,
        enemy.r ?? '',
      ].join(':');
    }
    return enemy.netId;
  }

  function assignEnemyIds() {
    for (const enemy of E) getEnemyId(enemy);
  }

  const spawnEnemy = spawn;
  spawn = function spawnSharedEnemy(...args) {
    const start = E.length;
    const result = spawnEnemy(...args);
    for (const enemy of E.slice(start)) getEnemyId(enemy);
    return result;
  };

  const roamEnemy = roam;
  roam = function roamSharedEnemy(...args) {
    const start = E.length;
    const result = roamEnemy(...args);
    for (const enemy of E.slice(start)) getEnemyId(enemy);
    return result;
  };

  const saveSoloGame = store;
  store = function storeWithoutCoopProgress() {
    if (!cooperativeGameStarted) saveSoloGame();
  };

  const applyLocalHit = hit;
  hit = function hitSharedEnemy(enemy, damage) {
    if (!session) return applyLocalHit(enemy, damage);
    const id = getEnemyId(enemy);
    pendingAttacks.push({ id, damage, attempts: 0 });
    if (session.isHost) applyLocalHit(enemy, damage);
    else {
      enemy.hit = 20;
      fx(220, .15, 1);
    }
  };

  const applyLocalDefeat = beat;
  beat = function beatSharedEnemy(enemy) {
    if (!session) return applyLocalDefeat(enemy);
    const id = getEnemyId(enemy);
    if (defeatedEnemies.has(id)) return;
    defeatedEnemies.add(id);
    return applyLocalDefeat(enemy);
  };

  function enemySnapshot() {
    assignEnemyIds();
    return E.map(enemy => ({
      id: getEnemyId(enemy),
      x: enemy.x,
      z: enemy.z,
      hp: Math.max(0, enemy.hp),
    }));
  }

  function applyEnemySnapshot(enemies) {
    for (const shared of enemies) {
      const enemy = E.find(candidate => getEnemyId(candidate) === shared.id);
      if (!enemy) continue;
      if (!session.isHost) {
        enemy.x = shared.x;
        enemy.z = shared.z;
      }
      enemy.hp = Math.min(enemy.hp, shared.hp);
    }
  }

  async function flushAttacks() {
    const batch = pendingAttacks.splice(0, 20);
    await Promise.all(batch.map(async attack => {
      try {
        await request(`/api/rooms/${session.code}/attack`, {
          method: 'POST',
          body: JSON.stringify({
            token: session.token,
            id: attack.id,
            damage: attack.damage,
          }),
        });
      } catch (error) {
        if (error.message === 'Enemy is not synchronized yet' && attack.attempts < 5) {
          attack.attempts++;
          pendingAttacks.push(attack);
        } else {
          say(`Koop-Angriff fehlgeschlagen: ${error.message}`);
        }
      }
    }));
  }

  function disposeOtherPlayers() {
    for (const player of otherPlayers.values()) {
      destroyAvatar(player.group);
    }
    otherPlayers.clear();
  }

  function addOtherPlayer(player) {
    const colors = ['#4e91d3', '#c96d4d', '#8c67c1'];
    const avatar = man(colors[otherPlayers.size % colors.length], '#ffd76a', 0, 0);
    const labelCanvas = document.createElement('canvas');
    labelCanvas.width = 256;
    labelCanvas.height = 64;
    const context = labelCanvas.getContext('2d');
    context.fillStyle = '#101c33dd';
    context.beginPath();
    context.roundRect(4, 4, 248, 56, 14);
    context.fill();
    context.font = 'bold 30px system-ui';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillStyle = '#fff';
    context.fillText(player.name.slice(0, 16), 128, 33);
    const label = new T.Sprite(new T.SpriteMaterial({
      map: new T.CanvasTexture(labelCanvas),
      transparent: true,
      depthWrite: false,
    }));
    label.position.set(0, 2.5, 0);
    label.scale.set(3.2, 0.8, 1);
    avatar.add(label);
    otherPlayers.set(player.id, { group: avatar, labelCanvas, x: player.x, z: player.z, angle: player.angle });
  }

  function applyPlayers(players) {
    const visible = new Set();
    for (const player of players) {
      visible.add(player.id);
      let remote = otherPlayers.get(player.id);
      if (!remote) {
        addOtherPlayer(player);
        remote = otherPlayers.get(player.id);
      }
      remote.name = player.name;
      remote.x = player.x;
      remote.z = player.z;
      remote.angle = player.angle;
    }
    for (const [id, remote] of otherPlayers) {
      if (visible.has(id)) continue;
      destroyAvatar(remote.group);
      otherPlayers.delete(id);
    }

    badge.textContent = `Koop ${session.code} · ${players.length + 1}/4`;
  }

  async function syncPlayers() {
    if (!session || syncing) return;
    syncing = true;
    try {
      const position = P || { x: 0, z: 3 };
      const [snapshot] = await Promise.all([
        request(`/api/rooms/${session.code}/state?token=${encodeURIComponent(session.token)}`),
        request(`/api/rooms/${session.code}/update`, {
          method: 'POST',
          body: JSON.stringify({
            token: session.token,
            x: position.x,
            z: position.z,
            angle: Math.atan2(face[0], face[1]),
            ...(session.isHost ? { enemies: enemySnapshot() } : {}),
          }),
        }),
      ]);
      session.isHost = snapshot.isHost;
      applyPlayers(snapshot.players);
      applyEnemySnapshot(snapshot.enemies);
      await flushAttacks();
      if (!panel.hidden) {
        message.textContent = `Raum-Code: ${session.code} · ${snapshot.players.length + 1}/4 Spieler`;
      }
    } catch (error) {
      if (error.message === 'Player session expired' || error.message === 'Room not found or expired') {
        session = null;
        badge.hidden = true;
        disposeOtherPlayers();
        message.textContent = 'Der Raum ist abgelaufen. Erstelle einen neuen Raum oder tritt erneut bei.';
        leaveButton.hidden = true;
      } else if (!panel.hidden) {
        message.textContent = `Verbindungsfehler: ${error.message}`;
      }
    } finally {
      syncing = false;
    }
  }

  openButton.addEventListener('click', displayPanel);
  document.getElementById('mpBack').addEventListener('click', showMenu);
  document.getElementById('mpCreate').addEventListener('click', () => {
    void startRoom('/api/rooms', { name: nameInput.value });
  });
  document.getElementById('mpJoin').addEventListener('click', () => {
    void startRoom('/api/rooms/join', { name: nameInput.value, code: codeInput.value });
  });
  leaveButton.addEventListener('click', async () => {
    if (!session) return;
    const current = session;
    try {
      await request(`/api/rooms/${current.code}/leave`, {
        method: 'POST',
        body: JSON.stringify({ token: current.token }),
      });
      session = null;
      badge.hidden = true;
      disposeOtherPlayers();
      message.textContent = 'Du hast den Raum verlassen.';
      leaveButton.hidden = true;
    } catch (error) {
      message.textContent = `Raum konnte nicht verlassen werden: ${error.message}`;
    }
  });
  badge.addEventListener('click', async () => {
    if (!session) return;
    try {
      await navigator.clipboard.writeText(session.code);
      say(`Raum-Code ${session.code} kopiert!`);
    } catch {
      say(`Raum-Code: ${session.code}`);
    }
  });

  setInterval(() => {
    void syncPlayers();
    for (const player of otherPlayers.values()) {
      player.group.position.x += (player.x - player.group.position.x) * 0.35;
      player.group.position.z += (player.z - player.group.position.z) * 0.35;
      player.group.position.y = height(player.group.position.x, player.group.position.z);
      player.group.rotation.y = player.angle;
    }
  }, 200);
})();
