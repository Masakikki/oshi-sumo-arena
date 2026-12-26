/**
 * 押し相撲アリーナ - 定数定義
 * 対戦ロジック・描画・UIで共有するシリアライズ可能な定数群。
 */

export const FIGHTER_STATE = Object.freeze({
  IDLE: 'IDLE',
  PUSH_HOLD: 'PUSH_HOLD',
  PUSH_STARTUP: 'PUSH_STARTUP',
  PUSH_ACTIVE: 'PUSH_ACTIVE',
  PUSH_RECOVERY: 'PUSH_RECOVERY',
  CHARGING: 'CHARGING',
  CHARGE_STARTUP: 'CHARGE_STARTUP',
  CHARGE_ACTIVE: 'CHARGE_ACTIVE',
  CHARGE_RECOVERY: 'CHARGE_RECOVERY',
  PULL_STARTUP: 'PULL_STARTUP',
  PULL_ACTIVE: 'PULL_ACTIVE',
  PULL_WHIFF: 'PULL_WHIFF',
  PULL_SUCCESS_RECOVERY: 'PULL_SUCCESS_RECOVERY',
  STAGGER: 'STAGGER',
  FALLING: 'FALLING',
});

export const MATCH_PHASE = Object.freeze({
  TITLE: 'TITLE',
  ROUND_INTRO: 'ROUND_INTRO',
  FIGHTING: 'FIGHTING',
  ROUND_END: 'ROUND_END',
  MATCH_END: 'MATCH_END',
});

export const EVENT_TYPE = Object.freeze({
  ROUND_START: 'ROUND_START',
  FIGHT_START: 'FIGHT_START',
  TELEGRAPH: 'TELEGRAPH',
  PUSH_START: 'PUSH_START',
  CHARGE_START: 'CHARGE_START',
  CHARGE_RELEASE: 'CHARGE_RELEASE',
  PULL_START: 'PULL_START',
  HIT_NORMAL: 'HIT_NORMAL',
  HIT_CORE: 'HIT_CORE',
  HIT_CHARGE_BREAK: 'HIT_CHARGE_BREAK',
  COUNTER_PULL: 'COUNTER_PULL',
  PULL_WHIFF: 'PULL_WHIFF',
  CLASH: 'CLASH',
  FALL: 'FALL',
  ROUND_END: 'ROUND_END',
  MATCH_END: 'MATCH_END',
  STAMINA_EMPTY: 'STAMINA_EMPTY',
});

export const CAMERA_MODE = Object.freeze({
  OVERHEAD: 'overhead',
  FIRST_PERSON: 'firstPerson',
});

/**
 * 1フレーム分の正規化入力オブジェクトを生成する（ネットワーク送信用と同じ構造）
 */
export function createEmptyInput() {
  return {
    stickX: 0,
    stickY: 0,
    pushHeld: false,
    pullPressed: false,
    telegraphHint: null, // CPUの予備動作演出用（'push' | 'charge' | null）
  };
}
