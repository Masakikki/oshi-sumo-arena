import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME_PARAMS } from '../src/config/params.js';
import {
  ONLINE_CONFIG,
  generateHostToken,
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
  resolveSignalingWsUrl,
} from '../src/config/online.js';
import { EVENT_TYPE, MATCH_PHASE, createEmptyInput } from '../src/game/constants.js';
import {
  OnlineGuestSession,
  OnlineHostSession,
  mirrorEventForGuest,
  mirrorStateForGuest,
} from '../src/game/onlineSession.js';
import { P2PTransport, TRANSPORT_STATE } from '../src/net/p2pTransport.js';
import { SignalingClient } from '../src/net/signalingClient.js';
import { SignalingRoomCore } from '../signaling/src/room.js';
import { KIMARITE } from '../src/game/kimarite.js';
import { buildShareText } from '../src/ui/share.js';

const DT = GAME_PARAMS.match.fixedTimeStep;

/**
 * ホスト⇔ゲスト間をメモリ内で直結するモックトランスポートペア
 */
function createPairedTransports() {
  const hostListeners = new Set();
  const guestListeners = new Set();
  let connected = true;

  const hostTransport = {
    isConnected: () => connected,
    send(msg) {
      if (!connected) return false;
      const cloned = JSON.parse(JSON.stringify(msg));
      for (const cb of guestListeners) cb(cloned);
      return true;
    },
    onMessage(cb) {
      hostListeners.add(cb);
      return () => hostListeners.delete(cb);
    },
    close() {
      connected = false;
    },
  };

  const guestTransport = {
    isConnected: () => connected,
    send(msg) {
      if (!connected) return false;
      const cloned = JSON.parse(JSON.stringify(msg));
      for (const cb of hostListeners) cb(cloned);
      return true;
    },
    onMessage(cb) {
      guestListeners.add(cb);
      return () => guestListeners.delete(cb);
    },
    close() {
      connected = false;
    },
  };

  return { hostTransport, guestTransport };
}

test('オンライン設定のルームコード生成とシグナリングURL変換が正しく動作する', () => {
  const code = generateRoomCode(ONLINE_CONFIG);
  assert.equal(code.length, ONLINE_CONFIG.roomCodeLength);
  assert.equal(isValidRoomCode(code), true);
  assert.equal(normalizeRoomCode(' a7-k3m9 '), 'A7K3M9');

  const wssFromHttps = resolveSignalingWsUrl(
    { roomCode: 'a7k3m9', role: 'host' },
    ONLINE_CONFIG,
    'https://oshi-sumo-signaling.example.workers.dev/'
  );
  assert.equal(
    wssFromHttps,
    'wss://oshi-sumo-signaling.example.workers.dev/ws?room=A7K3M9&role=host'
  );

  const wsFromHttp = resolveSignalingWsUrl(
    { roomCode: 'A7K3M9', role: 'guest' },
    ONLINE_CONFIG,
    'http://localhost:8787'
  );
  assert.equal(wsFromHttp, 'ws://localhost:8787/ws?room=A7K3M9&role=guest');
});

test('ゲスト視点ミラーリングが勝者・スコア・左右ワールド座標を対称に変換する', () => {
  const canonical = {
    frame: 42,
    phase: MATCH_PHASE.FIGHTING,
    phaseTimer: 0,
    roundNumber: 2,
    hitstopTimer: 0,
    lastRoundWinner: 1,
    matchWinner: 1,
    lastWinReason: 'core',
    lastKimarite: KIMARITE.YORITAOSHI,
    roundHistory: [{ round: 1, winner: 1, kimarite: KIMARITE.YORITAOSHI }],
    fighters: [
      { id: 0, facingSign: 1, coreWorldX: 0.45, coreBias: 0.2, visualRoll: 0.3, staggerDirX: 0.5, balance: 60 },
      { id: 1, facingSign: -1, coreWorldX: -0.35, coreBias: -0.1, visualRoll: -0.25, staggerDirX: -0.4, balance: 95 },
    ],
    scores: [0, 1],
    stats: [{ coreHits: 0, counters: 1 }, { coreHits: 3, counters: 0 }],
  };

  const mirrored = mirrorStateForGuest(canonical);
  assert.equal(mirrored.fighters[0].id, 0);
  assert.equal(mirrored.fighters[0].facingSign, 1);
  assert.equal(mirrored.fighters[0].balance, 95);
  assert.equal(mirrored.fighters[0].coreWorldX, 0.35);
  assert.equal(mirrored.fighters[1].id, 1);
  assert.equal(mirrored.fighters[1].facingSign, -1);
  assert.equal(mirrored.fighters[1].balance, 60);
  assert.equal(mirrored.fighters[1].coreWorldX, -0.45);
  assert.deepEqual(mirrored.scores, [1, 0]);
  assert.equal(mirrored.lastRoundWinner, 0);
  assert.equal(mirrored.matchWinner, 0);
  assert.equal(mirrored.stats[0].coreHits, 3);
  assert.equal(mirrored.roundHistory[0].winner, 0);

  const mirroredEv = mirrorEventForGuest({
    type: EVENT_TYPE.HIT_CORE,
    attacker: 1,
    defender: 0,
    worldHitX: 0.45,
  });
  assert.equal(mirroredEv.attacker, 0);
  assert.equal(mirroredEv.defender, 1);
  assert.equal(mirroredEv.worldHitX, -0.45);
});

