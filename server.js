const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const UPL = path.join(ROOT, 'uploads');
const DB_FILE = path.join(ROOT, 'db.json');

fs.mkdirSync(PUB, { recursive: true });
fs.mkdirSync(UPL, { recursive: true });

let db = { users: {}, tokens: {}, messages: [] };
if (fs.existsSync(DB_FILE)) {
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { console.error('db parse error', e); }
}
db.users ||= {};
db.tokens ||= {};
db.messages ||= [];

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(DB_FILE, JSON.stringify(db, null, 2), err => { if (err) console.error('save', err); });
  }, 200);
}

const hash = p => crypto.createHash('sha256').update(String(p)).digest('hex');
const uid = () => crypto.randomBytes(8).toString('hex');

function publicUser(u) {
  return {
    username: u.username,
    name: u.name || u.username,
    bio: u.bio || '',
    avatar: u.avatar || '',
    tracks: u.tracks || [],
    online: !!(u.ws && u.ws.readyState === 1),
    lastSeen: u.lastSeen || 0
  };
}

function getUser(username) {
  return db.users[username] || null;
}

function sendWS(ws, obj) {
  if (ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify(obj)); } catch (e) {}
  }
}

function broadcastPresence() {
  const users = Object.values(db.users).map(publicUser);
  for (const u of Object.values(db.users)) sendWS(u.ws, { type: 'presence', users });
}

function broadcastMsg(m) {
  const a = getUser(m.from), b = getUser(m.to);
  sendWS(a && a.ws, { type: 'updated', msg: m });
  sendWS(b && b.ws, { type: 'updated', msg: m });
}

const upload = multer({
  dest: UPL,
  limits: { fileSize: 60 * 1024 * 1024 }
});

app.use(express.json({ limit: '2mb' }));
app.use('/uploads', express.static(UPL, { maxAge: '7d' }));
app.use(express.static(PUB));

function auth(req, res, next) {
  const token = req.headers['x-token'] || req.query.token;
  const username = token && db.tokens[token];
  if (!username || !db.users[username]) return res.status(401).json({ error: 'unauthorized' });
  req.token = token;
  req.username = username;
  req.user = db.users[username];
  next();
}

// --- Auth ---
app.post('/api/login', (req, res) => {
  const body = req.body || {};
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!/^[a-z0-9_]{3,32}$/.test(username)) return res.status(400).json({ error: 'Юзернейм: 3–32 символа, латиница, цифры и _' });
  if (password.length < 4) return res.status(400).json({ error: 'Пароль короче 4 символов' });

  let u = db.users[username];
  let created = false;
  if (!u) {
    u = db.users[username] = {
      username,
      pass: hash(password),
      name: username,
      bio: '',
      avatar: '',
      tracks: [],
      lastSeen: 0,
      ws: null
    };
    created = true;
  } else if (u.pass !== hash(password)) {
    return res.status(401).json({ error: 'Неверный пароль' });
  }
  const token = crypto.randomBytes(24).toString('hex');
  db.tokens[token] = username;
  save();
  res.json({ token, me: publicUser(u), created });
});

