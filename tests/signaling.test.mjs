import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SignalingRoomCore,
  isValidHostToken,
  isValidRoomCode,
  normalizeRoomCode,
} from '../signaling/src/room.js';
import worker, { SignalingRoom } from '../signaling/src/index.js';

function createMockServerSocket() {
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
      sent.push(JSON.parse(raw));
    },
    close(code, reason) {
      closed = { code, reason };
    },
  };
}

test('ルームコードの正規化とバリデーションが正しく動作する', () => {
  assert.equal(normalizeRoomCode(' ab-12 cd '), 'AB12CD');
  assert.equal(isValidRoomCode('AB12CD'), true);
  assert.equal(isValidRoomCode('AB'), false);
  assert.equal(isValidRoomCode('ABCDEFGHIJKLM'), false);
});

test('ホスト作成→ゲスト参加→SDP/ICE中継→切断通知の一連のシグナリングが動作する', () => {
  const core = new SignalingRoomCore();
  const sockets = [];

  // 1. ホストが入室して部屋作成
  const hostWs = createMockServerSocket();
  sockets.push(hostWs);
  const hostRes = core.handleJoin(hostWs, sockets, { roomCode: 'K7M9P2', role: 'host' });
  assert.equal(hostRes.accepted, true);
  assert.deepEqual(hostWs.sent[0], {
    type: 'room_created',
    roomCode: 'K7M9P2',
    role: 'host',
  });

  // 2. 同じ部屋に別ホストは入れない
  const dupHostWs = createMockServerSocket();
  const dupRes = core.handleJoin(dupHostWs, [...sockets, dupHostWs], {
    roomCode: 'K7M9P2',
    role: 'host',
  });
  assert.equal(dupRes.accepted, false);
  assert.equal(dupRes.errorCode, 'ROOM_ALREADY_EXISTS');
  assert.equal(dupHostWs.sent[0].code, 'ROOM_ALREADY_EXISTS');
  assert.ok(dupHostWs.closed);

  // 3. ゲストが入室
  const guestWs = createMockServerSocket();
  sockets.push(guestWs);
  const guestRes = core.handleJoin(guestWs, sockets, { roomCode: 'k7m9p2', role: 'guest' });
  assert.equal(guestRes.accepted, true);
  assert.deepEqual(guestWs.sent[0], {
    type: 'room_joined',
    roomCode: 'K7M9P2',
    role: 'guest',
  });
  assert.deepEqual(hostWs.sent[1], {
    type: 'peer_joined',
    roomCode: 'K7M9P2',
    role: 'guest',
  });

  // 4. 3人目（満員）は拒否される
  const thirdWs = createMockServerSocket();
  const fullRes = core.handleJoin(thirdWs, [...sockets, thirdWs], {
    roomCode: 'K7M9P2',
    role: 'guest',
  });
  assert.equal(fullRes.accepted, false);
  assert.equal(fullRes.errorCode, 'ROOM_FULL');
  assert.equal(thirdWs.sent[0].code, 'ROOM_FULL');

  // 5. ホスト→ゲストへ SDP offer 中継
  const offerRelay = core.handleMessage(
    hostWs,
    sockets,
    JSON.stringify({ type: 'signal', signal: { type: 'offer', sdp: 'v=0-offer' } })
  );
  assert.equal(offerRelay.handled, true);
  assert.deepEqual(guestWs.sent[1], {
    type: 'signal',
    roomCode: 'K7M9P2',
    from: 'host',
    signal: { type: 'offer', sdp: 'v=0-offer' },
  });

  // 6. ゲスト→ホストへ SDP answer & ICE candidate 中継
  core.handleMessage(
    guestWs,
    sockets,
    JSON.stringify({ type: 'signal', signal: { type: 'answer', sdp: 'v=0-answer' } })
  );
  core.handleMessage(
    guestWs,
    sockets,
    JSON.stringify({
      type: 'signal',
      signal: { type: 'candidate', candidate: { candidate: 'ice-1', sdpMid: '0' } },
    })
  );
  assert.equal(hostWs.sent[2].signal.type, 'answer');
  assert.equal(hostWs.sent[3].signal.type, 'candidate');

  // 7. ping → pong
  core.handleMessage(hostWs, sockets, JSON.stringify({ type: 'ping', ts: 12345 }));
  assert.deepEqual(hostWs.sent[4], { type: 'pong', ts: 12345 });

  // 8. 不正シグナル種別はエラー
  const badSig = core.handleMessage(
    hostWs,
    sockets,
    JSON.stringify({ type: 'signal', signal: { type: 'hack' } })
  );
  assert.equal(badSig.handled, false);
  assert.equal(hostWs.sent[5].code, 'INVALID_SIGNAL');

  // 9. ゲスト切断時にホストへ peer_left が通知される
  core.handleClose(guestWs, sockets);
  assert.deepEqual(hostWs.sent[6], {
    type: 'peer_left',
    roomCode: 'K7M9P2',
    role: 'guest',
  });
});

