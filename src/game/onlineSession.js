import { GAME_PARAMS } from '../config/params.js';
import { ONLINE_CONFIG } from '../config/online.js';
import { EVENT_TYPE, MATCH_PHASE, createEmptyInput } from './constants.js';
import { BaseMatchSession } from './session.js';

function swapFighterIndex(idx) {
  if (idx === 0) return 1;
  if (idx === 1) return 0;
  return idx;
}

function round3(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

export function sanitizeNetworkInput(raw) {
  if (!raw) return createEmptyInput();
  return {
    stickX: Math.max(-1, Math.min(1, round3(raw.stickX))),
    stickY: Math.max(-1, Math.min(1, round3(raw.stickY))),
    pushHeld: Boolean(raw.pushHeld),
    pullPressed: Boolean(raw.pullPressed),
    telegraphHint: null,
  };
}

/**
 * エンジン状態を通信・保存用にディープコピーする
 */
export function cloneStateSnapshot(state) {
  if (!state) return null;
  return {
    frame: state.frame,
    phase: state.phase,
    phaseTimer: state.phaseTimer,
    roundNumber: state.roundNumber,
    hitstopTimer: state.hitstopTimer,
    lastRoundWinner: state.lastRoundWinner,
    matchWinner: state.matchWinner,
    lastWinReason: state.lastWinReason,
    lastKimarite: state.lastKimarite ? { ...state.lastKimarite } : null,
    roundHistory: Array.isArray(state.roundHistory)
      ? state.roundHistory.map((r) => ({
          ...r,
          kimarite: r.kimarite ? { ...r.kimarite } : null,
        }))
      : [],
    fighters: state.fighters.map((f) => ({ ...f })),
    scores: [state.scores[0], state.scores[1]],
    stats: [{ ...state.stats[0] }, { ...state.stats[1] }],
  };
}

/**
 * ホスト基準（Host=0, Guest=1）のエンジン状態を、
 * ゲスト視点（Guest=0, Host=1、土俵をY軸180度回転）へ変換する。
 * これにより既存の 3D 描画・カメラ・HUD・決まり手記録をそのまま共有できる。
 */
export function mirrorStateForGuest(canonicalState) {
  if (!canonicalState) return null;
  const fHost = canonicalState.fighters[0];
  const fGuest = canonicalState.fighters[1];

  const mirrorFighter = (f, newId, newFacingSign) => ({
    ...f,
    id: newId,
    facingSign: newFacingSign,
    coreWorldX: -f.coreWorldX,
    coreBias: -f.coreBias,
    visualRoll: -f.visualRoll,
    staggerDirX: -f.staggerDirX,
  });

  return {
    frame: canonicalState.frame,
    phase: canonicalState.phase,
    phaseTimer: canonicalState.phaseTimer,
    roundNumber: canonicalState.roundNumber,
    hitstopTimer: canonicalState.hitstopTimer,
    lastRoundWinner: swapFighterIndex(canonicalState.lastRoundWinner),
    matchWinner: swapFighterIndex(canonicalState.matchWinner),
    lastWinReason: canonicalState.lastWinReason,
    lastKimarite: canonicalState.lastKimarite ? { ...canonicalState.lastKimarite } : null,
    roundHistory: Array.isArray(canonicalState.roundHistory)
      ? canonicalState.roundHistory.map((r) => ({
          ...r,
          winner: swapFighterIndex(r.winner),
          kimarite: r.kimarite ? { ...r.kimarite } : null,
        }))
      : [],
    fighters: [
      mirrorFighter(fGuest, 0, +1),
      mirrorFighter(fHost, 1, -1),
    ],
    scores: [canonicalState.scores[1], canonicalState.scores[0]],
    stats: [{ ...canonicalState.stats[1] }, { ...canonicalState.stats[0] }],
  };
}

/**
 * ホスト基準のイベントをゲスト視点（Guest=0, Host=1）へ変換する
 */
export function mirrorEventForGuest(ev) {
  if (!ev || typeof ev !== 'object') return ev;
  const next = { ...ev };
  const idxKeys = ['fighter', 'attacker', 'defender', 'puller', 'victim', 'winner', 'loser'];
  for (const key of idxKeys) {
    if (next[key] === 0 || next[key] === 1) {
      next[key] = 1 - next[key];
    }
  }
  if (typeof next.worldHitX === 'number') {
    next.worldHitX = -next.worldHitX;
  }
  if (Array.isArray(next.scores) && next.scores.length === 2) {
    next.scores = [next.scores[1], next.scores[0]];
  }
  if (Array.isArray(next.stats) && next.stats.length === 2) {
    next.stats = [{ ...next.stats[1] }, { ...next.stats[0] }];
  }
  if (Array.isArray(next.roundHistory)) {
    next.roundHistory = next.roundHistory.map((r) => ({
      ...r,
      winner: swapFighterIndex(r.winner),
      kimarite: r.kimarite ? { ...r.kimarite } : null,
    }));
  }
  if (next.kimarite) {
    next.kimarite = { ...next.kimarite };
  }
  return next;
}

function sanitizeNetworkTitle(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 32);
}