app.post('/api/logout', auth, (req, res) => {
  delete db.tokens[req.token];
  save();
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => {
  res.json(publicUser(req.user));
});

app.get('/api/users', auth, (req, res) => {
  res.json(Object.values(db.users).map(publicUser));
});

app.get('/api/history/:username', auth, (req, res) => {
  const me = req.username;
  const other = req.params.username;
  if (!db.users[other]) return res.status(404).json({ error: 'not found' });
  const list = db.messages
    .filter(m => (m.from === me && m.to === other) || (m.from === other && m.to === me))
    .map(m => ({ ...m, read: m.from === me ? !!m.read : true }));
  res.json(list);
});

app.post('/api/profile', auth, (req, res) => {
  const u = req.user;
  const b = req.body || {};
  if (typeof b.name === 'string') u.name = b.name.slice(0, 64);
  if (typeof b.bio === 'string') u.bio = b.bio.slice(0, 200);
  if (typeof b.avatar === 'string') u.avatar = b.avatar;
  save();
  broadcastPresence();
  res.json(publicUser(u));
});

app.post('/api/tracks', auth, (req, res) => {
  const u = req.user;
  const b = req.body || {};
  if (!b.url) return res.status(400).json({ error: 'no url' });
  const track = {
    id: uid(),
    url: String(b.url),
    title: String(b.title || 'Трек').slice(0, 120),
    artist: String(b.artist || u.name || u.username).slice(0, 120),
    cover: String(b.cover || '')
  };
  u.tracks = u.tracks || [];
  u.tracks.push(track);
  save();
  broadcastPresence();
  res.json(track);
});

app.delete('/api/tracks/:id', auth, (req, res) => {
  const u = req.user;
  u.tracks = (u.tracks || []).filter(t => t.id !== req.params.id);
  save();
  broadcastPresence();
  res.json({ ok: true });
});

app.post('/api/upload', auth, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no file' });
  const ext = (path.extname(req.file.originalname) || '').toLowerCase().slice(0, 10);
  const safeExt = /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : '';
  const name = req.file.filename + safeExt;
  fs.renameSync(req.file.path, path.join(UPL, name));
  res.json({ url: '/uploads/' + name, name: req.file.originalname || 'file' });
});

// --- WebSocket ---
wss.on('connection', (ws, req) => {
  let token = '';
  let username = '';
  try {
    const url = new URL(req.url, 'http://localhost');
    token = url.searchParams.get('token') || '';
    username = db.tokens[token] || '';
  } catch (e) {}

  if (!username || !db.users[username]) {
    try { ws.close(4001, 'auth'); } catch (e) {}
    return;
  }

  const u = db.users[username];
  u.ws = ws;
  u.lastSeen = Date.now();
  save();
  broadcastPresence();

  ws.on('message', raw => {
    let d;
    try { d = JSON.parse(raw.toString()); } catch (e) { return; }

    switch (d.type) {
      case 'send': {
        const to = String(d.to || '');
        if (!db.users[to]) return;
        const msg = {
          id: uid(),
          from: username,
          to,
          text: String(d.text || '').slice(0, 4000),
          file: d.file || null,
          time: Date.now(),
          read: false,
          deleted: false,
          edited: false
        };
        db.messages.push(msg);
        save();
        sendWS(u.ws, { type: 'message', msg });
        const rec = db.users[to];
        sendWS(rec.ws, { type: 'message', msg });
        break;
      }
      case 'read': {
        const other = String(d.with || '');
        const ids = [];
        for (const m of db.messages) {
          if (m.from === other && m.to === username && !m.read) {
            m.read = true;
            ids.push(m.id);
          }
        }
        if (ids.length) {
          save();
          const rec = db.users[other];
          sendWS(rec && rec.ws, { type: 'read', by: username, ids });
          sendWS(u.ws, { type: 'read', by: username, ids });
        }
        break;
      }
      case 'edit': {
        const m = db.messages.find(x => x.id === d.id && x.from === username && !x.deleted);
        if (!m) return;
        m.text = String(d.text || '').slice(0, 4000);
        m.edited = true;
        save();
        broadcastMsg(m);
        break;
      }
      case 'delete': {
        const m = db.messages.find(x => x.id === d.id && x.from === username);
        if (!m) return;
        m.deleted = true;
        m.text = '';
        m.file = null;
        save();
        broadcastMsg(m);
        break;
      }
      case 'typing': {
        const rec = db.users[d.to];
        sendWS(rec && rec.ws, { type: 'typing', from: username });
        break;
      }
    }
  });

  ws.on('close', () => {
    u.ws = null;
    u.lastSeen = Date.now();
    save();
    broadcastPresence();
  });

  ws.on('error', () => {});
});

// --- Запуск ---
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Квантограм запущен: http://localhost:${PORT}`);
});
