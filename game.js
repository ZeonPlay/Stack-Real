// 1. KONFIGURASI
const CONFIG = {
    blockHeight: 0.8,
    baseSize: 5,
    speed: { easy: 2.2, normal: 3.8, hard: 5.2 },
    cameraShakeMag: 0.12,
    cameraShakeDur: 250,
    particleCount: 30,
    particleLife: 0.9,
    perfectSnapThreshold: 0.28,
    camOffset: new THREE.Vector3(8, 12, 14),
};

const COLORS = [
    0xff6b6b, 0xff9f43, 0xfeca57, 0x6abf69, 0x4fc3f7, 0x7986cb, 0xba68c8, 0xf06292, 0x4dd0e1, 0xa5d6a7, 0xffe082,
    0xef9a9a,
];

// 2. AUDIO SYSTEM
const Audio = (() => {
    let ctx = null;
    const getCtx = () => {
        if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
        return ctx;
    };

    const BASE_PITCH = 1.0,
        PITCH_STEP = 0.06,
        MAX_PITCH = 2.2;
    let perfectStreak = 0;
    const buffers = { bgm: null, place: null, perfect: null, gameover: null };

    async function loadBuffer(url) {
        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error("not found");
            const arr = await res.arrayBuffer();
            return await getCtx().decodeAudioData(arr);
        } catch {
            return null;
        }
    }

    // Load file audio (non-blocking, fallback synth jika belum ada)
    (async () => {
        buffers.bgm = await loadBuffer("audio/bgm.ogg");
    })();

    function play(key, { loop = false, pitch = 1.0, volume = 1.0 } = {}) {
        const c = getCtx();
        const buf = buffers[key];
        if (!buf) {
            synthFallback(key, pitch);
            return null;
        }
        const src = c.createBufferSource();
        const gain = c.createGain();
        src.buffer = buf;
        src.loop = loop;
        src.playbackRate.value = pitch;
        gain.gain.value = volume;
        src.connect(gain);
        gain.connect(c.destination);
        src.start();
        return src;
    }

    function synthFallback(key, pitch = 1.0) {
        const c = getCtx();
        const osc = c.createOscillator();
        const g = c.createGain();
        osc.connect(g);
        g.connect(c.destination);
        const now = c.currentTime;
        switch (key) {
            case "perfect":
                osc.frequency.value = 880 * pitch;
                g.gain.setValueAtTime(0.25, now);
                g.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
                osc.start(now);
                osc.stop(now + 0.25);
                break;
            case "place":
                osc.type = "triangle";
                osc.frequency.value = 330 * pitch;
                g.gain.setValueAtTime(0.2, now);
                g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
                osc.start(now);
                osc.stop(now + 0.15);
                break;
            case "gameover":
                osc.type = "sawtooth";
                osc.frequency.setValueAtTime(220, now);
                osc.frequency.linearRampToValueAtTime(80, now + 0.6);
                g.gain.setValueAtTime(0.3, now);
                g.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
                osc.start(now);
                osc.stop(now + 0.6);
                break;
        }
    }

    let bgmNode = null;

    return {
        // Dipanggil setelah user gesture → AudioContext bisa aktif
        resume() {
            getCtx().resume();
        },
        startBGM() {
            if (bgmNode) return;
            bgmNode = play("bgm", { loop: true, volume: 0.45 });
        },
        stopBGM() {
            if (bgmNode) {
                try {
                    bgmNode.stop();
                } catch {}
                bgmNode = null;
            }
        },
        onPlace(isPerf) {
            if (isPerf) {
                perfectStreak++;
                const pitch = Math.min(BASE_PITCH + perfectStreak * PITCH_STEP, MAX_PITCH);
                play("perfect", { pitch });
            } else {
                perfectStreak = 0;
                play("place");
            }
        },
        onGameOver() {
            perfectStreak = 0;
            this.stopBGM();
            play("gameover", { volume: 0.7 });
        },
        resetStreak() {
            perfectStreak = 0;
        },
    };
})();