test('存在しないルームへのゲスト入室は ROOM_NOT_FOUND になる', () => {
  const core = new SignalingRoomCore();
  const guestWs = createMockServerSocket();
  const res = core.handleJoin(guestWs, [guestWs], { roomCode: 'NOPE99', role: 'guest' });
  assert.equal(res.accepted, false);
  assert.equal(res.errorCode, 'ROOM_NOT_FOUND');
  assert.equal(guestWs.sent[0].code, 'ROOM_NOT_FOUND');
});

test('Worker の /health と /ws バリデーションが正しく応答する', async () => {
  const healthRes = await worker.fetch(new Request('https://oshi-sumo-signaling.example.workers.dev/health'), {});
  assert.equal(healthRes.status, 200);
  const body = await healthRes.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, 'oshi-sumo-signaling');

  const noUpgradeRes = await worker.fetch(
    new Request('https://oshi-sumo-signaling.example.workers.dev/ws?room=ABC123&role=host'),
    {}
  );
  assert.equal(noUpgradeRes.status, 426);

  const badRoomRes = await worker.fetch(
    new Request('https://oshi-sumo-signaling.example.workers.dev/ws?room=!!&role=host', {
      headers: { Upgrade: 'websocket' },
    }),
    {}
  );
  assert.equal(badRoomRes.status, 400);
});

test('相手待ち中のホスト切断で部屋が一時保持され、同一 hostToken で復旧・別ホストは拒否される', () => {
  let now = 1_000_000;
  const core = new SignalingRoomCore({ nowFn: () => now, hostHoldTtlMs: 120_000 });
  const sockets = [];
  const hostToken = 'ht_TestHostToken0001';
  assert.equal(isValidHostToken(hostToken), true);

  // 1. ホストが部屋を作成
  const hostWs1 = createMockServerSocket();
  sockets.push(hostWs1);
  const createRes = core.handleJoin(hostWs1, sockets, {
    roomCode: 'HOLD01',
    role: 'host',
    hostToken,
  });
  assert.equal(createRes.accepted, true);
  assert.equal(createRes.reconnected, false);
  assert.equal(core.getHeldRoom(), null);

  // 2. ホストがアプリ切替などで意図せず切断（close_room なし）
  core.handleClose(hostWs1, sockets);
  sockets.length = 0;
  const held = core.getHeldRoom();
  assert.ok(held, 'ホスト切断後に部屋が一時保持されること');
  assert.equal(held.roomCode, 'HOLD01');
  assert.equal(held.hostToken, hostToken);
  assert.equal(held.expiresAt, now + 120_000);

  // 3. 保持期間中に別ホストが同じ部屋コードを作ろうとしても拒否される
  now += 10_000;
  const otherHostWs = createMockServerSocket();
  const otherRes = core.handleJoin(otherHostWs, [otherHostWs], {
    roomCode: 'HOLD01',
    role: 'host',
    hostToken: 'ht_OtherHostToken999',
  });
  assert.equal(otherRes.accepted, false);
  assert.equal(otherRes.errorCode, 'ROOM_ALREADY_EXISTS');

  // 4. 同一ホストが復帰すると部屋が復旧し、保持状態が解除される
  now += 5_000;
  const hostWs2 = createMockServerSocket();
  sockets.push(hostWs2);
  const reconnectRes = core.handleJoin(hostWs2, sockets, {
    roomCode: 'HOLD01',
    role: 'host',
    hostToken,
  });
  assert.equal(reconnectRes.accepted, true);
  assert.equal(reconnectRes.reconnected, true);
  assert.deepEqual(hostWs2.sent[0], {
    type: 'room_created',
    roomCode: 'HOLD01',
    role: 'host',
    reconnected: true,
  });
  assert.equal(core.getHeldRoom(), null);
});

