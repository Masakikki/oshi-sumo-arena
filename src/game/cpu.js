import { GAME_PARAMS } from '../config/params.js';
import { FIGHTER_STATE, MATCH_PHASE, createEmptyInput } from './constants.js';

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * CPU対戦AIコントローラ（1段階・読み合い重視）
 * - 押し・溜め押し・引き技を使い分ける
 * - 攻撃前にわかりやすい予備動作（telegraphHint）を見せる
 * - 出力はネットワークプレイヤーと同一の InputFrame 形式
 */
export class CpuController {
  constructor(fighterIndex = 1, params = GAME_PARAMS) {
    this.fighterIndex = fighterIndex;
    this.params = params;
    this.reset();
  }

  reset() {
    this.mode = 'NEUTRAL'; // 'NEUTRAL' | 'TELEGRAPH_PUSH' | 'TAP_PUSH' | 'TELEGRAPH_CHARGE' | 'HOLD_CHARGE' | 'WANT_PULL'
    this.timer = 0;
    this.decisionCooldown = 0.65;
    this.targetStickX = 0;
    this.targetStickY = 0;
    this.chargeHoldTarget = 0.6;
    this.reactedToAttackFrame = -1;
    this.leanPhase = 0;
  }

  /**
   * 現在の試合状態から CPU の 1フレーム分入力を生成
   */
  getInput(state, dt) {
    const input = createEmptyInput();
    if (!state || state.phase !== MATCH_PHASE.FIGHTING) {
      this.mode = 'NEUTRAL';
      this.decisionCooldown = 0.45;
      return input;
    }

    const me = state.fighters[this.fighterIndex];
    const opp = state.fighters[1 - this.fighterIndex];
    const cpuP = this.params.cpu;
    const stamP = this.params.stamina;

    this.leanPhase += dt * 1.3;

    // 行動不能状態ならニュートラルに戻す
    if (
      me.state === FIGHTER_STATE.STAGGER ||
      me.state === FIGHTER_STATE.FALLING ||
      me.state === FIGHTER_STATE.PULL_WHIFF ||
      me.state === FIGHTER_STATE.PUSH_RECOVERY ||
      me.state === FIGHTER_STATE.CHARGE_RECOVERY
    ) {
      if (this.mode !== 'NEUTRAL') {
        this.mode = 'NEUTRAL';
        this.decisionCooldown = 0.35 + Math.random() * 0.45;
      }
      input.stickX = this.targetStickX;
      input.stickY = clamp(Math.sin(this.leanPhase) * 0.25, -0.4, 0.4);
      return input;
    }

    // 1. 進行中の行動シーケンス処理
    if (this.mode === 'TELEGRAPH_PUSH') {
      this.timer -= dt;
      input.stickX = this.targetStickX;
      input.stickY = this.targetStickY;
      input.telegraphHint = 'push';
      if (this.timer <= 0) {
        this.mode = 'TAP_PUSH';
        this.timer = 0.05; // 短い押下で通常押し発動
      }
      return input;
    }

    if (this.mode === 'TAP_PUSH') {
      this.timer -= dt;
      input.stickX = this.targetStickX;
      input.stickY = this.targetStickY;
      input.pushHeld = true;
      if (this.timer <= 0) {
        // 次フレームで離す → 通常押し発射
        this.mode = 'NEUTRAL';
        this.decisionCooldown = this._nextCooldown();
      }
      return input;
    }

    if (this.mode === 'TELEGRAPH_CHARGE') {
      this.timer -= dt;
      input.stickX = this.targetStickX;
      input.stickY = this.targetStickY;
      input.telegraphHint = 'charge';
      if (this.timer <= 0) {
        this.mode = 'HOLD_CHARGE';
        this.timer = this.chargeHoldTarget;
      }
      return input;
    }

    if (this.mode === 'HOLD_CHARGE') {
      this.timer -= dt;
      // 溜め中も少し相手の芯を追尾
      const desiredX = this._pickAimStickX(me, opp);
      this.targetStickX += (desiredX - this.targetStickX) * Math.min(1, dt * 3.5);
      input.stickX = this.targetStickX;
      input.stickY = this.targetStickY;
      input.pushHeld = true;
      input.telegraphHint = 'charge';

      const staminaLow = me.stamina <= stamP.chargeReleaseCost * 1.4;
      if (this.timer <= 0 || staminaLow) {
        this.mode = 'NEUTRAL';
        this.decisionCooldown = this._nextCooldown() + 0.15;
      }
      return input;
    }

    // 2. リアクション判断（相手の行動を見て反応）
    if (me.state === FIGHTER_STATE.IDLE) {
      // 相手が攻撃出始め → 確率で「引き技」カウンターを狙う！
      const oppAttacking =
        opp.state === FIGHTER_STATE.PUSH_STARTUP ||
        opp.state === FIGHTER_STATE.CHARGE_STARTUP;

      if (oppAttacking && state.frame - this.reactedToAttackFrame > 28) {
        this.reactedToAttackFrame = state.frame;
        // 相手が前傾しているほど引きを狙いやすい
        const bonus = Math.max(0, opp.leanForward) * 0.22;
        if (
          me.stamina >= stamP.pullMinToExecute + 4 &&
          Math.random() < cpuP.pullReactionChance + bonus
        ) {
          input.stickX = 0;
          input.stickY = -0.35;
          input.pullPressed = true;
          this.decisionCooldown = this._nextCooldown();
          return input;
        }
      }

      // 相手が溜め中 → 確率で通常押しで溜めを潰しにいく！
      if (
        opp.state === FIGHTER_STATE.CHARGING &&
        opp.chargeHoldElapsed > 0.15 &&
        me.stamina >= stamP.pushMinToExecute + 4 &&
        this.decisionCooldown <= 0.35
      ) {
        if (Math.random() < cpuP.punishChargeChance) {
          this._startPushTelegraph(me, opp, 0.16); // やや素早く潰しに行く
          input.stickX = this.targetStickX;
          input.stickY = this.targetStickY;
          input.telegraphHint = 'push';
          return input;
        }
      }

      // 相手が引き空振り中 → 絶好の押しチャンス！
      if (
        opp.state === FIGHTER_STATE.PULL_WHIFF &&
        me.stamina >= stamP.pushMinToExecute + 2 &&
        this.decisionCooldown <= 0.4
      ) {
        this._startPushTelegraph(me, opp, 0.18);
        input.stickX = this.targetStickX;
        input.stickY = this.targetStickY;
        input.telegraphHint = 'push';
        return input;
      }
    }

    // 3. 通常時の判断ループ
    this.decisionCooldown -= dt;

    // ニュートラル時の自然な重心移動
    const baseLean = Math.sin(this.leanPhase) * 0.35 + (cpuP.leanAggression - 0.35);
    this.targetStickY = clamp(baseLean, -0.55, 0.65);
    input.stickX = this.targetStickX;
    input.stickY = this.targetStickY;

    if (this.decisionCooldown <= 0 && me.state === FIGHTER_STATE.IDLE) {
      // スタミナが少なければ少し休む
      if (me.stamina < cpuP.staminaReserve) {
        this.decisionCooldown = 0.45 + Math.random() * 0.35;
        this.targetStickY = -0.35; // 回復中は少し後ろ重心で守る
        return input;
      }

      const roll = Math.random();
      if (roll < 0.56) {
        // 通常押し（予備動作あり）
        this._startPushTelegraph(me, opp, cpuP.telegraphBeforePush);
        input.telegraphHint = 'push';
      } else if (roll < 0.84 && me.stamina >= stamP.chargeMinToStart + 14) {
        // 溜め押し（予備動作＋溜め）
        this._startChargeTelegraph(me, opp);
        input.telegraphHint = 'charge';
      } else if (roll < 0.94 && me.stamina >= stamP.pullMinToExecute + 8) {
        // 読みの引き技（たまに空振りしてプレイヤーにチャンスを作る）
        input.pullPressed = true;
        this.decisionCooldown = this._nextCooldown() + 0.2;
      } else {
        // 様子見（重心フェイント）
        this.targetStickX = (Math.random() * 2 - 1) * 0.55;
        this.decisionCooldown = 0.35 + Math.random() * 0.35;
      }
    }

    return input;
  }

