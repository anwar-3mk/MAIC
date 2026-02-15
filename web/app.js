let socket;
let mediaRecorder;
let playerId;
let isMuted = false;
let userVolume = 1.0;
const serverUrl = window.location.origin;

// Fixed Robust URLs for Roblox Assets
const ICON_ACTIVE = "https://assetgame.roblox.com/Game/Tools/ThumbnailAsset.ashx?aid=111441810361856&fmt=png&wd=420&ht=420";
const ICON_MUTED = "https://assetgame.roblox.com/Game/Tools/ThumbnailAsset.ashx?aid=75462443847376&fmt=png&wd=420&ht=420";

const authScreen = document.getElementById('authScreen');
const dashboard = document.getElementById('dashboard');
const codeInput = document.getElementById('codeInput');
const verifyBtn = document.getElementById('verifyBtn');
const authError = document.getElementById('authError');
const muteBtn = document.getElementById('muteBtn');
const volSlider = document.getElementById('volSlider');

verifyBtn.onclick = () => {
    const code = codeInput.value.toUpperCase();
    if (code.length < 3) return;

    socket = io(serverUrl);
    socket.emit('verifyCode', code);

    socket.on('verified', async (data) => {
        playerId = String(data.playerId);
        document.getElementById('userName').innerText = data.state.name;
        document.getElementById('userCode').innerText = `#${data.state.code}`;

        authScreen.style.display = 'none';
        dashboard.style.display = 'block';

        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        startRecording(stream);
    });

    socket.on('error', (msg) => {
        authError.innerText = msg;
        authError.style.display = 'block';
    });

    socket.on('nearbyPlayers', updateNearbyPlayers);
    socket.on('playAudio', handleAudioPlay);

    // Listen for mute changes (from Roblox HUD or other socket sources)
    socket.on('muteUpdate', (data) => {
        if (String(data.playerId) === String(playerId)) {
            isMuted = data.muted;
            updateMuteUI();
        }
    });

    socket.on('forcedLogout', () => {
        location.reload();
    });

    socket.on('disconnect', () => {
        setTimeout(() => location.reload(), 1500);
    });
};

function startRecording(stream) {
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = async (event) => {
        if (event.data.size > 0 && !isMuted) {
            const formData = new FormData();
            formData.append('playerId', playerId); // Player ID first!
            formData.append('audio', event.data);      // Audio file last
            fetch(`${serverUrl}/upload`, { method: 'POST', body: formData })
                .then(r => { if (!r.ok) console.error("Upload failed with status:", r.status); })
                .catch(e => console.error("Upload network error:", e));
        }
    };
    setInterval(() => {
        if (mediaRecorder.state === 'recording') {
            mediaRecorder.stop();
            mediaRecorder.start();
        }
    }, 800); // Increased to 800ms for smoother audio (less cutting)
    mediaRecorder.start();
}

function handleAudioPlay(data) {
    console.log("Receiving audio from:", data.senderName);
    const audio = new Audio(data.url);
    const distFactor = Math.max(0, 1 - (data.dist / 80)); // Range 80 studs
    audio.volume = Math.pow(distFactor, 2) * userVolume; // Quadratic roll-off for realism

    // Visual feedback
    const badge = document.querySelector('.badge');
    badge.style.boxShadow = '0 0 15px var(--success)';
    setTimeout(() => badge.style.boxShadow = 'none', 500);

    audio.play().catch(e => console.error("Playback failed:", e));
}

muteBtn.onclick = () => {
    isMuted = !isMuted;
    socket.emit('toggleMute', { playerId, muted: isMuted });
    updateMuteUI();
};

function updateMuteUI() {
    const btnCircle = document.getElementById('muteBtn');
    const icon = document.getElementById('micIcon');
    const statusText = document.getElementById('muteStatus');

    if (isMuted) {
        btnCircle.classList.add('muted');
        icon.src = ICON_MUTED;
        statusText.innerText = 'مكتوم';
        statusText.style.color = 'var(--danger)';
    } else {
        btnCircle.classList.remove('muted');
        icon.src = ICON_ACTIVE;
        statusText.innerText = 'نشط';
        statusText.style.color = 'var(--success)';
    }
}

volSlider.oninput = (e) => {
    userVolume = e.target.value / 100;
    document.getElementById('volPercent').innerText = `${e.target.value}%`;
    socket.emit('updateVolume', { playerId, volume: userVolume });
};

function updateNearbyPlayers(players) {
    const grid = document.getElementById('playersGrid');
    document.getElementById('nearbyCount').innerText = players.length;
    grid.innerHTML = players.map(p => {
        const signal = Math.round(Math.max(0, 100 - (p.dist / 120 * 100)));
        const iconUrl = p.muted ? ICON_MUTED : ICON_ACTIVE;
        return `<div class="player-row">
            <div style="display: flex; align-items:center; gap: 1rem;">
                <div class="mic-circle" style="width:35px; height:35px; border-width: 1px; cursor: default;">
                    <img src="${iconUrl}" style="width: 100%;" alt="mic">
                </div>
                <span style="font-weight:bold;">${p.name}</span>
            </div>
            <div style="display: flex; align-items:center; gap: 1.5rem;">
                <div style="text-align: right;">
                    <div style="font-size: 0.7rem; color: #64748b;">قوة الإشارة</div>
                    <div style="font-weight: bold; color: ${signal > 40 ? 'var(--success)' : 'var(--danger)'};">${signal}%</div>
                </div>
                <div class="signal-bar">
                    <div class="bar ${signal > 20 ? 'active' : ''}" style="height: 4px;"></div>
                    <div class="bar ${signal > 50 ? 'active' : ''}" style="height: 8px;"></div>
                    <div class="bar ${signal > 80 ? 'active' : ''}" style="height: 12px;"></div>
                </div>
            </div>
        </div>`;
    }).join('');
}
