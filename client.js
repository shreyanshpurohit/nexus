/* =============================================
   NEXUS client.js — Real WebSocket communication
   ============================================= */
'use strict';

// ─── STATE ─────────────────────────────────────
let ws = null;
let ME = null;   // { id, callsign, location, status, color }
let selectedStatus = 'safe';
let selectedPriority = 'info';
let activeChannel = 'general';
let activeDM = null;        // contact id
let dmMessages = {};        // contactId -> [{...}]
let dmUnread   = {};        // contactId -> count
let onlineUsers= {};        // id -> user
let channelUnread = {};     // channelId -> count
let typingTimers = {};
let allBroadcasts = [];
let bcFilter = 'all';

const CHANNELS = [
  { id: 'general',   label: 'general',   desc: 'Open mesh — everyone' },
  { id: 'emergency', label: 'emergency', desc: 'Life-threatening situations' },
  { id: 'resources', label: 'resources', desc: 'Food, water, shelter' },
  { id: 'intel',     label: 'intel',     desc: 'Observations & intelligence' },
];

const STATUS_COLORS = { safe:'#39ff14', help:'#ff2442', moving:'#ffb300', relay:'#00e5ff' };
const STATUS_LABELS = { safe:'SAFE', help:'NEED HELP', moving:'MOVING', relay:'RELAY NODE' };

// ─── GRID CANVAS (JOIN SCREEN) ─────────────────
(function initGrid() {
  const canvas = document.getElementById('grid-canvas');
  const ctx = canvas.getContext('2d');
  let w, h;
  const dots = [];

  function resize() {
    w = canvas.width  = canvas.offsetWidth;
    h = canvas.height = canvas.offsetHeight;
  }
  resize();
  window.addEventListener('resize', resize);

  // Sparse moving particles
  for (let i = 0; i < 60; i++) {
    dots.push({
      x: Math.random() * 1000,
      y: Math.random() * 1000,
      vx: (Math.random()-0.5)*0.3,
      vy: (Math.random()-0.5)*0.3,
    });
  }

  function draw() {
    ctx.clearRect(0,0,w,h);

    // Grid lines
    ctx.strokeStyle = 'rgba(57,255,20,0.04)';
    ctx.lineWidth = 1;
    const step = 48;
    for (let x = 0; x < w; x += step) { ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,h); ctx.stroke(); }
    for (let y = 0; y < h; y += step) { ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(w,y); ctx.stroke(); }

    // Dots and connections
    dots.forEach(d => {
      d.x = (d.x + d.vx + 2000) % 2000;
      d.y = (d.y + d.vy + 2000) % 2000;
    });
    const visible = dots.map(d => ({ x: d.x % w, y: d.y % h, vx: d.vx, vy: d.vy }));
    visible.forEach((a, i) => {
      visible.forEach((b, j) => {
        if (j <= i) return;
        const dist = Math.hypot(a.x-b.x, a.y-b.y);
        if (dist < 100) {
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.strokeStyle = `rgba(57,255,20,${(1-dist/100)*0.12})`;
          ctx.stroke();
        }
      });
      ctx.beginPath();
      ctx.arc(a.x, a.y, 1.5, 0, Math.PI*2);
      ctx.fillStyle = 'rgba(57,255,20,0.25)';
      ctx.fill();
    });

    requestAnimationFrame(draw);
  }
  draw();
})();

// ─── STATUS PICKER (JOIN) ──────────────────────
document.querySelectorAll('#status-picker .sp-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#status-picker .sp-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    selectedStatus = btn.dataset.s;
  });
});

// ─── CONNECT WEBSOCKET ─────────────────────────
const WS_URL = `ws://${location.hostname}:${location.port}`;

function connectWS() {
  try {
    ws = new WebSocket(WS_URL);
  } catch(e) {
    setWsStatus('error');
    return;
  }

  ws.addEventListener('open', () => {
    setWsStatus('connected');
    document.getElementById('join-btn').disabled = false;
  });

  ws.addEventListener('message', ({ data }) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    handleServerMsg(msg);
  });

  ws.addEventListener('close', () => {
    setWsStatus('disconnected');
    document.getElementById('ci-dot')?.classList.remove('online');
    document.getElementById('ci-text').textContent = 'RECONNECTING...';
    setTimeout(connectWS, 3000);
  });

  ws.addEventListener('error', () => setWsStatus('error'));
}

