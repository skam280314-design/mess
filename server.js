const express = require('express');
const { createServer } = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const fs = require('fs');

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.static(path.join(__dirname, 'public')));

const DATA_FILE = path.join(__dirname, 'data.json');
let usersDb = {}; // { username: password }
let historyDb = {}; // { "user1_user2": [ {from, text, time} ] }

// Загрузка при старте
if (fs.existsSync(DATA_FILE)) {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    usersDb = parsed.users || {};
    historyDb = parsed.history || {};
  } catch(e) { console.error('Ошибка чтения базы:', e); }
}

function saveData() {
  fs.writeFileSync(DATA_FILE, JSON.stringify({ users: usersDb, history: historyDb }, null, 2));
}

// Активные подключения: username -> WebSocket
const activeSockets = new Map();

function getChatId(a, b) {
  return [a, b].sort().join('_');
}

function broadcastOnline() {
  const online = Array.from(activeSockets.keys());
  const payload = JSON.stringify({ type: 'online', users: online });
  activeSockets.forEach((ws) => {
    if (ws.readyState === 1) ws.send(payload);
  });
}

wss.on('connection', (ws) => {
  let username = null;
  ws.isAlive = true;

  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());

      // --- АВТОРИЗАЦИЯ ---
      if (msg.type === 'auth') {
        const u = msg.username.toLowerCase().trim();
        const p = msg.password;

        if (!u || !p) return ws.send(JSON.stringify({ type: 'error', message: 'Заполните поля' }));

        if (usersDb[u]) {
          if (usersDb[u] !== p) return ws.send(JSON.stringify({ type: 'error', message: 'Неверный пароль' }));
        } else {
          usersDb[u] = p;
          saveData();
        }

        // Если этот юзер уже был онлайн (с другого устройства), отключаем старый сокет
        if (activeSockets.has(u)) {
          const oldWs = activeSockets.get(u);
          if (oldWs !== ws) oldWs.close();
        }

        username = u;
        activeSockets.set(u, ws);
        
        ws.send(JSON.stringify({ type: 'auth_ok', username: u }));
        broadcastOnline(); // Сообщаем ВСЕМ, что мы зашли
        return;
      }

      // --- СООБЩЕНИЕ ---
      if (msg.type === 'message' && username) {
        const to = msg.to.toLowerCase();
        const chatId = getChatId(username, to);
        
        const msgData = { from: username, to, text: msg.text, time: Date.now() };
        if (!historyDb[chatId]) historyDb[chatId] = [];
        historyDb[chatId].push(msgData);
        saveData();

        // Отправляем тому, кому пишем (если он онлайн)
        const targetWs = activeSockets.get(to);
        if (targetWs && targetWs.readyState === 1) {
          targetWs.send(JSON.stringify({ type: 'message', ...msgData }));
        }

        // Отправляем копию себе, чтобы сразу увидеть
        ws.send(JSON.stringify({ type: 'message', ...msgData, echo: true }));
        return;
      }

      // --- ИСТОРИЯ ---
      if (msg.type === 'get_history' && username) {
        const to = msg.with.toLowerCase();
        const chatId = getChatId(username, to);
        ws.send(JSON.stringify({ type: 'history', messages: historyDb[chatId] || [] }));
        return;
      }

    } catch (e) {
      console.error('Ошибка парсинга:', e);
    }
  });

  ws.on('close', () => {
    if (username && activeSockets.get(username) === ws) {
      activeSockets.delete(username);
      broadcastOnline(); // Сообщаем ВСЕМ, что мы вышли
    }
  });
});

// Пинг для предотвращения разрыва
setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Сервер запущен на порту ${PORT}`);
});