test('ホスト計算・ゲスト入力送信でゲストが相手の芯を狙って2本先取し、双方の勝敗・決まり手・再戦が同期する', () => {
  const { hostTransport, guestTransport } = createPairedTransports();
  const hostRematchStates = [];
  const guestRematchStates = [];
  let guestMatchStartCount = 0;

  const host = new OnlineHostSession(hostTransport, {
    roomCode: 'TEST01',
    params: GAME_PARAMS,
    onlineConfig: { ...ONLINE_CONFIG, stateSyncIntervalFrames: 1 },
    onRematchStateChange: (s) => hostRematchStates.push(s),
  });
  const guest = new OnlineGuestSession(guestTransport, {
    roomCode: 'TEST01',
    params: GAME_PARAMS,
    onlineConfig: { ...ONLINE_CONFIG, stateSyncIntervalFrames: 1 },
    onRematchStateChange: (s) => guestRematchStates.push(s),
    onMatchStart: () => {
      guestMatchStartCount += 1;
    },
  });

  // 試合開始
  const startEvents = host.startMatch(202601);
  assert.equal(startEvents[0].type, EVENT_TYPE.ROUND_START);
  assert.equal(guestMatchStartCount, 1);
  assert.equal(guest.getState().phase, MATCH_PHASE.ROUND_INTRO);

  const hostEventsAll = [];
  const guestEventsAll = [];

  // ゲストが画面上の相手（mirrored fighters[1]）の芯を狙って押し続ける
  for (let f = 0; f < 3000; f++) {
    const gState = guest.getState();
    const guestInput = createEmptyInput();
    if (gState.phase === MATCH_PHASE.FIGHTING) {
      // ゲスト視点で相手が傾いている方向（fighters[1].coreWorldX）へそのままスティックを倒す
      guestInput.stickX = gState.fighters[1].coreWorldX;
      guestInput.stickY = 0.85;
      guestInput.pushHeld = (f % 45) < 3;
    }

    const gEvs = guest.step(DT, guestInput);
    const hEvs = host.step(DT, createEmptyInput());
    guestEventsAll.push(...gEvs);
    hostEventsAll.push(...hEvs);

    if (host.getState().phase === MATCH_PHASE.MATCH_END && guest.getState().phase === MATCH_PHASE.MATCH_END) {
      // 最終フレームのイベント回収
      guestEventsAll.push(...guest.step(DT, createEmptyInput()));
      break;
    }
  }

  // ホストは敗北(0-2)、ゲストは勝利(2-0)で一致し、決まり手は芯ヒットの「寄り倒し」
  assert.equal(host.getState().phase, MATCH_PHASE.MATCH_END);
  assert.equal(guest.getState().phase, MATCH_PHASE.MATCH_END);
  assert.deepEqual(host.getState().scores, [0, 2]);
  assert.deepEqual(guest.getState().scores, [2, 0]);
  assert.equal(host.getState().matchWinner, 1);
  assert.equal(guest.getState().matchWinner, 0);

  const guestCoreHit = guestEventsAll.find((e) => e.type === EVENT_TYPE.HIT_CORE && e.attacker === 0);
  assert.ok(guestCoreHit, 'ゲスト視点で相手の芯を狙った押しが芯ヒットになること');

  const guestMatchEnd = guestEventsAll.find((e) => e.type === EVENT_TYPE.MATCH_END);
  assert.ok(guestMatchEnd, 'ゲストにも MATCH_END イベントが届くこと');
  assert.equal(guestMatchEnd.winner, 0);
  assert.equal(guestMatchEnd.kimarite.name, '寄り倒し');

  // --- 再戦フロー（ゲスト先押し→ホスト承諾で新試合開始） ---
  guest.requestRematch();
  assert.deepEqual(guest.getRematchState(), { localReady: true, remoteReady: false });
  assert.deepEqual(host.getRematchState(), { localReady: false, remoteReady: true });
  assert.equal(host.getState().phase, MATCH_PHASE.MATCH_END);

  const rematchRes = host.requestRematch();
  assert.equal(rematchRes.started, true);
  assert.equal(host.getState().phase, MATCH_PHASE.ROUND_INTRO);
  assert.deepEqual(host.getState().scores, [0, 0]);
  assert.equal(guest.getState().phase, MATCH_PHASE.ROUND_INTRO);
  assert.deepEqual(guest.getState().scores, [0, 0]);
  assert.equal(guestMatchStartCount, 2);

  host.dispose();
  guest.dispose();
});

