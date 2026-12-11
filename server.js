const express = require('express');
const { createServer } = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.static(path.join(__dirname, 'public')));

// В памяти: username -> { password, ws }
const clients = new Map();
// В памяти: chatId -> [ messages ]
const chatHistory = new Map();

function getChatId(a, b) {
    return [a, b].sort().join('_');
}

wss.on('connection', (ws) => {
    let username = null;

    ws.on('message', (data) => {
        try {
            const msg = JSON.parse(data.toString());

            // 1. Регистрация или вход
            if (msg.type === 'auth') {
                const u = msg.username.toLowerCase();
                const p = msg.password;

                if (clients.has(u) && clients.get(u).password !== p) {
                    ws.send(JSON.stringify({ type: 'error', message: 'Неверный пароль' }));
                    return;
                }

                // Если аккаунта нет - создаём, если есть - входим
                clients.set(u, { password: p, ws: ws });
                username = u;
                
                ws.send(JSON.stringify({ type: 'auth_ok', username: u }));
                console.log(`[+] ${u} подключился`);
                broadcastOnlineList();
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

                if (!chatHistory.has(chatId)) chatHistory.set(chatId, []);
                chatHistory.get(chatId).push(messageData);

                // Отправляем получателю, если он онлайн
                const target = clients.get(msg.to.toLowerCase());
                if (target && target.ws.readyState === 1) {
                    target.ws.send(JSON.stringify({ type: 'message', ...messageData }));
                }

                // Отправляем копию отправителю
                ws.send(JSON.stringify({ type: 'message', ...messageData, echo: true }));
            }

            // 3. Запрос истории
            if (msg.type === 'history' && username) {
                const chatId = getChatId(username, msg.with.toLowerCase());
                const history = chatHistory.get(chatId) || [];
                ws.send(JSON.stringify({ type: 'history', messages: history }));
            }

            // 4. Список онлайн
            if (msg.type === 'get_online' && username) {
                const online = Array.from(clients.keys()).filter(u => u !== username);
                ws.send(JSON.stringify({ type: 'online_list', users: online }));
            }

        } catch (e) {
            console.error('Ошибка:', e);
        }
    });

    ws.on('close', () => {
        if (username) {
            clients.delete(username);
            console.log(`[-] ${username} оффлайн`);
            broadcastOnlineList();
        }
    });

    function broadcastOnlineList() {
        const online = Array.from(clients.keys());
        wss.clients.forEach(client => {
            if (client.readyState === 1) {
                client.send(JSON.stringify({ type: 'online_list', users: online }));
            }
        });
    }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
    console.log(`Сервер запущен на порту ${PORT}`);
});
