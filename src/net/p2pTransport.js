import {
  ONLINE_CONFIG,
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
} from '../config/online.js';
import { SignalingClient } from './signalingClient.js';

export const TRANSPORT_STATE = Object.freeze({
  IDLE: 'idle',
  CREATING_ROOM: 'creating_room',
  WAITING_PEER: 'waiting_peer',
  JOINING_ROOM: 'joining_room',
  CONNECTING_P2P: 'connecting_p2p',
  CONNECTED: 'connected',
  DISCONNECTED: 'disconnected',
  ERROR: 'error',
});

/**
 * WebRTC DataChannel による 1対1 P2P トランスポート
 * - シグナリング（SDP / ICE candidate 交換）のみ Cloudflare Workers を経由
 * - DataChannel 確立後はホスト⇔ゲスト間で直接ゲームデータを送受信し、シグナリングWSは閉じる
 */
export class P2PTransport {
  constructor(options = {}) {
    this.config = options.config || ONLINE_CONFIG;
    this.baseUrl = options.baseUrl || null;
    this.WebSocketCtor = options.WebSocketCtor || null;
    this.RTCPeerConnectionCtor =
      options.RTCPeerConnectionCtor ||
      (typeof RTCPeerConnection !== 'undefined' ? RTCPeerConnection : null);

    this.state = TRANSPORT_STATE.IDLE;
    this.role = null; // 'host' | 'guest'
    this.roomCode = '';

    this.signaling = null;
    this.pc = null;
    this.dc = null;
    this.remoteDescriptionSet = false;
    this.pendingIceCandidates = [];
    this.pendingMessages = [];
    this._signalChain = Promise.resolve();
    this.createRetryCount = 0;

    this.connectTimer = null;
    this.joinRetryTimer = null;
    this.disconnectGraceTimer = null;
    this.heartbeatTimer = null;
    this.lastPeerActivityMs = 0;
    this.closedBySelf = false;
    this.disconnectNotified = false;

    this.stateListeners = new Set();
    this.messageListeners = new Set();
    this.disconnectListeners = new Set();
    this.errorListeners = new Set();
  }

  onStateChange(cb) {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  }

  onMessage(cb) {
    this.messageListeners.add(cb);
    if (this.pendingMessages.length > 0) {
      const queued = this.pendingMessages.splice(0);
      for (const msg of queued) {
        cb(msg);
      }
    }
    return () => this.messageListeners.delete(cb);
  }

  onDisconnect(cb) {
    this.disconnectListeners.add(cb);
    return () => this.disconnectListeners.delete(cb);
  }

  onError(cb) {
    this.errorListeners.add(cb);
    return () => this.errorListeners.delete(cb);
  }

  isConnected() {
    return this.state === TRANSPORT_STATE.CONNECTED && this.dc && this.dc.readyState === 'open';
  }

  /**
   * ホストとしてルームを作成し、相手の入室を待つ
   * @param {string|null} [explicitCode]
   * @param {{ peerJoinTimeoutMs?: number }} [options]
   */
  createRoom(explicitCode = null, options = {}) {
    if (!this.RTCPeerConnectionCtor) {
      this._emitError('NO_WEBRTC', 'このブラウザは WebRTC オンライン対戦に対応していません。');
      return;
    }

    this._cleanup(false);
    this.closedBySelf = false;
    this.disconnectNotified = false;
    this.role = 'host';
    this.createRetryCount = 0;

    const code = explicitCode ? normalizeRoomCode(explicitCode) : generateRoomCode(this.config);
    this._connectSignalingAsHost(code, Boolean(explicitCode), options);
  }