test('P2PTransport がシグナリング→SDP/ICE交換→DataChannel確立→メッセージ送受信→退室通知まで完走する', async () => {
  // モックシグナリングサーバー（本物の SignalingRoomCore を使用）
  const roomCore = new SignalingRoomCore();
  const roomSockets = new Map(); // roomCode -> serverSocket[]

  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.listeners = new Map();
      const parsed = new URL(url);
      this.roomCode = parsed.searchParams.get('room');
      this.role = parsed.searchParams.get('role');

      let attachment = null;
      this.serverSocket = {
        serializeAttachment: (m) => {
          attachment = m;
        },
        deserializeAttachment: () => attachment,
        send: (data) => {
          queueMicrotask(() => {
            if (this.readyState === 1) {
              this._emit('message', { data });
            }
          });
        },
        close: (code, reason) => {
          queueMicrotask(() => {
            if (this.readyState !== 3) {
              this.readyState = 3;
              this._emit('close', { code, reason, wasClean: true });
            }
          });
        },
      };

      queueMicrotask(() => {
        this.readyState = 1;
        this._emit('open', {});
        const list = roomSockets.get(this.roomCode) || [];
        list.push(this.serverSocket);
        roomSockets.set(this.roomCode, list);
        roomCore.handleJoin(this.serverSocket, list, {
          roomCode: this.roomCode,
          role: this.role,
        });
      });
    }

    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(cb);
    }

    send(raw) {
      const list = roomSockets.get(this.roomCode) || [];
      roomCore.handleMessage(this.serverSocket, list, raw);
    }

    close(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      const list = roomSockets.get(this.roomCode) || [];
      roomCore.handleClose(this.serverSocket, list);
      roomSockets.set(
        this.roomCode,
        list.filter((s) => s !== this.serverSocket)
      );
      this._emit('close', { code, reason, wasClean: true });
    }

    _emit(type, event) {
      for (const cb of this.listeners.get(type) || []) cb(event);
    }
  }

  // モック WebRTC（ペアリング用）
  const pcs = [];
  class MockDataChannel {
    constructor(label) {
      this.label = label;
      this.readyState = 'connecting';
      this.peer = null;
    }
    send(data) {
      if (this.readyState !== 'open' || !this.peer) return;
      queueMicrotask(() => {
        if (this.peer?.readyState === 'open') {
          this.peer.onmessage?.({ data });
        }
      });
    }
    close() {
      if (this.readyState === 'closed') return;
      this.readyState = 'closed';
      const p = this.peer;
      if (p && p.readyState !== 'closed') {
        queueMicrotask(() => {
          if (p.readyState !== 'closed') {
            p.readyState = 'closed';
            p.onclose?.();
          }
        });
      }
    }
  }

  class MockRTCPeerConnection {
    constructor() {
      this.connectionState = 'new';
      this.iceConnectionState = 'new';
      this.dc = null;
      this.addedCandidates = [];
      pcs.push(this);
    }
    createDataChannel(label) {
      this.dc = new MockDataChannel(label);
      return this.dc;
    }
    async createOffer() {
      return { type: 'offer', sdp: 'mock-offer-sdp' };
    }
    async createAnswer() {
      return { type: 'answer', sdp: 'mock-answer-sdp' };
    }
    async setLocalDescription() {
      queueMicrotask(() => {
        this.onicecandidate?.({ candidate: { candidate: 'mock-ice', sdpMid: '0' } });
      });
    }
    async setRemoteDescription(desc) {
      if (desc.type === 'answer') {
        // 双方の DataChannel を接続完了させる（生成順に依存せず dc 保有側をホストとして特定）
        const hostPc = pcs.find((p) => p.dc);
        const guestPc = pcs.find((p) => p !== hostPc);
        const guestDc = new MockDataChannel('oshi-sumo-game');
        hostPc.dc.peer = guestDc;
        guestDc.peer = hostPc.dc;
        guestPc.ondatachannel?.({ channel: guestDc });
        queueMicrotask(() => {
          hostPc.dc.readyState = 'open';
          guestDc.readyState = 'open';
          hostPc.connectionState = 'connected';
          guestPc.connectionState = 'connected';
          hostPc.dc.onopen?.();
          guestDc.onopen?.();
        });
      }
    }
    async addIceCandidate(c) {
      this.addedCandidates.push(c);
    }
    close() {
      this.connectionState = 'closed';
      this.dc?.close();
    }
  }

  const testConfig = {
    ...ONLINE_CONFIG,
    signalingServerUrl: 'wss://mock-signaling.local',
    heartbeatIntervalMs: 60000,
    connectTimeoutMs: 5000,
  };

  const hostStates = [];
  const guestStates = [];
  const guestReceived = [];
  const hostDisconnects = [];

  const hostTp = new P2PTransport({
    config: testConfig,
    WebSocketCtor: MockWebSocket,
    RTCPeerConnectionCtor: MockRTCPeerConnection,
  });
  const guestTp = new P2PTransport({
    config: testConfig,
    WebSocketCtor: MockWebSocket,
    RTCPeerConnectionCtor: MockRTCPeerConnection,
  });

  hostTp.onStateChange((s) => hostStates.push(s));
  guestTp.onStateChange((s) => guestStates.push(s));
  guestTp.onMessage((m) => guestReceived.push(m));
  hostTp.onDisconnect((d) => hostDisconnects.push(d));

  try {
    hostTp.createRoom('SUMO99');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hostTp.state, TRANSPORT_STATE.WAITING_PEER);

    guestTp.joinRoom('SUMO99');
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(hostTp.state, TRANSPORT_STATE.CONNECTED);
    assert.equal(guestTp.state, TRANSPORT_STATE.CONNECTED);
    assert.ok(hostStates.includes(TRANSPORT_STATE.WAITING_PEER));
    assert.ok(guestStates.includes(TRANSPORT_STATE.CONNECTING_P2P));

    // P2P 経由のメッセージ送受信
    hostTp.send({ type: 'hello', payload: 42 });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(guestReceived[0], { type: 'hello', payload: 42 });

    // ゲストが退室するとホスト側へ切断通知が届く
    guestTp.close(true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hostDisconnects.length, 1);
    assert.equal(hostDisconnects[0].code, 'peer_left');
  } finally {
    hostTp.close(false);
    guestTp.close(false);
  }
});

