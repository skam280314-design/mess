const express = require('express');
const { createServer } = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const crypto = require('crypto');

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

const DATA_FILE = path.join(__dirname, 'data.json');
const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR);

app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(UPLOAD_DIR));

// Multer
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, crypto.randomBytes(12).toString('hex') + ext);
  }
});
const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } });

app.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file' });
  res.json({
    url: '/uploads/' + req.file.filename,
    name: req.file.originalname,
    type: req.file.mimetype,
    size: req.file.size
  });
});

// База
let usersDb = {};
let historyDb = {};
let profilesDb = {};

if (fs.existsSync(DATA_FILE)) {
  try {
    const p = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    usersDb = p.users || {};
    historyDb = p.history || {};
    profilesDb = p.profiles || {};
  } catch(e) {}
}

function saveData() {
  fs.writeFileSync(DATA_FILE, JSON.stringify({
    users: usersDb,
    history: historyDb,
    profiles: profilesDb
  }, null, 2));
}

const activeSockets = new Map();

function getChatId(a, b) { return [a, b].sort().join('_'); }

function broadcastOnline() {
  const online = Array.from(activeSockets.keys());
  const payload = JSON.stringify({ type: 'online', users: online });
  activeSockets.forEach(ws => { if (ws.readyState === 1) ws.send(payload); });
}

wss.on('connection', (ws) => {
  let username = null;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());

      if (msg.type === 'auth') {
        const u = msg.username.toLowerCase().trim();
        const p = msg.password;
        if (!u || !p) return ws.send(JSON.stringify({ type: 'error', message: 'Заполните поля' }));
        if (usersDb[u]) {
          if (usersDb[u] !== p) return ws.send(JSON.stringify({ type: 'error', message: 'Неверный пароль' }));
        } else {
          usersDb[u] = p;
          profilesDb[u] = { name: u, bio: '', avatar: '', status: 'online' };
          saveData();
        }
        if (activeSockets.has(u)) {
          const old = activeSockets.get(u);
          if (old !== ws) old.close();
        }
        username = u;
        activeSockets.set(u, ws);
        ws.send(JSON.stringify({ type: 'auth_ok', username: u, profile: profilesDb[u] || {} }));
        broadcastOnline();
        return;
      }

      if (msg.type === 'message' && username) {
        const to = msg.to.toLowerCase();
        const chatId = getChatId(username, to);
        const msgData = {
          from: username,
          to, text: msg.text || '',
          file: msg.file || null,
          time: Date.now()
        };
        if (!historyDb[chatId]) historyDb[chatId] = [];
        historyDb[chatId].push(msgData);
        saveData();
        const targetWs = activeSockets.get(to);
        if (targetWs && targetWs.readyState === 1) {
          targetWs.send(JSON.stringify({ type: 'message', ...msgData }));
        }
        ws.send(JSON.stringify({ type: 'message', ...msgData, echo: true }));
        return;
      }

      if (msg.type === 'get_history' && username) {
        const to = msg.with.toLowerCase();
        const chatId = getChatId(username, to);
        ws.send(JSON.stringify({ type: 'history', messages: historyDb[chatId] || [] }));
        return;
      }

      if (msg.type === 'get_profile' && username) {
        const target = msg.username.toLowerCase();
        ws.send(JSON.stringify({ type: 'profile', username: target, profile: profilesDb[target] || { name: target } }));
        return;
      }

      if (msg.type === 'save_profile' && username) {
        profilesDb[username] = { ...profilesDb[username], ...msg.profile };
        saveData();
        ws.send(JSON.stringify({ type: 'profile_saved', profile: profilesDb[username] }));
        return;
      }

      if (msg.type === 'delete_msg' && username) {
        const to = msg.to.toLowerCase();
        const chatId = getChatId(username, to);
        if (historyDb[chatId]) {
          historyDb[chatId] = historyDb[chatId].filter(m => m.time !== msg.time);
          saveData();
          const targetWs = activeSockets.get(to);
          if (targetWs && targetWs.readyState === 1) {
            targetWs.send(JSON.stringify({ type: 'delete_msg', time: msg.time }));
          }
          ws.send(JSON.stringify({ type: 'delete_msg', time: msg.time }));
        }
        return;
      }

    } catch(e) { console.error('Parse error:', e); }
  });

  ws.on('close', () => {
    if (username && activeSockets.get(username) === ws) {
      activeSockets.delete(username);
      broadcastOnline();
    }
  });
});

setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => console.log('Server on port ' + PORT));
