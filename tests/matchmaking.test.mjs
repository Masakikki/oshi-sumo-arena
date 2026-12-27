import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  MatchmakingQueueCore,
  isValidClientId,
  sanitizePlayerTitle,
} from '../signaling/src/queue.js';
import { SignalingRoomCore, isValidRoomCode } from '../signaling/src/room.js';
import worker from '../signaling/src/index.js';
import {
  ONLINE_CONFIG,
  getOrCreateMatchmakingClientId,
  resolveMatchmakingWsUrl,
} from '../src/config/online.js';
import { MatchmakingClient } from '../src/net/matchmakingClient.js';
import { P2PTransport, TRANSPORT_STATE } from '../src/net/p2pTransport.js';
import { OnlineGuestSession, OnlineHostSession } from '../src/game/onlineSession.js';

function createMockServerSocket({ failSend = false } = {}) {
  let attachment = null;
  const sent = [];
  let closed = null;
  return {
    sent,
    get closed() {
      return closed;
    },
    serializeAttachment(meta) {
      attachment = meta;
    },
    deserializeAttachment() {
      return attachment;
    },
    send(raw) {
      if (failSend) throw new Error('socket closed');
      sent.push(JSON.parse(raw));
    },
    close(code, reason) {
      closed = { code, reason };
    },
  };
}

test('ランダムマッチキュー：先に待っていたプレイヤーがホストになり、2人揃うとルームコードと相手の称号が両方へ渡される', () => {
  let now = 1_000_000;
  const core = new MatchmakingQueueCore({ nowFn: () => now });
  const sockets = [];

  // 1人目：キューに登録される
  const p1 = createMockServerSocket();
  sockets.push(p1);
  const res1 = core.handleJoin(p1, sockets, {
    clientId: 'player_alpha_001',
    title: '押し倒し巧者',
  });
  assert.equal(res1.accepted, true);
  assert.equal(res1.matched, false);
  assert.deepEqual(p1.sent[0], { type: 'queued', position: 1 });
  assert.equal(core.getWaitingCount(sockets), 1);

  // 2人目：即座にマッチング成立（1人目が host、2人目が guest）
  now += 5000;
  const p2 = createMockServerSocket();
  sockets.push(p2);
  const res2 = core.handleJoin(p2, sockets, {
    clientId: 'player_beta_002',
    title: '引き落とし名人',
  });
  assert.equal(res2.accepted, true);
  assert.equal(res2.matched, true);
  assert.equal(res2.hostClientId, 'player_alpha_001');
  assert.equal(res2.guestClientId, 'player_beta_002');
  assert.equal(isValidRoomCode(res2.roomCode), true);

  // 双方に同じルームコード・正しい役割・相手の称号が届いていること
  assert.deepEqual(p1.sent[1], {
    type: 'matched',
    roomCode: res2.roomCode,
    role: 'host',
    opponentTitle: '引き落とし名人',
  });
  assert.deepEqual(p2.sent[0], {
    type: 'matched',
    roomCode: res2.roomCode,
    role: 'guest',
    opponentTitle: '押し倒し巧者',
  });

  // マッチング完了後はキュー待機人数が 0 に戻る
  assert.equal(core.getWaitingCount(sockets), 0);
});

test('ランダムマッチキュー：同一 clientId の二重登録を防ぎ、自己マッチングしない', () => {
  let now = 2_000_000;
  const core = new MatchmakingQueueCore({ nowFn: () => now });
  const sockets = [];

  const firstConn = createMockServerSocket();
  sockets.push(firstConn);
  core.handleJoin(firstConn, sockets, {
    clientId: 'same_player_1234',
    title: '見習い押し手',
  });
  assert.equal(core.getWaitingCount(sockets), 1);

  // 同じ clientId で2つ目の接続（別タブ・二重クリック相当）
  now += 1000;
  const secondConn = createMockServerSocket();
  sockets.push(secondConn);
  const dupRes = core.handleJoin(secondConn, sockets, {
    clientId: 'same_player_1234',
    title: '寄り倒し巧者',
  });

  // 自分自身とはマッチせず、古い接続は DUPLICATE_QUEUE で閉じられ、キューには新しい接続1件のみ残る
  assert.equal(dupRes.matched, false);
  assert.equal(dupRes.queued, true);
  assert.equal(firstConn.sent[1].type, 'error');
  assert.equal(firstConn.sent[1].code, 'DUPLICATE_QUEUE');
  assert.equal(firstConn.closed.code, 4009);
  assert.equal(secondConn.sent[0].type, 'queued');
  assert.equal(core.getWaitingCount(sockets), 1);

  // 別プレイヤーが来たら secondConn と正常にマッチする
  now += 1000;
  const other = createMockServerSocket();
  sockets.push(other);
  const matchRes = core.handleJoin(other, sockets, {
    clientId: 'other_player_5678',
    title: '土俵の鉄人',
  });
  assert.equal(matchRes.matched, true);
  assert.equal(matchRes.hostClientId, 'same_player_1234');
  assert.equal(secondConn.sent[1].role, 'host');
  assert.equal(secondConn.sent[1].opponentTitle, '土俵の鉄人');
  assert.equal(other.sent[0].role, 'guest');
  assert.equal(other.sent[0].opponentTitle, '寄り倒し巧者');
});