function setWsStatus(s) {
  const dot = document.querySelector('.sb-dot');
  const txt = document.getElementById('ws-status-text');
  if (!dot || !txt) return;
  if (s === 'connected') {
    dot.classList.add('connected');
    txt.textContent = 'Mesh connection established — ready to join';
    document.getElementById('join-btn').disabled = false;
  } else if (s === 'error' || s === 'disconnected') {
    dot.classList.remove('connected');
    txt.textContent = 'Connecting to mesh...';
    document.getElementById('join-btn').disabled = true;
  }
}

connectWS();

// ─── SERVER MESSAGE HANDLER ────────────────────
function handleServerMsg(msg) {
  switch(msg.type) {

    case 'welcome': {
      ME = msg.you;
      // Populate online
      onlineUsers = {};
      msg.online.forEach(u => { onlineUsers[u.id] = u; });
      // Populate channel history
      Object.entries(msg.channels).forEach(([chId, msgs]) => {
        msgs.forEach(m => appendChannelMessage(m, false));
      });
      // Broadcasts
      allBroadcasts = msg.broadcasts || [];
      renderBroadcasts();
      // Render online
      renderOnline();
      // Show app
      launchApp();
      break;
    }

    case 'channel_msg': {
      appendChannelMessage(msg.msg, true);
      break;
    }

    case 'direct_msg': {
      const m = msg.msg;
      const peerId = m.fromId === ME.id ? m.toId : m.fromId;
      if (!dmMessages[peerId]) dmMessages[peerId] = [];
      dmMessages[peerId].push(m);
      if (activeDM === peerId) {
        appendDMMessage(m);
      } else {
        // unread
        if (m.fromId !== ME.id) {
          dmUnread[peerId] = (dmUnread[peerId]||0) + 1;
          updateDMBadge();
          const peer = onlineUsers[peerId];
          toast(`📩 ${peer ? peer.callsign : 'Someone'}: ${m.text.slice(0,50)}`);
        }
      }
      renderDMContacts();
      break;
    }

    case 'broadcast': {
      allBroadcasts.unshift(msg.msg);
      renderBroadcasts();
      updateBCBadge();
      toast(`📡 ${msg.msg.callsign}: ${msg.msg.title}`, msg.msg.priority === 'critical' ? 'error' : 'normal');
      break;
    }

    case 'user_joined': {
      const u = msg.user;
      onlineUsers[u.id] = u;
      renderOnline();
      renderDMContacts();
      systemMsg(`${u.callsign} joined the mesh`, activeChannel);
      break;
    }

    case 'user_left': {
      const u = onlineUsers[msg.userId];
      if (u) {
        systemMsg(`${u.callsign} disconnected`, activeChannel);
        delete onlineUsers[msg.userId];
        renderOnline();
        renderDMContacts();
      }
      break;
    }

    case 'online_update': {
      onlineUsers = {};
      msg.online.forEach(u => { onlineUsers[u.id] = u; });
      renderOnline();
      renderDMContacts();
      break;
    }

    case 'typing': {
      if (msg.channel !== activeChannel) return;
      const bar = document.getElementById('typing-bar');
      if (!bar) return;
      if (typingTimers[msg.callsign]) clearTimeout(typingTimers[msg.callsign]);
      bar.textContent = `${msg.callsign} is typing...`;
      typingTimers[msg.callsign] = setTimeout(() => {
        bar.textContent = '';
      }, 2500);
      break;
    }

    case 'beacon': {
      const b = msg.from;
      const note = msg.note ? ` — "${msg.note}"` : '';
      toast(`📍 ${b.callsign} (${b.location}): ${STATUS_LABELS[b.status]}${note}`);
      break;
    }
  }
}

// ─── JOIN NETWORK ──────────────────────────────
function joinNetwork() {
  const callsign = document.getElementById('j-callsign').value.trim() || `NODE-${Math.floor(Math.random()*9999)}`;
  const location  = document.getElementById('j-location').value.trim()  || 'Unknown Location';

  send({ type:'join', callsign, location, status: selectedStatus });
}