test('オンライン対戦時の共有文にも決まり手・称号が含まれる', () => {
  const text = buildShareText({
    mode: 'online',
    won: true,
    scores: [2, 1],
    kimarite: KIMARITE.TSUKITAOSHI,
    titleName: '突き倒し巧者',
    stats: { coreHits: 1, counters: 2 },
  });
  assert.ok(text.includes('3D押し相撲「押し相撲アリーナ」オンライン対戦に 2-1 で勝利！'));
  assert.ok(text.includes('決まり手：突き倒し'));
  assert.ok(text.includes('称号：突き倒し巧者'));
});

test('本番シグナリングサーバーURLが wss://oshi-sumo-signaling.masakikki.workers.dev に設定されている', () => {
  assert.equal(
    ONLINE_CONFIG.signalingServerUrl,
    'wss://oshi-sumo-signaling.masakikki.workers.dev'
  );
  assert.equal(
    resolveSignalingWsUrl({ roomCode: 'AB12CD', role: 'host' }, ONLINE_CONFIG),
    'wss://oshi-sumo-signaling.masakikki.workers.dev/ws?room=AB12CD&role=host'
  );
});

test('ゲスト側 ondatachannel 時点で既に open の DataChannel・初期メッセージ保持・無効ICE候補・一時的 disconnected 復帰を正しく処理できる', async () => {
  const dc = {
    readyState: 'open',
    sent: [],
    send(data) {
      this.sent.push(data);
    },
    close() {
      this.readyState = 'closed';
    },
  };

  let createdPc = null;
  class EdgeCasePeerConnection {
    constructor() {
      this.connectionState = 'new';
      this.iceConnectionState = 'new';
      createdPc = this;
    }
    async setRemoteDescription() {}
    async createAnswer() {
      return { type: 'answer', sdp: 'ans' };
    }
    async setLocalDescription() {}
    async addIceCandidate() {
      throw new Error('incompatible ipv6 candidate');
    }
    close() {
      this.connectionState = 'closed';
    }
  }

  const tp = new P2PTransport({
    config: { ...ONLINE_CONFIG, disconnectedGraceMs: 80, heartbeatIntervalMs: 60000 },
    RTCPeerConnectionCtor: EdgeCasePeerConnection,
  });

  const errors = [];
  const disconnects = [];
  tp.onError((e) => errors.push(e));
  tp.onDisconnect((d) => disconnects.push(d));

  try {
    tp.role = 'guest';
    tp.roomCode = 'EDGE01';
    tp.state = TRANSPORT_STATE.CONNECTING_P2P;
    tp._initPeerConnection();

    // offer 処理後に無効な ICE candidate が来ても接続エラーにならないこと
    tp._enqueueRemoteSignal({ type: 'offer', sdp: 'off' });
    tp._enqueueRemoteSignal({ type: 'candidate', candidate: { candidate: 'bad' } });
    await tp._signalChain;
    assert.equal(errors.length, 0);

    // 既に readyState === 'open' の DataChannel が渡された場合でも CONNECTED へ遷移すること
    createdPc.ondatachannel({ channel: dc });
    assert.equal(tp.state, TRANSPORT_STATE.CONNECTED);

    // onMessage 登録前に届いたメッセージがバッファされ、登録時に即時配送されること
    dc.onmessage({ data: JSON.stringify({ type: 'match_start', seq: 1 }) });
    const received = [];
    tp.onMessage((m) => received.push(m));
    assert.deepEqual(received, [{ type: 'match_start', seq: 1 }]);

    // 一時的な disconnected が猶予時間内に connected へ戻れば切断扱いにならないこと
    createdPc.connectionState = 'disconnected';
    createdPc.onconnectionstatechange();
    await new Promise((r) => setTimeout(r, 20));
    createdPc.connectionState = 'connected';
    createdPc.onconnectionstatechange();
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(disconnects.length, 0);
    assert.equal(tp.state, TRANSPORT_STATE.CONNECTED);
  } finally {
    tp.close(false);
  }
});