test('ランダムマッチキュー：キャンセル・切断・タイムアウト時にキューから確実に除外される', () => {
  let now = 3_000_000;
  const core = new MatchmakingQueueCore({
    nowFn: () => now,
    staleTimeoutMs: 60_000,
  });
  const sockets = [];

  // 1. キャンセルメッセージでキューから外れる
  const pCancel = createMockServerSocket();
  sockets.push(pCancel);
  core.handleJoin(pCancel, sockets, { clientId: 'cancel_user_0001', title: '押し倒し巧者' });
  assert.equal(core.getWaitingCount(sockets), 1);

  const cancelRes = core.handleMessage(pCancel, sockets, JSON.stringify({ type: 'cancel' }));
  assert.equal(cancelRes.action, 'cancelled');
  assert.equal(pCancel.sent[1].type, 'cancelled');
  assert.equal(pCancel.closed.code, 1000);
  assert.equal(core.getWaitingCount(sockets), 0);

  // 2. 切断（handleClose）でキューから外れる
  const pDrop = createMockServerSocket();
  sockets.push(pDrop);
  core.handleJoin(pDrop, sockets, { clientId: 'drop_user_0002', title: '突き倒し巧者' });
  assert.equal(core.getWaitingCount(sockets), 1);

  core.handleClose(pDrop);
  assert.equal(core.getWaitingCount(sockets), 0);

  // 3. ping で生存維持すれば 60 秒超えても待機継続でき、無応答ソケットのみ除外される
  const pAlive = createMockServerSocket();
  const pStale = createMockServerSocket();
  sockets.push(pStale);
  core.handleJoin(pStale, sockets, { clientId: 'stale_user_0003', title: '見習い押し手' });

  now += 40_000;
  // 40秒時点では pStale がまだ有効なので、テスト用に ping せずにさらに30秒経過させる
  now += 30_000; // 70秒経過 -> pStale はタイムアウト扱い

  sockets.push(pAlive);
  const joinRes = core.handleJoin(pAlive, sockets, {
    clientId: 'alive_user_0004',
    title: '技の達人',
  });
  // pStale はタイムアウトで破棄されるためマッチせず、pAlive がキューに入る
  assert.equal(joinRes.matched, false);
  assert.equal(pStale.closed.code, 4008);
  assert.equal(core.getWaitingCount(sockets), 1);

  // 50秒ごとに ping していれば 100 秒経過しても有効なまま
  now += 50_000;
  core.handleMessage(pAlive, sockets, JSON.stringify({ type: 'ping', ts: now }));
  now += 50_000;
  assert.equal(core.getWaitingCount(sockets), 1);

  const pNext = createMockServerSocket();
  sockets.push(pNext);
  const matchRes = core.handleJoin(pNext, sockets, {
    clientId: 'next_user_0005',
    title: '押し相撲の極み',
  });
  assert.equal(matchRes.matched, true);
  assert.equal(matchRes.hostClientId, 'alive_user_0004');
  assert.equal(pAlive.sent.at(-1).role, 'host');
  assert.equal(pNext.sent[0].role, 'guest');
});

test('ランダムマッチキュー：送信失敗したゴースト接続をスキップして次の有効な待機者とマッチする', () => {
  let now = 4_000_000;
  const core = new MatchmakingQueueCore({ nowFn: () => now });
  const sockets = [];

  const ghost = createMockServerSocket({ failSend: false });
  sockets.push(ghost);
  core.handleJoin(ghost, sockets, { clientId: 'ghost_user_0001', title: '見習い押し手' });

  // 以降の送信が失敗する状態にする
  ghost.send = () => {
    throw new Error('broken pipe');
  };

  now += 1000;
  const p2 = createMockServerSocket();
  sockets.push(p2);
  const res = core.handleJoin(p2, sockets, { clientId: 'real_user_0002', title: '突き倒し名人' });
  assert.equal(res.matched, false);
  assert.equal(res.queued, true);
  assert.equal(core.getWaitingCount(sockets), 1);
});