  /**
   * ゲストとして指定ルームコードに入室する
   * @param {string} rawRoomCode
   * @param {{ retryOnNotFound?: boolean, initialDelayMs?: number, retryIntervalMs?: number, maxRetries?: number }} [options]
   */
  joinRoom(rawRoomCode, options = {}) {
    if (!this.RTCPeerConnectionCtor) {
      this._emitError('NO_WEBRTC', 'このブラウザは WebRTC オンライン対戦に対応していません。');
      return;
    }

    const code = normalizeRoomCode(rawRoomCode);
    if (!isValidRoomCode(code)) {
      this._emitError('INVALID_ROOM_CODE', 'ルームコードは4〜12文字の英数字で入力してください。');
      return;
    }

    this._cleanup(false);
    this.closedBySelf = false;
    this.disconnectNotified = false;
    this.role = 'guest';
    this.roomCode = code;
    this._setState(TRANSPORT_STATE.JOINING_ROOM, { roomCode: code });
    this._startConnectTimeout('接続がタイムアウトしました。ルームコードや通信環境を確認してください。');

    const retryOnNotFound = Boolean(options.retryOnNotFound);
    const initialDelayMs = Math.max(0, Number(options.initialDelayMs) || 0);
    const retryIntervalMs = Math.max(
      20,
      Number(options.retryIntervalMs ?? this.config.matchedJoinRetryIntervalMs) || 250
    );
    const maxRetries = Math.max(
      0,
      Number(options.maxRetries ?? this.config.matchedJoinMaxRetries) || 16
    );

    const attemptJoin = (attempt) => {
      if (this.closedBySelf || this.state !== TRANSPORT_STATE.JOINING_ROOM) return;

      this.signaling?.close();
      let retrying = false;

      const client = this._createSignalingClient({
        onRoomJoined: (joinedCode) => {
          if (this.signaling !== client) return;
          this.roomCode = joinedCode;
          this._setState(TRANSPORT_STATE.CONNECTING_P2P, { roomCode: joinedCode });
          this._initPeerConnection();
        },
        onSignal: (signal) => {
          if (this.signaling !== client) return;
          this._enqueueRemoteSignal(signal);
        },
        onPeerLeft: () => {
          if (this.signaling !== client) return;
          // SDP 交換完了後はホスト側 DataChannel 開通に伴うシグナリング終了の可能性があるため中断しない
          if (this.state !== TRANSPORT_STATE.CONNECTED && !this.remoteDescriptionSet) {
            this._emitError('PEER_LEFT', 'ホストが部屋を閉じました。');
            this._cleanup(false);
          }
        },
        onError: ({ code: errCode, message }) => {
          if (this.signaling !== client || this.state === TRANSPORT_STATE.CONNECTED) return;
          if (retryOnNotFound && errCode === 'ROOM_NOT_FOUND' && attempt < maxRetries) {
            // ランダムマッチ直後にゲストがホストより先に到達した場合はルーム作成を待って再試行
            retrying = true;
            this.signaling = null;
            client.close();
            this._clearJoinRetryTimer();
            this.joinRetryTimer = setTimeout(() => {
              this.joinRetryTimer = null;
              attemptJoin(attempt + 1);
            }, retryIntervalMs);
            if (typeof this.joinRetryTimer.unref === 'function') this.joinRetryTimer.unref();
            return;
          }
          const finalMessage =
            retryOnNotFound && errCode === 'ROOM_NOT_FOUND'
              ? '対戦相手との接続に失敗しました。もう一度お試しください。'
              : message;
          this._emitError(errCode, finalMessage);
          this._cleanup(false);
        },
        onClose: ({ hadServerError }) => {
          if (retrying || this.signaling !== client) return;
          if (
            this.state !== TRANSPORT_STATE.CONNECTED &&
            !this.remoteDescriptionSet &&
            !hadServerError &&
            !this.closedBySelf
          ) {
            this._emitError('SIGNALING_CLOSED', 'シグナリングサーバーとの接続が切れました。');
            this._cleanup(false);
          }
        },
      });

      this.signaling = client;
      client.connect({ roomCode: code, role: 'guest' });
    };

    if (initialDelayMs > 0) {
      this.joinRetryTimer = setTimeout(() => {
        this.joinRetryTimer = null;
        attemptJoin(0);
      }, initialDelayMs);
      if (typeof this.joinRetryTimer.unref === 'function') this.joinRetryTimer.unref();
    } else {
      attemptJoin(0);
    }
  }