function launchApp() {
  document.getElementById('join-screen').style.display = 'none';
  const app = document.getElementById('app');
  app.classList.remove('hidden');

  // Topbar
  document.getElementById('tb-callsign').textContent = ME.callsign;
  document.getElementById('tb-location').textContent = '· ' + (ME.location || '');
  document.getElementById('ci-dot').classList.add('online');
  document.getElementById('ci-text').textContent = 'ONLINE';

  // Status card
  document.getElementById('csc-callsign').textContent = ME.callsign;
  document.getElementById('csc-location').textContent = ME.location;
  updateStatusCard();

  // Channel buttons
  buildChannelButtons();
  switchChannel('general');

  // Node key display
  updateStatusToggle();
}

// ─── CHANNELS ──────────────────────────────────
function buildChannelButtons() {
  const el = document.getElementById('ch-buttons');
  el.innerHTML = CHANNELS.map(ch =>
    `<button class="ch-btn ${ch.id === activeChannel ? 'active' : ''}"
             data-ch="${ch.id}"
             onclick="switchChannel('${ch.id}')">
       ${ch.label}
       <span class="ch-unread hidden" id="unread-${ch.id}"></span>
     </button>`
  ).join('');
}

function switchChannel(id) {
  activeChannel = id;
  const ch = CHANNELS.find(c => c.id === id);

  document.querySelectorAll('.ch-btn').forEach(b => b.classList.toggle('active', b.dataset.ch === id));
  document.getElementById('ch-name').textContent = ch ? ch.id : id;

  // Clear unread
  channelUnread[id] = 0;
  const badge = document.getElementById('unread-' + id);
  if (badge) badge.classList.add('hidden');

  // Render messages
  const msgsEl = document.getElementById('messages');
  msgsEl.innerHTML = '';
  // Re-render from channelMessages store
  (window._chanMsgs?.[id] || []).forEach(m => renderMsgIntoEl(m, msgsEl, false));
  msgsEl.scrollTop = msgsEl.scrollHeight;

  // Update placeholder
  const input = document.getElementById('msg-input');
  if (input) input.placeholder = `Message #${id}  —  Enter to send`;

  // Member count hint
  const onlineCount = Object.keys(onlineUsers).length + 1;
  document.getElementById('ch-member-count').textContent = `${onlineCount} connected`;

  // Typing
  document.getElementById('typing-bar').textContent = '';
}

// Message stores
window._chanMsgs = {};
window._sysShown = {};

function appendChannelMessage(m, live) {
  if (!window._chanMsgs[m.channel]) window._chanMsgs[m.channel] = [];
  window._chanMsgs[m.channel].push(m);

  if (m.channel === activeChannel) {
    const el = document.getElementById('messages');
    renderMsgIntoEl(m, el, live);
    el.scrollTop = el.scrollHeight;
  } else if (live && m.senderId !== ME?.id) {
    channelUnread[m.channel] = (channelUnread[m.channel]||0) + 1;
    const badge = document.getElementById('unread-' + m.channel);
    if (badge) { badge.textContent = channelUnread[m.channel]; badge.classList.remove('hidden'); }
  }
}

function renderMsgIntoEl(m, el, animate) {
  const isOwn = m.senderId === ME?.id;
  const msgs = el.querySelectorAll('.msg-group');
  const last = msgs[msgs.length - 1];
  const lastCallsign = last?.dataset.sender;

  const time = new Date(m.ts).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });

  if (lastCallsign === m.senderId) {
    // Append to group
    const lineEl = document.createElement('div');
    lineEl.className = 'msg-line' + (isOwn ? ' own-msg' : '');
    lineEl.textContent = m.text;
    last.appendChild(lineEl);
  } else {
    const group = document.createElement('div');
    group.className = 'msg-group';
    group.dataset.sender = m.senderId;
    if (animate) group.style.animation = 'slide-in 0.2s ease';

    group.innerHTML = `
      <div class="msg-group-header">
        <span class="msg-callsign" style="color:${m.color || '#d4d4d4'}">${m.callsign}</span>
        <span class="msg-time">${time}</span>
      </div>
    `;
    const lineEl = document.createElement('div');
    lineEl.className = 'msg-line' + (isOwn ? ' own-msg' : '');
    lineEl.textContent = m.text;
    group.appendChild(lineEl);
    el.appendChild(group);
  }
}

