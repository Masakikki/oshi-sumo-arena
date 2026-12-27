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

/**
 * ルーム単位の Durable Object（WebSocket Hibernation API 対応）
 */
export class SignalingRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.core = new SignalingRoomCore();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const roomCode = normalizeRoomCode(url.searchParams.get('room') || '');
    const role = url.searchParams.get('role') || '';

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    this.core.handleJoin(server, this.ctx.getWebSockets(), { roomCode, role });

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
    this.core.handleClose(ws, this.ctx.getWebSockets());
  }

  webSocketError(ws) {
    this.core.handleClose(ws, this.ctx.getWebSockets());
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
