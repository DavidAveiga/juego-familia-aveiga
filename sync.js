// Sincronización instantánea entre 2 dispositivos mediante ID de sesión.
// Usa MQTT sobre WebSocket seguro (wss://broker.emqx.io:8084/mqtt, sin retain porque el broker
// público no persiste mensajes retenidos) + BroadcastChannel para pestañas locales.

(() => {
  'use strict';

  const TOPIC_PREFIX = 'familia-aveiga-az/v1/';
  const ROOM_STORAGE_KEY = 'aveiga_az_host_room_id';
  const BROKER_URL = 'wss://broker.emqx.io:8084/mqtt';

  function generateRoomCode() {
    return String(Math.floor(10000 + Math.random() * 90000));
  }

  function sanitizeCode(raw) {
    return String(raw || '').replace(/\D/g, '').slice(0, 6);
  }

  function makeClientId(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function getMqttApi() {
    const m = window.mqtt;
    if (!m) return null;
    if (typeof m.connect === 'function') return m;
    if (m.default && typeof m.default.connect === 'function') return m.default;
    return null;
  }

  class SessionSyncManager {
    constructor() {
      this.role = 'none'; // 'none' | 'host' | 'viewer'
      this.roomId = this.loadOrCreateHostRoomId();
      this.status = 'idle';
      this.client = null;
      this.channel = null;
      this.bcPeers = new Set();
      this.mqttViewers = new Map(); // viewerId -> lastSeenMs
      this.viewerPruneTimer = null;
      this.viewerHeartbeatTimer = null;
      this.viewerHelloRetryTimer = null;
      this.viewerWaitTimeout = null;
      this.clientId = '';
      this.wakeLock = null;
      this.onEvent = null;
      this.actionSeq = 0;
      this.lastReceivedTs = 0;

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

      // Re-sincronizar inmediatamente si el usuario vuelve a encender la pantalla o regresa a la pestaña
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        if (this.role === 'host') {
          if (this.client && this.client.connected) {
            this.publishMqttState();
          } else {
            this.connectMqttHost();
          }
        } else if (this.role === 'viewer') {
          if (this.client && this.client.connected) {
            this.sendViewerHello(this.roomId);
          } else {
            this.connectMqttViewer(this.roomId);
          }
        }
      });
    }

    stateTopic(code = this.roomId) {
      return `${TOPIC_PREFIX}${code}/state`;
    }

    viewerTopic(viewerId, code = this.roomId) {
      return `${TOPIC_PREFIX}${code}/viewer/${viewerId}`;
    }

    viewerWildcardTopic(code = this.roomId) {
      return `${TOPIC_PREFIX}${code}/viewer/+`;
    }

    helloTopic(code = this.roomId) {
      return `${TOPIC_PREFIX}${code}/hello`;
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
          // ignore
        }
      }
    }

    getConnectedCount() {
      const now = Date.now();
      let mqttAlive = 0;
      this.mqttViewers.forEach((ts) => {
        if (now - ts < 16000) mqttAlive += 1;
      });
      return mqttAlive + this.bcPeers.size;
    }

    hasConnectedViewer() {
      return this.role === 'host' && this.getConnectedCount() > 0;
    }

    emitHostStatus() {
      const count = this.getConnectedCount();
      const online = Boolean(this.client && this.client.connected);
      const st = count > 0 ? 'connected' : (online ? 'waiting' : 'connecting');
      this.status = st;
      this.emit({ kind: 'status', role: 'host', status: st, roomId: this.roomId, count, online });
    }

    // ==================== HOST MODE (Teléfono con la letra) ====================
    startHost() {
      if (this.role === 'host' && this.client && this.client.connected) {
        return this.roomId;
      }
      this.cleanupConnections();
      this.role = 'host';
      this.status = 'connecting';
      this.clientId = makeClientId('aveiga-h');
      this.emitHostStatus();

      // 1. Canal local (pestañas del mismo dispositivo: 0 ms)
      if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel(`${TOPIC_PREFIX}${this.roomId}`);
        this.channel.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || typeof msg !== 'object') return;
          if ((msg.type === 'hello' || msg.type === 'ping') && msg.clientId) {
            this.bcPeers.add(msg.clientId);
            this.emitHostStatus();
            if (msg.type === 'hello') {
              try { this.channel.postMessage(this.lastState); } catch {}
            }
          } else if (msg.type === 'bye' && msg.clientId) {
            this.bcPeers.delete(msg.clientId);
            this.emitHostStatus();
          }
        };
      }

      // 2. Canal por WebSocket seguro (MQTT en EMQX)
      this.connectMqttHost();

      this.viewerPruneTimer = setInterval(() => {
        if (this.role !== 'host') return;
        const now = Date.now();
        let changed = false;
        this.mqttViewers.forEach((ts, id) => {
          if (now - ts >= 16000) {
            this.mqttViewers.delete(id);
            changed = true;
          }
        });
        if (changed) this.emitHostStatus();
      }, 5000);

      return this.roomId;
    }

    connectMqttHost() {
      const api = getMqttApi();
      if (this.role !== 'host' || !api) return;

      if (this.client) {
        try { this.client.end(true); } catch {}
        this.client = null;
      }

      try {
        const client = api.connect(BROKER_URL, {
          clientId: this.clientId,
          clean: true,
          protocolVersion: 4,
          reconnectPeriod: 2000,
          connectTimeout: 6000,
          keepalive: 25
        });
        this.client = client;

        client.on('connect', () => {
          if (this.role !== 'host') return;
          client.subscribe([this.helloTopic(), this.viewerWildcardTopic()], { qos: 0 }, () => {
            this.emitHostStatus();
            this.publishMqttState();
          });
        });

        client.on('message', (topic, payload) => {
          if (this.role !== 'host') return;
          const raw = payload ? payload.toString() : '';

          if (topic === this.helloTopic()) {
            try {
              const msg = JSON.parse(raw);
              if (msg && msg.clientId) {
                this.mqttViewers.set(msg.clientId, Date.now());
                this.emitHostStatus();
              }
            } catch {}
            // Responder de inmediato con el estado actual en vivo (retain: false)
            this.publishMqttState();
          } else if (topic.startsWith(`${TOPIC_PREFIX}${this.roomId}/viewer/`)) {
            const vId = topic.split('/').pop();
            const isNew = !this.mqttViewers.has(vId);
            if (!raw || raw === 'off') {
              this.mqttViewers.delete(vId);
            } else {
              this.mqttViewers.set(vId, Date.now());
              if (isNew) {
                this.publishMqttState();
              }
            }
            this.emitHostStatus();
          }
        });

        client.on('close', () => {
          if (this.role === 'host') this.emitHostStatus();
        });

        client.on('error', () => {
          if (this.role === 'host') this.emitHostStatus();
        });
      } catch (err) {
        this.emit({ kind: 'error', role: 'host', message: `Error de enlace: ${err && err.message ? err.message : 'desconocido'}` });
      }
    }

    publishMqttState() {
      if (this.role !== 'host' || !this.client || !this.client.connected) return;
      try {
        // IMPORTANTE: retain: false porque EMQX público descarta mensajes retenidos en suscripción posterior
        this.client.publish(
          this.stateTopic(),
          JSON.stringify(this.lastState),
          { qos: 0, retain: false }
        );
      } catch {
        // ignore
      }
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

      this.publishMqttState();

      if (this.channel) {
        try { this.channel.postMessage(this.lastState); } catch {}
      }
    }

    // ==================== VIEWER MODE (Teléfono solo palabra en morado) ====================
    joinAsViewer(rawCode) {
      const code = sanitizeCode(rawCode);
      if (code.length < 4) {
        this.emit({ kind: 'error', role: 'viewer', message: 'Escribe un ID válido de 5 dígitos.' });
        return false;
      }

      this.cleanupConnections();
      this.role = 'viewer';
      this.roomId = code;
      this.status = 'connecting';
      this.lastReceivedTs = 0;
      this.clientId = makeClientId('aveiga-v');

      this.emit({ kind: 'status', role: 'viewer', status: 'connecting', roomId: code, detail: 'Conectando al servidor…' });

      // 1. Intento local instantáneo (pestañas del mismo navegador)
      if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel(`${TOPIC_PREFIX}${code}`);
        this.channel.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'state') {
            this.handleIncomingViewerState(msg, code);
          }
        };
        try { this.channel.postMessage({ type: 'hello', clientId: this.clientId }); } catch {}
      }

      // 2. Conexión por WebSocket seguro (MQTT en EMQX)
      this.connectMqttViewer(code);

      // Reintentar saludo cada 2s hasta recibir el primer estado del anfitrión
      this.viewerHelloRetryTimer = setInterval(() => {
        if (this.role !== 'viewer' || this.lastReceivedTs > 0) {
          clearInterval(this.viewerHelloRetryTimer);
          this.viewerHelloRetryTimer = null;
          return;
        }
        this.sendViewerHello(code);
        if (this.channel) {
          try { this.channel.postMessage({ type: 'hello', clientId: this.clientId }); } catch {}
        }
      }, 2000);

      // Aviso claro si después de 8s no responde el anfitrión
      this.viewerWaitTimeout = setTimeout(() => {
        if (this.role === 'viewer' && this.roomId === code && this.lastReceivedTs === 0) {
          this.emit({
            kind: 'waiting_host',
            role: 'viewer',
            roomId: code,
            message: `No respondió ningún juego con ID ${code}. Revisa que el otro teléfono esté abierto con ese mismo ID.`
          });
        }
      }, 8000);

      // Heartbeat de presencia para que el anfitrión sepa que el 2° teléfono sigue conectado
      this.viewerHeartbeatTimer = setInterval(() => {
        if (this.role !== 'viewer') return;
        if (this.client && this.client.connected) {
          try {
            this.client.publish(this.viewerTopic(this.clientId, code), 'on', { qos: 0, retain: false });
          } catch {}
        }
        if (this.channel) {
          try { this.channel.postMessage({ type: 'ping', clientId: this.clientId }); } catch {}
        }
      }, 5000);

      return true;
    }

    sendViewerHello(code) {
      if (!this.client || !this.client.connected) return;
      try {
        this.client.publish(this.viewerTopic(this.clientId, code), 'on', { qos: 0, retain: false });
        this.client.publish(
          this.helloTopic(code),
          JSON.stringify({ clientId: this.clientId, ts: Date.now() }),
          { qos: 0, retain: false }
        );
      } catch {}
    }

    handleIncomingViewerState(state, code) {
      if (typeof state.ts === 'number' && state.ts < this.lastReceivedTs) {
        return;
      }
      this.lastReceivedTs = state.ts || Date.now();
      clearTimeout(this.viewerWaitTimeout);
      clearInterval(this.viewerHelloRetryTimer);
      this.viewerHelloRetryTimer = null;
      if (this.status !== 'connected') {
        this.status = 'connected';
        this.emit({ kind: 'status', role: 'viewer', status: 'connected', roomId: code, detail: 'Conectado' });
      }
      this.emit({ kind: 'state', role: 'viewer', state });
    }

    connectMqttViewer(code) {
      const api = getMqttApi();
      if (this.role !== 'viewer') return;
      if (!api) {
        this.emit({ kind: 'error', role: 'viewer', message: 'No se cargó la librería de conexión. Recarga la página.' });
        return;
      }

      if (this.client) {
        try { this.client.end(true); } catch {}
        this.client = null;
      }

      try {
        const client = api.connect(BROKER_URL, {
          clientId: this.clientId,
          clean: true,
          protocolVersion: 4,
          reconnectPeriod: 2000,
          connectTimeout: 6000,
          keepalive: 25,
          will: {
            topic: this.viewerTopic(this.clientId, code),
            payload: 'off',
            qos: 0,
            retain: false
          }
        });
        this.client = client;

        client.on('connect', () => {
          if (this.role !== 'viewer') return;
          this.emit({
            kind: 'status',
            role: 'viewer',
            status: 'connecting',
            roomId: code,
            detail: `Buscando ID ${code}…`
          });
          // Suscribirse primero y SOLO después del SUBACK enviar el saludo (evita perder la respuesta)
          client.subscribe(this.stateTopic(code), { qos: 0 }, (err) => {
            if (err || this.role !== 'viewer') return;
            this.sendViewerHello(code);
          });
        });

        client.on('message', (topic, payload) => {
          if (this.role !== 'viewer') return;
          if (topic !== this.stateTopic(code)) return;
          try {
            const state = JSON.parse(payload.toString());
            if (state && state.type === 'state') {
              this.handleIncomingViewerState(state, code);
            }
          } catch {}
        });

        client.on('close', () => {
          if (this.role !== 'viewer') return;
          if (this.status === 'connected') {
            this.status = 'connecting';
            this.emit({ kind: 'status', role: 'viewer', status: 'connecting', roomId: code, detail: 'Reconectando…' });
          }
        });

        client.on('error', () => {
          // reconexión automática activa
        });
      } catch (err) {
        this.emit({ kind: 'error', role: 'viewer', message: `Error al conectar: ${err && err.message ? err.message : 'desconocido'}` });
      }
    }

    // ==================== CLEANUP & WAKE LOCK ====================
    cleanupConnections() {
      clearInterval(this.viewerPruneTimer);
      clearInterval(this.viewerHeartbeatTimer);
      clearInterval(this.viewerHelloRetryTimer);
      clearTimeout(this.viewerWaitTimeout);
      this.viewerPruneTimer = null;
      this.viewerHeartbeatTimer = null;
      this.viewerHelloRetryTimer = null;
      this.viewerWaitTimeout = null;

      if (this.channel) {
        if (this.role === 'viewer' && this.clientId) {
          try { this.channel.postMessage({ type: 'bye', clientId: this.clientId }); } catch {}
        }
        try { this.channel.close(); } catch {}
        this.channel = null;
      }
      this.bcPeers.clear();
      this.mqttViewers.clear();

      if (this.client) {
        if (this.role === 'viewer' && this.client.connected && this.clientId) {
          try {
            this.client.publish(this.viewerTopic(this.clientId, this.roomId), 'off', { qos: 0, retain: false });
          } catch {}
        }
        try { this.client.end(true); } catch {}
        this.client = null;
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
          // ignore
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