function systemMsg(text, channel) {
  if (!window._chanMsgs[channel]) window._chanMsgs[channel] = [];
  if (channel === activeChannel) {
    const el = document.getElementById('messages');
    const div = document.createElement('div');
    div.className = 'sys-msg';
    div.textContent = text;
    el.appendChild(div);
    el.scrollTop = el.scrollHeight;
  }
}

// ─── SEND MESSAGE ──────────────────────────────
function sendMsg() {
  const input = document.getElementById('msg-input');
  const text = input.value.trim();
  if (!text || !ME) return;
  input.value = '';
  send({ type: 'channel_msg', channel: activeChannel, text });
}

document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && document.activeElement.id === 'msg-input') {
    e.preventDefault(); sendMsg();
  }
});

// Typing indicator
document.getElementById('msg-input')?.addEventListener('input', () => {
  send({ type: 'typing', channel: activeChannel });
});

// ─── DIRECT MESSAGES ───────────────────────────
function renderDMContacts() {
  const list = document.getElementById('dm-contact-list');
  const others = Object.values(onlineUsers).filter(u => u.id !== ME?.id);

  if (others.length === 0) {
    list.innerHTML = '<div class="empty-hint">No other nodes online yet.<br/>Share the link so others can join.</div>';
    return;
  }

  list.innerHTML = others.map(u => {
    const unread = dmUnread[u.id] || 0;
    return `
      <div class="dm-contact ${activeDM === u.id ? 'active' : ''}" onclick="openDM('${u.id}')">
        <span class="on-dot bg-${u.status}"></span>
        <span class="dm-contact-name" style="color:${u.color}">${u.callsign}</span>
        ${unread > 0 ? `<span class="dm-unread">${unread}</span>` : ''}
      </div>
    `;
  }).join('');
}

function openDM(contactId) {
  activeDM = contactId;
  dmUnread[contactId] = 0;
  updateDMBadge();
  renderDMContacts();

  const contact = onlineUsers[contactId];
  const main = document.getElementById('dm-chat-main');

  main.innerHTML = `
    <div class="dm-chat-header">
      <span class="on-dot bg-${contact?.status || 'safe'}"></span>
      <span class="dm-chat-title" style="color:${contact?.color}">${contact?.callsign || contactId}</span>
      <span class="dm-chat-status">${STATUS_LABELS[contact?.status] || ''} · ${contact?.location || ''}</span>
    </div>
    <div id="dm-messages" class="messages"></div>
    <div class="input-row">
      <input id="dm-input" type="text" placeholder="Message ${contact?.callsign || ''}  —  Enter to send" autocomplete="off" spellcheck="false" maxlength="1000"/>
      <button onclick="sendDM('${contactId}')">SEND</button>
    </div>
  `;

  const dmEl = document.getElementById('dm-messages');
  (dmMessages[contactId] || []).forEach(m => {
    const isOwn = m.fromId === ME.id;
    const time = new Date(m.ts).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });
    const group = document.createElement('div');
    group.className = 'msg-group';
    group.innerHTML = `
      <div class="msg-group-header">
        <span class="msg-callsign" style="color:${isOwn ? ME.color : (contact?.color||'#d4d4d4')}">${isOwn ? ME.callsign : (contact?.callsign||'?')}</span>
        <span class="msg-time">${time}</span>
      </div>
      <div class="msg-line ${isOwn?'own-msg':''}">${escapeHtml(m.text)}</div>
    `;
    dmEl.appendChild(group);
  });
  dmEl.scrollTop = dmEl.scrollHeight;

  document.getElementById('dm-input')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); sendDM(contactId); }
  });
}

