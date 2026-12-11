const COLORS = ["#e17076","#7bc862","#e5ca77","#65aadd","#a695e7","#ee7aae","#6ec9cb","#faa774"];
const $ = id => document.getElementById(id);
let socket;
let state = { username: null, activeChat: null, onlineUsers: [], profile: {} };
let reconnectTimer = null;

function esc(s){ return String(s||"").replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function colorFor(u){ let i=0; for(const ch of u) i+=ch.charCodeAt(0); return COLORS[i % COLORS.length]; }
function initial(name){ return (name||"?").trim().charAt(0).toUpperCase(); }
function hm(t){ const d=new Date(t||Date.now()); return d.getHours()+":"+String(d.getMinutes()).padStart(2,"0"); }
function fmtSize(n){ return n > 1048576 ? (n/1048576).toFixed(1)+" МБ" : Math.max(1, Math.round(n/1024))+" КБ"; }

function connect() {
  if (socket && socket.readyState === 1) return;
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  socket = new WebSocket(proto + location.host);
  socket.onopen = () => {
    const saved = localStorage.getItem("kv_auth");
    if (saved) {
      try {
        const data = JSON.parse(saved);
        socket.send(JSON.stringify({ type: 'auth', username: data.username, password: data.password }));
      } catch(e) {}
    }
  };
  socket.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.type === 'auth_ok') {
      state.username = msg.username;
      state.profile = msg.profile || {};
      $("auth").hidden = true;
      $("app").hidden = false;
      $("meName").textContent = "@" + state.username;
      $("meUser").textContent = "в сети";
      $("meAv").textContent = initial(state.username);
      $("meAv").style.background = colorFor(state.username);
      $("pNameInput").value = state.profile.name || state.username;
      $("pBioInput").value = state.profile.bio || "";
    }
    if (msg.type === 'error') {
      $("aErr").textContent = msg.message;
      localStorage.removeItem("kv_auth");
    }
    if (msg.type === 'online') {
      state.onlineUsers = msg.users.filter(u => u !== state.username);
      renderList();
    }
    if (msg.type === 'message') {
      if (state.activeChat && (msg.from === state.activeChat || msg.to === state.activeChat)) {
        addMessageToChat(msg);
      }
      renderList();
    }
    if (msg.type === 'history') {
      const container = $("msgs");
      container.innerHTML = "";
      if (msg.messages.length === 0) {
        container.innerHTML = '<div style="margin:auto;color:var(--sub)">Сообщений пока нет</div>';
      } else {
        msg.messages.forEach(m => addMessageToChat(m));
      }
    }
    if (msg.type === 'profile') {
      $("pAv").textContent = initial(msg.profile.name || msg.username);
      $("pAv").style.background = colorFor(msg.username);
      $("pName").textContent = msg.profile.name || msg.username;
      $("pUser").textContent = "@" + msg.username;
      $("pStatus").textContent = state.onlineUsers.includes(msg.username) ? "онлайн" : "не в сети";
      $("pBio").textContent = msg.profile.bio || "";
      $("profileModal").hidden = false;
    }
    if (msg.type === 'profile_saved') {
      state.profile = msg.profile;
      $("meName").textContent = "@" + (msg.profile.name || state.username);
    }
    if (msg.type === 'delete_msg') {
      const container = $("msgs");
      const elems = container.querySelectorAll(".m");
      if (elems.length) {
        // Просто перезапрашиваем историю
        if (state.activeChat) socket.send(JSON.stringify({ type: 'get_history', with: state.activeChat }));
      }
    }
  };
  socket.onclose = () => {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 2000);
  };
}

$("aBtn").onclick = () => {
  const u = $("aUser").value.trim().replace(/^@/, '').toLowerCase();
  const p = $("aPass").value;
  if (!u || !p) { $("aErr").textContent = "Заполните все поля"; return; }
  if (u.length < 3) { $("aErr").textContent = "Юзернейм минимум 3 символа"; return; }
  localStorage.setItem("kv_auth", JSON.stringify({ username: u, password: p }));
  if (socket && socket.readyState === 1) {
    socket.send(JSON.stringify({ type: 'auth', username: u, password: p }));
  } else {
    $("aErr").textContent = "Нет соединения с сервером...";
    connect();
  }
};

function renderList() {
  const list = $("list");
  const q = $("q").value.toLowerCase().trim();
  let html = "";
  state.onlineUsers.forEach(u => {
    if (q && !u.includes(q)) return;
    const active = state.activeChat === u;
    html += `<div class="item ${active?'on':''}" data-u="${u}">
      <div class="av" style="background:${colorFor(u)}">${esc(initial(u))}</div>
      <div class="mid"><div class="nm">@${esc(u)}</div><div class="sub">онлайн</div></div>
    </div>`;
  });
  list.innerHTML = html || `<div style="padding:20px;text-align:center;color:var(--sub);font-size:14px">Никого нет онлайн</div>`;
  list.querySelectorAll(".item").forEach(el => {
    el.onclick = () => openChat(el.dataset.u);
  });
}

function openChat(username) {
  state.activeChat = username;
  $("app").classList.add("open");
  $("head").hidden = false;
  $("bar").hidden = false;
  $("hav").style.background = colorFor(username);
  $("hav").textContent = initial(username);
  $("hnm").textContent = "@" + username;
  $("hst").textContent = "онлайн";
  socket.send(JSON.stringify({ type: 'get_history', with: username }));
  renderList();
  $("inp").focus();
}