test('SignalingClient はエラーフレーム未着のまま close code 4004 を受けても ROOM_NOT_FOUND へフォールバックする', async () => {
  class ImmediateCloseWebSocket {
    constructor() {
      this.readyState = 1;
      this.listeners = new Map();
      queueMicrotask(() => {
        this.readyState = 3;
        for (const cb of this.listeners.get('close') || []) {
          cb({ code: 4004, reason: 'ROOM_NOT_FOUND', wasClean: true });
        }
      });
    }
    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(cb);
    }
    close() {}
  }

  const errors = [];
  const client = new SignalingClient({
    WebSocketCtor: ImmediateCloseWebSocket,
    onError: (e) => errors.push(e),
  });
  client.connect({ roomCode: 'NOPE01', role: 'guest' });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'ROOM_NOT_FOUND');
  client.close();
});

test('generateHostToken と hostToken 付き resolveSignalingWsUrl が正しく動作する', () => {
  const token = generateHostToken();
  assert.match(token, /^ht_[A-Za-z0-9]{20}$/);

  const url = resolveSignalingWsUrl(
    { roomCode: 'ab12cd', role: 'host', hostToken: token },
    ONLINE_CONFIG,
    'https://oshi-sumo-signaling.example.workers.dev'
  );
  assert.equal(
    url,
    `wss://oshi-sumo-signaling.example.workers.dev/ws?room=AB12CD&role=host&hostToken=${token}`
  );
});

