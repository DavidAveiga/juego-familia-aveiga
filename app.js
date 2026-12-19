(() => {
  'use strict';

  const DEFAULT_DURATION_SEC = 180;
  const DURATION_STORAGE_KEY = 'aveiga_az_duration_sec';
  const MAX_FREE_SKIPS = 3;
  const TOURNAMENT_STORAGE_KEY = 'charadas_az_tournament_v2';
  const NORMAL_SESSION_STORAGE_KEY = 'charadas_az_normal_session_v1';

  const SOUND_ON_ICON = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor"></polygon>
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
    </svg>`;
  const SOUND_OFF_ICON = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor"></polygon>
      <line x1="23" y1="9" x2="17" y2="15"></line>
      <line x1="17" y1="9" x2="23" y2="15"></line>
    </svg>`;

  // ==================== DOM REFERENCES ====================
  const $ = (id) => document.getElementById(id);

  const screens = {
    menu: $('screenMenu'),
    normalSetup: $('screenNormalSetup'),
    normalWinner: $('screenNormalWinner'),
    tournamentSetup: $('screenTournamentSetup'),
    bracket: $('screenBracket'),
    ready: $('screenReady'),
    game: $('screenGame'),
    result: $('screenResult'),
    podium: $('screenPodium'),
    viewerJoin: $('screenViewerJoin'),
    viewerLive: $('screenViewerLive')
  };

  // ==================== APP STATE ====================
  let currentScreen = 'menu';
  let tournament = loadTournament();
  let normalSession = loadNormalSession();
  let selectedDurationSec = loadSelectedDurationSec();

  let game = null;
  let timerRafId = null;
  let countdownInterval = null;
  let lastUrgentSecond = -1;
  let lastBroadcastTimerSec = -1;
  let toastTimeout = null;
  let confettiAnimId = null;
  let userToggledWord = false;
  let wordHiddenLocally = false;
  let lastViewerActionSeq = -1;
  let viewerFlashTimeout = null;
  let lastViewerWord = '';
  let notifiedViewerConnected = false;

  const dragState = {
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    dx: 0,
    dy: 0
  };

  // ==================== HELPERS ====================
  function pad2(n) {
    return String(Math.max(0, Math.floor(n))).padStart(2, '0');
  }

  function formatScoreTwo(n) {
    const val = Math.round(n);
    if (val < 0) return `-${pad2(Math.abs(val))}`;
    return pad2(val);
  }

  function formatRemainingMMSS(ms) {
    const clamped = Math.max(0, ms);
    const totalSec = Math.ceil(clamped / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${pad2(m)}:${pad2(s)}`;
  }

  function formatElapsedPrecise(ms) {
    const clamped = Math.max(0, Math.round(ms));
    const totalTenths = Math.floor(clamped / 100);
    const tenths = totalTenths % 10;
    const totalSec = Math.floor(totalTenths / 10);
    const s = totalSec % 60;
    const m = Math.floor(totalSec / 60);
    return `${pad2(m)}:${pad2(s)}.${tenths}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg, duration = 2200) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      el.classList.remove('show');
    }, duration);
  }

  function showScreen(name) {
    stopConfetti();
    Object.entries(screens).forEach(([key, el]) => {
      el.classList.toggle('active', key === name);
    });
    currentScreen = name;

    if (name === 'menu') {
      updateMenuHints();
      broadcastHostState({ phase: 'waiting', playerName: '', word: '', letter: '', lastAction: null });
    } else if (name === 'normalSetup') {
      renderNormalSetup();
      broadcastHostState({ phase: 'waiting', playerName: '', word: '', letter: '', lastAction: null });
    } else if (name === 'normalWinner') {
      renderNormalWinner();
      launchConfetti(140);
    } else if (name === 'bracket') {
      renderBracket();
      broadcastHostState({ phase: 'waiting', playerName: '', word: '', letter: '', lastAction: null });
    } else if (name === 'podium') {
      renderPodium();
      launchConfetti(140);
    } else if (name === 'viewerLive') {
      window.sessionSync.requestWakeLock();
      fitViewerWordFontSize();
    } else if (name === 'game') {
      window.sessionSync.requestWakeLock();
      applyWordVisibility();
    }
  }

  // ==================== DUAL-DEVICE SYNC UI ====================
  function applyWordVisibility() {
    const screenGame = $('screenGame');
    screenGame.classList.toggle('word-hidden', wordHiddenLocally);
    const svg = $('eyeIconSvg');
    if (svg) {
      svg.innerHTML = wordHiddenLocally
        ? '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/>'
        : '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>';
    }
  }

  function updateHostRoomUI(status = window.sessionSync.status, count = window.sessionSync.getConnectedCount()) {
    const id = window.sessionSync.roomId || '-----';
    $('menuRoomIdText').textContent = id;
    $('readyRoomIdText').textContent = id;
    $('gameRoomIdText').textContent = id;

    const dotClass = count > 0
      ? 'connected'
      : status === 'error'
        ? 'error'
        : 'waiting';

    ['hostRoomDot', 'readyRoomDot', 'gameRoomDot'].forEach((dotId) => {
      const el = $(dotId);
      if (el) {
        el.classList.remove('waiting', 'connected', 'error');
        el.classList.add(dotClass);
      }
    });

    // Si se conecta un 2° teléfono y el usuario no ha forzado mostrar/ocultar manualmente,
    // oculta la palabra aquí para que este teléfono muestre solo la letra en grande.
    if (!userToggledWord && window.sessionSync.role === 'host') {
      wordHiddenLocally = count > 0;
      applyWordVisibility();
    }
  }

  function copyRoomLink() {
    const url = window.sessionSync.getViewerUrl();
    const id = window.sessionSync.roomId;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url)
        .then(() => showToast(`ID ${id} copiado · Abre el enlace en el 2° teléfono`))
        .catch(() => showToast(`ID del juego: ${id}`));
    } else {
      showToast(`ID del juego: ${id}`);
    }
  }

  function broadcastHostState(patch) {
    if (window.sessionSync.role === 'host') {
      window.sessionSync.broadcast(patch);
    }
  }

  function fitViewerWordFontSize() {
    const el = $('viewerMainWord');
    if (!el) return;
    el.style.fontSize = '';
    const maxW = Math.max(180, window.innerWidth - 36);
    const maxH = Math.max(120, window.innerHeight * 0.68);
    let size = Math.min(window.innerHeight * 0.34, 180);
    el.style.fontSize = `${size}px`;
    while ((el.scrollWidth > maxW || el.scrollHeight > maxH) && size > 20) {
      size -= 3;
      el.style.fontSize = `${size}px`;
    }
  }

  function renderViewerState(state) {
    if (!state) return;
    const wordEl = $('viewerMainWord');
    const subEl = $('viewerSubInfo');
    const timerEl = $('viewerLiveTimer');
    const flashEl = $('viewerFlashLayer');

    let newText = 'ESPERANDO…';
    let subText = 'La palabra aparecerá aquí automáticamente';
    let showTimer = false;

    if (state.phase === 'waiting') {
      newText = state.playerName ? `LISTO: ${state.playerName.toUpperCase()}` : 'ESPERANDO JUEGO';
      subText = state.playerName
        ? 'Conectado · Esperando que inicie el turno…'
        : 'Conectado · La palabra aparecerá aquí apenas inicie el juego';
    } else if (state.phase === 'countdown') {
      newText = state.countdownVal || '3';
      subText = '¡Prepárate!';
    } else if (state.phase === 'playing') {
      // SOLO la palabra (sin la letra) en toda la pantalla morada
      newText = state.word || '';
      subText = '';
      showTimer = true;
    } else if (state.phase === 'paused') {
      newText = 'EN PAUSA';
      subText = 'El otro teléfono pausó el juego';
      showTimer = true;
    } else if (state.phase === 'finished') {
      newText = `${formatScoreTwo(state.score ?? 0)} PTS`;
      subText = '¡Turno terminado!';
    }

    if (showTimer && typeof state.remainingMs === 'number') {
      timerEl.textContent = formatRemainingMMSS(state.remainingMs);
      timerEl.classList.remove('hidden');
      timerEl.classList.toggle('urgent', state.remainingMs <= 10000);
    } else {
      timerEl.classList.add('hidden');
    }

    if (newText !== lastViewerWord) {
      lastViewerWord = newText;
      wordEl.textContent = newText;
      fitViewerWordFontSize();
      wordEl.classList.remove('pop');
      void wordEl.offsetWidth;
      wordEl.classList.add('pop');
    }

    if (subText) {
      subEl.textContent = subText;
      subEl.classList.remove('hidden');
    } else {
      subEl.classList.add('hidden');
    }

    // Flash visual sutil al avanzar / pasar / penalizar en el otro teléfono
    if (state.lastAction && state.actionSeq !== lastViewerActionSeq) {
      lastViewerActionSeq = state.actionSeq;
      flashEl.classList.remove('flash-correct', 'flash-skip', 'flash-penalty');
      void flashEl.offsetWidth;
      if (state.lastAction === 'correct') flashEl.classList.add('flash-correct');
      else if (state.lastAction === 'skip') flashEl.classList.add('flash-skip');
      else if (state.lastAction === 'penalty') flashEl.classList.add('flash-penalty');
      clearTimeout(viewerFlashTimeout);
      viewerFlashTimeout = setTimeout(() => {
        flashEl.classList.remove('flash-correct', 'flash-skip', 'flash-penalty');
      }, 280);
    }
  }

  function handleSyncEvent(evt) {
    if (!evt) return;
    if (evt.role === 'host' && evt.kind === 'status') {
      const cnt = evt.count || 0;
      updateHostRoomUI(evt.status, cnt);
      if (cnt > 0 && !notifiedViewerConnected) {
        notifiedViewerConnected = true;
        if (currentScreen !== 'game') {
          showToast(`2° teléfono conectado (ID ${evt.roomId})`, 2000);
        }
      } else if (cnt === 0) {
        notifiedViewerConnected = false;
      }
      return;
    }

    if (evt.role === 'viewer') {
      const dot = $('viewerLiveDot');
      const statusTxt = $('viewerLiveStatusText');
      const joinStatus = $('viewerJoinStatus');

      if (evt.kind === 'status') {
        dot.classList.remove('waiting', 'connected', 'error');
        if (evt.status === 'connected') {
          dot.classList.add('connected');
          statusTxt.textContent = 'Conectado';
          joinStatus.classList.remove('error');
          joinStatus.textContent = '¡Conectado!';
          if (!lastViewerWord || lastViewerWord === 'CONECTANDO…') {
            $('viewerMainWord').textContent = 'ESPERANDO JUEGO';
            $('viewerSubInfo').textContent = 'Conectado · La palabra aparecerá aquí apenas inicie el juego';
            $('viewerSubInfo').classList.remove('hidden');
            lastViewerWord = 'ESPERANDO JUEGO';
            fitViewerWordFontSize();
          }
        } else {
          dot.classList.add('waiting');
          const detail = evt.detail || `Conectando a ${evt.roomId}…`;
          statusTxt.textContent = detail;
          joinStatus.classList.remove('error');
          joinStatus.textContent = detail;
        }
      } else if (evt.kind === 'waiting_host') {
        dot.classList.remove('connected', 'error');
        dot.classList.add('waiting');
        statusTxt.textContent = 'Buscando sala…';
        $('viewerSubInfo').textContent = evt.message || `Esperando al otro teléfono con ID ${evt.roomId}.`;
        $('viewerSubInfo').classList.remove('hidden');
      } else if (evt.kind === 'error') {
        dot.classList.remove('waiting', 'connected');
        dot.classList.add('error');
        statusTxt.textContent = 'Sin conexión';
        joinStatus.classList.add('error');
        joinStatus.textContent = evt.message || 'No se pudo conectar.';
      } else if (evt.kind === 'state') {
        renderViewerState(evt.state);
      }
    }
  }

  function connectAsViewerWithCode(rawCode) {
    const code = String(rawCode || '').replace(/\D/g, '').slice(0, 5);
    if (code.length < 4) {
      $('viewerJoinStatus').classList.add('error');
      $('viewerJoinStatus').textContent = 'Ingresa el ID de 5 dígitos del otro teléfono.';
      return;
    }
    lastViewerWord = '';
    lastViewerActionSeq = -1;
    $('viewerLiveRoomId').textContent = code;
    $('viewerLiveStatusText').textContent = 'Conectando…';
    $('viewerMainWord').textContent = 'CONECTANDO…';
    $('viewerSubInfo').textContent = `Buscando sala ${code}…`;
    $('viewerSubInfo').classList.remove('hidden');
    $('viewerLiveTimer').classList.add('hidden');
    showScreen('viewerLive');
    window.sessionSync.joinAsViewer(code);
  }

  function syncSoundButtons() {
    const html = window.soundEngine.muted ? SOUND_OFF_ICON : SOUND_ON_ICON;
    $('btnToggleSoundMenu').innerHTML = html;
    $('btnToggleSoundGame').innerHTML = html;
  }

  function formatDurationShort(sec) {
    const clamped = Math.max(10, Math.round(sec));
    const m = Math.floor(clamped / 60);
    const s = clamped % 60;
    return `${m}:${pad2(s)}`;
  }

  function loadSelectedDurationSec() {
    try {
      const raw = parseInt(localStorage.getItem(DURATION_STORAGE_KEY), 10);
      if (Number.isFinite(raw) && raw >= 10 && raw <= 900) return raw;
    } catch {
      // ignore
    }
    return DEFAULT_DURATION_SEC;
  }

  function saveSelectedDurationSec(sec) {
    selectedDurationSec = Math.max(10, Math.min(900, Math.round(sec)));
    try {
      localStorage.setItem(DURATION_STORAGE_KEY, String(selectedDurationSec));
    } catch {
      // ignore
    }
    syncTimePickerUI();
  }

  function getActiveDurationMs() {
    if (game && typeof game.durationMs === 'number' && game.durationMs > 0) {
      return game.durationMs;
    }
    return selectedDurationSec * 1000;
  }

  function syncTimePickerUI() {
    const label = formatDurationShort(selectedDurationSec);
    const preview = $('normalTimePreview');
    if (preview) preview.textContent = label;
    const ruleLbl = $('normalRuleTimeLabel');
    if (ruleLbl) ruleLbl.textContent = `${label} min`;
    const btnBegin = $('btnBeginCountdown');
    if (btnBegin && currentScreen !== 'ready') {
      btnBegin.textContent = `¡LISTO! INICIAR (${label})`;
    }

    const presets = [60, 120, 180, 240, 300];
    const isPreset = presets.includes(selectedDurationSec);
    const mVal = Math.floor(selectedDurationSec / 60);
    const sVal = selectedDurationSec % 60;

    document.querySelectorAll('.time-presets').forEach((group) => {
      group.querySelectorAll('.time-chip').forEach((chip) => {
        if (chip.dataset.custom) {
          chip.classList.toggle('active', !isPreset);
        } else {
          chip.classList.toggle('active', Number(chip.dataset.sec) === selectedDurationSec);
        }
      });
    });

    ['normal', 'tournament'].forEach((prefix) => {
      const wrap = $(`${prefix}CustomTimeWrap`);
      const minEl = $(`${prefix}CustomMin`);
      const secEl = $(`${prefix}CustomSec`);
      if (wrap) wrap.classList.toggle('hidden', isPreset && !wrap.dataset.forceOpen);
      if (minEl && document.activeElement !== minEl) minEl.value = String(mVal);
      if (secEl && document.activeElement !== secEl) secEl.value = String(sVal);
    });
  }

  function isFullscreenActive() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement);
  }

  function updateFullscreenButtonsUI() {
    const active = isFullscreenActive();
    ['btnFullscreenMenu', 'btnFullscreenGame', 'btnFullscreenViewer'].forEach((id) => {
      const btn = $(id);
      if (!btn) return;
      btn.classList.toggle('is-fs', active);
      btn.innerHTML = active
        ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>`;
    });
  }

  function isIOSDevice() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function tryRequestFullscreenSilent() {
    if (isFullscreenActive()) return;
    const el = document.documentElement;
    try {
      if (el.requestFullscreen) {
        const p = el.requestFullscreen({ navigationUI: 'hide' });
        if (p && p.then) {
          p.then(() => {
            if (screen.orientation && screen.orientation.lock) {
              screen.orientation.lock('landscape').catch(() => {});
            }
          }).catch(() => {});
        }
      } else if (el.webkitRequestFullscreen) {
        el.webkitRequestFullscreen();
      }
    } catch {
      // ignore silently
    }
  }

  function toggleFullscreen() {
    const doc = document;
    const el = document.documentElement;

    if (isFullscreenActive()) {
      const exit = doc.exitFullscreen || doc.webkitExitFullscreen || doc.mozCancelFullScreen || doc.msExitFullscreen;
      if (exit) {
        try {
          const r = exit.call(doc);
          if (r && r.catch) r.catch(() => {});
        } catch {}
      }
      return;
    }

    const req = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen;
    if (!req) {
      if (isIOSDevice()) {
        showToast('En iPhone: toca Compartir → Añadir a pantalla de inicio para pantalla completa', 4200);
      } else {
        showToast('Tu navegador bloquea pantalla completa. Añádela a pantalla de inicio.', 3600);
      }
      return;
    }

    try {
      const res = el.requestFullscreen
        ? el.requestFullscreen({ navigationUI: 'hide' })
        : req.call(el);
      if (res && typeof res.then === 'function') {
        res.then(() => {
          updateFullscreenButtonsUI();
          if (screen.orientation && screen.orientation.lock) {
            screen.orientation.lock('landscape').catch(() => {});
          }
        }).catch(() => {
          if (isIOSDevice()) {
            showToast('En iPhone: toca Compartir → Añadir a pantalla de inicio para ocultar barras', 4200);
          } else {
            showToast('Para ocultar barras totalmente: menú del navegador → Añadir a pantalla de inicio', 3600);
          }
        });
      }
    } catch {
      showToast('Para ocultar barras totalmente: menú del navegador → Añadir a pantalla de inicio', 3600);
    }
  }

  // Compara dos resultados:
  // 1) Mayor puntaje (puntos netos) gana.
  // 2) Si empatan en puntaje (ej. ambos completaron todas las palabras), menor tiempo gana.
  // 3) Si empatan en ambos, mayor cantidad de palabras acertadas gana.
  function compareResults(a, b) {
    if (a.score !== b.score) {
      return a.score > b.score ? -1 : 1;
    }
    const ta = Math.round(a.elapsedMs / 100);
    const tb = Math.round(b.elapsedMs / 100);
    if (ta !== tb) {
      return ta < tb ? -1 : 1;
    }
    if (a.elapsedMs !== b.elapsedMs) {
      return a.elapsedMs < b.elapsedMs ? -1 : 1;
    }
    const ca = a.correctCount ?? 0;
    const cb = b.correctCount ?? 0;
    if (ca !== cb) {
      return ca > cb ? -1 : 1;
    }
    return 0;
  }

  // ==================== STORAGE ====================
  function createEmptyNormalSession() {
    return {
      startedAt: Date.now(),
      players: [], // { id, name, score, correctCount, elapsedMs, completedAll, freeSkipsUsed, penaltySkips, timestamp }
      lastPlayerId: null
    };
  }

  function loadNormalSession() {
    try {
      const raw = localStorage.getItem(NORMAL_SESSION_STORAGE_KEY);
      if (!raw) return createEmptyNormalSession();
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.players)) return createEmptyNormalSession();
      return parsed;
    } catch {
      return createEmptyNormalSession();
    }
  }

  function saveNormalSession() {
    try {
      localStorage.setItem(NORMAL_SESSION_STORAGE_KEY, JSON.stringify(normalSession));
    } catch {
      // ignore
    }
  }

  function loadTournament() {
    try {
      const raw = localStorage.getItem(TOURNAMENT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.round1)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function saveTournament() {
    try {
      if (tournament) {
        localStorage.setItem(TOURNAMENT_STORAGE_KEY, JSON.stringify(tournament));
      } else {
        localStorage.removeItem(TOURNAMENT_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
  }

  // ==================== CONFETTI ====================
  function launchConfetti(count = 95) {
    const canvas = $('confettiCanvas');
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const colors = ['#FFFFFF', '#FFD54F', '#52008B', '#9C27B0', '#00E676', '#FFAB40'];
    const particles = Array.from({ length: count }, () => ({
      x: Math.random() * window.innerWidth,
      y: -20 - Math.random() * 140,
      w: 6 + Math.random() * 8,
      h: 4 + Math.random() * 6,
      vx: (Math.random() - 0.5) * 4.5,
      vy: 2.5 + Math.random() * 4.2,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.25,
      color: colors[Math.floor(Math.random() * colors.length)]
    }));

    let frames = 0;
    function step() {
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      particles.forEach((p) => {
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vr;
        p.vy += 0.04;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      });
      frames++;
      if (frames < 210) {
        confettiAnimId = requestAnimationFrame(step);
      } else {
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        confettiAnimId = null;
      }
    }
    stopConfetti();
    confettiAnimId = requestAnimationFrame(step);
  }

  function stopConfetti() {
    if (confettiAnimId) {
      cancelAnimationFrame(confettiAnimId);
      confettiAnimId = null;
    }
    const canvas = $('confettiCanvas');
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  // ==================== MENU HINTS ====================
  function updateMenuHints() {
    // Los subtítulos del menú principal fueron simplificados.
  }

  // ==================== NORMAL MODE SESSION ====================
  function getSortedNormalPlayers() {
    return normalSession.players.slice().sort(compareResults);
  }

  function buildRankingRowsHtml(sortedPlayers, lastId) {
    if (!sortedPlayers.length) {
      return '<div class="history-empty">Aún no hay participantes en esta sesión. ¡Empieza el primer turno!</div>';
    }
    return sortedPlayers.map((item, idx) => {
      const isLeader = idx === 0;
      const isLast = item.id === lastId;
      const penTxt = item.penaltySkips > 0 ? ` · -${item.penaltySkips} pen.` : '';
      return `
        <div class="history-item ${isLeader ? 'is-leader' : ''} ${isLast ? 'is-last' : ''}">
          <span class="h-rank">${isLeader ? '★' : idx + 1}</span>
          <div style="min-width:0">
            <span class="h-name">${escapeHtml(item.name)}${isLast ? ' (último)' : ''}</span>
            <span class="h-sub">${item.correctCount ?? 0}/27 palabras${penTxt}</span>
          </div>
          <span class="h-score">${formatScoreTwo(item.score)} pts</span>
          <span class="h-time">${formatElapsedPrecise(item.elapsedMs)}</span>
        </div>
      `;
    }).join('');
  }

  function renderNormalSetup() {
    const players = normalSession.players;
    const sorted = getSortedNormalPlayers();
    $('sessionPlayerCount').textContent = String(players.length);
    $('normalHistoryList').innerHTML = buildRankingRowsHtml(sorted, normalSession.lastPlayerId);

    const lastBanner = $('lastPlayedBanner');
    const finishBtn = $('btnFinishNormalSession');
    if (players.length > 0) {
      const last = players.find((p) => p.id === normalSession.lastPlayerId) || players[players.length - 1];
      const penNote = last.penaltySkips > 0 ? ` · Penalización: -${last.penaltySkips}` : '';
      $('lastPlayedText').textContent =
        `${last.name}: ${formatScoreTwo(last.score)} pts · ${last.correctCount ?? 0}/27 palabras · ${formatElapsedPrecise(last.elapsedMs)}${penNote}`;
      lastBanner.classList.remove('hidden');
      finishBtn.classList.remove('hidden');
    } else {
      lastBanner.classList.add('hidden');
      finishBtn.classList.add('hidden');
    }
  }

  function getNormalWinnerReason(sorted) {
    if (sorted.length < 2) {
      return sorted[0].completedAll
        ? 'Completó todas las palabras A → Z'
        : 'Único participante registrado';
    }
    const w = sorted[0];
    const r = sorted[1];
    if (w.score === r.score) {
      return w.completedAll
        ? 'Completó todas las palabras en menor tiempo'
        : 'Desempate ganado por menor tiempo';
    }
    return `Mayor puntaje en ${formatDurationShort(selectedDurationSec)}`;
  }

  function renderNormalWinner() {
    const sorted = getSortedNormalPlayers();
    if (!sorted.length) {
      showScreen('normalSetup');
      return;
    }
    const winner = sorted[0];
    $('nwWinnerName').textContent = winner.name;
    $('nwWinnerReason').textContent = getNormalWinnerReason(sorted);
    $('nwWinnerScore').textContent = formatScoreTwo(winner.score);
    $('nwWinnerWords').textContent = `${winner.correctCount ?? 0} / 27`;
    $('nwWinnerTime').textContent = formatElapsedPrecise(winner.elapsedMs);
    $('nwTotalCount').textContent = `${sorted.length} participante${sorted.length === 1 ? '' : 's'}`;
    $('nwRankingTable').innerHTML = buildRankingRowsHtml(sorted, normalSession.lastPlayerId);
    window.soundEngine.playChampion();
  }

  function resetNormalSession(showMessage = true) {
    normalSession = createEmptyNormalSession();
    saveNormalSession();
    window.wordDeckManager.resetAll(); // Mezcla automática al iniciar un nuevo juego
    $('normalPlayerName').value = '';
    if (showMessage) {
      showToast('Nuevo juego normal · Palabras mezcladas automáticamente');
    }
  }

  // ==================== TOURNAMENT SETUP & LOGIC ====================
  function buildParticipantInputs(existingNames) {
    const grid = $('participantInputsGrid');
    grid.innerHTML = '';
    for (let i = 0; i < 12; i++) {
      const val = existingNames && existingNames[i] ? existingNames[i] : '';
      const wrap = document.createElement('div');
      wrap.className = 'p-input-wrap';
      wrap.innerHTML = `
        <span class="p-num">${i + 1}</span>
        <input type="text" maxlength="22" placeholder="Participante ${i + 1}" value="${escapeHtml(val)}" data-idx="${i}" autocomplete="off" />
      `;
      grid.appendChild(wrap);
    }
  }

  function getInputParticipantNames() {
    const inputs = Array.from(document.querySelectorAll('#participantInputsGrid input'));
    return inputs.map((inp, idx) => inp.value.trim() || `Participante ${idx + 1}`);
  }

  function shuffleParticipantsInputs() {
    const names = getInputParticipantNames();
    for (let i = names.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [names[i], names[j]] = [names[j], names[i]];
    }
    buildParticipantInputs(names);
    showToast('Emparejamientos mezclados');
  }

  function createMatch(id, label, p1 = null, p2 = null) {
    return {
      id,
      label,
      p1: p1 ? { name: p1, score: null, correctCount: null, elapsedMs: null, freeSkipsUsed: null, penaltySkips: null } : null,
      p2: p2 ? { name: p2, score: null, correctCount: null, elapsedMs: null, freeSkipsUsed: null, penaltySkips: null } : null,
      winnerSlot: null
    };
  }

  function createTournamentFromNames(names) {
    // Mezcla automática del banco de palabras al iniciar un nuevo torneo
    window.wordDeckManager.resetAll();

    const r1 = [];
    for (let i = 0; i < 6; i++) {
      r1.push(createMatch(`R1-M${i + 1}`, `Duelo ${i + 1}`, names[i * 2], names[i * 2 + 1]));
    }
    tournament = {
      createdAt: Date.now(),
      durationMs: selectedDurationSec * 1000,
      participants: names.slice(),
      round1: r1,
      round2: [
        createMatch('R2-M1', 'Duelo 7'),
        createMatch('R2-M2', 'Duelo 8'),
        createMatch('R2-M3', 'Duelo 9')
      ],
      byeWinner: null,
      semi: createMatch('SEMI', 'Semifinal'),
      final: createMatch('FINAL', 'Gran Final'),
      stage: 'round1',
      podium: null
    };
    saveTournament();
    showScreen('bracket');
    showToast('¡Torneo creado! Palabras mezcladas automáticamente');
  }

  function getMatchWinnerObj(match) {
    if (!match || !match.winnerSlot || match.winnerSlot === 'tie') return null;
    return match[match.winnerSlot];
  }

  function getMatchLoserObj(match) {
    if (!match || !match.winnerSlot || match.winnerSlot === 'tie') return null;
    return match.winnerSlot === 'p1' ? match.p2 : match.p1;
  }

  function findMatchById(matchId) {
    if (!tournament) return null;
    for (const m of tournament.round1) if (m.id === matchId) return m;
    for (const m of tournament.round2) if (m.id === matchId) return m;
    if (tournament.semi && tournament.semi.id === matchId) return tournament.semi;
    if (tournament.final && tournament.final.id === matchId) return tournament.final;
    return null;
  }

  function advanceTournamentState() {
    if (!tournament) return;

    if (tournament.stage === 'round1' && tournament.round1.every((m) => m.winnerSlot && m.winnerSlot !== 'tie')) {
      for (let i = 0; i < 3; i++) {
        const w1 = getMatchWinnerObj(tournament.round1[i * 2]);
        const w2 = getMatchWinnerObj(tournament.round1[i * 2 + 1]);
        tournament.round2[i] = createMatch(`R2-M${i + 1}`, `Duelo ${7 + i}`, w1.name, w2.name);
      }
      tournament.stage = 'round2';
      showToast('¡Ronda 1 completa! Comienza Ronda 2 (6 → 3)');
    }

    if (tournament.stage === 'round2' && tournament.round2.every((m) => m.winnerSlot && m.winnerSlot !== 'tie')) {
      const winners = tournament.round2.map((m) => {
        const w = getMatchWinnerObj(m);
        return { matchId: m.id, name: w.name, score: w.score, correctCount: w.correctCount, elapsedMs: w.elapsedMs };
      });
      winners.sort(compareResults);

      const directFinalist = winners[0];
      tournament.byeWinner = {
        name: directFinalist.name,
        score: directFinalist.score,
        correctCount: directFinalist.correctCount,
        elapsedMs: directFinalist.elapsedMs
      };
      tournament.semi = createMatch('SEMI', 'Semifinal', winners[1].name, winners[2].name);
      tournament.final = createMatch('FINAL', 'Gran Final', directFinalist.name, null);
      tournament.stage = 'semi';
      showToast(`⚡ ${directFinalist.name} pasa DIRECTO a la Final`);
    }

    if (tournament.stage === 'semi' && tournament.semi.winnerSlot && tournament.semi.winnerSlot !== 'tie') {
      const semiWinner = getMatchWinnerObj(tournament.semi);
      tournament.final = createMatch('FINAL', 'Gran Final', tournament.byeWinner.name, semiWinner.name);
      tournament.stage = 'final';
      const thirdPlace = getMatchLoserObj(tournament.semi);
      showToast(`🥉 ${thirdPlace.name} queda 3er lugar · ¡Sigue la GRAN FINAL!`);
    }

    if (tournament.stage === 'final' && tournament.final.winnerSlot && tournament.final.winnerSlot !== 'tie') {
      const champ = getMatchWinnerObj(tournament.final);
      const runnerUp = getMatchLoserObj(tournament.final);
      const third = getMatchLoserObj(tournament.semi);
      tournament.podium = {
        first: { name: champ.name, score: champ.score, correctCount: champ.correctCount, elapsedMs: champ.elapsedMs },
        second: { name: runnerUp.name, score: runnerUp.score, correctCount: runnerUp.correctCount, elapsedMs: runnerUp.elapsedMs },
        third: { name: third.name, score: third.score, correctCount: third.correctCount, elapsedMs: third.elapsedMs }
      };
      tournament.stage = 'finished';
      window.soundEngine.playChampion();
    }

    saveTournament();
  }

  function getNextPlayableAction() {
    if (!tournament) return null;
    if (tournament.stage === 'round1') {
      for (const m of tournament.round1) {
        if (!m.winnerSlot || m.winnerSlot === 'tie') return getPendingSlotForMatch(m, 'Ronda 1');
      }
    }
    if (tournament.stage === 'round2') {
      for (const m of tournament.round2) {
        if (!m.winnerSlot || m.winnerSlot === 'tie') return getPendingSlotForMatch(m, 'Ronda 2');
      }
    }
    if (tournament.stage === 'semi' && (!tournament.semi.winnerSlot || tournament.semi.winnerSlot === 'tie')) {
      return getPendingSlotForMatch(tournament.semi, 'Semifinal (2° finalista y 3er lugar)');
    }
    if (tournament.stage === 'final' && (!tournament.final.winnerSlot || tournament.final.winnerSlot === 'tie')) {
      return getPendingSlotForMatch(tournament.final, 'Gran Final');
    }
    return null;
  }

  function getPendingSlotForMatch(match, stageLabel) {
    if (match.winnerSlot === 'tie') {
      return { match, slot: 'p1', stageLabel, isTiebreak: true };
    }
    if (match.p1 && match.p1.score === null) {
      return { match, slot: 'p1', stageLabel, isTiebreak: false };
    }
    if (match.p2 && match.p2.score === null) {
      return { match, slot: 'p2', stageLabel, isTiebreak: false };
    }
    return null;
  }

  function formatPlayerStat(p) {
    if (!p || p.score === null) return 'Pend.';
    return `${formatScoreTwo(p.score)} · ${formatElapsedPrecise(p.elapsedMs)}`;
  }

  function renderMatchCardHtml(match, stageLabel, isPlayable, isCurrent) {
    const p1Name = match.p1 ? match.p1.name : 'Por definir';
    const p2Name = match.p2 ? match.p2.name : 'Por definir';
    const p1Win = match.winnerSlot === 'p1';
    const p2Win = match.winnerSlot === 'p2';
    const statusText = match.winnerSlot === 'tie'
      ? 'Empate'
      : match.winnerSlot
        ? 'Listo'
        : isCurrent
          ? 'Siguiente'
          : (match.p1 && match.p2 ? 'Pendiente' : 'En espera');

    let btnHtml = '';
    if (isPlayable && match.p1 && match.p2 && (!match.winnerSlot || match.winnerSlot === 'tie')) {
      const nextSlot = (match.winnerSlot === 'tie' || match.p1.score === null) ? 'p1' : 'p2';
      const btnText = match.winnerSlot === 'tie'
        ? 'Desempatar duelo'
        : (nextSlot === 'p1' ? `Jugar: ${p1Name}` : `Turno de: ${p2Name}`);
      btnHtml = `<button class="match-play-btn" data-play-match="${match.id}" data-stage-label="${escapeHtml(stageLabel)}">${escapeHtml(btnText)}</button>`;
    }

    return `
      <div class="match-card ${isCurrent ? 'is-current' : ''} ${(!match.p1 || !match.p2) ? 'is-pending' : ''}">
        <div class="match-head">
          <span>${escapeHtml(match.label)}</span>
          <span>${statusText}</span>
        </div>
        <div class="match-player-row ${p1Win ? 'winner' : ''}">
          <span class="mp-name">${p1Win ? '✓ ' : ''}${escapeHtml(p1Name)}</span>
          <span class="mp-stat">${match.p1 ? formatPlayerStat(match.p1) : '-'}</span>
        </div>
        <div class="match-player-row ${p2Win ? 'winner' : ''}">
          <span class="mp-name">${p2Win ? '✓ ' : ''}${escapeHtml(p2Name)}</span>
          <span class="mp-stat">${match.p2 ? formatPlayerStat(match.p2) : '-'}</span>
        </div>
        ${btnHtml}
      </div>
    `;
  }

  function renderBracket() {
    if (!tournament) return;

    const stageNames = {
      round1: 'RONDA 1 (12 → 6)',
      round2: 'RONDA 2 (6 → 3)',
      semi: 'SEMIFINAL (3 → 2)',
      final: 'GRAN FINAL',
      finished: 'TORNEO FINALIZADO'
    };
    $('bracketTitle').textContent = stageNames[tournament.stage] || 'LLAVES DEL TORNEO';

    const nextAction = getNextPlayableAction();
    const banner = $('nextMatchBanner');
    if (tournament.stage === 'finished' && tournament.podium) {
      banner.innerHTML = `
        <div class="next-match-info">
          <span class="nm-tag">¡CAMPEÓN CORONADO!</span>
          <span class="nm-title">🏆 ${escapeHtml(tournament.podium.first.name)} · 2° ${escapeHtml(tournament.podium.second.name)} · 3° ${escapeHtml(tournament.podium.third.name)}</span>
        </div>
        <button class="btn btn-secondary" id="btnGoPodiumFromBanner">Ver Podio</button>
      `;
      $('btnGoPodiumFromBanner').onclick = () => showScreen('podium');
    } else if (nextAction) {
      const m = nextAction.match;
      const activePlayer = nextAction.slot === 'p1' ? m.p1 : m.p2;
      const rival = nextAction.slot === 'p1' ? m.p2 : m.p1;
      const labelTxt = nextAction.isTiebreak
        ? `DESEMPATE · ${nextAction.stageLabel}`
        : `${nextAction.stageLabel} · ${m.label}`;
      banner.innerHTML = `
        <div class="next-match-info">
          <span class="nm-tag">${escapeHtml(labelTxt)}</span>
          <span class="nm-title">Turno de ${escapeHtml(activePlayer.name)} vs ${escapeHtml(rival.name)}</span>
        </div>
        <button class="btn btn-secondary" id="btnPlayNextMatch">¡Jugar turno!</button>
      `;
      $('btnPlayNextMatch').onclick = () => prepareTournamentTurn(m.id, nextAction.slot, nextAction.stageLabel, nextAction.isTiebreak);
    }

    const cols = $('bracketColumns');
    const r1Html = tournament.round1.map((m) =>
      renderMatchCardHtml(m, 'Ronda 1', tournament.stage === 'round1', nextAction && nextAction.match.id === m.id)
    ).join('');

    const r2Html = tournament.round2.map((m) =>
      renderMatchCardHtml(m, 'Ronda 2', tournament.stage === 'round2', nextAction && nextAction.match.id === m.id)
    ).join('');

    const byeHtml = tournament.byeWinner
      ? `
        <div class="bye-card">
          <span class="bye-tag">⚡ PASA DIRECTO A LA FINAL</span>
          <strong>${escapeHtml(tournament.byeWinner.name)}</strong>
          <small>Mejor tiempo R2: ${formatScoreTwo(tournament.byeWinner.score)} pts · ${formatElapsedPrecise(tournament.byeWinner.elapsedMs)}</small>
        </div>
      `
      : `
        <div class="bye-card" style="opacity:0.75">
          <span class="bye-tag">⚡ PASE DIRECTO A LA FINAL</span>
          <strong>Por definir</strong>
          <small>El ganador con mejor puntaje / menor tiempo de Ronda 2</small>
        </div>
      `;

    const semiHtml = renderMatchCardHtml(
      tournament.semi,
      'Semifinal (define finalista y 3er lugar)',
      tournament.stage === 'semi',
      nextAction && nextAction.match.id === 'SEMI'
    );

    const thirdCardHtml = tournament.stage === 'final' || tournament.stage === 'finished'
      ? `
        <div class="bye-card" style="background:#FFEADB;border-color:#D27D46;color:#472009;">
          <span class="bye-tag" style="color:#8F4315;">🥉 3ER LUGAR</span>
          <strong>${escapeHtml(getMatchLoserObj(tournament.semi).name)}</strong>
          <small>${formatPlayerStat(getMatchLoserObj(tournament.semi))}</small>
        </div>
      `
      : '';

    const finalHtml = renderMatchCardHtml(
      tournament.final,
      'Gran Final',
      tournament.stage === 'final',
      nextAction && nextAction.match.id === 'FINAL'
    );

    const podiumMiniHtml = tournament.podium
      ? `<div class="podium-mini-card">🏆 Campeón: ${escapeHtml(tournament.podium.first.name)}</div>`
      : '';

    cols.innerHTML = `
      <div class="bracket-col">
        <div class="bracket-col-title">Ronda 1 (6 duelos)</div>
        <div class="bracket-col-list">${r1Html}</div>
      </div>
      <div class="bracket-col">
        <div class="bracket-col-title">Ronda 2 (3 duelos)</div>
        <div class="bracket-col-list">${r2Html}</div>
      </div>
      <div class="bracket-col">
        <div class="bracket-col-title">Pase Directo &amp; Semi</div>
        <div class="bracket-col-list">${byeHtml}${semiHtml}${thirdCardHtml}</div>
      </div>
      <div class="bracket-col">
        <div class="bracket-col-title">Gran Final</div>
        <div class="bracket-col-list">${finalHtml}${podiumMiniHtml}</div>
      </div>
    `;

    cols.querySelectorAll('[data-play-match]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const matchId = btn.getAttribute('data-play-match');
        const stageLabel = btn.getAttribute('data-stage-label');
        const match = findMatchById(matchId);
        if (!match) return;
        const pending = getPendingSlotForMatch(match, stageLabel);
        if (pending) {
          prepareTournamentTurn(matchId, pending.slot, stageLabel, pending.isTiebreak);
        }
      });
    });
  }

  function renderPodium() {
    if (!tournament || !tournament.podium) return;
    const { first, second, third } = tournament.podium;
    $('podium1Name').textContent = first.name;
    $('podium1Meta').textContent = `${formatScoreTwo(first.score)} pts · ${formatElapsedPrecise(first.elapsedMs)}`;
    $('podium2Name').textContent = second.name;
    $('podium2Meta').textContent = `${formatScoreTwo(second.score)} pts · ${formatElapsedPrecise(second.elapsedMs)}`;
    $('podium3Name').textContent = third.name;
    $('podium3Meta').textContent = `${formatScoreTwo(third.score)} pts · ${formatElapsedPrecise(third.elapsedMs)}`;
  }

  // ==================== PREPARE & START GAME ====================
  function prepareNormalGame() {
    const rawName = $('normalPlayerName').value.trim();
    const defaultNum = normalSession.players.length + 1;
    const name = rawName || `Participante ${defaultNum}`;

    game = {
      mode: 'normal',
      playerName: name,
      deck: [],
      currentIndex: 0,
      score: 0,
      correctCount: 0,
      freeSkipsLeft: MAX_FREE_SKIPS,
      freeSkipsUsed: 0,
      penaltySkips: 0,
      durationMs: selectedDurationSec * 1000,
      elapsedMs: 0,
      startedAt: 0,
      pausedAt: 0,
      isPaused: false,
      isRunning: false,
      isTransitioning: false,
      hasSwipedOnce: false,
      finishReason: null
    };

    const sorted = getSortedNormalPlayers();
    $('readyContextLabel').textContent = `MODO NORMAL · TURNO #${defaultNum}`;
    $('readyPlayerName').textContent = game.playerName.toUpperCase();
    const metaEl = $('readyMatchMeta');
    if (sorted.length > 0) {
      const leader = sorted[0];
      metaEl.textContent = `Líder actual (${leader.name}): ${formatScoreTwo(leader.score)} pts · ${formatElapsedPrecise(leader.elapsedMs)}`;
      metaEl.classList.remove('hidden');
    } else {
      metaEl.textContent = '';
      metaEl.classList.add('hidden');
    }
    $('btnBeginCountdown').textContent = `¡LISTO! INICIAR (${formatDurationShort(game.durationMs / 1000)})`;
    resetReadyView();
    broadcastHostState({
      phase: 'waiting',
      playerName: game.playerName,
      word: '',
      letter: '',
      score: 0,
      remainingMs: game.durationMs,
      lastAction: null
    });
    showScreen('ready');
  }

  function prepareTournamentTurn(matchId, slot, stageLabel, isTiebreak) {
    const match = findMatchById(matchId);
    if (!match) return;
    if (isTiebreak) {
      match.p1.score = null;
      match.p1.correctCount = null;
      match.p1.elapsedMs = null;
      match.p1.freeSkipsUsed = null;
      match.p1.penaltySkips = null;
      match.p2.score = null;
      match.p2.correctCount = null;
      match.p2.elapsedMs = null;
      match.p2.freeSkipsUsed = null;
      match.p2.penaltySkips = null;
      match.winnerSlot = null;
      saveTournament();
    }
    const activePlayer = match[slot];
    const rival = slot === 'p1' ? match.p2 : match.p1;
    const tDurationMs = (tournament && tournament.durationMs) ? tournament.durationMs : selectedDurationSec * 1000;
    game = {
      mode: 'tournament',
      matchId,
      slot,
      stageLabel,
      playerName: activePlayer.name,
      rivalName: rival.name,
      rivalResult: rival.score !== null ? { score: rival.score, elapsedMs: rival.elapsedMs } : null,
      deck: [],
      currentIndex: 0,
      score: 0,
      correctCount: 0,
      freeSkipsLeft: MAX_FREE_SKIPS,
      freeSkipsUsed: 0,
      penaltySkips: 0,
      durationMs: tDurationMs,
      elapsedMs: 0,
      startedAt: 0,
      pausedAt: 0,
      isPaused: false,
      isRunning: false,
      isTransitioning: false,
      hasSwipedOnce: false,
      finishReason: null
    };
    $('readyContextLabel').textContent = `${stageLabel} · ${match.label}`;
    $('readyPlayerName').textContent = activePlayer.name.toUpperCase();
    const metaEl = $('readyMatchMeta');
    metaEl.classList.remove('hidden');
    if (game.rivalResult) {
      metaEl.textContent = `A superar (${rival.name}): ${formatScoreTwo(game.rivalResult.score)} pts en ${formatElapsedPrecise(game.rivalResult.elapsedMs)}`;
    } else {
      metaEl.textContent = `Contra: ${rival.name} · Completa A → Z en el menor tiempo`;
    }
    $('btnBeginCountdown').textContent = `¡LISTO! INICIAR (${formatDurationShort(game.durationMs / 1000)})`;
    resetReadyView();
    broadcastHostState({
      phase: 'waiting',
      playerName: game.playerName,
      word: '',
      letter: '',
      score: 0,
      remainingMs: game.durationMs,
      lastAction: null
    });
    showScreen('ready');
  }

  function resetReadyView() {
    clearInterval(countdownInterval);
    $('readyControlsWrap').classList.remove('hidden');
    $('readyCountdownWrap').classList.add('hidden');
  }

  function beginCountdown() {
    window.soundEngine.ensureContext();
    tryRequestFullscreenSilent();
    $('readyControlsWrap').classList.add('hidden');
    $('readyCountdownWrap').classList.remove('hidden');

    let count = 3;
    const numEl = $('readyCountdownNumber');
    function showCount(val, isGo = false) {
      numEl.textContent = val;
      numEl.style.animation = 'none';
      void numEl.offsetWidth;
      numEl.style.animation = 'popIn 0.32s cubic-bezier(0.2, 0.9, 0.25, 1.25)';
      window.soundEngine.playCountdownTick(isGo);
      broadcastHostState({ phase: 'countdown', countdownVal: String(val), word: '', letter: '' });
    }

    showCount(count, false);
    countdownInterval = setInterval(() => {
      count--;
      if (count > 0) {
        showCount(count, false);
      } else if (count === 0) {
        showCount('¡YA!', true);
      } else {
        clearInterval(countdownInterval);
        startActiveTurn();
      }
    }, 780);
  }

  function startActiveTurn() {
    if (!game) return;
    // Cada juego genera automáticamente un mazo aleatorio no repetido A–Z
    game.deck = window.wordDeckManager.generateRoundDeck();
    game.currentIndex = 0;
    game.score = 0;
    game.correctCount = 0;
    game.freeSkipsLeft = MAX_FREE_SKIPS;
    game.freeSkipsUsed = 0;
    game.penaltySkips = 0;
    game.elapsedMs = 0;
    game.isPaused = false;
    game.isRunning = true;
    game.isTransitioning = false;
    game.hasSwipedOnce = false;
    game.finishReason = null;
    lastUrgentSecond = -1;
    lastBroadcastTimerSec = -1;
    userToggledWord = false;
    wordHiddenLocally = window.sessionSync.hasConnectedViewer();

    $('pauseModal').classList.add('hidden');
    $('swipeHintBar').classList.remove('faded');
    $('hudTimer').classList.remove('urgent');

    showScreen('game');
    renderGameCard(true);
    updateGameHUD();

    broadcastHostState({
      phase: 'playing',
      word: game.deck[0].word,
      letter: game.deck[0].letter,
      score: 0,
      playerName: game.playerName,
      remainingMs: getActiveDurationMs(),
      lastAction: null
    });

    game.startedAt = performance.now();
    startTimerLoop();
  }

  function startTimerLoop() {
    stopTimerLoop();
    function tick() {
      if (!game || !game.isRunning) return;
      if (!game.isPaused) {
        game.elapsedMs = performance.now() - game.startedAt;
        const durationMs = getActiveDurationMs();
        const remaining = durationMs - game.elapsedMs;
        const timerEl = $('hudTimer');
        timerEl.textContent = formatRemainingMMSS(remaining);

        const secLeft = Math.ceil(Math.max(0, remaining) / 1000);
        if (secLeft !== lastBroadcastTimerSec) {
          lastBroadcastTimerSec = secLeft;
          broadcastHostState({ remainingMs: remaining });
        }

        if (remaining <= 10000 && remaining > 0) {
          timerEl.classList.add('urgent');
          const sec = Math.ceil(remaining / 1000);
          if (sec !== lastUrgentSecond) {
            lastUrgentSecond = sec;
            window.soundEngine.playUrgentTick();
          }
        } else {
          timerEl.classList.remove('urgent');
        }

        if (remaining <= 0) {
          game.elapsedMs = durationMs;
          finishGame('timeout');
          return;
        }
      }
      timerRafId = requestAnimationFrame(tick);
    }
    timerRafId = requestAnimationFrame(tick);
  }

  function stopTimerLoop() {
    if (timerRafId) {
      cancelAnimationFrame(timerRafId);
      timerRafId = null;
    }
  }

  function fitWordFontSize() {
    const wordEl = $('currentWord');
    const pill = wordEl.parentElement;
    if (!wordEl || !pill) return;

    wordEl.style.fontSize = '';
    const maxW = Math.min(window.innerWidth * 0.84, window.innerWidth - 48);
    const pillPad = Math.max(40, Math.min(112, window.innerWidth * 0.08));
    const availableTextW = Math.max(120, maxW - pillPad);

    let size = parseFloat(window.getComputedStyle(wordEl).fontSize);
    while (wordEl.scrollWidth > availableTextW && size > 15) {
      size -= 2;
      wordEl.style.fontSize = `${size}px`;
    }
  }

  function renderGameCard(animatePop = false) {
    if (!game) return;
    const item = game.deck[game.currentIndex];
    if (!item) return;

    const card = $('activeCard');
    card.classList.remove('dragging', 'exit-right', 'exit-left', 'exit-up', 'enter-pop', 'blocked-bounce');
    card.style.transform = '';
    card.style.opacity = '';

    $('currentLetter').textContent = item.letter;
    $('currentWord').textContent = item.word;
    fitWordFontSize();

    if (animatePop) {
      void card.offsetWidth;
      card.classList.add('enter-pop');
    }

    const progress = (game.currentIndex / game.deck.length) * 100;
    $('letterProgressFill').style.width = `${progress}%`;
  }

  function updateGameHUD(scoreAnim = null) {
    if (!game) return;
    const scoreEl = $('hudScoreValue');
    scoreEl.textContent = formatScoreTwo(game.score);
    scoreEl.classList.remove('bump', 'penalty-drop');
    if (scoreAnim) {
      void scoreEl.offsetWidth;
      scoreEl.classList.add(scoreAnim);
    }

    const skipsWrap = $('hudSkipsWrap');
    const skipsLabel = $('hudSkipsLabel');
    const dots = $('hudSkipsDots').querySelectorAll('.skip-dot');
    const hintUp = $('hintUpChip');

    dots.forEach((dot, idx) => {
      dot.classList.toggle('active', idx < game.freeSkipsLeft);
    });

    if (game.freeSkipsLeft > 0) {
      skipsWrap.classList.remove('penalty-mode');
      skipsLabel.textContent = 'PASES';
      hintUp.classList.remove('is-penalty');
      hintUp.textContent = '↑ PASAR';
    } else {
      skipsWrap.classList.add('penalty-mode');
      skipsLabel.textContent = '-1 PT';
      hintUp.classList.add('is-penalty');
      hintUp.textContent = '↑ PASAR (-1 PT)';
    }
  }

  function resetSwipeFeedback() {
    const fb = $('swipeFeedback');
    fb.style.opacity = '0';
    fb.classList.remove('show-right', 'show-up', 'show-penalty');
  }

  // ==================== SWIPE ACTIONS ====================
  function triggerSwipeConfirm(direction = 'right') {
    if (!game || !game.isRunning || game.isPaused || game.isTransitioning) return;
    game.isTransitioning = true;
    markFirstSwipe();

    const item = game.deck[game.currentIndex];
    item.status = 'correct';
    game.correctCount += 1;
    game.score += 1;
    window.soundEngine.playCorrect();
    updateGameHUD('bump');

    const card = $('activeCard');
    const fb = $('swipeFeedback');
    $('swipeFeedbackBadge').textContent = '+1 PUNTO';
    fb.classList.add('show-right');
    fb.classList.remove('show-up', 'show-penalty');
    fb.style.opacity = '1';

    card.classList.remove('dragging');
    card.classList.add(direction === 'left' ? 'exit-left' : 'exit-right');

    setTimeout(() => {
      resetSwipeFeedback();
      advanceToNextLetter('correct');
    }, 240);
  }

  function triggerSwipeUp() {
    if (!game || !game.isRunning || game.isPaused || game.isTransitioning) return;
    game.isTransitioning = true;
    markFirstSwipe();

    const item = game.deck[game.currentIndex];
    const card = $('activeCard');
    const fb = $('swipeFeedback');

    let skipActionType = 'skip';
    if (game.freeSkipsLeft > 0) {
      item.status = 'skipped';
      game.freeSkipsLeft -= 1;
      game.freeSkipsUsed += 1;
      window.soundEngine.playSkip();
      updateGameHUD(null);

      $('swipeFeedbackBadge').textContent = game.freeSkipsLeft > 0
        ? `PASAR (${game.freeSkipsLeft} gratis)`
        : 'ÚLTIMO PASE GRATIS';
      fb.classList.add('show-up');
      fb.classList.remove('show-right', 'show-penalty');
      fb.style.opacity = '1';
    } else {
      // Ya se agotaron los 3 pases gratis: permite pasar pero descuenta 1 punto
      skipActionType = 'penalty';
      item.status = 'penalty';
      game.penaltySkips += 1;
      game.score -= 1;
      window.soundEngine.playPenaltySkip();
      updateGameHUD('penalty-drop');

      $('swipeFeedbackBadge').textContent = 'PASAR (-1 PUNTO)';
      fb.classList.add('show-penalty');
      fb.classList.remove('show-right', 'show-up');
      fb.style.opacity = '1';
    }

    card.classList.remove('dragging');
    card.classList.add('exit-up');

    setTimeout(() => {
      resetSwipeFeedback();
      advanceToNextLetter(skipActionType);
    }, 195);
  }

  function markFirstSwipe() {
    if (!game.hasSwipedOnce) {
      game.hasSwipedOnce = true;
      $('swipeHintBar').classList.add('faded');
    }
  }

  function advanceToNextLetter(lastAction = null) {
    if (!game || !game.isRunning) return;
    game.currentIndex += 1;
    if (game.currentIndex >= game.deck.length) {
      game.elapsedMs = Math.min(getActiveDurationMs(), performance.now() - game.startedAt);
      $('letterProgressFill').style.width = '100%';
      finishGame('completed', lastAction);
      return;
    }
    const nextItem = game.deck[game.currentIndex];
    renderGameCard(true);
    broadcastHostState({
      phase: 'playing',
      word: nextItem.word,
      letter: nextItem.letter,
      score: game.score,
      remainingMs: Math.max(0, getActiveDurationMs() - game.elapsedMs),
      lastAction
    });
    game.isTransitioning = false;
  }

  // ==================== PAUSE / RESUME ====================
  function pauseGame() {
    if (!game || !game.isRunning || game.isPaused) return;
    game.isPaused = true;
    game.pausedAt = performance.now();
    const rem = Math.max(0, getActiveDurationMs() - game.elapsedMs);
    broadcastHostState({
      phase: 'paused',
      remainingMs: rem
    });
    $('pauseStatsText').textContent =
      `Letra ${game.deck[game.currentIndex].letter} · Puntos: ${formatScoreTwo(game.score)} · Restante: ${formatRemainingMMSS(rem)}`;
    $('pauseModal').classList.remove('hidden');
  }

  function resumeGame() {
    if (!game || !game.isRunning || !game.isPaused) return;
    const pausedDuration = performance.now() - game.pausedAt;
    game.startedAt += pausedDuration;
    game.isPaused = false;
    $('pauseModal').classList.add('hidden');
    const item = game.deck[game.currentIndex];
    broadcastHostState({
      phase: 'playing',
      word: item ? item.word : '',
      letter: item ? item.letter : '',
      remainingMs: Math.max(0, getActiveDurationMs() - game.elapsedMs)
    });
  }

  function quitCurrentGame() {
    stopTimerLoop();
    $('pauseModal').classList.add('hidden');
    broadcastHostState({ phase: 'waiting', playerName: '', word: '', letter: '', lastAction: null });
    if (game && game.mode === 'tournament') {
      showScreen('bracket');
    } else {
      showScreen('normalSetup');
    }
    game = null;
  }

  // ==================== FINISH & RESULT SCREEN ====================
  function finishGame(reason, lastAction = null) {
    stopTimerLoop();
    resetSwipeFeedback();
    game.isRunning = false;
    game.finishReason = reason;

    broadcastHostState({
      phase: 'finished',
      score: game.score,
      word: '',
      letter: '',
      remainingMs: Math.max(0, getActiveDurationMs() - game.elapsedMs),
      lastAction
    });

    const completedAll = reason === 'completed';

    if (completedAll) {
      window.soundEngine.playChampion();
      launchConfetti(100);
    } else {
      window.soundEngine.playFinish();
    }

    $('resultBadge').textContent = completedAll
      ? '¡COMPLETASTE DE LA A A LA Z!'
      : '¡TIEMPO TERMINADO!';
    $('resultPlayerLabel').textContent = game.mode === 'tournament'
      ? `${game.stageLabel} · ${game.playerName}`
      : game.playerName;
    $('resultScoreBig').textContent = formatScoreTwo(game.score);
    $('resultScoreSub').textContent = game.penaltySkips > 0
      ? `${game.correctCount} palabras adivinadas · -${game.penaltySkips} por pases extra`
      : `${game.correctCount} palabras adivinadas de ${game.deck.length}`;
    $('resultTimeValue').textContent = formatElapsedPrecise(game.elapsedMs);
    $('resultWordsValue').textContent = `${game.correctCount} / ${game.deck.length}`;
    $('resultSkipsValue').textContent = game.penaltySkips > 0
      ? `${game.freeSkipsUsed} gratis, ${game.penaltySkips} (-1)`
      : `${game.freeSkipsUsed} / ${MAX_FREE_SKIPS} gratis`;

    $('resultLettersStrip').innerHTML = game.deck.map((item) => {
      const cls = item.status === 'correct'
        ? 'correct'
        : item.status === 'skipped'
          ? 'skipped'
          : item.status === 'penalty'
            ? 'penalty'
            : '';
      return `<div class="letter-chip ${cls}" title="${item.letter}: ${escapeHtml(item.word)}">${item.letter}</div>`;
    }).join('');

    const compareBox = $('resultCompareBox');
    const actionsEl = $('resultActions');

    if (game.mode === 'normal') {
      const prevPlayers = normalSession.players.slice();
      const prevLeader = prevPlayers.length > 0 ? prevPlayers.slice().sort(compareResults)[0] : null;

      const entry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: game.playerName,
        score: game.score,
        correctCount: game.correctCount,
        elapsedMs: game.elapsedMs,
        completedAll,
        freeSkipsUsed: game.freeSkipsUsed,
        penaltySkips: game.penaltySkips,
        timestamp: Date.now()
      };
      normalSession.players.push(entry);
      normalSession.lastPlayerId = entry.id;
      saveNormalSession();
      $('normalPlayerName').value = '';

      compareBox.classList.remove('hidden', 'win');
      if (!prevLeader) {
        compareBox.classList.add('win');
        compareBox.textContent = `Registro guardado. ${entry.name} inicia liderando con ${formatScoreTwo(entry.score)} pts en ${formatElapsedPrecise(entry.elapsedMs)}.`;
      } else if (compareResults(entry, prevLeader) < 0) {
        compareBox.classList.add('win');
        const reasonTxt = entry.score === prevLeader.score ? 'por menor tiempo' : 'por mayor puntaje';
        compareBox.textContent = `¡NUEVO LÍDER (${reasonTxt})! Superó a ${prevLeader.name} (${formatScoreTwo(prevLeader.score)} pts · ${formatElapsedPrecise(prevLeader.elapsedMs)}).`;
      } else {
        compareBox.textContent = `Líder actual: ${prevLeader.name} (${formatScoreTwo(prevLeader.score)} pts · ${formatElapsedPrecise(prevLeader.elapsedMs)}). Registrado: ${normalSession.players.length} participantes.`;
      }

      actionsEl.innerHTML = `
        <button class="btn btn-purple btn-lg" id="btnResAddMore">+ Añadir participante</button>
        <button class="btn btn-finish btn-lg" id="btnResFinishNormal">TERMINAR JUEGO</button>
      `;
      $('btnResAddMore').onclick = () => showScreen('normalSetup');
      $('btnResFinishNormal').onclick = () => showScreen('normalWinner');
    } else {
      const match = findMatchById(game.matchId);
      const slotObj = match[game.slot];
      slotObj.score = game.score;
      slotObj.correctCount = game.correctCount;
      slotObj.elapsedMs = game.elapsedMs;
      slotObj.freeSkipsUsed = game.freeSkipsUsed;
      slotObj.penaltySkips = game.penaltySkips;

      if (match.p1.score !== null && match.p2.score !== null) {
        const cmp = compareResults(match.p1, match.p2);
        match.winnerSlot = cmp < 0 ? 'p1' : cmp > 0 ? 'p2' : 'tie';

        const winObj = getMatchWinnerObj(match);
        compareBox.classList.remove('hidden');
        if (match.winnerSlot === 'tie') {
          compareBox.classList.remove('win');
          compareBox.textContent = `¡EMPATE EXACTO entre ${match.p1.name} y ${match.p2.name}! Debe jugarse desempate.`;
        } else {
          compareBox.classList.add('win');
          const reasonTxt = match.p1.score === match.p2.score ? 'por menor tiempo' : 'por mayor puntaje';
          compareBox.textContent = `🏆 Gana ${winObj.name} (${reasonTxt}) · ${match.p1.name}: ${formatScoreTwo(match.p1.score)} (${formatElapsedPrecise(match.p1.elapsedMs)}) vs ${match.p2.name}: ${formatScoreTwo(match.p2.score)} (${formatElapsedPrecise(match.p2.elapsedMs)})`;
        }

        advanceTournamentState();
        saveTournament();

        if (tournament.stage === 'finished') {
          actionsEl.innerHTML = `
            <button class="btn btn-secondary" id="btnResBracket">Ver llaves</button>
            <button class="btn btn-purple btn-lg" id="btnResPodium">🏆 VER PODIO FINAL</button>
          `;
          $('btnResBracket').onclick = () => showScreen('bracket');
          $('btnResPodium').onclick = () => showScreen('podium');
        } else if (match.winnerSlot === 'tie') {
          actionsEl.innerHTML = `
            <button class="btn btn-secondary" id="btnResBracket">Ver llaves</button>
            <button class="btn btn-purple btn-lg" id="btnResTiebreak">Desempatar ahora</button>
          `;
          $('btnResBracket').onclick = () => showScreen('bracket');
          $('btnResTiebreak').onclick = () => prepareTournamentTurn(match.id, 'p1', game.stageLabel, true);
        } else {
          actionsEl.innerHTML = `
            <button class="btn btn-purple btn-lg" id="btnResBracket">Continuar torneo (Llaves)</button>
          `;
          $('btnResBracket').onclick = () => showScreen('bracket');
        }
      } else {
        saveTournament();
        const nextSlot = game.slot === 'p1' ? 'p2' : 'p1';
        const nextPlayer = match[nextSlot];
        compareBox.classList.remove('hidden', 'win');
        compareBox.textContent = `Ahora juega ${nextPlayer.name} para superar ${formatScoreTwo(game.score)} pts en ${formatElapsedPrecise(game.elapsedMs)}.`;
        actionsEl.innerHTML = `
          <button class="btn btn-secondary" id="btnResBracket">Ver llaves</button>
          <button class="btn btn-purple btn-lg" id="btnResNextTurn">Turno de ${escapeHtml(nextPlayer.name)}</button>
        `;
        $('btnResBracket').onclick = () => showScreen('bracket');
        $('btnResNextTurn').onclick = () => prepareTournamentTurn(match.id, nextSlot, game.stageLabel, false);
      }
    }

    showScreen('result');
  }

  // ==================== POINTER SWIPE GESTURES ====================
  function setupSwipeHandlers() {
    const stage = $('gameStage');
    const card = $('activeCard');
    const fb = $('swipeFeedback');
    const fbBadge = $('swipeFeedbackBadge');

    stage.addEventListener('pointerdown', (e) => {
      if (!game || !game.isRunning || game.isPaused || game.isTransitioning) return;
      if (e.button !== undefined && e.button !== 0) return;

      dragState.active = true;
      dragState.pointerId = e.pointerId;
      dragState.startX = e.clientX;
      dragState.startY = e.clientY;
      dragState.dx = 0;
      dragState.dy = 0;
      stage.setPointerCapture(e.pointerId);
      card.classList.add('dragging');
    });

    stage.addEventListener('pointermove', (e) => {
      if (!dragState.active || e.pointerId !== dragState.pointerId) return;
      if (!game || !game.isRunning || game.isPaused || game.isTransitioning) return;

      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      dragState.dx = dx;
      dragState.dy = dy;

      const clampedY = Math.min(18, dy);

      if (Math.abs(dx) >= Math.abs(clampedY) && Math.abs(dx) > 10) {
        const rot = Math.max(-14, Math.min(14, dx * 0.045));
        card.style.transform = `translate(${dx}px, 0) rotate(${rot}deg)`;
        const ratio = Math.min(1, Math.abs(dx) / 110);
        fb.classList.add('show-right');
        fb.classList.remove('show-up', 'show-penalty');
        fbBadge.textContent = '+1 PUNTO';
        fb.style.opacity = String(0.25 + ratio * 0.75);
      } else if (clampedY < -10) {
        card.style.transform = `translate(0, ${clampedY}px)`;
        const ratio = Math.min(1, Math.abs(clampedY) / 100);
        if (game.freeSkipsLeft > 0) {
          fb.classList.add('show-up');
          fb.classList.remove('show-right', 'show-penalty');
          fbBadge.textContent = '↑ PASAR (GRATIS)';
        } else {
          fb.classList.add('show-penalty');
          fb.classList.remove('show-right', 'show-up');
          fbBadge.textContent = '↑ PASAR (-1 PUNTO)';
        }
        fb.style.opacity = String(0.25 + ratio * 0.75);
      } else {
        card.style.transform = `translate(${dx * 0.35}px, ${clampedY * 0.35}px)`;
        fb.style.opacity = '0';
      }
    });

    function endDrag(e) {
      if (!dragState.active || e.pointerId !== dragState.pointerId) return;
      dragState.active = false;
      try { stage.releasePointerCapture(e.pointerId); } catch {}

      const dx = dragState.dx;
      const dy = dragState.dy;
      const sideThreshold = Math.max(64, window.innerWidth * 0.1);
      const upThreshold = Math.max(60, window.innerHeight * 0.13);

      if (Math.abs(dx) > sideThreshold && Math.abs(dx) > Math.abs(dy) * 0.85) {
        triggerSwipeConfirm(dx < 0 ? 'left' : 'right');
      } else if (dy < -upThreshold && Math.abs(dy) > Math.abs(dx) * 0.9) {
        triggerSwipeUp();
      } else {
        card.classList.remove('dragging');
        card.style.transform = '';
        resetSwipeFeedback();
      }
    }

    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    $('dismissRotateBtn').addEventListener('click', () => {
      $('rotateOverlay').classList.add('dismissed');
    });

    const onToggleSound = () => {
      window.soundEngine.toggleMute();
      syncSoundButtons();
      showToast(window.soundEngine.muted ? 'Sonido desactivado' : 'Sonido activado', 1400);
    };
    $('btnToggleSoundMenu').addEventListener('click', onToggleSound);
    $('btnToggleSoundGame').addEventListener('click', onToggleSound);
    $('btnFullscreenMenu').addEventListener('click', toggleFullscreen);
    $('btnFullscreenGame').addEventListener('click', toggleFullscreen);

    // Time pickers (Normal & Tournament)
    document.querySelectorAll('.time-presets').forEach((group) => {
      const prefix = group.dataset.timePicker;
      const customWrap = $(`${prefix}CustomTimeWrap`);
      group.querySelectorAll('.time-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
          if (chip.dataset.custom) {
            if (customWrap) {
              customWrap.dataset.forceOpen = '1';
              customWrap.classList.remove('hidden');
            }
            group.querySelectorAll('.time-chip').forEach((c) => c.classList.remove('active'));
            chip.classList.add('active');
            const minEl = $(`${prefix}CustomMin`);
            if (minEl) minEl.focus();
          } else {
            if (customWrap) {
              delete customWrap.dataset.forceOpen;
              customWrap.classList.add('hidden');
            }
            saveSelectedDurationSec(Number(chip.dataset.sec));
          }
        });
      });
    });

    ['normal', 'tournament'].forEach((prefix) => {
      const minEl = $(`${prefix}CustomMin`);
      const secEl = $(`${prefix}CustomSec`);
      const onCustomChange = () => {
        const m = Math.max(0, Math.min(15, parseInt(minEl.value, 10) || 0));
        const s = Math.max(0, Math.min(59, parseInt(secEl.value, 10) || 0));
        const total = Math.max(10, Math.min(900, m * 60 + s));
        saveSelectedDurationSec(total);
      };
      if (minEl) minEl.addEventListener('input', onCustomChange);
      if (secEl) secEl.addEventListener('input', onCustomChange);
    });

    // Listen to fullscreen state changes
    ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'].forEach((ev) => {
      document.addEventListener(ev, updateFullscreenButtonsUI);
    });

    // Collapse mobile browser bars when rotating to landscape
    const onOrientationChange = () => {
      setTimeout(() => {
        if (window.innerWidth > window.innerHeight) {
          window.scrollTo(0, 1);
          if (currentScreen === 'game') fitWordFontSize();
          if (currentScreen === 'viewerLive') fitViewerWordFontSize();
        }
      }, 220);
    };
    window.addEventListener('orientationchange', onOrientationChange);

    document.querySelectorAll('[data-go]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-go');
        if (target === 'screenMenu') showScreen('menu');
        else if (target === 'screenBracket') showScreen('bracket');
      });
    });

    // Home Menu
    $('btnOpenNormal').addEventListener('click', () => showScreen('normalSetup'));
    $('btnOpenTournament').addEventListener('click', () => {
      if (tournament) {
        showScreen('bracket');
      } else {
        buildParticipantInputs();
        showScreen('tournamentSetup');
      }
    });
    $('btnOpenViewerJoin').addEventListener('click', () => {
      $('viewerJoinStatus').textContent = '';
      $('viewerJoinStatus').classList.remove('error');
      showScreen('viewerJoin');
      setTimeout(() => $('viewerCodeInput').focus(), 120);
    });

    // Dual-device controls
    $('btnHostRoomBadge').addEventListener('click', copyRoomLink);
    $('btnGameRoomId').addEventListener('click', copyRoomLink);
    $('btnToggleWordVisibility').addEventListener('click', () => {
      userToggledWord = true;
      wordHiddenLocally = !wordHiddenLocally;
      applyWordVisibility();
      showToast(wordHiddenLocally ? 'Solo letra visible aquí' : 'Palabra visible aquí', 1300);
    });

    // Viewer Join & Live
    $('viewerCodeInput').addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/\D/g, '').slice(0, 5);
    });
    $('viewerCodeInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        connectAsViewerWithCode($('viewerCodeInput').value);
      }
    });
    $('btnConnectViewer').addEventListener('click', () => {
      connectAsViewerWithCode($('viewerCodeInput').value);
    });
    $('btnFullscreenViewer').addEventListener('click', toggleFullscreen);
    $('btnExitViewer').addEventListener('click', () => {
      window.sessionSync.disconnect();
      window.sessionSync.startHost();
      updateHostRoomUI();
      showScreen('menu');
    });

    // Normal Mode Session
    $('btnStartNormal').addEventListener('click', prepareNormalGame);
    $('btnFinishNormalSession').addEventListener('click', () => showScreen('normalWinner'));
    $('btnResetNormalSession').addEventListener('click', () => {
      if (normalSession.players.length === 0) {
        resetNormalSession(true);
        renderNormalSetup();
        return;
      }
      if (confirm('¿Reiniciar la sesión actual y borrar los participantes registrados?')) {
        resetNormalSession(true);
        renderNormalSetup();
      }
    });

    // Normal Winner Screen
    $('btnAddMoreFromWinner').addEventListener('click', () => showScreen('normalSetup'));
    $('btnNewNormalGame').addEventListener('click', () => {
      resetNormalSession(true);
      showScreen('normalSetup');
    });

    // Tournament Setup
    $('btnShuffleParticipants').addEventListener('click', shuffleParticipantsInputs);
    $('btnFillDefaultNames').addEventListener('click', () => {
      const defaults = Array.from({ length: 12 }, (_, i) => `Jugador ${i + 1}`);
      buildParticipantInputs(defaults);
      showToast('Nombres rápidos cargados');
    });
    $('btnCreateTournament').addEventListener('click', () => {
      createTournamentFromNames(getInputParticipantNames());
    });

    // Bracket
    $('btnResetTournament').addEventListener('click', () => {
      if (confirm('¿Quieres borrar el torneo actual y crear uno nuevo con 12 participantes?')) {
        tournament = null;
        saveTournament();
        buildParticipantInputs();
        showScreen('tournamentSetup');
      }
    });

    // Ready Screen
    $('btnCancelReady').addEventListener('click', () => {
      clearInterval(countdownInterval);
      if (game && game.mode === 'tournament') showScreen('bracket');
      else showScreen('normalSetup');
    });
    $('btnBeginCountdown').addEventListener('click', beginCountdown);

    // Pause Modal
    $('btnPauseGame').addEventListener('click', pauseGame);
    $('btnResumeGame').addEventListener('click', resumeGame);
    $('btnRestartTurn').addEventListener('click', () => {
      $('pauseModal').classList.add('hidden');
      stopTimerLoop();
      startActiveTurn();
    });
    $('btnQuitGame').addEventListener('click', quitCurrentGame);

    // Podium
    $('btnPodiumMenu').addEventListener('click', () => showScreen('menu'));
    $('btnViewFullBracket').addEventListener('click', () => showScreen('bracket'));
    $('btnNewTournamentFromPodium').addEventListener('click', () => {
      tournament = null;
      saveTournament();
      buildParticipantInputs();
      showScreen('tournamentSetup');
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (currentScreen !== 'game' || !game || !game.isRunning) return;
      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        triggerSwipeConfirm('right');
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        triggerSwipeConfirm('left');
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        triggerSwipeUp();
      } else if (e.key === 'Escape' || e.key.toLowerCase() === 'p') {
        e.preventDefault();
        if (game.isPaused) resumeGame();
        else pauseGame();
      }
    });

    window.addEventListener('resize', () => {
      if (currentScreen === 'game') fitWordFontSize();
      if (currentScreen === 'viewerLive') fitViewerWordFontSize();
    });

    setupSwipeHandlers();
  }

  function init() {
    window.sessionSync.onEvent = handleSyncEvent;
    syncSoundButtons();
    syncTimePickerUI();
    updateFullscreenButtonsUI();
    updateMenuHints();
    bindEvents();

    // Si se abre con ?visor=12345 entra directo en modo pantalla morada de palabra
    const params = new URLSearchParams(window.location.search);
    const visorParam = params.get('visor');
    if (visorParam && /^\d{4,6}$/.test(visorParam.trim())) {
      $('viewerCodeInput').value = visorParam.trim();
      connectAsViewerWithCode(visorParam.trim());
    } else {
      window.sessionSync.startHost();
      updateHostRoomUI();
    }
  }

  init();
})();