test('部屋保持中にゲストが先着した場合、ホスト復帰時に peer_joined が届きシグナリングを継続できる', () => {
  let now = 2_000_000;
  const core = new SignalingRoomCore({ nowFn: () => now, hostHoldTtlMs: 120_000 });
  const sockets = [];
  const hostToken = 'ht_TestHostToken0002';

  const hostWs1 = createMockServerSocket();
  sockets.push(hostWs1);
  core.handleJoin(hostWs1, sockets, { roomCode: 'HOLD02', role: 'host', hostToken });

  // ホスト一時切断
  core.handleClose(hostWs1, sockets);
  sockets.length = 0;

  // ホスト不在（保持期間内）にゲストが入室
  now += 8_000;
  const guestWs = createMockServerSocket();
  sockets.push(guestWs);
  const guestRes = core.handleJoin(guestWs, sockets, { roomCode: 'HOLD02', role: 'guest' });
  assert.equal(guestRes.accepted, true);
  assert.deepEqual(guestWs.sent[0], {
    type: 'room_joined',
    roomCode: 'HOLD02',
    role: 'guest',
    hostReconnecting: true,
  });

  // ホストが復帰 -> room_created と peer_joined の両方が届き、SDP offer が中継できる
  now += 4_000;
  const hostWs2 = createMockServerSocket();
  sockets.push(hostWs2);
  const reconnectRes = core.handleJoin(hostWs2, sockets, {
    roomCode: 'HOLD02',
    role: 'host',
    hostToken,
  });
  assert.equal(reconnectRes.accepted, true);
  assert.equal(reconnectRes.reconnected, true);
  assert.equal(hostWs2.sent[0].type, 'room_created');
  assert.deepEqual(hostWs2.sent[1], {
    type: 'peer_joined',
    roomCode: 'HOLD02',
    role: 'guest',
  });

  const relay = core.handleMessage(
    hostWs2,
    sockets,
    JSON.stringify({ type: 'signal', signal: { type: 'offer', sdp: 'v=0-reconnected' } })
  );
  assert.equal(relay.handled, true);
  assert.equal(guestWs.sent[1].signal.sdp, 'v=0-reconnected');
});

test('サーバー側に半開きホストソケットが残っていても、同一 hostToken の再接続で安全に置き換わる', () => {
  const core = new SignalingRoomCore();
  const sockets = [];
  const hostToken = 'ht_ZombieHostToken03';

  const zombieWs = createMockServerSocket();
  sockets.push(zombieWs);
  core.handleJoin(zombieWs, sockets, { roomCode: 'ZOMB01', role: 'host', hostToken });

  // 古いソケットがまだ sockets に残ったまま、同一ホストが再接続
  const freshWs = createMockServerSocket();
  sockets.push(freshWs);
  const res = core.handleJoin(freshWs, sockets, { roomCode: 'ZOMB01', role: 'host', hostToken });
  assert.equal(res.accepted, true);
  assert.equal(res.reconnected, true);
  assert.equal(zombieWs.closed.code, 4005);
  assert.equal(freshWs.sent[0].type, 'room_created');
  assert.equal(freshWs.sent[0].reconnected, true);

  // 古いソケットの close が後から届いても新しいホストや保持状態に影響しない
  core.handleClose(zombieWs, sockets);
  assert.equal(core.getHeldRoom(), null);
});

