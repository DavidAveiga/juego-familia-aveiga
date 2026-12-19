// Sincronización en tiempo real entre 2 dispositivos mediante ID de sesión.
// Usa PeerJS (WebRTC entre teléfonos por internet) + BroadcastChannel (pestañas locales al instante).

(() => {
  'use strict';

  const PEER_PREFIX = 'aveiga-az-';
  const ROOM_STORAGE_KEY = 'aveiga_az_host_room_id';
  const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ];

  function generateRoomCode() {
    // Código numérico de 5 dígitos fácil de dictar y escribir en el celular
    return String(Math.floor(10000 + Math.random() * 90000));
  }

  function sanitizeCode(raw) {
    return String(raw || '').replace(/\D/g, '').slice(0, 6);
  }

  class SessionSyncManager {
    constructor() {
      this.role = 'none'; // 'none' | 'host' | 'viewer'
      this.roomId = this.loadOrCreateHostRoomId();
      this.status = 'idle';
      this.peer = null;
      this.hostConns = new Map(); // peerId -> DataConnection
      this.viewerConn = null;
      this.channel = null;
      this.bcPeers = new Set();
      this.reconnectTimer = null;
      this.heartbeatTimer = null;
      this.lastPongAt = 0;
      this.wakeLock = null;
      this.onEvent = null;
      this.actionSeq = 0;

      this.lastState = {
        type: 'state',
        phase: 'waiting',
        word: '',
        letter: '',
        score: 0,
        playerName: '',
        countdownVal: '',
        remainingMs: 180000,
        lastAction: null,
        actionSeq: 0,
        ts: Date.now()
      };
    }

    loadOrCreateHostRoomId() {
      try {
        const saved = sessionStorage.getItem(ROOM_STORAGE_KEY);
        if (saved && /^\d{5}$/.test(saved)) return saved;
      } catch {
        // ignore
      }
      const code = generateRoomCode();
      try {
        sessionStorage.setItem(ROOM_STORAGE_KEY, code);
      } catch {
        // ignore
      }
      return code;
    }

    regenerateRoomId() {
      const code = generateRoomCode();
      this.roomId = code;
      try {
        sessionStorage.setItem(ROOM_STORAGE_KEY, code);
      } catch {
        // ignore
      }
      if (this.role === 'host') {
        this.disconnect();
        this.startHost();
      }
      return code;
    }

    getViewerUrl(code = this.roomId) {
      const base = `${window.location.origin}${window.location.pathname}`;
      return `${base}?visor=${encodeURIComponent(code)}`;
    }

    emit(evt) {
      if (typeof this.onEvent === 'function') {
        try {
          this.onEvent(evt);
        } catch {
          // ignore listener errors
        }
      }
    }

    getConnectedCount() {
      const peerOpen = Array.from(this.hostConns.values()).filter((c) => c && c.open).length;
      return peerOpen + this.bcPeers.size;
    }

    hasConnectedViewer() {
      return this.role === 'host' && this.getConnectedCount() > 0;
    }

    // ==================== HOST MODE (Teléfono con la letra) ====================
    startHost(forceRetry = false) {
      if (this.role === 'host' && this.peer && !this.peer.destroyed && !forceRetry) {
        return this.roomId;
      }
      this.cleanupConnections();
      this.role = 'host';
      this.status = 'connecting';
      this.emit({ kind: 'status', role: 'host', status: 'connecting', roomId: this.roomId, count: 0 });

      // Canal local para pestañas del mismo navegador (respuesta instantánea)
      if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel(`${PEER_PREFIX}${this.roomId}`);
        this.channel.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'hello' && msg.clientId) {
            this.bcPeers.add(msg.clientId);
            this.emit({ kind: 'status', role: 'host', status: 'connected', roomId: this.roomId, count: this.getConnectedCount() });
            this.channel.postMessage(this.lastState);
          } else if (msg.type === 'bye' && msg.clientId) {
            this.bcPeers.delete(msg.clientId);
            const st = this.getConnectedCount() > 0 ? 'connected' : 'waiting';
            this.status = st;
            this.emit({ kind: 'status', role: 'host', status: st, roomId: this.roomId, count: this.getConnectedCount() });
          } else if (msg.type === 'ping' && msg.clientId) {
            this.bcPeers.add(msg.clientId);
            this.channel.postMessage({ type: 'pong', ts: Date.now() });
          }
        };
      }

      if (typeof window.Peer === 'undefined') {
        this.status = 'waiting';
        this.emit({
          kind: 'status',
          role: 'host',
          status: 'waiting',
          roomId: this.roomId,
          count: this.getConnectedCount(),
          warning: 'Sin PeerJS (solo sincronización local).'
        });
        return this.roomId;
      }

      try {
        const peer = new window.Peer(`${PEER_PREFIX}${this.roomId}`, {
          debug: 0,
          config: { iceServers: ICE_SERVERS }
        });
        this.peer = peer;

        peer.on('open', () => {
          if (this.role !== 'host') return;
          this.status = this.getConnectedCount() > 0 ? 'connected' : 'waiting';
          this.emit({ kind: 'status', role: 'host', status: this.status, roomId: this.roomId, count: this.getConnectedCount() });
        });

        peer.on('connection', (conn) => {
          if (this.role !== 'host') {
            try { conn.close(); } catch {}
            return;
          }
          conn.on('open', () => {
            this.hostConns.set(conn.peer, conn);
            this.status = 'connected';
            this.emit({ kind: 'status', role: 'host', status: 'connected', roomId: this.roomId, count: this.getConnectedCount() });
            try { conn.send(this.lastState); } catch {}
          });
          conn.on('data', (msg) => {
            if (msg && msg.type === 'hello') {
              try { conn.send(this.lastState); } catch {}
            } else if (msg && msg.type === 'ping') {
              try { conn.send({ type: 'pong', ts: Date.now() }); } catch {}
            }
          });
          const onDrop = () => {
            this.hostConns.delete(conn.peer);
            const st = this.getConnectedCount() > 0 ? 'connected' : 'waiting';
            this.status = st;
            this.emit({ kind: 'status', role: 'host', status: st, roomId: this.roomId, count: this.getConnectedCount() });
          };
          conn.on('close', onDrop);
          conn.on('error', onDrop);
        });

        peer.on('error', (err) => {
          if (this.role !== 'host') return;
          if (err && err.type === 'unavailable-id' && !forceRetry) {
            // El código ya está en uso en el servidor: generar otro automáticamente
            this.roomId = generateRoomCode();
            try { sessionStorage.setItem(ROOM_STORAGE_KEY, this.roomId); } catch {}
            this.startHost(true);
            return;
          }
          this.emit({
            kind: 'error',
            role: 'host',
            message: 'No se pudo conectar al servidor de enlace. Revisa tu conexión.'
          });
        });

        peer.on('disconnected', () => {
          if (this.role === 'host' && peer && !peer.destroyed) {
            try { peer.reconnect(); } catch {}
          }
        });
      } catch {
        this.status = 'waiting';
      }

      return this.roomId;
    }

    broadcast(patch) {
      if (patch.lastAction) {
        this.actionSeq += 1;
      }
      this.lastState = {
        ...this.lastState,
        ...patch,
        type: 'state',
        actionSeq: this.actionSeq,
        ts: Date.now()
      };

      if (this.role !== 'host') return;

      // Enviar a todos los visores conectados por WebRTC
      this.hostConns.forEach((conn, key) => {
        if (conn && conn.open) {
          try { conn.send(this.lastState); } catch {}
        } else {
          this.hostConns.delete(key);
        }
      });

      // Enviar por BroadcastChannel (pestañas locales)
      if (this.channel) {
        try { this.channel.postMessage(this.lastState); } catch {}
      }
    }

    // ==================== VIEWER MODE (Teléfono solo palabra en morado) ====================
    joinAsViewer(rawCode) {
      const code = sanitizeCode(rawCode);
      if (code.length < 4) {
        this.emit({ kind: 'error', role: 'viewer', message: 'Escribe un ID válido (5 dígitos).' });
        return false;
      }

      this.cleanupConnections();
      this.role = 'viewer';
      this.roomId = code;
      this.status = 'connecting';
      this.bcClientId = `v-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      this.lastPongAt = 0;

      this.emit({ kind: 'status', role: 'viewer', status: 'connecting', roomId: code });

      // 1. Intento local instantáneo (BroadcastChannel)
      if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel(`${PEER_PREFIX}${code}`);
        this.channel.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'state') {
            this.status = 'connected';
            this.lastPongAt = Date.now();
            this.emit({ kind: 'status', role: 'viewer', status: 'connected', roomId: code });
            this.emit({ kind: 'state', state: msg });
          } else if (msg.type === 'pong') {
            this.lastPongAt = Date.now();
          }
        };
        try { this.channel.postMessage({ type: 'hello', clientId: this.bcClientId }); } catch {}
      }

      // 2. Conexión por internet (PeerJS WebRTC)
      if (typeof window.Peer !== 'undefined') {
        this.connectViewerPeer(code);
      }

      this.startViewerHeartbeat();
      return true;
    }

    connectViewerPeer(code) {
      if (this.role !== 'viewer') return;
      try {
        if (this.peer && !this.peer.destroyed) {
          this.peer.destroy();
        }
        const peer = new window.Peer({
          debug: 0,
          config: { iceServers: ICE_SERVERS }
        });
        this.peer = peer;

        peer.on('open', () => {
          if (this.role !== 'viewer') return;
          const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
          this.viewerConn = conn;

          conn.on('open', () => {
            if (this.role !== 'viewer') return;
            this.status = 'connected';
            this.lastPongAt = Date.now();
            this.emit({ kind: 'status', role: 'viewer', status: 'connected', roomId: code });
            try { conn.send({ type: 'hello' }); } catch {}
          });

          conn.on('data', (msg) => {
            if (!msg || typeof msg !== 'object') return;
            if (msg.type === 'state') {
              this.lastPongAt = Date.now();
              this.emit({ kind: 'state', state: msg });
            } else if (msg.type === 'pong') {
              this.lastPongAt = Date.now();
            }
          });

          conn.on('close', () => {
            if (this.role !== 'viewer') return;
            this.status = 'connecting';
            this.emit({ kind: 'status', role: 'viewer', status: 'connecting', roomId: code });
            this.scheduleViewerReconnect(code);
          });

          conn.on('error', () => {
            if (this.role !== 'viewer') return;
            this.scheduleViewerReconnect(code);
          });
        });

        peer.on('error', (err) => {
          if (this.role !== 'viewer') return;
          if (err && err.type === 'peer-unavailable') {
            this.emit({
              kind: 'error',
              role: 'viewer',
              message: `No se encontró el juego con ID ${code}. Verifica que el otro teléfono esté abierto.`
            });
          } else {
            this.scheduleViewerReconnect(code);
          }
        });
      } catch {
        this.scheduleViewerReconnect(code);
      }
    }

    scheduleViewerReconnect(code) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => {
        if (this.role === 'viewer' && this.roomId === code && (!this.viewerConn || !this.viewerConn.open)) {
          this.connectViewerPeer(code);
        }
      }, 2800);
    }

    startViewerHeartbeat() {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(() => {
        if (this.role !== 'viewer') return;
        if (this.viewerConn && this.viewerConn.open) {
          try { this.viewerConn.send({ type: 'ping' }); } catch {}
        }
        if (this.channel) {
          try { this.channel.postMessage({ type: 'ping', clientId: this.bcClientId }); } catch {}
        }
      }, 4000);
    }

    // ==================== CLEANUP & WAKE LOCK ====================
    cleanupConnections() {
      clearTimeout(this.reconnectTimer);
      clearInterval(this.heartbeatTimer);
      this.reconnectTimer = null;
      this.heartbeatTimer = null;

      if (this.channel) {
        if (this.role === 'viewer' && this.bcClientId) {
          try { this.channel.postMessage({ type: 'bye', clientId: this.bcClientId }); } catch {}
        }
        try { this.channel.close(); } catch {}
        this.channel = null;
      }
      this.bcPeers.clear();

      if (this.viewerConn) {
        try { this.viewerConn.close(); } catch {}
        this.viewerConn = null;
      }
      this.hostConns.forEach((c) => {
        try { c.close(); } catch {}
      });
      this.hostConns.clear();

      if (this.peer) {
        try { this.peer.destroy(); } catch {}
        this.peer = null;
      }
    }

    disconnect() {
      this.cleanupConnections();
      this.role = 'none';
      this.status = 'idle';
      this.releaseWakeLock();
      this.emit({ kind: 'status', role: 'none', status: 'idle', roomId: this.roomId, count: 0 });
    }

    async requestWakeLock() {
      if ('wakeLock' in navigator && !this.wakeLock) {
        try {
          this.wakeLock = await navigator.wakeLock.request('screen');
          this.wakeLock.addEventListener('release', () => {
            this.wakeLock = null;
          });
        } catch {
          // ignore unsupported / rejected
        }
      }
    }

    releaseWakeLock() {
      if (this.wakeLock) {
        try { this.wakeLock.release(); } catch {}
        this.wakeLock = null;
      }
    }
  }

  window.sessionSync = new SessionSyncManager();
})();