  /**
   * P2P DataChannel 経由で JSON メッセージを送信する
   */
  send(payload) {
    if (!this.dc || this.dc.readyState !== 'open') return false;
    try {
      this.dc.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 明示的に切断する（notifyPeer = true なら相手へ leave を送信）
   */
  close(notifyPeer = true) {
    this.closedBySelf = true;
    const dcToFlush = notifyPeer && this.dc && this.dc.readyState === 'open' ? this.dc : null;
    const pcToFlush = dcToFlush ? this.pc : null;

    if (dcToFlush) {
      try {
        dcToFlush.send(JSON.stringify({ type: 'leave' }));
      } catch {
        // 無視
      }
      // 参照を先に切り離してローカル状態は即座にクリーンアップし、leave パケット送信後にクローズする
      dcToFlush.onopen = null;
      dcToFlush.onmessage = null;
      dcToFlush.onclose = null;
      dcToFlush.onerror = null;
      if (pcToFlush) {
        pcToFlush.onicecandidate = null;
        pcToFlush.onconnectionstatechange = null;
        pcToFlush.oniceconnectionstatechange = null;
        pcToFlush.ondatachannel = null;
      }
      this.dc = null;
      this.pc = null;
      const timer = setTimeout(() => {
        try { dcToFlush.close(); } catch {}
        try { pcToFlush?.close(); } catch {}
      }, 40);
      if (typeof timer.unref === 'function') timer.unref();
    }

    this._cleanup(false);
    this._setState(TRANSPORT_STATE.IDLE, { roomCode: '' });
  }

  _connectSignalingAsHost(roomCode, isExplicit, options = {}) {
    const peerJoinTimeoutMs = Number(options.peerJoinTimeoutMs) || 0;
    this.roomCode = roomCode;
    this._setState(TRANSPORT_STATE.CREATING_ROOM, { roomCode });
    this._startConnectTimeout(
      'シグナリングサーバーへの接続がタイムアウトしました。通信環境を確認してください。'
    );

    this.signaling = this._createSignalingClient({
      onRoomCreated: (createdCode) => {
        this.roomCode = createdCode;
        this._setState(TRANSPORT_STATE.WAITING_PEER, { roomCode: createdCode });
        if (peerJoinTimeoutMs > 0) {
          this._startConnectTimeout(
            '対戦相手との接続がタイムアウトしました。もう一度お試しください。',
            peerJoinTimeoutMs
          );
        } else {
          this._clearConnectTimeout();
        }
      },
      onPeerJoined: async () => {
        this._setState(TRANSPORT_STATE.CONNECTING_P2P, { roomCode: this.roomCode });
        this._startConnectTimeout('相手とのP2P接続がタイムアウトしました。再度お試しください。');
        await this._startHostWebRtcOffer();
      },
      onSignal: (signal) => {
        this._enqueueRemoteSignal(signal);
      },
      onPeerLeft: () => {
        if (this.state === TRANSPORT_STATE.CONNECTING_P2P && !this.remoteDescriptionSet) {
          // SDP 交換前にゲストが抜けた場合は部屋を待機状態に戻す（ランダムマッチ時はエラー終了）
          this._teardownPeerConnection();
          this._clearConnectTimeout();
          if (peerJoinTimeoutMs > 0) {
            this._emitError('PEER_LEFT', '対戦相手が接続を中断しました。');
            this._cleanup(false);
            return;
          }
          this._setState(TRANSPORT_STATE.WAITING_PEER, { roomCode: this.roomCode });
        }
      },
      onError: ({ code, message }) => {
        if (this.state === TRANSPORT_STATE.CONNECTED) return;
        if (code === 'ROOM_ALREADY_EXISTS' && !isExplicit && this.createRetryCount < 3) {
          this.createRetryCount += 1;
          this.signaling?.close();
          this._connectSignalingAsHost(generateRoomCode(this.config), false, options);
          return;
        }
        this._emitError(code, message);
        this._cleanup(false);
      },
      onClose: ({ hadServerError }) => {
        if (
          this.state !== TRANSPORT_STATE.CONNECTED &&
          !this.remoteDescriptionSet &&
          !hadServerError &&
          !this.closedBySelf
        ) {
          this._emitError('SIGNALING_CLOSED', 'シグナリングサーバーとの接続が切れました。');
          this._cleanup(false);
        }
      },
    });

    this.signaling.connect({ roomCode, role: 'host' });
  }

  _createSignalingClient(callbacks) {
    return new SignalingClient({
      config: this.config,
      baseUrl: this.baseUrl,
      WebSocketCtor: this.WebSocketCtor,
      ...callbacks,
    });
  }

  _initPeerConnection() {
    this._teardownPeerConnection();
    this.remoteDescriptionSet = false;
    this.pendingIceCandidates = [];

    const pc = new this.RTCPeerConnectionCtor({
      iceServers: this.config.iceServers.map((s) => ({ ...s })),
    });
    this.pc = pc;

    pc.onicecandidate = (event) => {
      if (event.candidate && this.signaling) {
        const candidatePayload =
          typeof event.candidate.toJSON === 'function'
            ? event.candidate.toJSON()
            : event.candidate;
        this.signaling.sendSignal({
          type: 'candidate',
          candidate: candidatePayload,
        });
      }
    };

    pc.onconnectionstatechange = () => {
      const cs = pc.connectionState;
      if (cs === 'connected') {
        this._clearDisconnectGraceTimer();
        return;
      }
      if (cs === 'disconnected') {
        // 一時的な回線揺らぎは自然復帰を待つ（猶予経過しても戻らない場合のみ切断扱い）
        this._startDisconnectGraceTimer('相手との接続が切れました。', 'connection_disconnected');
        return;
      }
      if (cs === 'failed' || cs === 'closed') {
        this._clearDisconnectGraceTimer();
        this._handlePeerDisconnected(
          cs === 'failed'
            ? 'P2P接続が確立または維持できませんでした。'
            : '相手との接続が切れました。',
          cs === 'failed' ? 'connection_failed' : 'connection_closed'
        );
      }
    };

    pc.oniceconnectionstatechange = () => {
      const ics = pc.iceConnectionState;
      if (ics === 'connected' || ics === 'completed') {
        this._clearDisconnectGraceTimer();
        return;
      }
      if (ics === 'failed' || ics === 'closed') {
        this._clearDisconnectGraceTimer();
        this._handlePeerDisconnected('通信経路が切断されました。', 'ice_failed');
      }
    };

    if (this.role === 'guest') {
      pc.ondatachannel = (event) => {
        this._attachDataChannel(event.channel);
      };
    }

    return pc;
  }

  async _startHostWebRtcOffer() {
    try {
      const pc = this._initPeerConnection();
      const dc = pc.createDataChannel('oshi-sumo-game', { ordered: true });
      this._attachDataChannel(dc);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.signaling?.sendSignal({
        type: 'offer',
        sdp: offer.sdp,
      });
    } catch {
      this._emitError('WEBRTC_OFFER_FAILED', 'P2P接続の開始に失敗しました。');
      this._cleanup(false);
    }
  }

  _enqueueRemoteSignal(signal) {
    this._signalChain = this._signalChain.then(() => this._handleRemoteSignal(signal));
  }

  async _handleRemoteSignal(signal) {
    if (this.closedBySelf || this.state === TRANSPORT_STATE.IDLE || this.state === TRANSPORT_STATE.ERROR) {
      return;
    }
    try {
      if (!this.pc) {
        this._initPeerConnection();
      }
      const pc = this.pc;
      if (!pc) return;

      if (signal.type === 'offer' && this.role === 'guest') {
        await pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
        this.remoteDescriptionSet = true;
        await this._flushPendingCandidates();

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.signaling?.sendSignal({
          type: 'answer',
          sdp: answer.sdp,
        });
      } else if (signal.type === 'answer' && this.role === 'host') {
        await pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
        this.remoteDescriptionSet = true;
        await this._flushPendingCandidates();
      } else if (signal.type === 'candidate' && signal.candidate) {
        if (this.remoteDescriptionSet) {
          try {
            await pc.addIceCandidate(signal.candidate);
          } catch {
            // IPv6/mDNS 等の個別候補失敗で P2P 全体を落とさない
          }
        } else {
          this.pendingIceCandidates.push(signal.candidate);
        }
      }
    } catch {
      this._emitError('WEBRTC_SIGNAL_FAILED', 'WebRTC 接続情報の交換に失敗しました。');
      this._cleanup(false);
    }
  }

  async _flushPendingCandidates() {
    if (!this.pc || !this.remoteDescriptionSet) return;
    const queued = this.pendingIceCandidates.splice(0);
    for (const candidate of queued) {
      try {
        await this.pc.addIceCandidate(candidate);
      } catch {
        // 無効な候補は無視して他候補で接続継続
      }
    }
  }

  _attachDataChannel(dc) {
    this.dc = dc;
    let opened = false;

    const handleOpen = () => {
      if (opened || this.dc !== dc || this.closedBySelf) return;
      opened = true;
      this._clearConnectTimeout();
      this._clearDisconnectGraceTimer();
      this.lastPeerActivityMs = Date.now();
      this._startHeartbeat();
      // P2P 確立後はシグナリング WebSocket を閉じてサーバー負荷を抑える
      this.signaling?.close();
      this.signaling = null;
      this._setState(TRANSPORT_STATE.CONNECTED, { roomCode: this.roomCode, role: this.role });
    };

    dc.onopen = handleOpen;

    dc.onmessage = (event) => {
      this.lastPeerActivityMs = Date.now();
      if (typeof event.data !== 'string') return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ping') {
        this.send({ type: 'pong', ts: msg.ts });
        return;
      }
      if (msg.type === 'pong') {
        return;
      }
      if (msg.type === 'leave') {
        this._handlePeerDisconnected('対戦相手が退室しました。', 'peer_left');
        return;
      }

      if (this.messageListeners.size === 0) {
        // 接続直後の最初のメッセージ（match_start 等）をリスナー登録まで保持
        if (this.pendingMessages.length < 32) {
          this.pendingMessages.push(msg);
        }
        return;
      }

      for (const listener of this.messageListeners) {
        listener(msg);
      }
    };

    dc.onclose = () => {
      this._handlePeerDisconnected('対戦相手との接続が切れました。', 'channel_closed');
    };

    dc.onerror = () => {
      this._handlePeerDisconnected('通信エラーにより切断されました。', 'channel_error');
    };

    // Chrome / Safari のゲスト側では ondatachannel 時点で既に readyState === 'open' の場合がある
    if (dc.readyState === 'open') {
      handleOpen();
    }
  }

  _startConnectTimeout(message, timeoutMs = null) {
    this._clearConnectTimeout();
    const duration = Number(timeoutMs) > 0 ? Number(timeoutMs) : this.config.connectTimeoutMs;
    this.connectTimer = setTimeout(() => {
      if (this.state !== TRANSPORT_STATE.CONNECTED && !this.closedBySelf) {
        this._emitError('CONNECT_TIMEOUT', message);
        this._cleanup(false);
      }
    }, duration);
    if (typeof this.connectTimer.unref === 'function') this.connectTimer.unref();
  }

  _clearConnectTimeout() {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  _clearJoinRetryTimer() {
    if (this.joinRetryTimer !== null) {
      clearTimeout(this.joinRetryTimer);
      this.joinRetryTimer = null;
    }
  }

  _startDisconnectGraceTimer(message, code) {
    if (this.disconnectGraceTimer !== null || this.closedBySelf) return;
    const graceMs = this.config.disconnectedGraceMs ?? 5000;
    this.disconnectGraceTimer = setTimeout(() => {
      this.disconnectGraceTimer = null;
      if (
        !this.closedBySelf &&
        this.pc &&
        (this.pc.connectionState === 'disconnected' || this.pc.connectionState === 'failed')
      ) {
        this._handlePeerDisconnected(message, code);
      }
    }, graceMs);
    if (typeof this.disconnectGraceTimer.unref === 'function') this.disconnectGraceTimer.unref();
  }

  _clearDisconnectGraceTimer() {
    if (this.disconnectGraceTimer !== null) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    const interval = this.config.heartbeatIntervalMs || 3000;
    const timeout = this.config.heartbeatTimeoutMs || 10000;

    this.heartbeatTimer = setInterval(() => {
      if (!this.isConnected()) return;
      if (Date.now() - this.lastPeerActivityMs > timeout) {
        this._handlePeerDisconnected('対戦相手からの応答が途絶えました。', 'heartbeat_timeout');
        return;
      }
      this.send({ type: 'ping', ts: Date.now() });
    }, interval);
    if (typeof this.heartbeatTimer.unref === 'function') this.heartbeatTimer.unref();
  }

  _stopHeartbeat() {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  _handlePeerDisconnected(message, code = 'disconnected') {
    if (this.closedBySelf || this.disconnectNotified) return;
    const wasConnected = this.state === TRANSPORT_STATE.CONNECTED;
    this.disconnectNotified = true;
    this._cleanup(false);

    if (wasConnected) {
      this._setState(TRANSPORT_STATE.DISCONNECTED, { code, message });
      for (const listener of this.disconnectListeners) {
        listener({ code, message });
      }
    } else {
      this._emitError(code, message);
    }
  }

  _teardownPeerConnection() {
    if (this.dc) {
      try {
        this.dc.onopen = null;
        this.dc.onmessage = null;
        this.dc.onclose = null;
        this.dc.onerror = null;
        this.dc.close();
      } catch {
        // 無視
      }
      this.dc = null;
    }
    if (this.pc) {
      try {
        this.pc.onicecandidate = null;
        this.pc.onconnectionstatechange = null;
        this.pc.oniceconnectionstatechange = null;
        this.pc.ondatachannel = null;
        this.pc.close();
      } catch {
        // 無視
      }
      this.pc = null;
    }
    this.remoteDescriptionSet = false;
    this.pendingIceCandidates = [];
  }

  _cleanup(resetState = false) {
    this._clearConnectTimeout();
    this._clearJoinRetryTimer();
    this._clearDisconnectGraceTimer();
    this._stopHeartbeat();
    this.pendingMessages = [];
    if (this.signaling) {
      this.signaling.close();
      this.signaling = null;
    }
    this._teardownPeerConnection();
    if (resetState) {
      this._setState(TRANSPORT_STATE.IDLE, { roomCode: '' });
    }
  }

  _setState(nextState, detail = {}) {
    this.state = nextState;
    for (const listener of this.stateListeners) {
      listener(nextState, { roomCode: this.roomCode, role: this.role, ...detail });
    }
  }

  _emitError(code, message) {
    this._setState(TRANSPORT_STATE.ERROR, { code, message });
    for (const listener of this.errorListeners) {
      listener({ code, message });
    }
  }
}