test('明示的な close_room・相手入室済み切断・保持期限切れ alarm で部屋が保持されない／破棄される', () => {
  let now = 3_000_000;
  const core = new SignalingRoomCore({ nowFn: () => now, hostHoldTtlMs: 30_000 });
  const hostToken = 'ht_CloseHostToken004';

  // 1. close_room 送信後の切断では保持されない
  const hostWs1 = createMockServerSocket();
  core.handleJoin(hostWs1, [hostWs1], { roomCode: 'CLOS01', role: 'host', hostToken });
  const closeMsg = core.handleMessage(hostWs1, [hostWs1], JSON.stringify({ type: 'close_room' }));
  assert.equal(closeMsg.action, 'room_closed');
  core.handleClose(hostWs1, [hostWs1]);
  assert.equal(core.getHeldRoom(), null);

  // 2. 相手が既に入室していた場合のホスト切断は保持対象外で peer_left を通知
  const hostWs2 = createMockServerSocket();
  const guestWs2 = createMockServerSocket();
  core.handleJoin(hostWs2, [hostWs2], { roomCode: 'CLOS02', role: 'host', hostToken });
  core.handleJoin(guestWs2, [hostWs2, guestWs2], { roomCode: 'CLOS02', role: 'guest' });
  core.handleClose(hostWs2, [hostWs2, guestWs2]);
  assert.equal(core.getHeldRoom(), null);
  assert.equal(guestWs2.sent.at(-1).type, 'peer_left');

  // 3. 保持期限切れ（alarm）で待機ゲストへ peer_left を送り部屋を破棄
  const hostWs3 = createMockServerSocket();
  core.handleJoin(hostWs3, [hostWs3], { roomCode: 'EXP001', role: 'host', hostToken });
  core.handleClose(hostWs3, [hostWs3]);
  const waitingGuest = createMockServerSocket();
  core.handleJoin(waitingGuest, [waitingGuest], { roomCode: 'EXP001', role: 'guest' });

  now += 31_000;
  const alarmRes = core.handleAlarm([waitingGuest]);
  assert.equal(alarmRes.expired, true);
  assert.equal(core.getHeldRoom(), null);
  assert.equal(waitingGuest.sent.at(-1).type, 'peer_left');
  assert.equal(waitingGuest.closed.reason, 'room_expired');
});

test('SignalingRoom Durable Object が heldRoom と alarm を storage へ永続化しハイバネーション後も復元する', async () => {
  const store = new Map();
  let alarmAt = null;
  let activeSockets = [];

  const mockCtx = {
    blockConcurrencyWhile(fn) {
      return Promise.resolve().then(fn);
    },
    storage: {
      async get(key) {
        return store.get(key);
      },
      async put(key, value) {
        store.set(key, value);
      },
      async delete(key) {
        store.delete(key);
      },
      async setAlarm(ts) {
        alarmAt = ts;
      },
      async deleteAlarm() {
        alarmAt = null;
      },
    },
    acceptWebSocket(ws) {
      activeSockets.push(ws);
    },
    getWebSockets() {
      return activeSockets;
    },
  };

  const room1 = new SignalingRoom(mockCtx, {});
  const hostWs = createMockServerSocket();
  activeSockets.push(hostWs);
  room1.core.handleJoin(hostWs, activeSockets, {
    roomCode: 'PERS01',
    role: 'host',
    hostToken: 'ht_PersistToken0001',
  });
  await room1._syncHeldRoom();
  assert.equal(store.has('heldRoom'), false);

  // ホスト切断 -> storage へ永続化され alarm が予約される
  await room1.webSocketClose(hostWs);
  activeSockets = [];
  assert.equal(store.has('heldRoom'), true);
  assert.equal(store.get('heldRoom').roomCode, 'PERS01');
  assert.equal(typeof alarmAt, 'number');

  // 新しい SignalingRoom インスタンス（ハイバネーション復帰相当）が heldRoom を復元して同一ホスト復帰を受け入れる
  const room2 = new SignalingRoom(mockCtx, {});
  await room2._ready;
  assert.equal(room2.core.getHeldRoom()?.roomCode, 'PERS01');

  const hostWs2 = createMockServerSocket();
  activeSockets.push(hostWs2);
  const joinRes = room2.core.handleJoin(hostWs2, activeSockets, {
    roomCode: 'PERS01',
    role: 'host',
    hostToken: 'ht_PersistToken0001',
  });
  await room2._syncHeldRoom();
  assert.equal(joinRes.accepted, true);
  assert.equal(joinRes.reconnected, true);
  assert.equal(store.has('heldRoom'), false);
  assert.equal(alarmAt, null);
});
