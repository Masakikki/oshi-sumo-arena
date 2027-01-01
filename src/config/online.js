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
  hostReconnectMaxAttempts: 3, // 部屋待ち中のホスト切断時の自動再接続リトライ回数
  hostReconnectRetryDelayMs: 1000,
  signalingPingTimeoutMs: 3500, // 画面復帰時のシグナリング生存確認（ping/pong）タイムアウト
  stateSyncIntervalFrames: 2, // 定常状態は30Hz送信（イベント・フェーズ変化時は即時送信）
  maxRemoteInputQueue: 6,

  // ランダムマッチ（自動マッチング）設定
  matchmakingFallbackPromptSec: 45, // 45秒経過で「CPUと対戦する？」を案内
  matchmakingKeepaliveMs: 15000,
  matchedJoinInitialDelayMs: 80,
  matchedJoinRetryIntervalMs: 250,
  matchedJoinMaxRetries: 16,
  preMatchIntroMs: 2000, // 対戦開始前に相手の称号を表示する時間
});

export const MATCHMAKING_CLIENT_ID_STORAGE_KEY = 'oshi-sumo-arena:client-id:v1';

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
 * ホスト再接続時に同一ホストを識別するための一時トークンを生成する
 */
export function generateHostToken(randomFn = null) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let token = 'ht_';
  if (!randomFn && typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(20);
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i++) {
      token += alphabet[bytes[i] % alphabet.length];
    }
    return token;
  }

  const rand = randomFn || Math.random;
  for (let i = 0; i < 20; i++) {
    token += alphabet[Math.floor(rand() * alphabet.length) % alphabet.length];
  }
  return token;
}

/**
 * 同一ブラウザ・タブからの二重キュー登録を防ぐクライアント識別子を取得または生成する
 */
let fallbackClientId = '';

export function getOrCreateMatchmakingClientId(
  storage = null,
  storageKey = MATCHMAKING_CLIENT_ID_STORAGE_KEY
) {
  let targetStorage = storage;
  if (!targetStorage) {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        targetStorage = window.localStorage;
      }
    } catch {
      targetStorage = null;
    }
  }

  const isValidId = (val) => typeof val === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(val);

  if (targetStorage) {
    try {
      const existing = targetStorage.getItem(storageKey);
      if (isValidId(existing)) return existing;
    } catch {
      // 無視
    }
  } else if (isValidId(fallbackClientId)) {
    return fallbackClientId;
  }

  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let generated = 'osa_';
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(20);
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i++) {
      generated += alphabet[bytes[i] % alphabet.length];
    }
  } else {
    for (let i = 0; i < 20; i++) {
      generated += alphabet[Math.floor(Math.random() * alphabet.length) % alphabet.length];
    }
  }

  if (targetStorage) {
    try {
      targetStorage.setItem(storageKey, generated);
    } catch {
      // 保存失敗時はメモリのみ保持
    }
  }
  fallbackClientId = generated;
  return generated;
}

function resolveSignalingBaseWsUrl(config = ONLINE_CONFIG, overrideBaseUrl = null) {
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
  return wsBase;
}

/**
 * シグナリングサーバーの WebSocket URL を構築する
 * - https:// → wss://、http:// → ws:// へ自動変換
 * - 開発時は URL クエリ ?signaling=ws://localhost:8787 で一時上書き可能
 */
export function resolveSignalingWsUrl(
  { roomCode, role, hostToken = '' },
  config = ONLINE_CONFIG,
  overrideBaseUrl = null
) {
  const wsBase = resolveSignalingBaseWsUrl(config, overrideBaseUrl);
  const endpoint = wsBase.endsWith('/ws') ? wsBase : `${wsBase}/ws`;
  const normalizedRoom = normalizeRoomCode(roomCode);
  let url = `${endpoint}?room=${encodeURIComponent(normalizedRoom)}&role=${encodeURIComponent(role)}`;
  if (hostToken) {
    url += `&hostToken=${encodeURIComponent(hostToken)}`;
  }
  return url;
}

/**
 * ランダムマッチ待機キューの WebSocket URL を構築する
 */
export function resolveMatchmakingWsUrl(
  { clientId, title = '' },
  config = ONLINE_CONFIG,
  overrideBaseUrl = null
) {
  let wsBase = resolveSignalingBaseWsUrl(config, overrideBaseUrl);
  if (wsBase.endsWith('/ws')) {
    wsBase = wsBase.slice(0, -3);
  } else if (wsBase.endsWith('/matchmaking')) {
    wsBase = wsBase.slice(0, -'/matchmaking'.length);
  }
  const params = new URLSearchParams();
  params.set('clientId', String(clientId || ''));
  if (title) {
    params.set('title', String(title));
  }
  return `${wsBase}/matchmaking?${params.toString()}`;
}