// 3. STATE
let state = {
    score: 0,
    highScore: parseInt(localStorage.getItem("stackHighScore") || "0"),
    level: 0,
    speed: CONFIG.speed.easy,
    running: false,
    gameOver: false,
    started: false, // apakah sudah melewati start screen
    shaking: false,
    shakeEnd: 0,
    orbitEnabled: false,
    perfectStreak: 0,
};

// 4. THREE.JS SCENE
const canvas = document.getElementById("game-canvas");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d0d1f);
scene.fog = new THREE.Fog(0x0d0d1f, 30, 90);

const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 200);

// ── KAMERA: TARGET & POSISI SAAT INI ──
// Kamera mengikuti posisi Y tumpukan dengan smooth lerp,
// offset tetap → balok selalu terlihat di posisi layar yang sama
let camTarget = new THREE.Vector3(0, 0, 0); // titik lihat (top of stack)
let camTargetY = 0; // target Y untuk smooth follow
const CAM_LERP = 0.08; // kecepatan kamera mengikuti tumpukan

function updateCameraFollow() {
    // Hitung target Y dari ketinggian tumpukan saat ini
    camTargetY = state.level * CONFIG.blockHeight;

    // Smooth lerp posisi kamera ke atas
    camTarget.y += (camTargetY - camTarget.y) * CAM_LERP;

    // Posisi kamera = titik target + offset tetap
    camera.position.set(
        camTarget.x + CONFIG.camOffset.x,
        camTarget.y + CONFIG.camOffset.y,
        camTarget.z + CONFIG.camOffset.z,
    );
    camera.lookAt(camTarget.x, camTarget.y, camTarget.z);
}

// ── Cahaya ──
scene.add(new THREE.AmbientLight(0xffffff, 0.55));

const dirLight = new THREE.DirectionalLight(0xffffff, 0.9);
dirLight.position.set(10, 20, 10);
dirLight.castShadow = true;
dirLight.shadow.camera.near = 0.5;
dirLight.shadow.camera.far = 120;
dirLight.shadow.mapSize.set(1024, 1024);
scene.add(dirLight);

scene.add(new THREE.PointLight(0x7ee8fa, 0.4, 40));

// camBase untuk shake (diperbarui tiap frame dari updateCameraFollow)
let camBase = new THREE.Vector3();

// 5. ORBIT KAMERA (KLIK KANAN)
let isRightDragging = false;
let prevMouse = { x: 0, y: 0 };
// Orbit di sekitar sumbu Y (pan horizontal)
let orbitTheta = 0; // rotasi horizontal

function applyOrbit() {
    // Rotasi offset kamera secara horizontal
    const r = Math.sqrt(CONFIG.camOffset.x ** 2 + CONFIG.camOffset.z ** 2);
    const baseAngle = Math.atan2(CONFIG.camOffset.x, CONFIG.camOffset.z);
    const angle = baseAngle + orbitTheta;
    CONFIG.camOffset.x = (r * Math.sin(angle)) / Math.sqrt(1); // simpan sementara
    // Langsung apply ke camera di updateCameraFollow
}

// 6. TUMPUKAN & PARTIKEL
let stack = [],
    current = null,
    particles = [];

function makeBlock(w, d, color) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, CONFIG.blockHeight, d), new THREE.MeshLambertMaterial({ color }));
    m.castShadow = m.receiveShadow = true;
    return m;
}

function levelColor(lvl) {
    return COLORS[lvl % COLORS.length];
}

// 7. INIT / RESET
function initGame() {
    [...stack, ...particles].forEach(o => scene.remove(o.mesh || o));
    if (current) scene.remove(current.mesh);
    stack = [];
    particles = [];
    current = null;

    Object.assign(state, {
        score: 0,
        level: 0,
        running: true,
        gameOver: false,
        shaking: false,
        orbitEnabled: false,
        perfectStreak: 0,
    });
    Audio.resetStreak();

    // Reset kamera follow
    camTarget.set(0, 0, 0);
    camTargetY = 0;
    orbitTheta = 0;

    updateScoreUI();
    document.getElementById("gameover-screen").classList.add("hidden");
    document.getElementById("hint").textContent = "KLIK / SPACE untuk menjatuhkan balok";

    // Balok dasar
    const base = makeBlock(CONFIG.baseSize, CONFIG.baseSize, levelColor(0));
    base.position.set(0, 0, 0);
    scene.add(base);
    stack.push({ mesh: base, x: 0, z: 0, width: CONFIG.baseSize, depth: CONFIG.baseSize });

    spawnMovingBlock();
}