/**
 * ホスト側オンライン対戦セッション
 * - 既存の MatchEngine をホスト側で権威的に実行する
 * - ゲストから受信した入力を fighter[1] に適用し、計算結果（状態スナップショット＋イベント）を送信する
 */
export class OnlineHostSession extends BaseMatchSession {
  constructor(
    transport,
    {
      roomCode = '',
      params = GAME_PARAMS,
      onlineConfig = ONLINE_CONFIG,
      localTitle = '',
      onOpponentTitle = null,
      onRematchStateChange = null,
      onMatchRestart = null,
    } = {}
  ) {
    super(params);
    this.isOnline = true;
    this.role = 'host';
    this.roomCode = roomCode;
    this.localFighterIndex = 0;
    this.transport = transport;
    this.onlineConfig = onlineConfig;
    this.localTitle = sanitizeNetworkTitle(localTitle);
    this.opponentTitle = '';
    this.onOpponentTitle = onOpponentTitle;
    this.onRematchStateChange = onRematchStateChange;
    this.onMatchRestart = onMatchRestart;

    this.remoteInputQueue = [];
    this.latestRemoteInput = createEmptyInput();
    this.lastRemoteSeq = -1;

    this.pendingLocalEvents = [];
    this.framesSinceSync = 0;
    this.lastSentPhase = null;

    this.localRematchReady = false;
    this.remoteRematchReady = false;
    this.disposed = false;

    this._unsubscribeMessage = this.transport.onMessage((msg) => this._handleMessage(msg));
    if (this.localTitle) {
      this.transport.send({ type: 'player_title', title: this.localTitle });
    }
  }

  startMatch(seed = Date.now() & 0xffffffff) {
    this.remoteInputQueue = [];
    this.latestRemoteInput = createEmptyInput();
    this.localRematchReady = false;
    this.remoteRematchReady = false;
    this.pendingLocalEvents = [];
    this.framesSinceSync = 0;

    const events = super.startMatch(seed);
    const snapshot = cloneStateSnapshot(this.engine.getSnapshot());
    this.lastSentPhase = snapshot.phase;

    if (!this.disposed) {
      const payload = {
        type: 'match_start',
        state: snapshot,
        events,
      };
      if (this.localTitle) {
        payload.hostTitle = this.localTitle;
      }
      this.transport.send(payload);
    }
    this._notifyRematchState();
    return events;
  }

  step(dt, localInput = createEmptyInput()) {
    const remoteInput = this._consumeRemoteInput();
    const stepEvents = this.engine.step(dt, [localInput, remoteInput]);
    if (
      stepEvents.some(
        (ev) =>
          ev.type === EVENT_TYPE.ROUND_END ||
          ev.type === EVENT_TYPE.ROUND_START ||
          ev.type === EVENT_TYPE.MATCH_END
      )
    ) {
      this.remoteInputQueue = [];
      this.latestRemoteInput = createEmptyInput();
    }
    const events =
      this.pendingLocalEvents.length > 0
        ? [...this.pendingLocalEvents.splice(0), ...stepEvents]
        : stepEvents;

    if (!this.disposed) {
      const state = this.engine.getSnapshot();
      const syncInterval = Math.max(1, this.onlineConfig.stateSyncIntervalFrames || 1);
      this.framesSinceSync += 1;

      const phaseChanged = state.phase !== this.lastSentPhase;
      if (stepEvents.length > 0 || phaseChanged || this.framesSinceSync >= syncInterval) {
        this.transport.send({
          type: 'state',
          state: cloneStateSnapshot(state),
          events: stepEvents,
        });
        this.framesSinceSync = 0;
        this.lastSentPhase = state.phase;
      }
    }

    return events;
  }

  requestRematch() {
    if (this.disposed || this.engine.getSnapshot().phase !== MATCH_PHASE.MATCH_END) {
      return { started: false, events: [] };
    }
    this.localRematchReady = true;
    this.transport.send({ type: 'rematch_request' });
    this._notifyRematchState();

    if (this.remoteRematchReady) {
      const events = this.startMatch();
      return { started: true, events };
    }
    return { started: false, events: [] };
  }

