/**
 * 押し相撲アリーナ - シグナリングルームの純粋ロジック
 *
 * Cloudflare Durable Objects（Hibernation API）と Node.js 単体テストの双方で
 * そのまま動作するよう、WebSocket 抽象（send / close / serializeAttachment / deserializeAttachment）
 * のみに依存させています。
 */

export const ROOM_CODE_REGEX = /^[A-Z0-9]{4,12}$/;
export const MAX_SIGNAL_MESSAGE_BYTES = 64 * 1024;
export const ALLOWED_SIGNAL_TYPES = new Set(['offer', 'answer', 'candidate']);

export function normalizeRoomCode(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidRoomCode(code) {
  return ROOM_CODE_REGEX.test(code);
}

function safeSend(ws, payload) {
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function safeClose(ws, code = 1000, reason = '') {
  try {
    ws.close(code, reason);
  } catch {
    // 既に閉じているソケットは無視
  }
}

function getRole(ws) {
  try {
    const meta = typeof ws.deserializeAttachment === 'function' ? ws.deserializeAttachment() : null;
    return meta && typeof meta.role === 'string' ? meta.role : null;
  } catch {
    return null;
  }
}

function getRoomCode(ws) {
  try {
    const meta = typeof ws.deserializeAttachment === 'function' ? ws.deserializeAttachment() : null;
    return meta && typeof meta.roomCode === 'string' ? meta.roomCode : '';
  } catch {
    return '';
  }
}

/**
 * ルーム内の接続・SDP/ICE中継・切断通知を管理するステートレスヘルパー
 * （Durable Object がハイバネーションしても `ctx.getWebSockets()` から状態を復元可能）
 */
export class SignalingRoomCore {
  /**
   * 新規 WebSocket 接続を受け入れ、host / guest としてルームへ参加させる
   * @param {object} ws 新しく受け入れたサーバー側 WebSocket（既に accept 済み）
   * @param {Array<object>} existingSockets 既に接続中の他ソケット一覧（ws 自身を含んでいてもよい）
   * @param {{ roomCode: string, role: string }} params
   */
  handleJoin(ws, existingSockets, { roomCode, role }) {
    const normalizedRoom = normalizeRoomCode(roomCode);
    if (!isValidRoomCode(normalizedRoom)) {
      safeSend(ws, {
        type: 'error',
        code: 'INVALID_ROOM_CODE',
        message: 'ルームコードの形式が正しくありません。',
      });
      safeClose(ws, 4000, 'INVALID_ROOM_CODE');
      return { accepted: false, errorCode: 'INVALID_ROOM_CODE' };
    }

    if (role !== 'host' && role !== 'guest') {
      safeSend(ws, {
        type: 'error',
        code: 'INVALID_ROLE',
        message: '接続ロールが不正です。',
      });
      safeClose(ws, 4001, 'INVALID_ROLE');
      return { accepted: false, errorCode: 'INVALID_ROLE' };
    }

    const others = existingSockets.filter((s) => s !== ws);
    const hostSocket = others.find((s) => getRole(s) === 'host') || null;
    const guestSocket = others.find((s) => getRole(s) === 'guest') || null;

    if (role === 'host') {
      if (hostSocket) {
        safeSend(ws, {
          type: 'error',
          code: 'ROOM_ALREADY_EXISTS',
          message: 'このルームコードはすでに使用されています。',
        });
        safeClose(ws, 4002, 'ROOM_ALREADY_EXISTS');
        return { accepted: false, errorCode: 'ROOM_ALREADY_EXISTS' };
      }

      ws.serializeAttachment({ roomCode: normalizedRoom, role: 'host' });
      safeSend(ws, {
        type: 'room_created',
        roomCode: normalizedRoom,
        role: 'host',
      });
      return { accepted: true, errorCode: null };
    }

    // role === 'guest'
    if (!hostSocket) {
      safeSend(ws, {
        type: 'error',
        code: 'ROOM_NOT_FOUND',
        message: '指定されたルームが見つかりません。コードを確認してください。',
      });
      safeClose(ws, 4004, 'ROOM_NOT_FOUND');
      return { accepted: false, errorCode: 'ROOM_NOT_FOUND' };
    }

    if (guestSocket) {
      safeSend(ws, {
        type: 'error',
        code: 'ROOM_FULL',
        message: 'このルームはすでに対戦相手が揃っています。',
      });
      safeClose(ws, 4003, 'ROOM_FULL');
      return { accepted: false, errorCode: 'ROOM_FULL' };
    }

    ws.serializeAttachment({ roomCode: normalizedRoom, role: 'guest' });
    safeSend(ws, {
      type: 'room_joined',
      roomCode: normalizedRoom,
      role: 'guest',
    });
    safeSend(hostSocket, {
      type: 'peer_joined',
      roomCode: normalizedRoom,
      role: 'guest',
    });

    return { accepted: true, errorCode: null };
  }

  /**
   * クライアントからのメッセージ処理（ping / WebRTC signal 中継のみ）
   */
  handleMessage(ws, allSockets, rawMessage) {
    if (typeof rawMessage !== 'string') {
      safeSend(ws, {
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: 'テキスト形式のJSONメッセージのみ対応しています。',
      });
      return { handled: false };
    }

    if (rawMessage.length > MAX_SIGNAL_MESSAGE_BYTES) {
      safeSend(ws, {
        type: 'error',
        code: 'MESSAGE_TOO_LARGE',
        message: 'メッセージサイズが上限を超えています。',
      });
      return { handled: false };
    }

    let msg;
    try {
      msg = JSON.parse(rawMessage);
    } catch {
      safeSend(ws, {
        type: 'error',
        code: 'INVALID_JSON',
        message: 'JSONの解析に失敗しました。',
      });
      return { handled: false };
    }

    if (!msg || typeof msg !== 'object') {
      return { handled: false };
    }

    if (msg.type === 'ping') {
      safeSend(ws, { type: 'pong', ts: Number(msg.ts) || Date.now() });
      return { handled: true, action: 'pong' };
    }

    if (msg.type === 'signal') {
      const senderRole = getRole(ws);
      const roomCode = getRoomCode(ws);
      if (!senderRole) {
        return { handled: false };
      }

      const signal = msg.signal;
      if (!signal || typeof signal !== 'object' || !ALLOWED_SIGNAL_TYPES.has(signal.type)) {
        safeSend(ws, {
          type: 'error',
          code: 'INVALID_SIGNAL',
          message: '不正なシグナリング種別です。',
        });
        return { handled: false };
      }

      const targetRole = senderRole === 'host' ? 'guest' : 'host';
      const peer = allSockets.find((s) => s !== ws && getRole(s) === targetRole);
      if (!peer) {
        safeSend(ws, {
          type: 'error',
          code: 'PEER_NOT_CONNECTED',
          message: '相手がまだ接続していません。',
        });
        return { handled: false };
      }

      safeSend(peer, {
        type: 'signal',
        roomCode,
        from: senderRole,
        signal,
      });
      return { handled: true, action: 'relayed', to: targetRole };
    }

    return { handled: false };
  }

  /**
   * WebSocket 切断時に相手へ peer_left を通知する
   */
  handleClose(ws, allSockets) {
    const leavingRole = getRole(ws);
    const roomCode = getRoomCode(ws);
    if (!leavingRole) return;

    const others = allSockets.filter((s) => s !== ws);
    for (const peer of others) {
      safeSend(peer, {
        type: 'peer_left',
        roomCode,
        role: leavingRole,
      });
    }
  }
}