test('ホスト相手待ち中にバックグラウンドで切断されても、画面復帰時に同じ部屋コードで自動再接続し、不在中に入室したゲストともP2P確立できる', async () => {
  const roomCore = new SignalingRoomCore({ hostHoldTtlMs: 60_000 });
  const roomSockets = new Map();
  const createdWs = [];

  class ReconnectMockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.listeners = new Map();
      const parsed = new URL(url);
      this.roomCode = parsed.searchParams.get('room');
      this.role = parsed.searchParams.get('role');
      this.hostToken = parsed.searchParams.get('hostToken') || '';
      createdWs.push(this);

      let attachment = null;
      this.serverSocket = {
        serializeAttachment: (m) => {
          attachment = m;
        },
        deserializeAttachment: () => attachment,
        send: (data) => {
          queueMicrotask(() => {
            if (this.readyState === 1) {
              this._emit('message', { data });
            }
          });
        },
        close: (code, reason) => {
          queueMicrotask(() => {
            if (this.readyState !== 3) {
              this.readyState = 3;
              const list = roomSockets.get(this.roomCode) || [];
              roomCore.handleClose(this.serverSocket, list);
              roomSockets.set(
                this.roomCode,
                list.filter((s) => s !== this.serverSocket)
              );
              this._emit('close', { code, reason, wasClean: true });
            }
          });
        },
      };

      queueMicrotask(() => {
        if (this.readyState === 3) return;
        this.readyState = 1;
        this._emit('open', {});
        const list = roomSockets.get(this.roomCode) || [];
        list.push(this.serverSocket);
        roomSockets.set(this.roomCode, list);
        roomCore.handleJoin(this.serverSocket, list, {
          roomCode: this.roomCode,
          role: this.role,
          hostToken: this.hostToken,
        });
      });
    }

    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(cb);
    }

    send(raw) {
      const list = roomSockets.get(this.roomCode) || [];
      roomCore.handleMessage(this.serverSocket, list, raw);
    }

    close(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      const list = roomSockets.get(this.roomCode) || [];
      roomCore.handleClose(this.serverSocket, list);
      roomSockets.set(
        this.roomCode,
        list.filter((s) => s !== this.serverSocket)
      );
      this._emit('close', { code, reason, wasClean: true });
    }

    /** ネットワーク切断・OSバックグラウンド停止をシミュレート */
    simulateUnexpectedDrop() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      const list = roomSockets.get(this.roomCode) || [];
      roomCore.handleClose(this.serverSocket, list);
      roomSockets.set(
        this.roomCode,
        list.filter((s) => s !== this.serverSocket)
      );
      this._emit('close', { code: 1006, reason: '', wasClean: false });
    }

    _emit(type, event) {
      for (const cb of this.listeners.get(type) || []) cb(event);
    }
  }

  const pcs = [];
  class MockDataChannel {
    constructor(label) {
      this.label = label;
      this.readyState = 'connecting';
      this.peer = null;
    }
    send(data) {
      if (this.readyState !== 'open' || !this.peer) return;
      queueMicrotask(() => {
        if (this.peer?.readyState === 'open') this.peer.onmessage?.({ data });
      });
    }
    close() {
      this.readyState = 'closed';
    }
  }

  class MockRTCPeerConnection {
    constructor() {
      this.connectionState = 'new';
      this.iceConnectionState = 'new';
      this.dc = null;
      pcs.push(this);
    }
    createDataChannel(label) {
      this.dc = new MockDataChannel(label);
      return this.dc;
    }
    async createOffer() {
      return { type: 'offer', sdp: 'mock-offer' };
    }
    async createAnswer() {
      return { type: 'answer', sdp: 'mock-answer' };
    }
    async setLocalDescription() {
      queueMicrotask(() => {
        this.onicecandidate?.({ candidate: { candidate: 'mock-ice', sdpMid: '0' } });
      });
    }
    async setRemoteDescription(desc) {
      if (desc.type === 'answer') {
        const hostPc = pcs.find((p) => p.dc);
        const guestPc = pcs.find((p) => p !== hostPc);
        const guestDc = new MockDataChannel('oshi-sumo-game');
        hostPc.dc.peer = guestDc;
        guestDc.peer = hostPc.dc;
        guestPc.ondatachannel?.({ channel: guestDc });
        queueMicrotask(() => {
          hostPc.dc.readyState = 'open';
          guestDc.readyState = 'open';
          hostPc.connectionState = 'connected';
          guestPc.connectionState = 'connected';
          hostPc.dc.onopen?.();
          guestDc.onopen?.();
        });
      }
    }
    async addIceCandidate() {}
    close() {
      this.connectionState = 'closed';
      this.dc?.close();
    }
  }

  let pageVisible = true;
  const hostStates = [];
  const hostErrors = [];

  const testConfig = {
    ...ONLINE_CONFIG,
    signalingServerUrl: 'wss://mock-signaling.local',
    heartbeatIntervalMs: 60000,
    connectTimeoutMs: 5000,
    hostReconnectMaxAttempts: 3,
    hostReconnectRetryDelayMs: 30,
  };

  const hostTp = new P2PTransport({
    config: testConfig,
    WebSocketCtor: ReconnectMockWebSocket,
    RTCPeerConnectionCtor: MockRTCPeerConnection,
    isPageVisible: () => pageVisible,
  });
  const guestTp = new P2PTransport({
    config: testConfig,
    WebSocketCtor: ReconnectMockWebSocket,
    RTCPeerConnectionCtor: MockRTCPeerConnection,
  });

  hostTp.onStateChange((state, detail) => hostStates.push({ state, roomCode: detail.roomCode }));
  hostTp.onError((err) => hostErrors.push(err));

  try {
    // 1. ホストが部屋を作成して待機中になる
    hostTp.createRoom('LINE01');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hostTp.state, TRANSPORT_STATE.WAITING_PEER);
    assert.equal(hostTp.isHostWaitingRoom(), true);
    const firstHostWs = createdWs[0];

    // 2. LINE 等へアプリ切替（非表示）中に WebSocket が切断される
    pageVisible = false;
    firstHostWs.simulateUnexpectedDrop();
    await new Promise((r) => setTimeout(r, 20));

    // エラーにはならず RECONNECTING_ROOM で待機し、サーバー側は部屋を保持している
    assert.equal(hostErrors.length, 0);
    assert.equal(hostTp.state, TRANSPORT_STATE.RECONNECTING_ROOM);
    assert.equal(hostTp.roomCode, 'LINE01');
    assert.equal(hostTp.isHostWaitingRoom(), true);
    assert.equal(createdWs.length, 1, 'バックグラウンド中は無駄な再接続を発火しないこと');
    assert.equal(roomCore.getHeldRoom()?.roomCode, 'LINE01');

    // 3. 画面へ戻る（visible）-> 同じルームコードで自動再接続し WAITING_PEER へ復旧する
    pageVisible = true;
    hostTp.handleVisibilityVisible();
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(hostTp.state, TRANSPORT_STATE.WAITING_PEER);
    assert.equal(hostTp.roomCode, 'LINE01');
    assert.equal(hostErrors.length, 0);
    assert.equal(roomCore.getHeldRoom(), null);

    // 4. 2回目のバックグラウンド切断中にゲストが先着しても、ホスト復帰でそのまま P2P 接続できる
    const secondHostWs = createdWs[1];
    pageVisible = false;
    secondHostWs.simulateUnexpectedDrop();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hostTp.state, TRANSPORT_STATE.RECONNECTING_ROOM);

    guestTp.joinRoom('LINE01');
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(guestTp.state, TRANSPORT_STATE.CONNECTING_P2P);

    pageVisible = true;
    hostTp.handleVisibilityVisible();
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(hostTp.state, TRANSPORT_STATE.CONNECTED);
    assert.equal(guestTp.state, TRANSPORT_STATE.CONNECTED);
    assert.equal(hostTp.isHostWaitingRoom(), false);
    assert.equal(hostErrors.length, 0);
    assert.ok(
      hostStates.some((s) => s.state === TRANSPORT_STATE.RECONNECTING_ROOM && s.roomCode === 'LINE01')
    );
  } finally {
    hostTp.close(false);
    guestTp.close(false);
  }
});