  getRematchState() {
    return {
      localReady: this.localRematchReady,
      remoteReady: this.remoteRematchReady,
    };
  }

  dispose() {
    this.disposed = true;
    if (this._unsubscribeMessage) {
      this._unsubscribeMessage();
      this._unsubscribeMessage = null;
    }
  }

  _consumeRemoteInput() {
    if (this.remoteInputQueue.length > 0) {
      const next = this.remoteInputQueue.shift();
      this.latestRemoteInput = { ...next, pullPressed: false };
      return next;
    }
    return { ...this.latestRemoteInput, pullPressed: false };
  }

  _handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'player_title') {
      const title = sanitizeNetworkTitle(msg.title);
      if (title) {
        this.opponentTitle = title;
        this.onOpponentTitle?.(title);
      }
      return;
    }

    if (msg.type === 'input' && msg.input) {
      const seq = Number(msg.seq);
      if (Number.isFinite(seq) && seq <= this.lastRemoteSeq) {
        return;
      }
      if (Number.isFinite(seq)) {
        this.lastRemoteSeq = seq;
      }

      const sanitized = sanitizeNetworkInput(msg.input);
      const maxQ = this.onlineConfig.maxRemoteInputQueue || 6;
      if (this.remoteInputQueue.length >= maxQ) {
        // 遅延蓄積を防ぐため、エッジ入力（pullPressed や pushHeld 変化）ではない最古フレームを優先的に間引く
        const dropIdx = this.remoteInputQueue.findIndex((item, idx, arr) => {
          if (item.pullPressed) return false;
          const prevHeld = idx === 0 ? this.latestRemoteInput.pushHeld : arr[idx - 1].pushHeld;
          return item.pushHeld === prevHeld;
        });
        this.remoteInputQueue.splice(dropIdx >= 0 ? dropIdx : 0, 1);
      }
      this.remoteInputQueue.push(sanitized);
      return;
    }

    if (msg.type === 'guest_ready') {
      const guestTitle = sanitizeNetworkTitle(msg.title);
      if (guestTitle) {
        this.opponentTitle = guestTitle;
        this.onOpponentTitle?.(guestTitle);
      }
      if (this.localTitle) {
        this.transport.send({ type: 'player_title', title: this.localTitle });
      }
      const snapshot = cloneStateSnapshot(this.engine.getSnapshot());
      if (snapshot.phase !== MATCH_PHASE.TITLE) {
        this.transport.send({
          type: 'state',
          state: snapshot,
          events: [],
        });
      }
      return;
    }

    if (msg.type === 'rematch_request') {
      if (this.engine.getSnapshot().phase !== MATCH_PHASE.MATCH_END) return;
      this.remoteRematchReady = true;
      this._notifyRematchState();

      if (this.localRematchReady) {
        const events = this.startMatch();
        this.pendingLocalEvents.push(...events);
        this.onMatchRestart?.();
      }
    }
  }

  _notifyRematchState() {
    this.onRematchStateChange?.(this.getRematchState());
  }
}

/**
 * ゲスト側オンライン対戦セッション
 * - 自身の入力をホストへ送信する
 * - ホストから受け取った権威的スナップショットとイベントをゲスト視点へミラーリングして描画・UIへ渡す
 */
export class OnlineGuestSession extends BaseMatchSession {
  constructor(
    transport,
    {
      roomCode = '',
      params = GAME_PARAMS,
      onlineConfig = ONLINE_CONFIG,
      localTitle = '',
      onOpponentTitle = null,
      onRematchStateChange = null,
      onMatchStart = null,
    } = {}
  ) {
    super(params);
    this.isOnline = true;
    this.role = 'guest';
    this.roomCode = roomCode;
    this.localFighterIndex = 1;
    this.transport = transport;
    this.onlineConfig = onlineConfig;
    this.localTitle = sanitizeNetworkTitle(localTitle);
    this.opponentTitle = '';
    this.onOpponentTitle = onOpponentTitle;
    this.onRematchStateChange = onRematchStateChange;
    this.onMatchStart = onMatchStart;

    this.mirroredState = cloneStateSnapshot(this.engine.getSnapshot());
    this.pendingEvents = [];
    this.inputSeq = 0;
    this.lastSentInput = null;
    this.framesSinceInputSend = 0;

    this.localRematchReady = false;
    this.remoteRematchReady = false;

    this._unsubscribeMessage = this.transport.onMessage((msg) => this._handleMessage(msg));
    const readyMsg = { type: 'guest_ready' };
    if (this.localTitle) {
      readyMsg.title = this.localTitle;
    }
    this.transport.send(readyMsg);
  }

