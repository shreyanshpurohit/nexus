# NEXUS - Emergency Mesh Communication

> *Humanity's first contact with extraterrestrial life didn't begin with war - it began with silence.*

When every digital channel went dark, NEXUS gave people a way to speak again. A real-time, peer-to-peer mesh communication platform built for when the old systems no longer exist.

---

## What it is

A WebSocket-based communication platform. No cloud. No central servers beyond the one you run yourself. People connect, pick a callsign, and talk - in channels, in direct signals, or to everyone at once via emergency broadcasts.

**It actually works.** Open two browser tabs, pick different names, and messages travel between them in real time.

## Features

- **Channels** - `#general`, `#emergency`, `#resources`, `#intel` with live message history
- **Direct signals** - encrypted 1-on-1 messaging routed through the server
- **Emergency broadcasts** - priority-ranked announcements pushed to all connected nodes
- **Node list** - see who's online, their location, their status
- **Typing indicators** - live, per-channel
- **Status system** - SAFE / NEED HELP / MOVING / RELAY NODE, visible to all

## Stack

- **Backend** - Node.js + `ws` (WebSocket library), plain HTTP file server
- **Frontend** - Vanilla HTML/CSS/JS, no framework, no build step
- **Font** - IBM Plex Mono

## Run it

```bash
npm install
node server.js
```

Open `http://localhost:7890` in your browser. Open another tab with a different callsign to test real communication.

To let others on your network join, share your local IP:

```
http://192.168.x.x:7890
```

## Project structure

```
nexus/
├── server.js      # Node.js WebSocket + HTTP server
├── index.html     # App shell
├── styles.css     # All styles
├── client.js      # WebSocket client + UI logic
└── package.json
```

## License

MIT