test('見た目上 OPEN の半開き（ゾンビ）WebSocket でも画面復帰時の生存確認で検知して同じ部屋コードへ再接続する', async () => {
  const roomCore = new SignalingRoomCore();
  const roomSockets = new Map();
  const instances = [];

  class ZombieCapableWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.listeners = new Map();
      this.dropPings = false;
      const parsed = new URL(url);
      this.roomCode = parsed.searchParams.get('room');
      this.role = parsed.searchParams.get('role');
      this.hostToken = parsed.searchParams.get('hostToken') || '';
      instances.push(this);

      let attachment = null;
      this.serverSocket = {
        serializeAttachment: (m) => {
          attachment = m;
        },
        deserializeAttachment: () => attachment,
        send: (data) => {
          queueMicrotask(() => {
            if (this.readyState === 1) this._emit('message', { data });
          });
        },
        close: (code, reason) => {
          queueMicrotask(() => {
            if (this.readyState !== 3) {
              this.readyState = 3;
              const list = roomSockets.get(this.roomCode) || [];
              roomCore.handleClose(this.serverSocket, list);
              roomSockets.set(
                this.roomCode,
                list.filter((s) => s !== this.serverSocket)
              );
              this._emit('close', { code, reason, wasClean: true });
            }
          });
        },
      };

      queueMicrotask(() => {
        this.readyState = 1;
        this._emit('open', {});
        const list = roomSockets.get(this.roomCode) || [];
        list.push(this.serverSocket);
        roomSockets.set(this.roomCode, list);
        roomCore.handleJoin(this.serverSocket, list, {
          roomCode: this.roomCode,
          role: this.role,
          hostToken: this.hostToken,
        });
      });
    }
    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(cb);
    }
    send(raw) {
      if (this.dropPings) return; // 半開き状態をシミュレート（pong が返らない）
      const list = roomSockets.get(this.roomCode) || [];
      roomCore.handleMessage(this.serverSocket, list, raw);
    }
    close() {
      // ゾンビソケット側はサーバーへ FIN が届かない前提でローカルだけ閉じる
      this.readyState = 3;
    }
    _emit(type, event) {
      for (const cb of this.listeners.get(type) || []) cb(event);
    }
  }

  class DummyPeerConnection {
    close() {}
  }

  const hostStates = [];
  const hostTp = new P2PTransport({
    config: {
      ...ONLINE_CONFIG,
      signalingServerUrl: 'wss://mock-signaling.local',
      signalingPingTimeoutMs: 40,
      hostReconnectRetryDelayMs: 20,
    },
    WebSocketCtor: ZombieCapableWebSocket,
    RTCPeerConnectionCtor: DummyPeerConnection,
    isPageVisible: () => true,
  });
  hostTp.onStateChange((s) => hostStates.push(s));

  try {
    hostTp.createRoom('ZOMB99');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hostTp.state, TRANSPORT_STATE.WAITING_PEER);
    assert.equal(instances.length, 1);

    // 生きている状態で visible になっても再接続は発生しない
    hostTp.handleVisibilityVisible();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(instances.length, 1);
    assert.equal(hostTp.state, TRANSPORT_STATE.WAITING_PEER);

    // 半開き（ping 無応答）状態にして visible 復帰 -> タイムアウト後に自動再接続し部屋復旧
    instances[0].dropPings = true;
    hostTp.handleVisibilityVisible();
    await new Promise((r) => setTimeout(r, 90));

    assert.equal(instances.length, 2);
    assert.ok(hostStates.includes(TRANSPORT_STATE.RECONNECTING_ROOM));
    assert.equal(hostTp.state, TRANSPORT_STATE.WAITING_PEER);
    assert.equal(hostTp.roomCode, 'ZOMB99');
  } finally {
    hostTp.close(false);
  }
});

