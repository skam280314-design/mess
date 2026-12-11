const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- БАЗА (JSON-файл; для большой нагрузки потом лучше SQLite/PostgreSQL)
let db = { users: {}, sessions: {}, messages: [] };
if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(DB_FILE, JSON.stringify(db), () => {}), 300);
}

const hashPass = (pass, salt) => crypto.scryptSync(pass, salt, 64).toString('hex');
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const isUpload = s => typeof s === 'string' && /^\/uploads\/[\w.-]+$/.test(s);
const SAFE_EXT = /^\.(png|jpe?g|gif|webp|mp4|webm|mov|mp3|m4a|ogg|wav|flac|aac|pdf|txt|zip)$/i;

// ---------- HTTP и загрузка файлов
const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads',
  (req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); },
  express.static(UPLOAD_DIR));

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      cb(null, crypto.randomBytes(12).toString('hex') + (SAFE_EXT.test(ext) ? ext : '.bin'));
    },
  }),
  limits: { fileSize: 100 * 1024 * 1024 },
});

app.post('/api/upload', (req, res) => {
  upload.single('file')(req, res, err => {
    if (err) return res.status(400).json({ error: 'Ошибка загрузки (максимум 100 МБ)' });
    if (!db.sessions[req.headers['x-token']]) {
      if (req.file) fs.unlink(req.file.path, () => {});
      return res.status(401).json({ error: 'Нет доступа' });
    }
    if (!req.file) return res.status(400).json({ error: 'Нет файла' });
    const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8').slice(0, 200);
    res.json({ url: '/uploads/' + req.file.filename, name, type: req.file.mimetype, size: req.file.size });
  });
});

// ---------- WebSocket
const server = http.createServer(app);
const wss = new WebSocketServer({ server });
const clients = new Map(); // ws -> username

const onlineSet = () => new Set(clients.values());
function sendWs(ws, data) { if (ws.readyState === 1) ws.send(JSON.stringify(data)); }
function sendToUser(username, data) {
  for (const [ws, u] of clients) if (u === username) sendWs(ws, data);
}
function publicUser(u, online) {
  return {
    username: u.username, name: u.name, bio: u.bio, avatar: u.avatar,
    music: u.music, verified: u.verified, online: online.has(u.username), lastSeen: u.lastSeen,
  };
}
function usersFor(me, online) {
  const last = {};
  for (let i = db.messages.length - 1; i >= 0; i--) {
    const m = db.messages[i];
    if (m.from !== me && m.to !== me) continue;
    const p = m.from === me ? m.to : m.from;
    if (!last[p]) last[p] = { text: m.text || '📎 Файл', time: m.time, fromMe: m.from === me };
  }
  return Object.values(db.users)
    .filter(u => u.username !== me)
    .map(u => ({ ...publicUser(u, online), last: last[u.username] || null }));
}
function broadcastUsers() {
  const online = onlineSet();
  for (const [ws, me] of clients) sendWs(ws, { type: 'users', users: usersFor(me, online) });
}
function profileChanged(u) {
  save();
  sendToUser(u.username, { type: 'me', user: publicUser(u, onlineSet()) });
  broadcastUsers();
}
function startSession(ws, u, token) {
  if (!token) {
    token = crypto.randomBytes(32).toString('hex');
    db.sessions[token] = u.username;
    save();
  }
  ws.token = token;
  clients.set(ws, u.username);
  sendWs(ws, { type: 'session', token, me: publicUser(u, onlineSet()) });
  broadcastUsers();
}
function login(ws, msg) {
  const username = String(msg.username || '').trim().toLowerCase().replace(/^@/, '');
  const password = String(msg.password || '');
  if (!/^[a-z0-9_]{3,32}$/.test(username))
    return sendWs(ws, { type: 'error', message: 'Юзернейм: 3–32 символа (a-z, 0-9, _)' });
  if (password.length < 4)
    return sendWs(ws, { type: 'error', message: 'Пароль — минимум 4 символа' });

  let u = db.users[username];
  if (!u) {
    const salt = crypto.randomBytes(16).toString('hex');
    u = db.users[username] = {
      username, salt, passHash: hashPass(password, salt),
      name: username, bio: '', avatar: null, music: [], verified: false,
      created: Date.now(), lastSeen: Date.now(),
    };
    save();
  } else if (!safeEq(u.passHash, hashPass(password, u.salt))) {
    return sendWs(ws, { type: 'error', message: 'Неверный пароль' });
  }
  startSession(ws, u);
}

function handle(ws, msg) {
  if (msg.type === 'login') return login(ws, msg);
  if (msg.type === 'auth') {
    const username = db.sessions[msg.token];
    if (!username || !db.users[username]) return sendWs(ws, { type: 'auth_failed' });
    return startSession(ws, db.users[username], msg.token);
  }

  const me = clients.get(ws);
  if (!me) return;
  const user = db.users[me];

  switch (msg.type) {
    case 'history': {
      const w = String(msg.with);
      const list = db.messages
        .filter(m => (m.from === me && m.to === w) || (m.from === w && m.to === me))
        .slice(-300);
      sendWs(ws, { type: 'history', with: w, messages: list });
      break;
    }
    case 'send': {
      const to = String(msg.to);
      if (!db.users[to]) break;
      const text = String(msg.text || '').trim().slice(0, 4000);
      let file = null;
      if (msg.file && isUpload(msg.file.url)) {
        file = {
          url: msg.file.url,
          name: String(msg.file.name || 'file').slice(0, 200),
          type: String(msg.file.type || ''),
          size: Number(msg.file.size) || 0,
        };
      }
      if (!text && !file) break;
      const m = { id: crypto.randomUUID(), from: me, to, text, file, time: Date.now() };
      db.messages.push(m);
      save();
      sendToUser(me, { type: 'message', msg: m });
      if (to !== me) sendToUser(to, { type: 'message', msg: m });
      broadcastUsers();
      break;
    }
    case 'typing': {
      const to = String(msg.to);
      if (db.users[to]) sendToUser(to, { type: 'typing', from: me });
      break;
    }
    case 'save_profile': {
      user.name = String(msg.name || '').trim().slice(0, 64) || user.username;
      user.bio = String(msg.bio || '').trim().slice(0, 200);
      if ('avatar' in msg) user.avatar = isUpload(msg.avatar) ? msg.avatar : null;
      return profileChanged(user);
    }
    case 'add_track': {
      if (!isUpload(msg.url) || user.music.length >= 100) break;
      user.music.push({
        id: crypto.randomUUID(),
        url: msg.url,
        title: String(msg.title || '').trim().slice(0, 100) || 'Без названия',
        artist: String(msg.artist || '').trim().slice(0, 100),
        cover: isUpload(msg.cover) ? msg.cover : null,
      });
      return profileChanged(user);
    }
    case 'remove_track': {
      user.music = user.music.filter(t => t.id !== msg.id);
      return profileChanged(user);
    }
    case 'logout': {
      delete db.sessions[ws.token];
      save();
      ws.close();
      break;
    }
  }
}

wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    try { handle(ws, msg); } catch (e) { console.error(e); }
  });
  ws.on('close', () => {
    const name = clients.get(ws);
    clients.delete(ws);
    if (name && !new Set(clients.values()).has(name)) {
      db.users[name].lastSeen = Date.now();
      save();
    }
    broadcastUsers();
  });
});

server.listen(PORT, () => console.log(`Квантограм запущен: http://localhost:${PORT}`));
