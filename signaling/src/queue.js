/**
 * 押し相撲アリーナ - ランダムマッチ待機キューの純粋ロジック
 *
 * Cloudflare Durable Objects（Hibernation API）と Node.js 単体テストの双方で
 * そのまま動作するよう、WebSocket 抽象（send / close / serializeAttachment / deserializeAttachment）
 * のみに依存させています。
 */

export const CLIENT_ID_REGEX = /^[A-Za-z0-9_-]{8,64}$/;
export const DEFAULT_PLAYER_TITLE = '見習い押し手';
export const MAX_TITLE_LENGTH = 32;
export const MAX_QUEUE_MESSAGE_BYTES = 4 * 1024;
export const STALE_QUEUE_MS = 60 * 1000;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const MATCH_ROOM_CODE_LENGTH = 8;

export function isValidClientId(clientId) {
  return typeof clientId === 'string' && CLIENT_ID_REGEX.test(clientId);
}

export function sanitizePlayerTitle(raw) {
  if (typeof raw !== 'string') return DEFAULT_PLAYER_TITLE;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, MAX_TITLE_LENGTH);
  return cleaned || DEFAULT_PLAYER_TITLE;
}

export function generateMatchRoomCode(randomFn = null, length = MATCH_ROOM_CODE_LENGTH) {
  const alphabet = ROOM_CODE_ALPHABET;
  let result = '';

  if (!randomFn && typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(length);
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < length; i++) {
      result += alphabet[bytes[i] % alphabet.length];
    }
    return result;
  }

  const rand = randomFn || Math.random;
  for (let i = 0; i < length; i++) {
    result += alphabet[Math.floor(rand() * alphabet.length) % alphabet.length];
  }
  return result;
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

function getMeta(ws) {
  try {
    const meta = typeof ws.deserializeAttachment === 'function' ? ws.deserializeAttachment() : null;
    return meta && typeof meta === 'object' ? meta : null;
  } catch {
    return null;
  }
}

function setMeta(ws, meta) {
  try {
    if (typeof ws.serializeAttachment === 'function') {
      ws.serializeAttachment(meta);
    }
  } catch {
    // 無視
  }
}

/**
 * ランダムマッチの待機キュー管理（Durable Object Hibernation 対応）
 * - 先に待っていたプレイヤーを host、後から揃ったプレイヤーを guest としてルームコードを発行
 * - 同一 clientId の二重登録・自己マッチングを防止
 * - 切断・キャンセル・タイムアウト時はキューから確実に除外
 */
export class MatchmakingQueueCore {
  constructor(options = {}) {
    this.nowFn = options.nowFn || (() => Date.now());
    this.randomFn = options.randomFn || null;
    this.staleTimeoutMs = options.staleTimeoutMs ?? STALE_QUEUE_MS;
    this.seqCounter = 0;
  }