// 8. SPAWN BALOK BERGERAK
function spawnMovingBlock() {
    const prev = stack[stack.length - 1];
    const lvl = stack.length;
    const y = lvl * CONFIG.blockHeight;
    const axisX = lvl % 2 === 1;

    const mesh = makeBlock(prev.width, prev.depth, levelColor(lvl));
    scene.add(mesh);

    current = {
        mesh,
        axisX,
        dir: 1,
        x: axisX ? prev.x + 6 : prev.x,
        z: axisX ? prev.z : prev.z + 6,
        width: prev.width,
        depth: prev.depth,
    };
    mesh.position.set(current.x, y, current.z);
}

// 9. JATUHKAN BALOK
function dropBlock() {
    if (!state.running || !current) return;

    const prev = stack[stack.length - 1];
    const lvl = stack.length;
    const y = lvl * CONFIG.blockHeight;

    if (current.axisX) {
        let delta = current.x - prev.x;
        const isPerf = Math.abs(delta) < CONFIG.perfectSnapThreshold;
        if (isPerf) {
            delta = 0;
            current.x = prev.x;
        }

        const overlapW = current.width - Math.abs(delta);
        if (overlapW <= 0) {
            triggerGameOver();
            return;
        }

        const newCX = prev.x + delta / 2;
        if (!isPerf) {
            const cutW = current.width - overlapW;
            const cx = delta > 0 ? prev.x + prev.width / 2 + cutW / 2 : prev.x - prev.width / 2 - cutW / 2;
            spawnFallingPiece(cx, y, current.z, cutW, current.depth, levelColor(lvl));
        }

        scene.remove(current.mesh);
        const finalW = isPerf ? current.width : overlapW;
        const nm = makeBlock(finalW, current.depth, levelColor(lvl));
        nm.position.set(isPerf ? prev.x : newCX, y, current.z);
        scene.add(nm);
        stack.push({ mesh: nm, x: isPerf ? prev.x : newCX, z: current.z, width: finalW, depth: current.depth });
        finalizeDrop(isPerf);
    } else {
        let delta = current.z - prev.z;
        const isPerf = Math.abs(delta) < CONFIG.perfectSnapThreshold;
        if (isPerf) {
            delta = 0;
            current.z = prev.z;
        }

        const overlapD = current.depth - Math.abs(delta);
        if (overlapD <= 0) {
            triggerGameOver();
            return;
        }

        const newCZ = prev.z + delta / 2;
        if (!isPerf) {
            const cutD = current.depth - overlapD;
            const cz = delta > 0 ? prev.z + prev.depth / 2 + cutD / 2 : prev.z - prev.depth / 2 - cutD / 2;
            spawnFallingPiece(current.x, y, cz, current.width, cutD, levelColor(lvl));
        }

        scene.remove(current.mesh);
        const finalD = isPerf ? current.depth : overlapD;
        const nm = makeBlock(current.width, finalD, levelColor(lvl));
        nm.position.set(current.x, y, isPerf ? prev.z : newCZ);
        scene.add(nm);
        stack.push({ mesh: nm, x: current.x, z: isPerf ? prev.z : newCZ, width: current.width, depth: finalD });
        finalizeDrop(isPerf);
    }
}

function finalizeDrop(isPerf) {
    if (isPerf) {
        state.perfectStreak++;
        showPerfectLabel();
    } else state.perfectStreak = 0;

    Audio.onPlace(isPerf);

    state.score++;
    state.level = stack.length - 1;
    if (state.score > state.highScore) {
        state.highScore = state.score;
        localStorage.setItem("stackHighScore", state.highScore);
    }
    updateScoreUI();
    triggerCameraShake();

    if (state.level >= 5 && !state.orbitEnabled) {
        state.orbitEnabled = true;
        document.getElementById("hint").textContent = "KLIK/SPACE: jatuhkan | Klik Kanan Tahan: putar kamera";
    }

    spawnMovingBlock();
}

