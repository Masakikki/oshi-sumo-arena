import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SignalingRoomCore,
  isValidRoomCode,
  normalizeRoomCode,
} from '../signaling/src/room.js';
import worker from '../signaling/src/index.js';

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