  /**
   * プレイヤーを待機キューへ参加させる（相手がいれば即マッチング）
   * @param {object} ws 新規 WebSocket（accept 済み）
   * @param {Array<object>} existingSockets 接続中の全ソケット（ws 自身を含んでいてもよい）
   * @param {{ clientId: string, title?: string }} params
   */
  handleJoin(ws, existingSockets, { clientId, title = '' }) {
    if (!isValidClientId(clientId)) {
      safeSend(ws, {
        type: 'error',
        code: 'INVALID_CLIENT_ID',
        message: 'クライアントIDが不正です。',
      });
      safeClose(ws, 4005, 'INVALID_CLIENT_ID');
      return { accepted: false, matched: false, errorCode: 'INVALID_CLIENT_ID' };
    }

    const safeTitle = sanitizePlayerTitle(title);
    const now = this.nowFn();
    const others = existingSockets.filter((s) => s !== ws);

    const waitingCandidates = [];

    for (const sock of others) {
      const meta = getMeta(sock);
      if (!meta) continue;

      if (meta.status !== 'waiting') {
        // マッチング完了・キャンセル済みで残っているソケットを掃除
        if (meta.matchedAt && now - meta.matchedAt > 5000) {
          safeClose(sock, 1000, 'cleanup');
        }
        continue;
      }

      const lastSeen = Number(meta.lastSeenAt ?? meta.joinedAt ?? 0);
      if (now - lastSeen > this.staleTimeoutMs) {
        setMeta(sock, { ...meta, status: 'closed' });
        safeClose(sock, 4008, 'QUEUE_TIMEOUT');
        continue;
      }

      if (meta.clientId === clientId) {
        // 同一プレイヤーの二重待機を防止（古い接続をキューから外して閉じる）
        setMeta(sock, { ...meta, status: 'replaced' });
        safeSend(sock, {
          type: 'error',
          code: 'DUPLICATE_QUEUE',
          message: '別の接続でランダム対戦が開始されたため、この待機を終了しました。',
        });
        safeClose(sock, 4009, 'DUPLICATE_QUEUE');
        continue;
      }

      waitingCandidates.push({ ws: sock, meta });
    }

    // 先に待っていたプレイヤーが host になるよう昇順ソート
    waitingCandidates.sort((a, b) => {
      const timeDiff = (a.meta.joinedAt || 0) - (b.meta.joinedAt || 0);
      if (timeDiff !== 0) return timeDiff;
      return (a.meta.seq || 0) - (b.meta.seq || 0);
    });

    for (const candidate of waitingCandidates) {
      const roomCode = generateMatchRoomCode(this.randomFn);
      const hostTitle = sanitizePlayerTitle(candidate.meta.title);

      const hostSent = safeSend(candidate.ws, {
        type: 'matched',
        roomCode,
        role: 'host',
        opponentTitle: safeTitle,
      });

      if (!hostSent) {
        setMeta(candidate.ws, { ...candidate.meta, status: 'closed' });
        safeClose(candidate.ws, 1011, 'send_failed');
        continue;
      }

      this.seqCounter += 1;
      setMeta(candidate.ws, { ...candidate.meta, status: 'matched', matchedAt: now });
      setMeta(ws, {
        clientId,
        title: safeTitle,
        joinedAt: now,
        lastSeenAt: now,
        seq: this.seqCounter,
        status: 'matched',
        matchedAt: now,
      });

      safeSend(ws, {
        type: 'matched',
        roomCode,
        role: 'guest',
        opponentTitle: hostTitle,
      });

      return {
        accepted: true,
        matched: true,
        roomCode,
        hostClientId: candidate.meta.clientId,
        guestClientId: clientId,
      };
    }

    // 待機中の相手がいないためキューへ登録
    this.seqCounter += 1;
    setMeta(ws, {
      clientId,
      title: safeTitle,
      joinedAt: now,
      lastSeenAt: now,
      seq: this.seqCounter,
      status: 'waiting',
    });

    safeSend(ws, {
      type: 'queued',
      position: 1,
    });

    return {
      accepted: true,
      matched: false,
      queued: true,
      position: 1,
    };
  }

  /**
   * 待機中クライアントからのメッセージ処理（ping / cancel）
   */
  handleMessage(ws, _allSockets, rawMessage) {
    if (typeof rawMessage !== 'string') {
      safeSend(ws, {
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: 'テキスト形式のJSONメッセージのみ対応しています。',
      });
      return { handled: false };
    }

    if (rawMessage.length > MAX_QUEUE_MESSAGE_BYTES) {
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

    const now = this.nowFn();
    const meta = getMeta(ws);

    if (msg.type === 'ping') {
      if (meta && meta.status === 'waiting') {
        setMeta(ws, { ...meta, lastSeenAt: now });
      }
      safeSend(ws, { type: 'pong', ts: Number(msg.ts) || now });
      return { handled: true, action: 'pong' };
    }

    if (msg.type === 'cancel') {
      if (meta) {
        setMeta(ws, { ...meta, status: 'cancelled' });
      }
      safeSend(ws, { type: 'cancelled' });
      safeClose(ws, 1000, 'cancelled');
      return { handled: true, action: 'cancelled' };
    }

    return { handled: false };
  }

  /**
   * WebSocket 切断・エラー時にキューから確実に除外する
   */
  handleClose(ws) {
    const meta = getMeta(ws);
    if (!meta) return;
    if (meta.status === 'waiting') {
      setMeta(ws, { ...meta, status: 'closed' });
    }
  }

  /**
   * 現在有効な待機人数を返す（テスト・監視用）
   */
  getWaitingCount(allSockets) {
    const now = this.nowFn();
    let count = 0;
    for (const sock of allSockets) {
      const meta = getMeta(sock);
      if (!meta || meta.status !== 'waiting') continue;
      const lastSeen = Number(meta.lastSeenAt ?? meta.joinedAt ?? 0);
      if (now - lastSeen <= this.staleTimeoutMs) {
        count += 1;
      }
    }
    return count;
  }
}
