import { ONLINE_CONFIG, resolveSignalingWsUrl } from '../config/online.js';

const CLOSE_CODE_ERRORS = Object.freeze({
  4000: { code: 'INVALID_ROOM_CODE', message: 'ルームコードの形式が正しくありません。' },
  4001: { code: 'INVALID_ROLE', message: '接続ロールが不正です。' },
  4002: { code: 'ROOM_ALREADY_EXISTS', message: 'このルームコードはすでに使用されています。' },
  4003: { code: 'ROOM_FULL', message: 'このルームはすでに対戦相手が揃っています。' },
  4004: { code: 'ROOM_NOT_FOUND', message: '指定されたルームが見つかりません。コードを確認してください。' },
});

/**
 * Cloudflare Workers シグナリングサーバーと WebSocket で通信する薄いクライアント
 * （テスト時は WebSocketCtor を注入可能）
 */
export class SignalingClient {
  constructor(options = {}) {
    this.config = options.config || ONLINE_CONFIG;
    this.baseUrl = options.baseUrl || null;
    this.WebSocketCtor = options.WebSocketCtor || (typeof WebSocket !== 'undefined' ? WebSocket : null);
    this.callbacks = {
      onRoomCreated: options.onRoomCreated || (() => {}),
      onRoomJoined: options.onRoomJoined || (() => {}),
      onPeerJoined: options.onPeerJoined || (() => {}),
      onSignal: options.onSignal || (() => {}),
      onPeerLeft: options.onPeerLeft || (() => {}),
      onError: options.onError || (() => {}),
      onClose: options.onClose || (() => {}),
    };

    this.ws = null;
    this.closedBySelf = false;
    this.keepaliveTimer = null;
    this.lastServerError = null;
  }

  connect({ roomCode, role }) {
    if (!this.WebSocketCtor) {
      this.callbacks.onError({
        code: 'NO_WEBSOCKET',
        message: 'このブラウザは WebSocket に対応していません。',
      });
      return;
    }

    this.close();
    this.closedBySelf = false;
    this.lastServerError = null;

    const url = resolveSignalingWsUrl({ roomCode, role }, this.config, this.baseUrl);
    let ws;
    try {
      ws = new this.WebSocketCtor(url);
    } catch (err) {
      this.callbacks.onError({
        code: 'SIGNALING_CONNECT_FAILED',
        message: 'シグナリングサーバーへ接続できませんでした。URL設定を確認してください。',
        cause: err,
      });
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      this._startKeepalive();
    });

    ws.addEventListener('message', (event) => {
      this._handleMessage(event.data);
    });

    ws.addEventListener('error', () => {
      if (this.closedBySelf) return;
      if (!this.lastServerError) {
        this.callbacks.onError({
          code: 'SIGNALING_NETWORK_ERROR',
          message: 'シグナリングサーバーへ接続できませんでした。時間をおいて再試行してください。',
        });
      }
    });

    ws.addEventListener('close', (event) => {
      this._stopKeepalive();
      const intentional = this.closedBySelf;
      if (this.ws === ws) {
        this.ws = null;
      }
      if (!intentional) {
        const closeCode = event?.code ?? 1006;
        if (!this.lastServerError && CLOSE_CODE_ERRORS[closeCode]) {
          // 一部ブラウザでエラーフレーム受信前に close が発火した場合のフォールバック
          this.lastServerError = CLOSE_CODE_ERRORS[closeCode];
          this.callbacks.onError(CLOSE_CODE_ERRORS[closeCode]);
        }
        this.callbacks.onClose({
          code: closeCode,
          reason: event?.reason ?? '',
          wasClean: Boolean(event?.wasClean),
          hadServerError: Boolean(this.lastServerError),
        });
      }
    });
  }

  sendSignal(signal) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(JSON.stringify({ type: 'signal', signal }));
      return true;
    } catch {
      return false;
    }
  }

  close() {
    this.closedBySelf = true;
    this._stopKeepalive();
    if (this.ws) {
      try {
        this.ws.close(1000, 'client_closed');
      } catch {
        // 無視
      }
      this.ws = null;
    }
  }

  _handleMessage(raw) {
    if (typeof raw !== 'string') return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'room_created':
        this.callbacks.onRoomCreated(msg.roomCode);
        break;
      case 'room_joined':
        this.callbacks.onRoomJoined(msg.roomCode);
        break;
      case 'peer_joined':
        this.callbacks.onPeerJoined(msg.roomCode);
        break;
      case 'signal':
        if (msg.signal) {
          this.callbacks.onSignal(msg.signal, msg.from);
        }
        break;
      case 'peer_left':
        this.callbacks.onPeerLeft(msg.role);
        break;
      case 'error':
        this.lastServerError = msg;
        this.callbacks.onError({
          code: msg.code || 'SIGNALING_ERROR',
          message: msg.message || 'シグナリングでエラーが発生しました。',
        });
        break;
      case 'pong':
        break;
    }
  }

  _startKeepalive() {
    this._stopKeepalive();
    this.keepaliveTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === 1) {
        try {
          this.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        } catch {
          // 無視
        }
      }
    }, 20000);
    if (typeof this.keepaliveTimer.unref === 'function') this.keepaliveTimer.unref();
  }

  _stopKeepalive() {
    if (this.keepaliveTimer !== null) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }
}
