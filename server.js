const express = require('express');
const { createServer } = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.static(path.join(__dirname, 'public')));

// username -> { password, ws }
const users = new Map();
// chatId -> [ { from, to, text, time } ]
const chats = new Map();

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

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());

      // Регистрация / Вход
      if (msg.type === 'auth') {
        const u = msg.username.toLowerCase().trim();
        const p = msg.password;

        if (!u || !p) {
          ws.send(JSON.stringify({ type: 'error', message: 'Пустые поля' }));
          return;
        }

        if (users.has(u)) {
          // Аккаунт существует — проверяем пароль
          if (users.get(u).password !== p) {
            ws.send(JSON.stringify({ type: 'error', message: 'Неверный пароль' }));
            return;
          }
          // Если этот юзер уже онлайн с другого устройства, закрываем старое соединение
          const old = users.get(u).ws;
          if (old && old.readyState === 1) old.close();
        }

        username = u;
        users.set(u, { password: p, ws: ws });
        ws.send(JSON.stringify({ type: 'auth_ok', username: u }));
        broadcastOnline();
        return;
      }

      // Отправка сообщения
      if (msg.type === 'message' && username) {
        const to = msg.to.toLowerCase();
        const chatId = getChatId(username, to);
        const msgData = {
          from: username,
          to: to,
          text: msg.text,
          time: Date.now()
        };

        if (!chats.has(chatId)) chats.set(chatId, []);
        chats.get(chatId).push(msgData);

        // Отправляем получателю, если онлайн
        const target = users.get(to);
        if (target && target.ws.readyState === 1) {
          target.ws.send(JSON.stringify({ type: 'message', ...msgData }));
        }

        // Отправляем копию отправителю
        ws.send(JSON.stringify({ type: 'message', ...msgData, echo: true }));
      }

      // Запрос истории
      if (msg.type === 'history' && username) {
        const chatId = getChatId(username, msg.with.toLowerCase());
        const messages = chats.get(chatId) || [];
        ws.send(JSON.stringify({ type: 'history', messages }));
      }

      // Запрос списка онлайн
      if (msg.type === 'get_online' && username) {
        const online = Array.from(users.keys()).filter(u => u !== username);
        ws.send(JSON.stringify({ type: 'online_list', users: online }));
      }

    } catch (e) {
      console.error('Ошибка:', e);
    }
  });

  ws.on('close', () => {
    if (username) {
      users.delete(username);
      broadcastOnline();
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Сервер запущен на порту ${PORT}`);
});
