/**
 * 押し相撲アリーナ - オンライン対戦（シグナリング・WebRTC）設定
 *
 * Cloudflare Workers に signaling/ をデプロイした後、
 * 下の signalingServerUrl を発行された Worker の URL に差し替えてください。
 * 例: 'wss://oshi-sumo-signaling.<your-subdomain>.workers.dev'
 */
export const ONLINE_CONFIG = Object.freeze({
  // ★ シグナリングサーバーURL（デプロイ済み Cloudflare Worker）
  signalingServerUrl: 'wss://oshi-sumo-signaling.masakikki.workers.dev',

  // WebRTC P2P 用公開 STUN サーバー
  iceServers: Object.freeze([
    Object.freeze({ urls: 'stun:stun.l.google.com:19302' }),
    Object.freeze({ urls: 'stun:stun1.l.google.com:19302' }),
    Object.freeze({ urls: 'stun:stun.cloudflare.com:3478' }),
  ]),

  // ルームコード形式（視認しやすい文字のみ：0/O/1/I を除外）
  roomCodeLength: 6,
  roomCodeAlphabet: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789',

  // 通信・タイムアウト設定
  connectTimeoutMs: 20000,
  disconnectedGraceMs: 5000,   // 一時的な ICE disconnected からの自然復帰を待つ猶予時間
  heartbeatIntervalMs: 3000,
  heartbeatTimeoutMs: 10000,
  stateSyncIntervalFrames: 2, // 定常状態は30Hz送信（イベント・フェーズ変化時は即時送信）
  maxRemoteInputQueue: 6,
});

/**
 * ルームコード文字列を正規化する（大文字英数字のみ抽出）
 */
export function normalizeRoomCode(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * ルームコードの妥当性を検証する
 */
export function isValidRoomCode(code) {
  return /^[A-Z0-9]{4,12}$/.test(code);
}

/**
 * ランダムなルームコードを生成する
 */
export function generateRoomCode(config = ONLINE_CONFIG, randomFn = null) {
  const len = config.roomCodeLength || 6;
  const alphabet = config.roomCodeAlphabet || 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let result = '';

  if (!randomFn && typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(len);
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < len; i++) {
      result += alphabet[bytes[i] % alphabet.length];
    }
    return result;
  }

  const rand = randomFn || Math.random;
  for (let i = 0; i < len; i++) {
    result += alphabet[Math.floor(rand() * alphabet.length) % alphabet.length];
  }
  return result;
}

/**
 * シグナリングサーバーの WebSocket URL を構築する
 * - https:// → wss://、http:// → ws:// へ自動変換
 * - 開発時は URL クエリ ?signaling=ws://localhost:8787 で一時上書き可能
 */
export function resolveSignalingWsUrl({ roomCode, role }, config = ONLINE_CONFIG, overrideBaseUrl = null) {
  let base = overrideBaseUrl;

  if (!base && typeof window !== 'undefined' && window.location?.search) {
    try {
      const sp = new URLSearchParams(window.location.search);
      const queryUrl = sp.get('signaling');
      if (queryUrl && /^(wss?|https?):\/\//i.test(queryUrl)) {
        base = queryUrl;
      }
    } catch {
      // 無視
    }
  }

  if (!base) {
    base = config.signalingServerUrl;
  }

  const trimmed = String(base || '').trim().replace(/\/+$/, '');
  let wsBase = trimmed;
  if (/^https:\/\//i.test(wsBase)) {
    wsBase = `wss://${wsBase.slice('https://'.length)}`;
  } else if (/^http:\/\//i.test(wsBase)) {
    wsBase = `ws://${wsBase.slice('http://'.length)}`;
  }

  const endpoint = wsBase.endsWith('/ws') ? wsBase : `${wsBase}/ws`;
  const normalizedRoom = normalizeRoomCode(roomCode);
  return `${endpoint}?room=${encodeURIComponent(normalizedRoom)}&role=${encodeURIComponent(role)}`;
}
