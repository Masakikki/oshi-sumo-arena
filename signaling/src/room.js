/**
 * 押し相撲アリーナ - シグナリングルームの純粋ロジック
 *
 * Cloudflare Durable Objects（Hibernation API）と Node.js 単体テストの双方で
 * そのまま動作するよう、WebSocket 抽象（send / close / serializeAttachment / deserializeAttachment）
 * のみに依存させています。
 */

export const ROOM_CODE_REGEX = /^[A-Z0-9]{4,12}$/;
export const HOST_TOKEN_REGEX = /^[A-Za-z0-9_-]{8,64}$/;
export const HOST_HOLD_TTL_MS = 120 * 1000;
export const MAX_SIGNAL_MESSAGE_BYTES = 64 * 1024;
export const ALLOWED_SIGNAL_TYPES = new Set(['offer', 'answer', 'candidate']);

export function normalizeRoomCode(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidRoomCode(code) {
  return ROOM_CODE_REGEX.test(code);
}

export function isValidHostToken(token) {
  return typeof token === 'string' && HOST_TOKEN_REGEX.test(token);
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

function getAttachment(ws) {
  try {
    const meta = typeof ws.deserializeAttachment === 'function' ? ws.deserializeAttachment() : null;
    return meta && typeof meta === 'object' ? meta : null;
  } catch {
    return null;
  }
}

function getRole(ws) {
  const meta = getAttachment(ws);
  return meta && typeof meta.role === 'string' ? meta.role : null;
}

function getRoomCode(ws) {
  const meta = getAttachment(ws);
  return meta && typeof meta.roomCode === 'string' ? meta.roomCode : '';
}

function getHostToken(ws) {
  const meta = getAttachment(ws);
  return meta && typeof meta.hostToken === 'string' ? meta.hostToken : '';
}

function isReplaced(ws) {
  const meta = getAttachment(ws);
  return Boolean(meta && meta.replaced);
}

/**
 * ルーム内の接続・SDP/ICE中継・切断通知・ホスト再接続用の一時保持を管理するヘルパー
 * （Durable Object がハイバネーションしても `ctx.getWebSockets()` と `heldRoom` 永続化から状態を復元可能）
 */
export class SignalingRoomCore {
  constructor(options = {}) {
    this.nowFn = options.nowFn || (() => Date.now());
    this.hostHoldTtlMs =
      Number(options.hostHoldTtlMs) > 0 ? Number(options.hostHoldTtlMs) : HOST_HOLD_TTL_MS;
    this.heldRoom = null;
  }

  getHeldRoom() {
    this._pruneExpiredHold();
    return this.heldRoom;
  }

  setHeldRoom(heldRoom) {
    if (
      heldRoom &&
      typeof heldRoom === 'object' &&
      isValidRoomCode(heldRoom.roomCode) &&
      typeof heldRoom.expiresAt === 'number'
    ) {
      this.heldRoom = {
        roomCode: heldRoom.roomCode,
        hostToken: isValidHostToken(heldRoom.hostToken) ? heldRoom.hostToken : '',
        expiresAt: heldRoom.expiresAt,
      };
      this._pruneExpiredHold();
    } else {
      this.heldRoom = null;
    }
  }

  _pruneExpiredHold() {
    if (this.heldRoom && this.nowFn() >= this.heldRoom.expiresAt) {
      this.heldRoom = null;
    }
  }

  /**
   * 新規 WebSocket 接続を受け入れ、host / guest としてルームへ参加させる
   * @param {object} ws 新しく受け入れたサーバー側 WebSocket（既に accept 済み）
   * @param {Array<object>} existingSockets 既に接続中の他ソケット一覧（ws 自身を含んでいてもよい）
   * @param {{ roomCode: string, role: string, hostToken?: string }} params
   */
  handleJoin(ws, existingSockets, { roomCode, role, hostToken = '' }) {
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

    this._pruneExpiredHold();

    const others = existingSockets.filter((s) => s !== ws && !isReplaced(s));
    const hostSocket = others.find((s) => getRole(s) === 'host') || null;
    const guestSocket = others.find((s) => getRole(s) === 'guest') || null;

    if (role === 'host') {
      const normalizedToken = isValidHostToken(hostToken) ? hostToken : '';

      if (hostSocket) {
        const existingToken = getHostToken(hostSocket);
        if (normalizedToken && existingToken && normalizedToken === existingToken) {
          // 同一ホストの再接続：古い半開きソケットを置き換えて部屋を復旧する
          const oldMeta = getAttachment(hostSocket) || {};
          hostSocket.serializeAttachment({ ...oldMeta, replaced: true });
          safeClose(hostSocket, 4005, 'SESSION_REPLACED');
          this.heldRoom = null;

          ws.serializeAttachment({
            roomCode: normalizedRoom,
            role: 'host',
            hostToken: normalizedToken,
            closedExplicitly: false,
          });
          safeSend(ws, {
            type: 'room_created',
            roomCode: normalizedRoom,
            role: 'host',
            reconnected: true,
          });
          if (guestSocket) {
            safeSend(ws, {
              type: 'peer_joined',
              roomCode: normalizedRoom,
              role: 'guest',
            });
          }
          return { accepted: true, errorCode: null, reconnected: true };
        }

        safeSend(ws, {
          type: 'error',
          code: 'ROOM_ALREADY_EXISTS',
          message: 'このルームコードはすでに使用されています。',
        });
        safeClose(ws, 4002, 'ROOM_ALREADY_EXISTS');
        return { accepted: false, errorCode: 'ROOM_ALREADY_EXISTS' };
      }

      const activeHold =
        this.heldRoom && this.heldRoom.roomCode === normalizedRoom ? this.heldRoom : null;

      if (activeHold) {
        if (activeHold.hostToken && normalizedToken !== activeHold.hostToken) {
          safeSend(ws, {
            type: 'error',
            code: 'ROOM_ALREADY_EXISTS',
            message: 'このルームコードはすでに使用されています。',
          });
          safeClose(ws, 4002, 'ROOM_ALREADY_EXISTS');
          return { accepted: false, errorCode: 'ROOM_ALREADY_EXISTS' };
        }

        // 一時保持中の部屋へ同一ホストが復帰
        this.heldRoom = null;
        ws.serializeAttachment({
          roomCode: normalizedRoom,
          role: 'host',
          hostToken: normalizedToken,
          closedExplicitly: false,
        });
        safeSend(ws, {
          type: 'room_created',
          roomCode: normalizedRoom,
          role: 'host',
          reconnected: true,
        });
        if (guestSocket) {
          safeSend(ws, {
            type: 'peer_joined',
            roomCode: normalizedRoom,
            role: 'guest',
          });
        }
        return { accepted: true, errorCode: null, reconnected: true };
      }

      ws.serializeAttachment({
        roomCode: normalizedRoom,
        role: 'host',
        hostToken: normalizedToken,
        closedExplicitly: false,
      });
      safeSend(ws, {
        type: 'room_created',
        roomCode: normalizedRoom,
        role: 'host',
      });
      return { accepted: true, errorCode: null, reconnected: false };
    }

    // role === 'guest'
    const hasHeldRoom = Boolean(this.heldRoom && this.heldRoom.roomCode === normalizedRoom);
    if (!hostSocket && !hasHeldRoom) {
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
    if (hostSocket) {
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
    } else {
      // ホスト一時切断中（部屋保持期間内）にゲストが先着した場合、ホスト復帰時に接続開始する
      safeSend(ws, {
        type: 'room_joined',
        roomCode: normalizedRoom,
        role: 'guest',
        hostReconnecting: true,
      });
    }

    return { accepted: true, errorCode: null };
  }

  /**
   * クライアントからのメッセージ処理（ping / close_room / WebRTC signal 中継）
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

    if (msg.type === 'close_room') {
      const meta = getAttachment(ws);
      if (!meta || meta.role !== 'host') {
        return { handled: false };
      }
      ws.serializeAttachment({ ...meta, closedExplicitly: true });
      this.heldRoom = null;
      return { handled: true, action: 'room_closed' };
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
      const peer = allSockets.find((s) => s !== ws && !isReplaced(s) && getRole(s) === targetRole);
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
   * WebSocket 切断時の処理
   * - 相手がいる場合は従来どおり peer_left を通知
   * - 相手待ち中のホストが意図せず切断した場合（close_room 未受信かつ hostToken あり）は一定時間部屋を保持
   */
  handleClose(ws, allSockets) {
    const meta = getAttachment(ws);
    if (!meta || typeof meta.role !== 'string' || meta.replaced) return;

    const leavingRole = meta.role;
    const roomCode = typeof meta.roomCode === 'string' ? meta.roomCode : '';
    const others = allSockets.filter((s) => s !== ws && !isReplaced(s));

    if (leavingRole === 'host') {
      const anotherHost = others.find((s) => getRole(s) === 'host');
      if (anotherHost) return;

      const guests = others.filter((s) => getRole(s) === 'guest');
      if (guests.length > 0) {
        // 相手が既に入室済みだった場合は保持対象外（従来どおり peer_left を通知）
        this.heldRoom = null;
        for (const peer of guests) {
          safeSend(peer, {
            type: 'peer_left',
            roomCode,
            role: 'host',
          });
        }
        return;
      }

      if (meta.closedExplicitly) {
        this.heldRoom = null;
        return;
      }

      if (meta.hostToken && isValidRoomCode(roomCode)) {
        this.heldRoom = {
          roomCode,
          hostToken: meta.hostToken,
          expiresAt: this.nowFn() + this.hostHoldTtlMs,
        };
      }
      return;
    }

    // leavingRole === 'guest'
    for (const peer of others) {
      safeSend(peer, {
        type: 'peer_left',
        roomCode,
        role: leavingRole,
      });
    }
  }

  /**
   * 部屋保持期限切れ（Durable Object alarm）時のクリーンアップ
   */
  handleAlarm(allSockets = []) {
    if (!this.heldRoom || this.nowFn() < this.heldRoom.expiresAt) {
      return { expired: false };
    }

    const expiredRoomCode = this.heldRoom.roomCode;
    this.heldRoom = null;

    const activeHost = allSockets.find((s) => !isReplaced(s) && getRole(s) === 'host');
    if (!activeHost) {
      const waitingGuests = allSockets.filter((s) => !isReplaced(s) && getRole(s) === 'guest');
      for (const guest of waitingGuests) {
        safeSend(guest, {
          type: 'peer_left',
          roomCode: expiredRoomCode,
          role: 'host',
        });
        safeClose(guest, 1000, 'room_expired');
      }
    }

    return { expired: true, roomCode: expiredRoomCode };
  }
}
