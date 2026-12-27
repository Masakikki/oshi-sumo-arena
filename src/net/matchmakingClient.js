import { ONLINE_CONFIG, resolveMatchmakingWsUrl } from '../config/online.js';

const QUEUE_CLOSE_CODE_ERRORS = Object.freeze({
  4005: { code: 'INVALID_CLIENT_ID', message: 'クライアントIDが不正です。' },
  4008: { code: 'QUEUE_TIMEOUT', message: '待機接続がタイムアウトしました。再度お試しください。' },
  4009: {
    code: 'DUPLICATE_QUEUE',
    message: '別の接続でランダム対戦が開始されたため、この待機を終了しました。',
  },
});

/**
 * シグナリングサーバーのランダムマッチ待機キュー（/matchmaking）クライアント
 * - 同一インスタンス内での二重登録を防止
 * - キャンセル・切断時に明示的にキューから離脱
 */
export class MatchmakingClient {
  constructor(options = {}) {
    this.config = options.config || ONLINE_CONFIG;
    this.baseUrl = options.baseUrl || null;
    this.WebSocketCtor = options.WebSocketCtor || (typeof WebSocket !== 'undefined' ? WebSocket : null);
    this.callbacks = {
      onQueued: options.onQueued || (() => {}),
      onMatched: options.onMatched || (() => {}),
      onError: options.onError || (() => {}),
      onClose: options.onClose || (() => {}),
    };

    this.ws = null;
    this.closedBySelf = false;
    this.matched = false;
    this.keepaliveTimer = null;
    this.lastServerError = null;
  }

  isActive() {
    return Boolean(this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1));
  }

  joinQueue({ clientId, title = '' }) {
    if (this.isActive()) {
      return false;
    }

    if (!this.WebSocketCtor) {
      this.callbacks.onError({
        code: 'NO_WEBSOCKET',
        message: 'このブラウザは WebSocket に対応していません。',
      });
      return false;
    }

    this.closedBySelf = false;
    this.matched = false;
    this.lastServerError = null;

    const url = resolveMatchmakingWsUrl({ clientId, title }, this.config, this.baseUrl);
    let ws;
    try {
      ws = new this.WebSocketCtor(url);
    } catch (err) {
      this.callbacks.onError({
        code: 'MATCHMAKING_CONNECT_FAILED',
        message: 'マッチングサーバーへ接続できませんでした。時間をおいて再試行してください。',
        cause: err,
      });
      return false;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws || this.closedBySelf) return;
      this._startKeepalive();
    });

    ws.addEventListener('message', (event) => {
      if (this.ws !== ws || this.closedBySelf) return;
      this._handleMessage(event.data);
    });

    ws.addEventListener('error', () => {
      if (this.ws !== ws || this.closedBySelf || this.matched) return;
      if (!this.lastServerError) {
        this.callbacks.onError({
          code: 'MATCHMAKING_NETWORK_ERROR',
          message: 'マッチングサーバーへ接続できませんでした。通信環境を確認してください。',
        });
      }
    });

    ws.addEventListener('close', (event) => {
      this._stopKeepalive();
      const intentional = this.closedBySelf || this.matched;
      if (this.ws === ws) {
        this.ws = null;
      }
      if (!intentional) {
        const closeCode = event?.code ?? 1006;
        if (!this.lastServerError && QUEUE_CLOSE_CODE_ERRORS[closeCode]) {
          this.lastServerError = QUEUE_CLOSE_CODE_ERRORS[closeCode];
          this.callbacks.onError(QUEUE_CLOSE_CODE_ERRORS[closeCode]);
        }
        this.callbacks.onClose({
          code: closeCode,
          reason: event?.reason ?? '',
          wasClean: Boolean(event?.wasClean),
          hadServerError: Boolean(this.lastServerError),
        });
      }
    });

    return true;
  }

  cancel() {
    this.closedBySelf = true;
    this._stopKeepalive();
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;

    if (ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ type: 'cancel' }));
      } catch {
        // 無視
      }
    }
    try {
      ws.close(1000, 'client_cancelled');
    } catch {
      // 無視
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
      case 'queued':
        this.callbacks.onQueued({ position: Number(msg.position) || 1 });
        break;
      case 'matched': {
        if (this.matched) return;
        this.matched = true;
        this._stopKeepalive();
        const ws = this.ws;
        this.ws = null;
        if (ws) {
          try {
            ws.close(1000, 'matched');
          } catch {
            // 無視
          }
        }
        this.callbacks.onMatched({
          roomCode: msg.roomCode,
          role: msg.role === 'host' ? 'host' : 'guest',
          opponentTitle:
            typeof msg.opponentTitle === 'string' && msg.opponentTitle.trim()
              ? msg.opponentTitle.trim()
              : '見習い押し手',
        });
        break;
      }
      case 'cancelled':
        this.cancel();
        break;
      case 'error':
        this.lastServerError = msg;
        this.callbacks.onError({
          code: msg.code || 'MATCHMAKING_ERROR',
          message: msg.message || 'マッチング中にエラーが発生しました。',
        });
        break;
      case 'pong':
        break;
    }
  }

  _startKeepalive() {
    this._stopKeepalive();
    const interval = this.config.matchmakingKeepaliveMs || 15000;
    this.keepaliveTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === 1) {
        try {
          this.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        } catch {
          // 無視
        }
      }
    }, interval);
    if (typeof this.keepaliveTimer.unref === 'function') this.keepaliveTimer.unref();
  }

  _stopKeepalive() {
    if (this.keepaliveTimer !== null) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }
}