// 10. PERFECT LABEL
let perfectTimer = null;
function showPerfectLabel() {
    const el = document.getElementById("perfect-label");
    el.classList.remove("hidden");
    el.style.animation = "none";
    void el.offsetWidth; // reflow
    el.style.animation = "";
    clearTimeout(perfectTimer);
    perfectTimer = setTimeout(() => el.classList.add("hidden"), 720);
}

// 11. POTONGAN & PARTIKEL
function spawnFallingPiece(cx, y, cz, w, d, color) {
    const mesh = makeBlock(w, d, color);
    mesh.position.set(cx, y, cz);
    scene.add(mesh);
    mesh.userData.falling = true;
    mesh.userData.velY = 0;
    mesh.userData.rotSpeed = (Math.random() - 0.5) * 0.2;
    particles.push(mesh);
    spawnParticles(cx, y, cz, color);
}

function spawnParticles(x, y, z, color) {
    for (let i = 0; i < CONFIG.particleCount; i++) {
        const s = Math.random() * 0.15 + 0.05;
        const p = new THREE.Mesh(
            new THREE.BoxGeometry(s, s, s),
            new THREE.MeshBasicMaterial({ color, transparent: true }),
        );
        p.position.set(x, y, z);
        p.userData = {
            isParticle: true,
            vel: new THREE.Vector3(
                (Math.random() - 0.5) * 0.22,
                Math.random() * 0.2 + 0.05,
                (Math.random() - 0.5) * 0.22,
            ),
            life: CONFIG.particleLife,
        };
        scene.add(p);
        particles.push(p);
    }
}

// 12. SHAKE
function triggerCameraShake() {
    state.shaking = true;
    state.shakeEnd = performance.now() + CONFIG.cameraShakeDur;
}

// 13. GAME OVER
function triggerGameOver() {
    state.running = false;
    state.gameOver = true;
    if (current) {
        scene.remove(current.mesh);
        current = null;
    }
    Audio.onGameOver();
    document.getElementById("final-score").textContent = state.score;
    document.getElementById("final-high").textContent = state.highScore;
    document.getElementById("gameover-screen").classList.remove("hidden");
}

// 14. UI
function updateScoreUI() {
    document.getElementById("score").textContent = state.score;
    document.getElementById("high-score").textContent = state.highScore;
    document.getElementById("start-high").textContent = state.highScore;
}

// 15. GAME LOOP
const clock = new THREE.Clock();

function animate() {
    requestAnimationFrame(animate);
    const dt = clock.getDelta();

    // Gerak balok aktif
    if (state.running && current) {
        const prev = stack[stack.length - 1];
        const dynamicSpeed = state.speed + state.level * 0.07;
        const range = 7;
        if (current.axisX) {
            current.x += current.dir * dynamicSpeed * dt;
            if (current.x > prev.x + range || current.x < prev.x - range) current.dir *= -1;
            current.mesh.position.x = current.x;
        } else {
            current.z += current.dir * dynamicSpeed * dt;
            if (current.z > prev.z + range || current.z < prev.z - range) current.dir *= -1;
            current.mesh.position.z = current.z;
        }
    }

    // Partikel & balok jatuh
    for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        if (p.userData.isParticle) {
            p.userData.life -= dt;
            p.position.add(p.userData.vel);
            p.userData.vel.y -= 0.01;
            p.material.opacity = Math.max(0, p.userData.life / CONFIG.particleLife);
            p.rotation.x += 0.1;
            p.rotation.z += 0.1;
            if (p.userData.life <= 0) {
                scene.remove(p);
                particles.splice(i, 1);
            }
        } else if (p.userData.falling) {
            p.userData.velY -= 0.015;
            p.position.y += p.userData.velY;
            p.rotation.x += p.userData.rotSpeed;
            p.rotation.z += p.userData.rotSpeed;
            if (p.position.y < -20) {
                scene.remove(p);
                particles.splice(i, 1);
            }
        }
    }

    // Kamera follow tumpukan (smooth)
    updateCameraFollow();
    camBase.copy(camera.position);

    // Kamera shake (ditimpa di atas camBase)
    if (state.shaking) {
        const now = performance.now();
        if (now < state.shakeEnd) {
            const mag = CONFIG.cameraShakeMag * ((state.shakeEnd - now) / CONFIG.cameraShakeDur);
            camera.position.set(
                camBase.x + (Math.random() - 0.5) * mag,
                camBase.y + (Math.random() - 0.5) * mag,
                camBase.z + (Math.random() - 0.5) * mag,
            );
        } else {
            state.shaking = false;
        }
    }

    renderer.render(scene, camera);
}

