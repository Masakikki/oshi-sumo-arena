import { GAME_PARAMS } from '../config/params.js';
import { createEmptyInput } from './constants.js';
import { MatchEngine } from './engine.js';
import { CpuController } from './cpu.js';

/**
 * 対戦セッション基底クラス（通信分離のための抽象層）
 *
 * 将来のオンライン対戦（ルームコード式 WebRTC / WebSocket）を追加する際は、
 * このインターフェースを実装した `OnlineRoomSession` を差し替えるだけで、
 * MatchEngine・3Dレンダリング・UI を変更せずに対戦できます。
 */
export class BaseMatchSession {
  constructor(params = GAME_PARAMS) {
    this.params = params;
    this.engine = new MatchEngine(params);
    this.localFighterIndex = 0;
  }

  /** 試合開始 */
  startMatch(seed) {
    return this.engine.startMatch(seed);
  }

  /** タイトル画面へリセット */
  resetToTitle() {
    return this.engine.resetMatch(Date.now() & 0xffffffff, false);
  }

  /** 現在の状態取得 */
  getState() {
    return this.engine.getSnapshot();
  }

  /**
   * 固定ステップ更新
   * @param {number} dt
   * @param {object} localInput プレイヤーの正規化入力
   * @returns {Array<object>} イベント配列
   */
  step(_dt, _localInput) {
    throw new Error('BaseMatchSession.step must be implemented by subclass');
  }
}

/**
 * CPU対戦セッション（ローカル1人プレイ用）
 */
export class LocalCpuSession extends BaseMatchSession {
  constructor(params = GAME_PARAMS) {
    super(params);
    this.cpu = new CpuController(1, params);
  }

  startMatch(seed = Date.now() & 0xffffffff) {
    this.cpu.reset();
    return super.startMatch(seed);
  }

  resetToTitle() {
    this.cpu.reset();
    return super.resetToTitle();
  }

  step(dt, localInput = createEmptyInput()) {
    const cpuInput = this.cpu.getInput(this.engine.getSnapshot(), dt);
    return this.engine.step(dt, [localInput, cpuInput]);
  }
}

/**
 * 将来のオンライン対戦（ルームコード式）向けセッションのインターフェース定義
 * - transport は sendInput(frame, input) / onRemoteInput(cb) を提供する想定
 */
export class OnlineRoomSessionStub extends BaseMatchSession {
  constructor(roomCode, localFighterIndex, transport, params = GAME_PARAMS) {
    super(params);
    this.roomCode = roomCode;
    this.localFighterIndex = localFighterIndex;
    this.transport = transport;
    this.latestRemoteInput = createEmptyInput();
  }

  step(dt, localInput = createEmptyInput()) {
    if (this.transport && typeof this.transport.sendInput === 'function') {
      this.transport.sendInput(this.engine.getSnapshot().frame, localInput);
    }
    const inputs =
      this.localFighterIndex === 0
        ? [localInput, this.latestRemoteInput]
        : [this.latestRemoteInput, localInput];
    return this.engine.step(dt, inputs);
  }
}
