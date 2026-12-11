const express = require('express');
const { createServer } = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

// Раздаём статику из папки public
app.use(express.static(path.join(__dirname, 'public')));

// Хранилище: username -> WebSocket (только для тех, кто онлайн)
const clients = new Map();
// Хранилище истории: chatId -> [{from, text, time}]
const chatHistory = new Map();

function getChatId(a, b) {
    return [a, b].sort().join('_');
}

wss.on('connection', (ws) => {
    let username = null;

    ws.on('message', (data) => {
        try {
            const msg = JSON.parse(data.toString());

            // 1. Вход / Регистрация (просто запоминаем ник)
            if (msg.type === 'register') {
                username = msg.username.toLowerCase();
                clients.set(username, ws);
                ws.send(JSON.stringify({ type: 'registered', username }));
                console.log(`[+] ${username} онлайн`);
                return;
            }

            // 2. Отправка сообщения
            if (msg.type === 'message' && username) {
                const chatId = getChatId(username, msg.to.toLowerCase());
                const messageData = {
                    from: username,
                    to: msg.to.toLowerCase(),
                    text: msg.text,
                    time: Date.now()
                };

                // Сохраняем в историю
                if (!chatHistory.has(chatId)) chatHistory.set(chatId, []);
                chatHistory.get(chatId).push(messageData);

                // Отправляем получателю, если он онлайн
                const target = clients.get(msg.to.toLowerCase());
                if (target && target.readyState === 1) {
                    target.send(JSON.stringify({ type: 'message', ...messageData }));
                }

                // Отправляем копию отправителю, чтобы он видел своё сообщение
                ws.send(JSON.stringify({ type: 'message', ...messageData, echo: true }));
            }

            // 3. Запрос истории чата
            if (msg.type === 'history' && username) {
                const chatId = getChatId(username, msg.with.toLowerCase());
                const history = chatHistory.get(chatId) || [];
                ws.send(JSON.stringify({ type: 'history', messages: history }));
            }

            // 4. Список онлайн-пользователей (для поиска)
            if (msg.type === 'list') {
                const online = Array.from(clients.keys());
                ws.send(JSON.stringify({ type: 'list', users: online }));
            }

        } catch (e) {
            console.error('Ошибка:', e);
        }
    });

    ws.on('close', () => {
        if (username) {
            clients.delete(username);
            console.log(`[-] ${username} оффлайн`);
        }
    });
});

// ВАЖНО: Render сам задаёт переменную PORT
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
    console.log(`Сервер запущен на порту ${PORT}`);
});