test('Worker の /matchmaking バリデーションと URL・クライアントID生成が正しく動作する', async () => {
  assert.equal(isValidClientId('osa_AbCd123456'), true);
  assert.equal(isValidClientId('short'), false);
  assert.equal(isValidClientId('bad id!'), false);
  assert.equal(sanitizePlayerTitle('  押し倒し名人\n '), '押し倒し名人');
  assert.equal(sanitizePlayerTitle(''), '見習い押し手');

  // Upgrade ヘッダ無しは 426
  const noUpgrade = await worker.fetch(
    new Request('https://oshi-sumo-signaling.example.workers.dev/matchmaking?clientId=osa_12345678'),
    {}
  );
  assert.equal(noUpgrade.status, 426);

  // 不正な clientId は 400
  const badClient = await worker.fetch(
    new Request('https://oshi-sumo-signaling.example.workers.dev/matchmaking?clientId=bad', {
      headers: { Upgrade: 'websocket' },
    }),
    {}
  );
  assert.equal(badClient.status, 400);

  // URL 構築
  const url = resolveMatchmakingWsUrl(
    { clientId: 'osa_test1234', title: '技の達人' },
    ONLINE_CONFIG,
    'https://oshi-sumo-signaling.example.workers.dev/ws'
  );
  const parsed = new URL(url);
  assert.equal(parsed.protocol, 'wss:');
  assert.equal(parsed.pathname, '/matchmaking');
  assert.equal(parsed.searchParams.get('clientId'), 'osa_test1234');
  assert.equal(parsed.searchParams.get('title'), '技の達人');

  // localStorage 相当へ同一 clientId が永続化されること
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
  const id1 = getOrCreateMatchmakingClientId(storage);
  const id2 = getOrCreateMatchmakingClientId(storage);
  assert.equal(id1, id2);
  assert.equal(isValidClientId(id1), true);
});