function addMessageToChat(msg) {
  const container = $("msgs");
  if (container.querySelector("div[style*='margin:auto']")) container.innerHTML = "";
  const mine = msg.from === state.username;
  const div = document.createElement("div");
  div.className = "m " + (mine ? "o" : "i");
  let body = "";
  if (msg.file) {
    const f = msg.file;
    if (f.type.startsWith('image/')) {
      body += `<img src="${f.url}" data-full="${f.url}" onclick="showImage(this)">`;
    } else if (f.type.startsWith('video/')) {
      body += `<video src="${f.url}" controls onclick="showVideo(this)"></video>`;
    } else if (f.type.startsWith('audio/')) {
      body += `<audio src="${f.url}" controls></audio>`;
    } else {
      body += `<a class="file" href="${f.url}" download="${esc(f.name)}" target="_blank">
        <div class="fi">📄</div>
        <div><div style="font-weight:500">${esc(f.name)}</div><div style="font-size:12px;color:var(--sub)">${fmtSize(f.size)}</div></div>
      </a>`;
    }
  }
  if (msg.text) body += esc(msg.text);
  body += `<small>${hm(msg.time)}</small>`;
  div.innerHTML = body;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

window.showImage = function(img) {
  $("vImg").src = img.dataset.full;
  $("vImg").hidden = false;
  $("vVid").hidden = true;
  $("viewer").hidden = false;
};
window.showVideo = function(vid) {
  $("vVid").src = vid.src;
  $("vVid").hidden = false;
  $("vImg").hidden = true;
  $("viewer").hidden = false;
};

$("go").onclick = () => {
  const v = $("inp").value.trim();
  if (!v || !state.activeChat) return;
  $("inp").value = "";
  $("inp").style.height = "auto";
  socket.send(JSON.stringify({ type: 'message', to: state.activeChat, text: v }));
};
$("inp").addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("go").click(); }
});
$("inp").addEventListener("input", function() {
  this.style.height = "auto";
  this.style.height = Math.min(this.scrollHeight, 140) + "px";
});

$("attachBtn").onclick = () => $("fileInput").click();
$("fileInput").onchange = async function() {
  const f = this.files[0];
  if (!f || !state.activeChat) return;
  this.value = "";
  const fd = new FormData();
  fd.append('file', f);
  try {
    const res = await fetch('/upload', { method: 'POST', body: fd });
    const data = await res.json();
    socket.send(JSON.stringify({ type: 'message', to: state.activeChat, text: '', file: data }));
  } catch(e) {
    alert('Ошибка загрузки файла');
  }
};

$("back").onclick = () => {
  $("app").classList.remove("open");
  state.activeChat = null;
  renderList();
  $("msgs").innerHTML = '<div style="margin:auto;color:var(--sub)">Выберите, кому написать</div>';
};

$("headInfo").onclick = () => {
  if (!state.activeChat) return;
  socket.send(JSON.stringify({ type: 'get_profile', username: state.activeChat }));
};

$("pclose").onclick = () => $("profileModal").hidden = true;
$("profileModal").onclick = e => { if (e.target === $("profileModal")) $("profileModal").hidden = true; };

$("vclose").onclick = () => { $("viewer").hidden = true; $("vImg").src=""; $("vVid").src=""; };
$("viewer").onclick = e => { if (e.target === $("viewer")) $("vclose").click(); };

$("gear").onclick = () => $("set").hidden = false;
$("sclose").onclick = () => $("set").hidden = true;
$("set").onclick = e => { if (e.target === $("set")) $("set").hidden = true; };

$("saveProfileBtn").onclick = () => {
  const profile = {
    name: $("pNameInput").value.trim() || state.username,
    bio: $("pBioInput").value.trim()
  };
  socket.send(JSON.stringify({ type: 'save_profile', profile }));
};

$("sth").onchange = () => {
  const t = $("sth").value;
  if (t) document.documentElement.setAttribute("data-theme", t);
  else document.documentElement.removeAttribute("data-theme");
  localStorage.setItem("kv_theme", t);
};
const savedTheme = localStorage.getItem("kv_theme");
if (savedTheme) { $("sth").value = savedTheme; if (savedTheme) document.documentElement.setAttribute("data-theme", savedTheme); }

$("sfs").onchange = () => {
  const fs = $("sfs").value;
  document.documentElement.style.setProperty("--fs", fs + "px");
  localStorage.setItem("kv_fs", fs);
};
const savedFs = localStorage.getItem("kv_fs");
if (savedFs) { $("sfs").value = savedFs; document.documentElement.style.setProperty("--fs", savedFs + "px"); }

$("logoutBtn").onclick = () => {
  localStorage.removeItem("kv_auth");
  if (socket) socket.close();
  $("set").hidden = true;
  $("app").hidden = true;
  $("auth").hidden = false;
  state.username = null;
  state.activeChat = null;
  $("aUser").value = "";
  $("aPass").value = "";
  $("aErr").textContent = "";
};

$("q").addEventListener("input", renderList);

connect();
setInterval(() => { if (socket && socket.readyState !== 1) connect(); }, 5000);