// 16. EVENT LISTENERS

// ── Tombol START ──
document.getElementById("start-btn").addEventListener("click", () => {
    Audio.resume(); // buka AudioContext via user gesture
    Audio.startBGM(); // BGM mulai SAAT user klik mulai

    document.getElementById("start-screen").classList.add("hidden");
    document.getElementById("ui").classList.remove("hidden");

    state.started = true;
    initGame();
});

// ── Difficulty di start screen ──
document.querySelectorAll("#start-difficulty .diff-btn").forEach(btn => {
    btn.addEventListener("click", () => {
        document.querySelectorAll("#start-difficulty .diff-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        state.speed = CONFIG.speed[btn.dataset.speed];
        // Sync ke tombol in-game
        document.querySelectorAll("#controls .diff-btn").forEach(b => {
            b.classList.toggle("active", b.dataset.speed === btn.dataset.speed);
        });
    });
});

// ── Difficulty in-game ──
document.querySelectorAll("#controls .diff-btn").forEach(btn => {
    btn.addEventListener("click", () => {
        document.querySelectorAll("#controls .diff-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        state.speed = CONFIG.speed[btn.dataset.speed];
    });
});

// ── Klik kiri canvas → drop ──
canvas.addEventListener("click", e => {
    if (e.button !== 0 || !state.started) return;
    dropBlock();
});

// ── Orbit klik kanan tahan ──
canvas.addEventListener("mousedown", e => {
    if (e.button === 2 && state.orbitEnabled) {
        isRightDragging = true;
        prevMouse = { x: e.clientX, y: e.clientY };
    }
});

canvas.addEventListener("mousemove", e => {
    if (!isRightDragging) return;
    const dx = e.clientX - prevMouse.x;
    orbitTheta -= dx * 0.005;

    // Rotasi offset kamera secara horizontal
    const baseR = Math.sqrt(8 ** 2 + 14 ** 2); // radius horizontal asal
    const baseAngle = Math.atan2(8, 14); // sudut asal
    const angle = baseAngle + orbitTheta;
    CONFIG.camOffset.x = baseR * Math.sin(angle);
    CONFIG.camOffset.z = baseR * Math.cos(angle);

    prevMouse = { x: e.clientX, y: e.clientY };
});

canvas.addEventListener("mouseup", e => {
    if (e.button === 2) isRightDragging = false;
});
canvas.addEventListener("mouseleave", () => {
    isRightDragging = false;
});
canvas.addEventListener("contextmenu", e => e.preventDefault());

// ── Keyboard ──
document.addEventListener("keydown", e => {
    if (e.code === "Space") {
        e.preventDefault();
        if (state.started) dropBlock();
    }
    if (e.code === "KeyR" && state.started) initGame();
});

// ── Restart buttons ──
document.getElementById("restart-btn").addEventListener("click", () => {
    Audio.resume();
    if (!Audio.bgmNode) Audio.startBGM(); // pastikan BGM tetap jalan
    initGame();
});

document.getElementById("play-again-btn").addEventListener("click", () => {
    Audio.resume();
    Audio.startBGM();
    document.getElementById("gameover-screen").classList.add("hidden");
    initGame();
});

// ── Resize ──
window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

// 17. INIT AWAL
updateScoreUI(); // tampilkan high score di start screen
animate(); // render loop jalan dari awal (scene kosong sampai start)