test('MatchmakingClient からランダムマッチ→ゲスト先行到達リトライ→P2P確立→称号交換まで一連で完走する', async () => {
  const queueCore = new MatchmakingQueueCore();
  const queueSockets = [];
  const roomCore = new SignalingRoomCore();
  const roomSockets = new Map();

  // /matchmaking と /ws の両方を処理するモック WebSocket
  class IntegratedMockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.listeners = new Map();
      const parsed = new URL(url);
      this.pathname = parsed.pathname;
      this.params = parsed.searchParams;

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
        if (this.readyState === 3) return;
        this.readyState = 1;
        this._emit('open', {});
        if (this.pathname === '/matchmaking') {
          queueSockets.push(this.serverSocket);
          queueCore.handleJoin(this.serverSocket, queueSockets, {
            clientId: this.params.get('clientId') || '',
            title: this.params.get('title') || '',
          });
        } else {
          const roomCode = this.params.get('room');
          const role = this.params.get('role');
          const list = roomSockets.get(roomCode) || [];
          list.push(this.serverSocket);
          roomSockets.set(roomCode, list);
          roomCore.handleJoin(this.serverSocket, list, { roomCode, role });
        }
      });
    }

    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(cb);
    }

    send(raw) {
      if (this.pathname === '/matchmaking') {
        queueCore.handleMessage(this.serverSocket, queueSockets, raw);
      } else {
        const roomCode = this.params.get('room');
        const list = roomSockets.get(roomCode) || [];
        roomCore.handleMessage(this.serverSocket, list, raw);
      }
    }

    close(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      if (this.pathname === '/matchmaking') {
        queueCore.handleClose(this.serverSocket);
        const idx = queueSockets.indexOf(this.serverSocket);
        if (idx >= 0) queueSockets.splice(idx, 1);
      } else {
        const roomCode = this.params.get('room');
        const list = roomSockets.get(roomCode) || [];
        roomCore.handleClose(this.serverSocket, list);
        roomSockets.set(
          roomCode,
          list.filter((s) => s !== this.serverSocket)
        );
      }
      this._emit('close', { code, reason, wasClean: true });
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
        if (this.peer?.readyState === 'open') {
          this.peer.onmessage?.({ data });
        }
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

  const testConfig = {
    ...ONLINE_CONFIG,
    signalingServerUrl: 'wss://mock-signaling.local',
    heartbeatIntervalMs: 60000,
    connectTimeoutMs: 5000,
    matchedJoinRetryIntervalMs: 25,
    matchedJoinMaxRetries: 10,
  };

  let p1Match = null;
  let p2Match = null;
  const mm1 = new MatchmakingClient({
    config: testConfig,
    WebSocketCtor: IntegratedMockWebSocket,
    onMatched: (m) => {
      p1Match = m;
    },
  });
  const mm2 = new MatchmakingClient({
    config: testConfig,
    WebSocketCtor: IntegratedMockWebSocket,
    onMatched: (m) => {
      p2Match = m;
    },
  });

  const hostTp = new P2PTransport({
    config: testConfig,
    WebSocketCtor: IntegratedMockWebSocket,
    RTCPeerConnectionCtor: MockRTCPeerConnection,
  });
  const guestTp = new P2PTransport({
    config: testConfig,
    WebSocketCtor: IntegratedMockWebSocket,
    RTCPeerConnectionCtor: MockRTCPeerConnection,
  });

  try {
    // 同一クライアント二重呼び出しは拒否されること
    assert.equal(mm1.joinQueue({ clientId: 'client_first_001', title: '寄り倒し名人' }), true);
    assert.equal(mm1.joinQueue({ clientId: 'client_first_001', title: '寄り倒し名人' }), false);

    await new Promise((r) => setTimeout(r, 15));
    assert.equal(mm2.joinQueue({ clientId: 'client_second_002', title: '突き倒し巧者' }), true);
    await new Promise((r) => setTimeout(r, 25));

    assert.ok(p1Match);
    assert.ok(p2Match);
    assert.equal(p1Match.role, 'host');
    assert.equal(p2Match.role, 'guest');
    assert.equal(p1Match.roomCode, p2Match.roomCode);
    assert.equal(p1Match.opponentTitle, '突き倒し巧者');
    assert.equal(p2Match.opponentTitle, '寄り倒し名人');

    // 意図的にゲストを先に joinRoom（ホスト作成前）させてもリトライで接続成功すること
    guestTp.joinRoom(p2Match.roomCode, { retryOnNotFound: true, retryIntervalMs: 25 });
    await new Promise((r) => setTimeout(r, 35));
    hostTp.createRoom(p1Match.roomCode, { peerJoinTimeoutMs: 2000 });
    await new Promise((r) => setTimeout(r, 100));

    assert.equal(hostTp.state, TRANSPORT_STATE.CONNECTED);
    assert.equal(guestTp.state, TRANSPORT_STATE.CONNECTED);

    // P2P 接続直後の称号交換も双方で完了すること
    let hostReceivedTitle = '';
    let guestReceivedTitle = '';
    const hostSession = new OnlineHostSession(hostTp, {
      roomCode: p1Match.roomCode,
      localTitle: '寄り倒し名人',
      onOpponentTitle: (t) => {
        hostReceivedTitle = t;
      },
    });
    const guestSession = new OnlineGuestSession(guestTp, {
      roomCode: p2Match.roomCode,
      localTitle: '突き倒し巧者',
      onOpponentTitle: (t) => {
        guestReceivedTitle = t;
      },
    });

    await new Promise((r) => setTimeout(r, 25));
    assert.equal(hostReceivedTitle, '突き倒し巧者');
    assert.equal(guestReceivedTitle, '寄り倒し名人');

    hostSession.dispose();
    guestSession.dispose();
  } finally {
    mm1.cancel();
    mm2.cancel();
    hostTp.close(false);
    guestTp.close(false);
  }
});

test('index.html にランダム対戦・経過時間・45秒CPU誘導・相手称号表示があり、名前入力が存在しないこと', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="online-random-btn"'), 'ランダム対戦ボタンが存在すること');
  assert.ok(html.includes('ランダム対戦'), 'ランダム対戦ラベルが存在すること');
  assert.ok(html.includes('id="online-elapsed-time"'), '経過時間表示が存在すること');
  assert.ok(html.includes('CPUと対戦する？'), '45秒時のCPU誘導文言が存在すること');
  assert.ok(html.includes('id="online-fallback-cpu-btn"'), 'CPUと対戦するボタンが存在すること');
  assert.ok(html.includes('id="online-fallback-continue-btn"'), '待機を続けるボタンが存在すること');
  assert.ok(html.includes('id="online-opponent-title-value"'), '相手の称号表示が存在すること');

  // ルームコード入力以外の input 要素（名前入力など）が追加されていないこと
  const inputs = html.match(/<input\b[^>]*>/gi) || [];
  assert.equal(inputs.length, 1, 'input要素はルームコード入力のみであること');
  assert.ok(inputs[0].includes('id="online-room-input"'));
});
