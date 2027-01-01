import { SignalingRoomCore, isValidRoomCode, normalizeRoomCode } from './room.js';
import { MatchmakingQueueCore, isValidClientId } from './queue.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

/**
 * Cloudflare Worker エントリポイント（oshi-sumo-signaling）
 * ルームコードごとに Durable Object インスタンスへルーティングし、
 * WebRTC の SDP / ICE candidate 中継とランダムマッチ待機キューを提供します。
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === '/' || url.pathname === '/health') {
      return jsonResponse({
        ok: true,
        service: 'oshi-sumo-signaling',
      });
    }

    if (url.pathname === '/ws') {
      const upgradeHeader = request.headers.get('Upgrade');
      if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
        return jsonResponse(
          { error: 'Expected WebSocket Upgrade header' },
          426
        );
      }

      const roomCode = normalizeRoomCode(url.searchParams.get('room') || '');
      const role = url.searchParams.get('role') || '';

      if (!isValidRoomCode(roomCode)) {
        return jsonResponse(
          { error: 'INVALID_ROOM_CODE', message: 'ルームコードの形式が正しくありません。' },
          400
        );
      }
      if (role !== 'host' && role !== 'guest') {
        return jsonResponse(
          { error: 'INVALID_ROLE', message: 'role は host または guest を指定してください。' },
          400
        );
      }

      const id = env.SIGNALING_ROOMS.idFromName(roomCode);
      const stub = env.SIGNALING_ROOMS.get(id);
      return stub.fetch(request);
    }

    if (url.pathname === '/matchmaking') {
      const upgradeHeader = request.headers.get('Upgrade');
      if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
        return jsonResponse(
          { error: 'Expected WebSocket Upgrade header' },
          426
        );
      }

      const clientId = url.searchParams.get('clientId') || '';
      if (!isValidClientId(clientId)) {
        return jsonResponse(
          { error: 'INVALID_CLIENT_ID', message: 'clientId の形式が正しくありません。' },
          400
        );
      }

      const id = env.MATCHMAKING_QUEUE.idFromName('global');
      const stub = env.MATCHMAKING_QUEUE.get(id);
      return stub.fetch(request);
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  },
};

function serializeHeldRoomKey(heldRoom) {
  if (!heldRoom) return null;
  return `${heldRoom.roomCode}:${heldRoom.hostToken}:${heldRoom.expiresAt}`;
}

/**
 * ルーム単位の Durable Object（WebSocket Hibernation API 対応）
 */
export class SignalingRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.core = new SignalingRoomCore();
    this._persistedHeldRoomKey = null;
    this._ready =
      this.ctx?.blockConcurrencyWhile && this.ctx?.storage
        ? this.ctx.blockConcurrencyWhile(async () => {
            const stored = await this.ctx.storage.get('heldRoom');
            this.core.setHeldRoom(stored || null);
            const active = this.core.getHeldRoom();
            this._persistedHeldRoomKey = serializeHeldRoomKey(stored || null);
            if (stored && !active) {
              await this._syncHeldRoom();
            }
          })
        : Promise.resolve();
  }

  async _syncHeldRoom() {
    if (!this.ctx?.storage) return;
    const heldRoom = this.core.getHeldRoom();
    const nextKey = serializeHeldRoomKey(heldRoom);
    if (nextKey === this._persistedHeldRoomKey) return;

    if (heldRoom) {
      await this.ctx.storage.put('heldRoom', heldRoom);
      await this.ctx.storage.setAlarm(heldRoom.expiresAt);
    } else {
      await this.ctx.storage.delete('heldRoom');
      if (typeof this.ctx.storage.deleteAlarm === 'function') {
        await this.ctx.storage.deleteAlarm();
      }
    }
    this._persistedHeldRoomKey = nextKey;
  }

  async fetch(request) {
    await this._ready;
    const url = new URL(request.url);
    const roomCode = normalizeRoomCode(url.searchParams.get('room') || '');
    const role = url.searchParams.get('role') || '';
    const hostToken = url.searchParams.get('hostToken') || '';

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    this.core.handleJoin(server, this.ctx.getWebSockets(), { roomCode, role, hostToken });
    await this._syncHeldRoom();

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  async webSocketMessage(ws, message) {
    await this._ready;
    const text = typeof message === 'string' ? message : '';
    const res = this.core.handleMessage(ws, this.ctx.getWebSockets(), text);
    if (res?.action === 'room_closed') {
      await this._syncHeldRoom();
    }
  }

  async webSocketClose(ws) {
    await this._ready;
    this.core.handleClose(ws, this.ctx.getWebSockets());
    await this._syncHeldRoom();
  }

  async webSocketError(ws) {
    await this._ready;
    this.core.handleClose(ws, this.ctx.getWebSockets());
    await this._syncHeldRoom();
  }

  async alarm() {
    await this._ready;
    this.core.handleAlarm(this.ctx.getWebSockets());
    await this._syncHeldRoom();
  }
}

/**
 * ランダムマッチ待機キューの Durable Object（WebSocket Hibernation API 対応）
 */
export class MatchmakingQueue {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.core = new MatchmakingQueueCore();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const clientId = url.searchParams.get('clientId') || '';
    const title = url.searchParams.get('title') || '';

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    this.core.handleJoin(server, this.ctx.getWebSockets(), { clientId, title });

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  webSocketMessage(ws, message) {
    const text = typeof message === 'string' ? message : '';
    this.core.handleMessage(ws, this.ctx.getWebSockets(), text);
  }

  webSocketClose(ws) {
    this.core.handleClose(ws);
  }

  webSocketError(ws) {
    this.core.handleClose(ws);
  }
}