  _startPushTelegraph(me, opp, telegraphDuration) {
    this.mode = 'TELEGRAPH_PUSH';
    this.timer = telegraphDuration;
    this.targetStickX = this._pickAimStickX(me, opp);
    this.targetStickY = clamp(0.15 + Math.random() * 0.65, -0.3, 0.85);
  }

  _startChargeTelegraph(me, opp) {
    const cpuP = this.params.cpu;
    this.mode = 'TELEGRAPH_CHARGE';
    this.timer = cpuP.telegraphBeforeCharge;
    this.chargeHoldTarget =
      this.params.charge.holdThreshold +
      cpuP.chargeHoldMin +
      Math.random() * (cpuP.chargeHoldMax - cpuP.chargeHoldMin);
    this.targetStickX = this._pickAimStickX(me, opp);
    this.targetStickY = clamp(0.25 + Math.random() * 0.55, 0, 0.85);
  }

  _pickAimStickX(me, opp) {
    const cpuP = this.params.cpu;
    // 相手の芯のワールド位置を、自分視点のローカル stickX に変換
    const idealLocalX = me.facingSign * opp.coreWorldX;
    if (Math.random() < cpuP.coreAimAccuracy) {
      const jitter = (Math.random() * 2 - 1) * cpuP.coreAimJitter;
      return clamp(idealLocalX + jitter, -0.95, 0.95);
    }
    return (Math.random() * 2 - 1) * 0.85;
  }

  _nextCooldown() {
    const { decisionIntervalMin, decisionIntervalMax } = this.params.cpu;
    return decisionIntervalMin + Math.random() * (decisionIntervalMax - decisionIntervalMin);
  }
}
