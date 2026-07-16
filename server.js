const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

// ── HTTP server for static files ──────────────────
const MIME = {
  '.html': 'text/html',
  '.css':  'text/css',
  '.js':   'application/javascript',
  '.json': 'application/json',
  '.png':  'image/png',
  '.ico':  'image/x-icon',
};

const httpServer = http.createServer((req, res) => {
  let filePath = path.join(__dirname, req.url === '/' ? 'index.html' : req.url);
  const ext = path.extname(filePath);
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404); res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'text/plain' });
    res.end(data);
  });
});

// ── WebSocket server ──────────────────────────────
const wss = new WebSocketServer({ server: httpServer });

// In-memory state
const clients = new Map();   // ws -> { id, callsign, location, status, color }
const channels = {
  general:   { messages: [], name: 'general' },
  emergency: { messages: [], name: 'emergency' },
  resources: { messages: [], name: 'resources' },
  intel:     { messages: [], name: 'intel' },
};
const broadcasts = [];
let msgId = 0;
let connId = 0;

function broadcast(data, exclude = null) {
  const json = JSON.stringify(data);
  wss.clients.forEach(ws => {
    if (ws !== exclude && ws.readyState === 1) ws.send(json);
  });
}

function broadcastAll(data) {
  const json = JSON.stringify(data);
  wss.clients.forEach(ws => {
    if (ws.readyState === 1) ws.send(json);
  });
}

function sendTo(ws, data) {
  if (ws.readyState === 1) ws.send(JSON.stringify(data));
}

function getOnlineList() {
  return Array.from(clients.values()).map(c => ({
    id: c.id, callsign: c.callsign, location: c.location, status: c.status, color: c.color
  }));
}

const COLORS = ['#00ff8c','#00d4ff','#ffd60a','#ff6b6b','#b060ff','#ff9f43','#26de81','#45aaf2'];
let colorIdx = 0;

wss.on('connection', (ws) => {
  const id = 'node-' + (++connId);
  let user = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    switch (msg.type) {

      // ── Join the network ──
      case 'join': {
        const color = COLORS[colorIdx++ % COLORS.length];
        user = { id, callsign: msg.callsign, location: msg.location, status: msg.status, color };
        clients.set(ws, user);

        // Send them their identity + current state
        sendTo(ws, { type: 'welcome', you: user,
          online: getOnlineList(),
          channels: Object.fromEntries(
            Object.entries(channels).map(([k, v]) => [k, v.messages.slice(-50)])
          ),
          broadcasts: broadcasts.slice(-20),
        });

        // Tell everyone else
        broadcast({ type: 'user_joined', user }, ws);
        broadcastAll({ type: 'online_update', online: getOnlineList() });

        console.log(`[+] ${user.callsign} joined (${clients.size} online)`);
        break;
      }

      // ── Channel message ──
      case 'channel_msg': {
        if (!user) return;
        const channel = channels[msg.channel];
        if (!channel) return;
        const entry = {
          id: ++msgId,
          senderId: user.id,
          callsign: user.callsign,
          color: user.color,
          text: String(msg.text).slice(0, 1000),
          channel: msg.channel,
          ts: Date.now(),
        };
        channel.messages.push(entry);
        if (channel.messages.length > 200) channel.messages.shift();
        broadcastAll({ type: 'channel_msg', msg: entry });
        break;
      }

      // ── Direct message ──
      case 'direct_msg': {
        if (!user) return;
        const entry = {
          id: ++msgId,
          fromId: user.id,
          fromCallsign: user.callsign,
          fromColor: user.color,
          toId: msg.toId,
          text: String(msg.text).slice(0, 1000),
          ts: Date.now(),
        };
        // Send to recipient
        clients.forEach((c, recipientWs) => {
          if (c.id === msg.toId) sendTo(recipientWs, { type: 'direct_msg', msg: entry });
        });
        // Confirm back to sender
        sendTo(ws, { type: 'direct_msg', msg: entry });
        break;
      }

      // ── Broadcast ──
      case 'broadcast': {
        if (!user) return;
        const entry = {
          id: ++msgId,
          callsign: user.callsign,
          color: user.color,
          priority: msg.priority || 'info',
          title: String(msg.title).slice(0, 100),
          body: String(msg.body).slice(0, 2000),
          ts: Date.now(),
        };
        broadcasts.push(entry);
        if (broadcasts.length > 50) broadcasts.shift();
        broadcastAll({ type: 'broadcast', msg: entry });
        break;
      }

      // ── Status update ──
      case 'status_update': {
        if (!user) return;
        user.status = msg.status;
        clients.set(ws, user);
        broadcastAll({ type: 'online_update', online: getOnlineList() });
        break;
      }

      // ── Beacon ping ──
      case 'beacon': {
        if (!user) return;
        broadcastAll({
          type: 'beacon',
          from: { id: user.id, callsign: user.callsign, color: user.color, location: user.location, status: user.status },
          note: String(msg.note || '').slice(0, 200),
          ts: Date.now(),
        });
        break;
      }

      // ── Typing indicator ──
      case 'typing': {
        if (!user) return;
        broadcast({ type: 'typing', callsign: user.callsign, channel: msg.channel }, ws);
        break;
      }
    }
  });

  ws.on('close', () => {
    if (user) {
      clients.delete(ws);
      broadcast({ type: 'user_left', userId: user.id, callsign: user.callsign });
      broadcastAll({ type: 'online_update', online: getOnlineList() });
      console.log(`[-] ${user.callsign} disconnected (${clients.size} online)`);
    }
  });

  ws.on('error', () => {});
});

const PORT = 7890;
httpServer.listen(PORT, () => {
  console.log(`\n  NEXUS server running at http://localhost:${PORT}`);
  console.log(`  WebSocket: ws://localhost:${PORT}`);
  console.log(`  Open multiple browser tabs to test real communication\n`);
});
