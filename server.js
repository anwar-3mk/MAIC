const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const multer = require('multer');

const app = express();
app.use(cors());
app.use(express.json());
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

const SECRET_API_KEY = "SECRET_VOICE_KEY_123"; // This should match Roblox script

// Middleware for Roblox Security
const robloxAuth = (req, res, next) => {
    if (req.headers['x-api-key'] !== SECRET_API_KEY) {
        console.log("Unauthorized request blocked!");
        return res.sendStatus(403);
    }
    next();
};

const UPLOADS_DIR = path.join(__dirname, 'uploads');
const WEB_DIR = path.join(__dirname, 'web');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR);
app.use(express.static(WEB_DIR));
app.use('/audio', express.static(UPLOADS_DIR));

const storage = multer.diskStorage({
    destination: UPLOADS_DIR,
    filename: (req, file, cb) => {
        cb(null, `chunk_${req.body.playerId}_${Date.now()}.webm`);
    }
});
const upload = multer({ storage });

// Cleanup old audio chunks every 30 seconds
setInterval(() => {
    fs.readdir(UPLOADS_DIR, (err, files) => {
        if (err) return;
        const now = Date.now();
        files.forEach(file => {
            if (file.startsWith('chunk_')) {
                const filePath = path.join(UPLOADS_DIR, file);
                fs.stat(filePath, (err, stats) => {
                    if (!err && now - stats.mtimeMs > 15000) { // Delete after 15 seconds
                        fs.unlink(filePath, () => { });
                    }
                });
            }
        });
    });
}, 30000);

// State
let players = {}; // { playerId: { x,y,z, socketId, code, muted, volume, name } }
let codes = {}; // { code: playerId }

function generateCode() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const gen = () => Array.from({ length: 3 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
    return `${gen()}-${gen()}`;
}

// REST API (Protected by robloxAuth)
app.post('/register', robloxAuth, (req, res) => {
    const { playerId, name } = req.body;
    const code = generateCode();
    players[playerId] = {
        id: playerId,
        name: name || `Player ${playerId}`,
        code,
        muted: false,
        volume: 1.0,
        x: 0, y: 0, z: 0
    };
    codes[code] = playerId;
    res.json({ code });
});

app.post('/updatePosition', robloxAuth, (req, res) => {
    const { playerId, x, y, z } = req.body;
    const id = String(playerId);
    if (players[id]) {
        players[id].x = x;
        players[id].y = y;
        players[id].z = z;
    }
    res.sendStatus(200);
});

// Roblox polls this to check if user is verified or muted
app.get('/status/:playerId', robloxAuth, (req, res) => {
    const id = String(req.params.playerId);
    if (players[id]) {
        res.json({
            verified: players[id].verified || false,
            muted: players[id].muted || false
        });
    } else {
        res.sendStatus(404);
    }
});

// Roblox triggers mute from in-game HUD
app.post('/toggleMute', robloxAuth, (req, res) => {
    const { playerId, muted } = req.body;
    const id = String(playerId);
    if (players[id]) {
        players[id].muted = muted;
        io.emit('muteUpdate', { playerId: id, muted: muted });
        res.sendStatus(200);
    } else {
        res.sendStatus(404);
    }
});

app.post('/logout', robloxAuth, (req, res) => {
    const { playerId } = req.body;
    const id = String(playerId);
    if (players[id]) {
        if (players[id].socketId) {
            io.to(players[id].socketId).emit('forcedLogout');
        }
        const code = players[id].code;
        delete codes[code];
        delete players[id];
        console.log(`Player ${id} logged out and state cleared.`);
    }
    res.sendStatus(200);
});

app.post('/upload', upload.single('audio'), (req, res) => {
    const senderId = String(req.body.playerId);
    if (!players[senderId] || !req.file) {
        console.log(`Upload rejected: ID ${senderId} exists: ${!!players[senderId]}, File exists: ${!!req.file}`);
        return res.sendStatus(400);
    }

    const now = Date.now();
    const sender = players[senderId];
    const host = req.get('host');
    const audioUrl = `${req.protocol}://${host}/audio/${req.file.filename}?t=${now}`;

    let listenersCount = 0;
    // Proximity Broadcast
    Object.keys(players).forEach(listenerId => {
        if (String(listenerId) !== senderId) {
            const listener = players[listenerId];
            if (listener.socketId) {
                const dist = Math.sqrt((sender.x - listener.x) ** 2 + (sender.y - listener.y) ** 2 + (sender.z - listener.z) ** 2);
                if (dist < 80) {
                    io.to(listener.socketId).emit('playAudio', {
                        url: audioUrl,
                        sourceId: senderId,
                        senderName: sender.name,
                        dist: dist
                    });
                    listenersCount++;
                }
            }
        }
    });

    if (listenersCount > 0) {
        console.log(`Audio from ${sender.name} (${senderId}) broadcast to ${listenersCount} players`);
    }
    res.sendStatus(200);
});

// Socket.io
io.on('connection', (socket) => {
    socket.on('verifyCode', (code) => {
        const playerId = String(codes[code.toUpperCase()]);
        if (playerId && players[playerId]) {
            players[playerId].socketId = socket.id;
            socket.emit('verified', { playerId, state: players[playerId] });

            // Notify Roblox via a broadcast or specific event if possible. 
            // Since Roblox uses HTTP, we can store 'verified' status and Roblox polls it or we use a separate remote.
            players[playerId].verified = true;

            io.emit('playerStatus', { playerId, status: 'connected' });
            console.log(`Player ${playerId} verified with code ${code}`);
        } else {
            socket.emit('error', 'كود غير صحيح');
        }
    });

    socket.on('toggleMute', (data) => {
        const id = String(data.playerId);
        if (players[id]) {
            players[id].muted = data.muted;
            console.log(`Mute state for ${id} changed to: ${data.muted}`);
            io.emit('muteUpdate', { playerId: id, muted: data.muted });
        } else {
            console.log(`Err: ToggleMute for unknown player ${id}`);
        }
    });

    socket.on('updateVolume', (data) => {
        if (players[data.playerId]) {
            players[data.playerId].volume = data.volume;
        }
    });

    socket.on('disconnect', () => {
        for (let id in players) {
            if (players[id].socketId === socket.id) {
                players[id].socketId = null;
                io.emit('playerStatus', { playerId: id, status: 'disconnected' });
                break;
            }
        }
    });
});

setInterval(() => {
    // Send proximity list to everyone
    Object.keys(players).forEach(id => {
        const p = players[id];
        if (p.socketId) {
            const nearby = Object.keys(players)
                .filter(otherId => String(otherId) !== String(id))
                .map(otherId => {
                    const other = players[otherId];
                    const dist = Math.sqrt((p.x - other.x) ** 2 + (p.y - other.y) ** 2 + (p.z - other.z) ** 2);
                    return { id: otherId, name: other.name, dist, muted: other.muted };
                })
                .filter(n => n.dist < 150);
            io.to(p.socketId).emit('nearbyPlayers', nearby);
        }
    });
}, 1000);

const PORT = 3000;
server.listen(PORT, '0.0.0.0', () => {
    console.log(`Premium Voice Server running on http://localhost:${PORT}`);
});
