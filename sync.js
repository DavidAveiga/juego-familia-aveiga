// Sincronización instantánea entre 2 dispositivos mediante ID de sesión.
// Usa MQTT sobre WebSocket seguro (WSS, funciona incluso con aislamiento AP/NAT en Wi-Fi)
// con respaldo automático entre dos brokers públicos + BroadcastChannel para pestañas locales.

(() => {
  'use strict';

  const TOPIC_PREFIX = 'familia-aveiga-az/v1/';
  const ROOM_STORAGE_KEY = 'aveiga_az_host_room_id';
  const BROKERS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];

  function generateRoomCode() {
    return String(Math.floor(10000 + Math.random() * 90000));
  }

  function sanitizeCode(raw) {
    return String(raw || '').replace(/\D/g, '').slice(0, 6);
  }

  function makeClientId(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  class SessionSyncManager {
    constructor() {
      this.role = 'none'; // 'none' | 'host' | 'viewer'
      this.roomId = this.loadOrCreateHostRoomId();
      this.status = 'idle';
      this.client = null;
      this.brokerIndex = 0;
      this.channel = null;
      this.bcPeers = new Set();
      this.mqttViewers = new Map(); // viewerId -> lastSeenMs
      this.viewerPruneTimer = null;
      this.viewerHeartbeatTimer = null;
      this.viewerWaitTimeout = null;
      this.brokerFailoverTimer = null;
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
      const st = count > 0 ? 'connected' : (this.client && this.client.connected ? 'waiting' : this.status);
      this.status = st;
      this.emit({ kind: 'status', role: 'host', status: st, roomId: this.roomId, count });
    }

    // ==================== HOST MODE (Teléfono con la letra) ====================
    startHost() {
      if (this.role === 'host' && this.client && this.client.connected) {
        return this.roomId;
      }
      this.cleanupConnections();
      this.role = 'host';
      this.status = 'waiting';
      this.brokerIndex = 0;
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

      // 2. Canal global por WebSocket seguro (MQTT)
      this.connectMqttHost();

      // Limpiar visores inactivos cada 5 segundos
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
      if (this.role !== 'host' || typeof window.mqtt === 'undefined') return;
      const url = BROKERS[this.brokerIndex % BROKERS.length];

      if (this.client) {
        try { this.client.end(true); } catch {}
        this.client = null;
      }

      try {
        const client = window.mqtt.connect(url, {
          clientId: this.clientId,
          clean: true,
          reconnectPeriod: 2500,
          connectTimeout: 4500,
          keepalive: 25
        });
        this.client = client;

        let opened = false;
        clearTimeout(this.brokerFailoverTimer);
        this.brokerFailoverTimer = setTimeout(() => {
          if (!opened && this.role === 'host' && this.brokerIndex < BROKERS.length - 1) {
            this.brokerIndex += 1;
            this.connectMqttHost();
          }
        }, 4500);

        client.on('connect', () => {
          if (this.role !== 'host') return;
          opened = true;
          clearTimeout(this.brokerFailoverTimer);
          client.subscribe([this.viewerWildcardTopic(), this.helloTopic()], { qos: 0 });
          this.publishMqttState();
          this.emitHostStatus();
        });

        client.on('message', (topic, payload) => {
          if (this.role !== 'host') return;
          const raw = payload ? payload.toString() : '';

          if (topic.startsWith(`${TOPIC_PREFIX}${this.roomId}/viewer/`)) {
            const vId = topic.split('/').pop();
            if (!raw || raw === 'off') {
              this.mqttViewers.delete(vId);
            } else {
              this.mqttViewers.set(vId, Date.now());
            }
            this.emitHostStatus();
          } else if (topic === this.helloTopic()) {
            try {
              const msg = JSON.parse(raw);
              if (msg && msg.clientId) {
                this.mqttViewers.set(msg.clientId, Date.now());
                this.emitHostStatus();
              }
            } catch {}
            // Reenviar estado actual inmediatamente al nuevo visor
            this.publishMqttState();
          }
        });

        client.on('error', () => {
          // reconnect / failover manejados por timer
        });
      } catch {
        // fallback silencioso a BroadcastChannel
      }
    }

    publishMqttState() {
      if (this.role !== 'host' || !this.client || !this.client.connected) return;
      try {
        this.client.publish(
          this.stateTopic(),
          JSON.stringify(this.lastState),
          { qos: 0, retain: true }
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

      // Enviar por MQTT (con retain para que el visor reciba la palabra al instante)
      this.publishMqttState();

      // Enviar por BroadcastChannel (pestañas locales)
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
      this.brokerIndex = 0;
      this.lastReceivedTs = 0;
      this.clientId = makeClientId('aveiga-v');

      this.emit({ kind: 'status', role: 'viewer', status: 'connecting', roomId: code });

      // 1. Intento instantáneo por pestaña local (BroadcastChannel)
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

      // 2. Conexión por WebSocket seguro (MQTT)
      this.connectMqttViewer(code);

      // Aviso claro si en 8 segundos el anfitrión aún no ha enviado señal
      clearTimeout(this.viewerWaitTimeout);
      this.viewerWaitTimeout = setTimeout(() => {
        if (this.role === 'viewer' && this.roomId === code && this.lastReceivedTs === 0) {
          this.emit({
            kind: 'waiting_host',
            role: 'viewer',
            roomId: code,
            message: `Esperando al otro teléfono con ID ${code}. Verifica que el número sea exacto.`
          });
        }
      }, 8000);

      // Heartbeat periódico para que el anfitrión sepa que el 2° teléfono sigue conectado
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

    handleIncomingViewerState(state, code) {
      if (typeof state.ts === 'number' && state.ts < this.lastReceivedTs) {
        return; // Ignorar paquetes viejos duplicados
      }
      this.lastReceivedTs = state.ts || Date.now();
      clearTimeout(this.viewerWaitTimeout);
      if (this.status !== 'connected') {
        this.status = 'connected';
        this.emit({ kind: 'status', role: 'viewer', status: 'connected', roomId: code });
      }
      this.emit({ kind: 'state', state });
    }

    connectMqttViewer(code) {
      if (this.role !== 'viewer' || typeof window.mqtt === 'undefined') return;
      const url = BROKERS[this.brokerIndex % BROKERS.length];

      if (this.client) {
        try { this.client.end(true); } catch {}
        this.client = null;
      }

      try {
        const client = window.mqtt.connect(url, {
          clientId: this.clientId,
          clean: true,
          reconnectPeriod: 2500,
          connectTimeout: 4500,
          keepalive: 25,
          will: {
            topic: this.viewerTopic(this.clientId, code),
            payload: 'off',
            qos: 0,
            retain: false
          }
        });
        this.client = client;

        let opened = false;
        clearTimeout(this.brokerFailoverTimer);
        this.brokerFailoverTimer = setTimeout(() => {
          if (!opened && this.role === 'viewer' && this.brokerIndex < BROKERS.length - 1) {
            this.brokerIndex += 1;
            this.connectMqttViewer(code);
          }
        }, 4500);

        client.on('connect', () => {
          if (this.role !== 'viewer') return;
          opened = true;
          clearTimeout(this.brokerFailoverTimer);
          client.subscribe(this.stateTopic(code), { qos: 0 });
          client.publish(this.viewerTopic(this.clientId, code), 'on', { qos: 0, retain: false });
          client.publish(
            this.helloTopic(code),
            JSON.stringify({ clientId: this.clientId, ts: Date.now() }),
            { qos: 0, retain: false }
          );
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
            this.emit({ kind: 'status', role: 'viewer', status: 'connecting', roomId: code });
          }
        });

        client.on('error', () => {
          // reconexión automática / failover
        });
      } catch {
        // fallback silencioso
      }
    }

    // ==================== CLEANUP & WAKE LOCK ====================
    cleanupConnections() {
      clearInterval(this.viewerPruneTimer);
      clearInterval(this.viewerHeartbeatTimer);
      clearTimeout(this.viewerWaitTimeout);
      clearTimeout(this.brokerFailoverTimer);
      this.viewerPruneTimer = null;
      this.viewerHeartbeatTimer = null;
      this.viewerWaitTimeout = null;
      this.brokerFailoverTimer = null;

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
