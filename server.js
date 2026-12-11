const express = require('express');
const { createServer } = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const fs = require('fs');

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.static(path.join(__dirname, 'public')));

// Файл для истории
const DATA_FILE = path.join(__dirname, 'data.json');
let users = new Map();
let chats = new Map();

// Загрузка истории при старте
if (fs.existsSync(DATA_FILE)) {
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    users = new Map(Object.entries(data.users || {}));
    chats = new Map(Object.entries(data.chats || {}));
  } catch(e) { console.error('Ошибка загрузки:', e); }
}

// Сохранение истории
function saveData() {
  const data = {
    users: Object.fromEntries(users),
    chats: Object.fromEntries(chats)
  };
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function getChatId(a, b) {
  return [a, b].sort().join('_');
}

function broadcastOnline() {
  const online = Array.from(users.keys());
  const payload = JSON.stringify({ type: 'online_list', users: online });
  wss.clients.forEach(client => {
    if (client.readyState === 1) client.send(payload);
  });
}

wss.on('connection', (ws) => {
  let username = null;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());

      if (msg.type === 'auth') {
        const u = msg.username.toLowerCase().trim();
        const p = msg.password;
        if (!u || !p) { ws.send(JSON.stringify({ type: 'error', message: 'Пустые поля' })); return; }

        if (users.has(u)) {
          if (users.get(u).password !== p) { ws.send(JSON.stringify({ type: 'error', message: 'Неверный пароль' })); return; }
          const old = users.get(u).ws;
          if (old && old.readyState === 1) old.close();
        } else {
          users.set(u, { password: p, ws: null });
        }
        username = u;
        users.get(u).ws = ws;
        ws.send(JSON.stringify({ type: 'auth_ok', username: u }));
        broadcastOnline();
        return;
      }

      if (msg.type === 'message' && username) {
        const to = msg.to.toLowerCase();
        const chatId = getChatId(username, to);
        const msgData = { from: username, to, text: msg.text, time: Date.now() };
        if (!chats.has(chatId)) chats.set(chatId, []);
        chats.get(chatId).push(msgData);
        saveData();

        const target = users.get(to);
        if (target && target.ws && target.ws.readyState === 1) {
          target.ws.send(JSON.stringify({ type: 'message', ...msgData }));
        }
        ws.send(JSON.stringify({ type: 'message', ...msgData, echo: true }));
      }

      if (msg.type === 'history' && username) {
        const chatId = getChatId(username, msg.with.toLowerCase());
        const messages = chats.get(chatId) || [];
        ws.send(JSON.stringify({ type: 'history', messages }));
      }

      if (msg.type === 'get_online' && username) {
        const online = Array.from(users.keys()).filter(u => u !== username);
        ws.send(JSON.stringify({ type: 'online_list', users: online }));
      }

    } catch (e) { console.error('Ошибка:', e); }
  });

  ws.on('close', () => {
    if (username) {
      users.delete(username);
      broadcastOnline();
    }
  });
});

// Пинг для поддержания соединения
const interval = setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

wss.on('close', () => clearInterval(interval));

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Сервер запущен на порту ${PORT}`);
});