function appendDMMessage(m) {
  const dmEl = document.getElementById('dm-messages');
  if (!dmEl) return;
  const isOwn = m.fromId === ME.id;
  const contact = onlineUsers[activeDM];
  const time = new Date(m.ts).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });
  const group = document.createElement('div');
  group.className = 'msg-group';
  group.style.animation = 'slide-in 0.2s ease';
  group.innerHTML = `
    <div class="msg-group-header">
      <span class="msg-callsign" style="color:${isOwn ? ME.color : (contact?.color||'#d4d4d4')}">${isOwn ? ME.callsign : (contact?.callsign||'?')}</span>
      <span class="msg-time">${time}</span>
    </div>
    <div class="msg-line ${isOwn?'own-msg':''}">${escapeHtml(m.text)}</div>
  `;
  dmEl.appendChild(group);
  dmEl.scrollTop = dmEl.scrollHeight;
}

function sendDM(contactId) {
  const input = document.getElementById('dm-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text || !ME) return;
  input.value = '';
  send({ type: 'direct_msg', toId: contactId, text });
}

function updateDMBadge() {
  const total = Object.values(dmUnread).reduce((a,b) => a+b, 0);
  const badge = document.getElementById('dm-badge');
  if (!badge) return;
  if (total > 0) { badge.textContent = total; badge.classList.remove('hidden'); }
  else { badge.classList.add('hidden'); }
}

// ─── BROADCASTS ────────────────────────────────
function renderBroadcasts() {
  const list = document.getElementById('broadcasts-list');
  if (!list) return;
  const shown = bcFilter === 'all' ? allBroadcasts : allBroadcasts.filter(b => b.priority === bcFilter);

  if (shown.length === 0) {
    list.innerHTML = '<div class="empty-hint" style="padding:40px;text-align:center;">No broadcasts yet.<br/>Be the first.</div>';
    return;
  }

  list.innerHTML = shown.map(b => {
    const time = new Date(b.ts).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' });
    return `
      <div class="bc-card ${b.priority}">
        <div class="bc-card-top">
          <span class="bc-badge ${b.priority}">${b.priority.toUpperCase()}</span>
          <span class="bc-card-title">${escapeHtml(b.title)}</span>
          <span class="bc-card-time">${time}</span>
        </div>
        <div class="bc-card-body">${escapeHtml(b.body)}</div>
        <div class="bc-card-footer">📡 ${escapeHtml(b.callsign)}</div>
      </div>
    `;
  }).join('');
}

function filterBC(p, btn) {
  bcFilter = p;
  document.querySelectorAll('.pf-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderBroadcasts();
}

function openBroadcastModal() {
  document.getElementById('bc-modal').classList.remove('hidden');
}
function closeBCModal(e) {
  if (e.target === document.getElementById('bc-modal')) closeBCModalDirect();
}
function closeBCModalDirect() {
  document.getElementById('bc-modal').classList.add('hidden');
}

function selectPriority(p, btn) {
  selectedPriority = p;
  document.querySelectorAll('#bc-modal .sp-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
}

function sendBroadcast() {
  const title = document.getElementById('bc-title').value.trim();
  const body  = document.getElementById('bc-body').value.trim();
  if (!title || !body) { toast('Fill in both fields', 'error'); return; }

  send({ type:'broadcast', priority: selectedPriority, title, body });
  document.getElementById('bc-title').value = '';
  document.getElementById('bc-body').value  = '';
  closeBCModalDirect();
}

function updateBCBadge() {
  const badge = document.getElementById('bc-badge');
  if (!badge) return;
  const newCount = parseInt(badge.textContent||'0')+1;
  badge.textContent = newCount;
  badge.classList.remove('hidden');
}

// ─── NODES ─────────────────────────────────────
function renderOnline() {
  const all = Object.values(onlineUsers);
  const count = all.length;

  // Online count in topbar
  document.getElementById('online-count').textContent = count + 1; // +self

  // Online sidebar
  const sidebarList = document.getElementById('online-sidebar-list');
  if (sidebarList) {
    sidebarList.innerHTML = all.filter(u => u.id !== ME?.id).map(u => `
      <div class="online-node" onclick="startDMFromSidebar('${u.id}')">
        <span class="on-dot" style="background:${STATUS_COLORS[u.status] || '#39ff14'}"></span>
        <div class="on-info">
          <div class="on-name" style="color:${u.color}">${u.callsign}</div>
          <div class="on-loc">${u.location}</div>
        </div>
        <button class="on-dm-btn" onclick="event.stopPropagation();startDMFromSidebar('${u.id}')">DM</button>
      </div>
    `).join('');

    if (!sidebarList.innerHTML.trim()) {
      sidebarList.innerHTML = '<div class="empty-hint">You are the only<br/>node online.</div>';
    }
  }

  // Nodes tab
  const nodesGrid = document.getElementById('nodes-grid');
  if (nodesGrid) {
    document.getElementById('nodes-count-label').textContent =
      `${count} ${count === 1 ? 'person' : 'people'} connected`;

    const meCard = `
      <div class="node-card">
        <div class="node-card-top">
          <span class="node-status-dot" style="background:${STATUS_COLORS[ME?.status]||'#39ff14'}"></span>
          <span class="node-callsign" style="color:${ME?.color}">${ME?.callsign} <span style="color:var(--txt3);font-size:10px">(you)</span></span>
        </div>
        <div class="node-location">${ME?.location || '—'}</div>
        <div class="node-status-text">${STATUS_LABELS[ME?.status] || 'SAFE'}</div>
      </div>
    `;

    nodesGrid.innerHTML = meCard + all.filter(u => u.id !== ME?.id).map(u => `
      <div class="node-card" onclick="startDMFromSidebar('${u.id}')">
        <div class="node-card-top">
          <span class="node-status-dot" style="background:${STATUS_COLORS[u.status]||'#39ff14'}"></span>
          <span class="node-callsign" style="color:${u.color}">${u.callsign}</span>
        </div>
        <div class="node-location">${u.location}</div>
        <div class="node-status-text">${STATUS_LABELS[u.status]||'SAFE'}</div>
        <button class="node-dm-btn" onclick="event.stopPropagation();startDMFromSidebar('${u.id}')">Direct Signal →</button>
      </div>
    `).join('');
  }
}

function startDMFromSidebar(contactId) {
  switchTab('direct');
  openDM(contactId);
}

// ─── STATUS ────────────────────────────────────
function openStatusMenu() {
  const m = document.getElementById('status-menu');
  m.classList.toggle('hidden');
  // Close on outside click
  setTimeout(() => {
    document.addEventListener('click', closeStatusMenuOnce, { once: true });
  }, 0);
}
function closeStatusMenuOnce() {
  document.getElementById('status-menu')?.classList.add('hidden');
}

function updateStatus(s) {
  selectedStatus = s;
  if (ME) ME.status = s;
  send({ type: 'status_update', status: s });
  updateStatusToggle();
  updateStatusCard();
  document.getElementById('status-menu').classList.add('hidden');
  toast(`Status updated: ${STATUS_LABELS[s]}`);
}

function updateStatusToggle() {
  const btn = document.getElementById('status-toggle');
  if (!btn || !ME) return;
  const s = ME.status || 'safe';
  const cols = { safe:'var(--green)', help:'var(--red)', moving:'var(--amber)', relay:'var(--cyan)' };
  btn.textContent = `● ${STATUS_LABELS[s]} ▾`;
  btn.style.color = cols[s] || 'var(--green)';
  btn.style.borderColor = cols[s] || 'var(--green)';
}

function updateStatusCard() {
  document.getElementById('csc-status').textContent = STATUS_LABELS[ME?.status] || '—';
}

// ─── TAB SWITCHING ─────────────────────────────
function switchTab(id) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === id));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('hidden', p.id !== 'tab-'+id));

  if (id === 'broadcasts') {
    document.getElementById('bc-badge').classList.add('hidden');
    document.getElementById('bc-badge').textContent = '0';
  }
  if (id === 'nodes') renderOnline();
  if (id === 'direct') renderDMContacts();
}

// ─── SEND HELPER ───────────────────────────────
function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

// ─── TOAST ─────────────────────────────────────
function toast(msg, type = 'normal') {
  const el = document.createElement('div');
  el.className = 'toast' + (type === 'error' ? ' error' : type === 'warning' ? ' warning' : '');
  el.textContent = msg;
  document.getElementById('toast-stack').appendChild(el);
  setTimeout(() => el.remove(), 5000);
}

// ─── KEYBOARD ──────────────────────────────────
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    closeBCModalDirect();
    document.getElementById('status-menu')?.classList.add('hidden');
  }
});

// ─── UTILS ─────────────────────────────────────
function escapeHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