test('ホスト自動再接続がネットワーク障害・ルーム重複で失敗した場合は理由付きで reconnecting エラーを通知する', async () => {
  class DummyPeerConnection {
    close() {}
  }

  // 1. ネットワークエラーで最大リトライ回数到達 -> 失敗理由を通知
  let failConnections = false;
  let firstWs = null;
  let connectCount = 0;

  class FlakyWebSocket {
    constructor() {
      connectCount += 1;
      this.readyState = 0;
      this.listeners = new Map();
      if (!firstWs) firstWs = this;

      queueMicrotask(() => {
        if (failConnections) {
          this.readyState = 3;
          this._emit('error', {});
          this._emit('close', { code: 1006, reason: '', wasClean: false });
          return;
        }
        this.readyState = 1;
        this._emit('open', {});
        this._emit('message', {
          data: JSON.stringify({ type: 'room_created', roomCode: 'FAIL01', role: 'host' }),
        });
      });
    }
    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(cb);
    }
    send() {}
    close() {
      this.readyState = 3;
    }
    drop() {
      this.readyState = 3;
      this._emit('close', { code: 1006, reason: '', wasClean: false });
    }
    _emit(type, event) {
      for (const cb of this.listeners.get(type) || []) cb(event);
    }
  }

  const errors = [];
  const tp = new P2PTransport({
    config: {
      ...ONLINE_CONFIG,
      signalingServerUrl: 'wss://mock-signaling.local',
      hostReconnectMaxAttempts: 2,
      hostReconnectRetryDelayMs: 25,
    },
    WebSocketCtor: FlakyWebSocket,
    RTCPeerConnectionCtor: DummyPeerConnection,
    isPageVisible: () => true,
  });
  tp.onError((e) => errors.push(e));

  try {
    tp.createRoom('FAIL01');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(tp.state, TRANSPORT_STATE.WAITING_PEER);

    failConnections = true;
    firstWs.drop();
    await new Promise((r) => setTimeout(r, 120));

    assert.equal(connectCount, 3, '初回1回 + 再接続2回試行すること');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].reconnecting, true);
    assert.ok(errors[0].message.length > 0);
    assert.equal(tp.state, TRANSPORT_STATE.ERROR);
  } finally {
    tp.close(false);
  }

  // 2. 明示的な部屋クローズでは close_room が送信され、ランダムマッチ（peerJoinTimeoutMs > 0）は再接続対象外
  const sentMessages = [];
  class RecordingWebSocket {
    constructor() {
      this.readyState = 0;
      this.listeners = new Map();
      queueMicrotask(() => {
        this.readyState = 1;
        this._emit('open', {});
        this._emit('message', {
          data: JSON.stringify({ type: 'room_created', roomCode: 'CLOS99', role: 'host' }),
        });
      });
    }
    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(cb);
    }
    send(raw) {
      sentMessages.push(JSON.parse(raw));
    }
    close() {
      this.readyState = 3;
    }
    _emit(type, event) {
      for (const cb of this.listeners.get(type) || []) cb(event);
    }
  }

  const tpClose = new P2PTransport({
    config: { ...ONLINE_CONFIG, signalingServerUrl: 'wss://mock-signaling.local' },
    WebSocketCtor: RecordingWebSocket,
    RTCPeerConnectionCtor: DummyPeerConnection,
  });
  tpClose.createRoom('CLOS99');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(tpClose.isHostWaitingRoom(), true);
  tpClose.close(true);
  assert.equal(tpClose.isHostWaitingRoom(), false);
  assert.ok(sentMessages.some((m) => m.type === 'close_room'));

  const tpRandom = new P2PTransport({
    config: { ...ONLINE_CONFIG, signalingServerUrl: 'wss://mock-signaling.local' },
    WebSocketCtor: RecordingWebSocket,
    RTCPeerConnectionCtor: DummyPeerConnection,
  });
  tpRandom.createRoom('RAND99', { peerJoinTimeoutMs: 5000 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(tpRandom.isHostWaitingRoom(), false);
  tpRandom.close(false);
});