  startMatch() {
    // ゲストはホストからの match_start で試合開始する
    return [];
  }

  resetToTitle() {
    this.pendingEvents = [];
    this.localRematchReady = false;
    this.remoteRematchReady = false;
    this.mirroredState = cloneStateSnapshot(super.resetToTitle());
    return this.mirroredState;
  }

  getState() {
    return this.mirroredState;
  }

  step(_dt, localInput = createEmptyInput()) {
    const phase = this.mirroredState?.phase;
    if (phase === MATCH_PHASE.FIGHTING || phase === MATCH_PHASE.ROUND_INTRO) {
      const sanitized = sanitizeNetworkInput(localInput);
      this.framesSinceInputSend += 1;

      const changed =
        !this.lastSentInput ||
        sanitized.pullPressed ||
        sanitized.pushHeld !== this.lastSentInput.pushHeld ||
        Math.abs(sanitized.stickX - this.lastSentInput.stickX) > 0.015 ||
        Math.abs(sanitized.stickY - this.lastSentInput.stickY) > 0.015;

      if (changed || this.framesSinceInputSend >= 2) {
        this.inputSeq += 1;
        this.transport.send({
          type: 'input',
          seq: this.inputSeq,
          input: sanitized,
        });
        this.lastSentInput = { ...sanitized, pullPressed: false };
        this.framesSinceInputSend = 0;
      }
    }

    if (this.pendingEvents.length === 0) return [];
    return this.pendingEvents.splice(0);
  }

  requestRematch() {
    if (this.mirroredState?.phase !== MATCH_PHASE.MATCH_END) {
      return { started: false, events: [] };
    }
    this.localRematchReady = true;
    this.transport.send({ type: 'rematch_request' });
    this._notifyRematchState();
    return { started: false, events: [] };
  }

  getRematchState() {
    return {
      localReady: this.localRematchReady,
      remoteReady: this.remoteRematchReady,
    };
  }

  dispose() {
    if (this._unsubscribeMessage) {
      this._unsubscribeMessage();
      this._unsubscribeMessage = null;
    }
  }

  _handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'player_title') {
      const title = sanitizeNetworkTitle(msg.title);
      if (title) {
        this.opponentTitle = title;
        this.onOpponentTitle?.(title);
      }
      return;
    }

    if (msg.type === 'match_start' && msg.state) {
      const hostTitle = sanitizeNetworkTitle(msg.hostTitle);
      if (hostTitle) {
        this.opponentTitle = hostTitle;
        this.onOpponentTitle?.(hostTitle);
      }
      this.localRematchReady = false;
      this.remoteRematchReady = false;
      this.lastSentInput = null;
      this.framesSinceInputSend = 0;
      this.mirroredState = mirrorStateForGuest(msg.state);

      if (Array.isArray(msg.events) && msg.events.length > 0) {
        this.pendingEvents.push(...msg.events.map(mirrorEventForGuest));
      }
      this._notifyRematchState();
      this.onMatchStart?.();
      return;
    }

    if (msg.type === 'state' && msg.state) {
      const prevPhase = this.mirroredState?.phase;
      const prevRound = this.mirroredState?.roundNumber;
      const wasTitle = prevPhase === MATCH_PHASE.TITLE;
      this.mirroredState = mirrorStateForGuest(msg.state);
      const nextPhase = this.mirroredState?.phase;
      const nextRound = this.mirroredState?.roundNumber;
      if (
        nextRound !== prevRound ||
        (nextPhase !== prevPhase &&
          (nextPhase === MATCH_PHASE.ROUND_END ||
            nextPhase === MATCH_PHASE.ROUND_INTRO ||
            nextPhase === MATCH_PHASE.MATCH_END))
      ) {
        this.lastSentInput = null;
        this.framesSinceInputSend = 0;
      }
      if (Array.isArray(msg.events) && msg.events.length > 0) {
        this.pendingEvents.push(...msg.events.map(mirrorEventForGuest));
      }
      if (wasTitle && this.mirroredState.phase !== MATCH_PHASE.TITLE) {
        this.onMatchStart?.();
      }
      return;
    }

    if (msg.type === 'rematch_request') {
      if (this.mirroredState?.phase !== MATCH_PHASE.MATCH_END) return;
      this.remoteRematchReady = true;
      this._notifyRematchState();
    }
  }

  _notifyRematchState() {
    this.onRematchStateChange?.(this.getRematchState());
  }
}
