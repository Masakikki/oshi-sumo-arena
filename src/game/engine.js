import { GAME_PARAMS } from '../config/params.js';
import { FIGHTER_STATE, MATCH_PHASE, EVENT_TYPE, createEmptyInput } from './constants.js';
import { resolveKimarite } from './kimarite.js';

/**
 * 決定論的な擬似乱数生成器（Mulberry32）
 * オンライン対戦の同期を見据え、Math.random() を使わずシード管理する。
 */
function createRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * 純粋な対戦シミュレーションエンジン。
 * DOM / Three.js / ネットワーク層から完全に分離されており、
 * 固定時間ステップとシリアライズ可能な InputFrame のみで進行する。
 */
export class MatchEngine {
  constructor(params = GAME_PARAMS, seed = 1337) {
    this.params = params;
    this.initialSeed = seed;
    this.rng = createRng(seed);
    this.state = null;
    this.resetMatch(seed);
  }

  /**
   * 試合全体を初期化し、指定フェーズにする（デフォルトはタイトル待機）
   */
  resetMatch(seed = this.initialSeed, startImmediately = false) {
    this.initialSeed = seed;
    this.rng = createRng(seed);

    this.state = {
      frame: 0,
      phase: startImmediately ? MATCH_PHASE.ROUND_INTRO : MATCH_PHASE.TITLE,
      phaseTimer: startImmediately ? this.params.match.roundIntroDuration : 0,
      roundNumber: 1,
      hitstopTimer: 0,
      lastRoundWinner: null, // 0 | 1 | null
      matchWinner: null,     // 0 | 1 | null
      lastWinReason: null,   // 'push' | 'charge' | 'core' | 'counter' | 'charge_break'
      lastKimarite: null,    // KIMARITE オブジェクト（押し倒し / 突き倒し / 引き落とし / 寄り倒し）
      roundHistory: [],      // [{ round, winner, kimarite }]
      fighters: [
        this._createFighter(0, +1),
        this._createFighter(1, -1),
      ],
      scores: [0, 0],
      stats: [
        this._createStats(),
        this._createStats(),
      ],
    };

    this._initRoundCore(this.state.fighters[0]);
    this._initRoundCore(this.state.fighters[1]);

    return this.getSnapshot();
  }

  /**
   * 新しい試合を開始する（ラウンド1イントロへ）
   */
  startMatch(seed = Date.now() & 0xffffffff) {
    this.resetMatch(seed, true);
    return [{
      type: EVENT_TYPE.ROUND_START,
      round: 1,
    }];
  }

  /**
   * 現在の状態スナップショット（描画・UI・ネットワーク同期用の読み取りデータ）
   */
  getSnapshot() {
    return this.state;
  }

  /**
   * 固定ステップで1フレーム進める
   * @param {number} dt 秒（通常 1/60）
   * @param {[object, object]} inputs [p1Input, p2Input]
   * @returns {Array<object>} このフレームで発生したイベント一覧
   */
  step(dt, inputs = [createEmptyInput(), createEmptyInput()]) {
    const events = [];
    const s = this.state;
    s.frame += 1;

    const normInputs = [
      this._normalizeInput(inputs[0]),
      this._normalizeInput(inputs[1]),
    ];

    // タイトル画面では呼吸・芯の軽い揺れだけ進める
    if (s.phase === MATCH_PHASE.TITLE) {
      for (let i = 0; i < 2; i++) {
        this._updateCoreMotion(s.fighters[i], dt * 0.5);
        this._updateVisualTilt(s.fighters[i], dt);
      }
      return events;
    }

    // ヒットストップ中はゲームロジックを一時停止して手応えを演出
    if (s.hitstopTimer > 0) {
      s.hitstopTimer = Math.max(0, s.hitstopTimer - dt);
      return events;
    }

    // ラウンド開始演出（「はっけよい！」）
    if (s.phase === MATCH_PHASE.ROUND_INTRO) {
      s.phaseTimer -= dt;
      for (let i = 0; i < 2; i++) {
        const f = s.fighters[i];
        const inp = normInputs[i];
        this._updateLeanInput(f, inp, dt);
        this._updateCoreMotion(f, dt * 0.35);
        this._updateVisualTilt(f, dt);
        if (inp.pushHeld && !f.prevPushHeld) {
          f.pushHoldBuffered = true;
          f.pushBufferElapsed = 0;
        } else if (!inp.pushHeld) {
          f.pushHoldBuffered = false;
          f.pushBufferElapsed = 0;
        }
        f.prevPushHeld = inp.pushHeld;
      }
      if (s.phaseTimer <= 0) {
        s.phase = MATCH_PHASE.FIGHTING;
        s.phaseTimer = 0;
        events.push({ type: EVENT_TYPE.FIGHT_START, round: s.roundNumber });
      }
      return events;
    }

    // ラウンド決着後の余韻
    if (s.phase === MATCH_PHASE.ROUND_END) {
      s.phaseTimer -= dt;
      for (let i = 0; i < 2; i++) {
        this._updateFalling(s.fighters[i], dt);
        this._updateVisualTilt(s.fighters[i], dt);
        s.fighters[i].prevPushHeld = normInputs[i].pushHeld;
      }
      if (s.phaseTimer <= 0) {
        this._advanceAfterRoundEnd(events);
      }
      return events;
    }

    // 試合終了
    if (s.phase === MATCH_PHASE.MATCH_END) {
      for (let i = 0; i < 2; i++) {
        this._updateFalling(s.fighters[i], dt);
        this._updateVisualTilt(s.fighters[i], dt);
      }
      return events;
    }

    // === FIGHTING フェーズ ===
    for (let i = 0; i < 2; i++) {
      this._updateFighterState(i, normInputs[i], dt, events);
    }

    // 衝突・ヒット・カウンター・相打ち解決
    this._resolveInteractions(events);

    // 芯の動き・バランス自然回復・見た目傾き更新
    for (let i = 0; i < 2; i++) {
      const f = s.fighters[i];
      this._updatePassiveBalanceRecovery(f, dt);
      this._updateCoreMotion(f, dt);
      this._updateVisualTilt(f, dt);
      f.prevPushHeld = normInputs[i].pushHeld;
    }

    // 転倒・決着チェック
    this._checkRoundOutcome(events);

    return events;
  }

  _createStats() {
    return {
      pushesLanded: 0,
      chargeHits: 0,
      coreHits: 0,
      counters: 0,
      chargeBreaks: 0,
    };
  }

  _createFighter(id, facingSign) {
    return {
      id,
      facingSign, // P1: +1, P2: -1
      state: FIGHTER_STATE.IDLE,
      stateTimer: 0,
      stateDuration: 0,

      balance: this.params.balance.max,
      stamina: this.params.stamina.max,
      timeSinceLastHit: 99,

      // 入力由来の現在値
      stickX: 0,
      stickY: 0,
      leanForward: 0,     // -1(後傾) .. +1(前傾)
      aimAngle: 0,        // ローカル左右 -1 .. +1
      prevPushHeld: false,
      pushHoldBuffered: false, // 硬直中に新しく押された長押し入力の先行受付フラグ
      pushBufferElapsed: 0,    // 先行長押しの継続時間（秒）

      // 攻撃中パラメータ
      attackAngle: 0,       // 発動時に確定したローカル角度
      attackLean: 0,        // 発動時に確定した前傾度
      attackChargeRatio: 0, // 0..1（溜め押し用）
      attackLowStamina: false,
      attackResolved: false,

      // 溜め進行度 (0..1)
      chargeRatio: 0,
      chargeHoldElapsed: 0,

      // テレグラフ表示用（CPU予備動作やStartupで外部描画が使う）
      telegraphType: null, // 'push' | 'charge' | null

      // 芯（コア）：ワールド横軸 (-maxOffset .. +maxOffset)
      coreWorldX: 0,
      corePhaseA: 0,
      corePhaseB: 0,
      coreBias: 0,

      // 演出・3D姿勢用の滑らかな補間値
      visualRoll: 0,        // 左右傾き（+はワールド+X側へ傾く）
      visualPitch: 0,       // 前後傾き（+は前傾、-は後傾）
      staggerDirX: 0,       // 被弾時のよろけ方向（ワールドX）
      staggerDirZ: 0,       // 被弾時の前後よろけ（+は後ろ、-は前のめり）
      fallProgress: 0,      // 0..1 倒れる進行度
      fallDirection: 1,     // +1: 後方転倒, -1: 前のめり転倒（引きカウンターで敗北）
      hitFlashTimer: 0,
      coreHitFlashTimer: 0,
    };
  }

  _initRoundCore(f) {
    f.corePhaseA = this.rng() * Math.PI * 2;
    f.corePhaseB = this.rng() * Math.PI * 2;
    f.coreBias = (this.rng() * 2 - 1) * 0.28;
    f.coreWorldX = clamp(
      Math.sin(f.corePhaseA) * 0.42 + f.coreBias,
      -this.params.core.maxOffset,
      this.params.core.maxOffset
    );
  }

  _resetFighterForNextRound(f) {
    f.state = FIGHTER_STATE.IDLE;
    f.stateTimer = 0;
    f.stateDuration = 0;
    f.balance = this.params.balance.max;
    f.stamina = this.params.stamina.max;
    f.timeSinceLastHit = 99;
    f.stickX = 0;
    f.stickY = 0;
    f.leanForward = 0;
    f.aimAngle = 0;
    f.prevPushHeld = false;
    f.pushHoldBuffered = false;
    f.pushBufferElapsed = 0;
    f.attackAngle = 0;
    f.attackLean = 0;
    f.attackChargeRatio = 0;
    f.attackLowStamina = false;
    f.attackResolved = false;
    f.chargeRatio = 0;
    f.chargeHoldElapsed = 0;
    f.telegraphType = null;
    f.staggerDirX = 0;
    f.staggerDirZ = 0;
    f.fallProgress = 0;
    f.fallDirection = 1;
    f.hitFlashTimer = 0;
    f.coreHitFlashTimer = 0;
    this._initRoundCore(f);
  }

  _normalizeInput(raw) {
    if (!raw) return createEmptyInput();
    return {
      stickX: clamp(Number(raw.stickX) || 0, -1, 1),
      stickY: clamp(Number(raw.stickY) || 0, -1, 1),
      pushHeld: Boolean(raw.pushHeld),
      pullPressed: Boolean(raw.pullPressed),
      telegraphHint: raw.telegraphHint || null,
    };
  }

  _updateLeanInput(f, input, dt) {
    f.stickX = input.stickX;
    f.stickY = input.stickY;
    const follow = Math.min(1, dt * 14);
    f.aimAngle = lerp(f.aimAngle, input.stickX, follow);
    f.leanForward = lerp(f.leanForward, input.stickY, follow);
  }

  _updateFighterState(index, input, dt, events) {
    const f = this.state.fighters[index];
    const p = this.params;

    f.timeSinceLastHit += dt;
    f.hitFlashTimer = Math.max(0, f.hitFlashTimer - dt);
    f.coreHitFlashTimer = Math.max(0, f.coreHitFlashTimer - dt);

    const pushJustPressed = input.pushHeld && !f.prevPushHeld;

    // 押し硬直・動作中・のけぞり中などに新しくボタンが押された場合は先行受付（バッファ）する。
    // これにより「一回押した直後に長押しして溜める」操作が硬直で握り潰されなくなる。
    if (!input.pushHeld) {
      f.pushHoldBuffered = false;
      f.pushBufferElapsed = 0;
    } else if (
      pushJustPressed &&
      f.state !== FIGHTER_STATE.IDLE &&
      f.state !== FIGHTER_STATE.PUSH_HOLD &&
      f.state !== FIGHTER_STATE.CHARGING
    ) {
      f.pushHoldBuffered = true;
      f.pushBufferElapsed = 0;
    } else if (
      f.pushHoldBuffered &&
      f.state !== FIGHTER_STATE.IDLE &&
      f.state !== FIGHTER_STATE.PUSH_HOLD &&
      f.state !== FIGHTER_STATE.CHARGING
    ) {
      f.pushBufferElapsed += dt;
    }

    const canMoveStick =
      f.state === FIGHTER_STATE.IDLE ||
      f.state === FIGHTER_STATE.PUSH_HOLD ||
      f.state === FIGHTER_STATE.CHARGING;

    if (canMoveStick) {
      this._updateLeanInput(f, input, dt);
    }

    // 外部（CPU）からの予備動作ヒント
    if (f.state === FIGHTER_STATE.IDLE) {
      if (input.telegraphHint && f.telegraphType !== input.telegraphHint) {
        events.push({
          type: EVENT_TYPE.TELEGRAPH,
          fighter: index,
          action: input.telegraphHint,
        });
      }
      f.telegraphType = input.telegraphHint;
    }

    switch (f.state) {
      case FIGHTER_STATE.IDLE: {
        f.chargeRatio = 0;
        f.chargeHoldElapsed = 0;
        f.stamina = Math.min(p.stamina.max, f.stamina + p.stamina.regenIdlePerSec * dt);

        if (input.pullPressed) {
          if (f.stamina >= p.stamina.pullMinToExecute) {
            f.stamina = Math.max(0, f.stamina - p.stamina.pullCost);
            f.pushHoldBuffered = false;
            f.pushBufferElapsed = 0;
            this._enterState(f, FIGHTER_STATE.PULL_STARTUP, p.pull.startupDuration);
            f.telegraphType = null;
            events.push({ type: EVENT_TYPE.PULL_START, fighter: index });
          } else {
            events.push({ type: EVENT_TYPE.STAMINA_EMPTY, fighter: index, action: 'pull' });
          }
          break;
        }

        const startPushOrCharge = pushJustPressed || (f.pushHoldBuffered && input.pushHeld);
        if (startPushOrCharge) {
          const bufferedTime = f.pushHoldBuffered ? f.pushBufferElapsed : 0;
          f.pushHoldBuffered = false;
          f.pushBufferElapsed = 0;

          if (f.stamina < p.stamina.pushMinToExecute) {
            events.push({ type: EVENT_TYPE.STAMINA_EMPTY, fighter: index, action: 'push' });
            break;
          }

          if (bufferedTime >= p.charge.holdThreshold && f.stamina >= p.stamina.chargeMinToStart) {
            // 先行長押しがすでに溜めしきい値に達していれば、硬直明けと同時に即座に溜めへ移行
            this._enterState(f, FIGHTER_STATE.CHARGING, p.charge.maxHoldDuration);
            f.chargeHoldElapsed = 0;
            f.chargeRatio = 0.08;
            f.telegraphType = 'charge';
            events.push({ type: EVENT_TYPE.CHARGE_START, fighter: index });
          } else {
            this._enterState(f, FIGHTER_STATE.PUSH_HOLD, p.charge.holdThreshold);
            f.stateTimer = Math.min(bufferedTime, p.charge.holdThreshold * 0.9);
            f.chargeHoldElapsed = 0;
            f.chargeRatio = 0;
          }
        }
        break;
      }

      case FIGHTER_STATE.PUSH_HOLD: {
        f.stateTimer += dt;
        // 引きボタンが押されたらキャンセルして引きを優先（とっさの防御レスポンス）
        if (input.pullPressed && f.stamina >= p.stamina.pullMinToExecute) {
          f.stamina = Math.max(0, f.stamina - p.stamina.pullCost);
          this._enterState(f, FIGHTER_STATE.PULL_STARTUP, p.pull.startupDuration);
          f.telegraphType = null;
          events.push({ type: EVENT_TYPE.PULL_START, fighter: index });
          break;
        }

        // 短押しで離した → 通常押し発動
        if (!input.pushHeld) {
          this._startNormalPush(index, f, events);
          break;
        }

        // 一定時間長押し → 溜め状態へ移行
        if (f.stateTimer >= p.charge.holdThreshold) {
          if (f.stamina >= p.stamina.chargeMinToStart) {
            this._enterState(f, FIGHTER_STATE.CHARGING, p.charge.maxHoldDuration);
            f.chargeHoldElapsed = 0;
            f.chargeRatio = 0.08;
            f.telegraphType = 'charge';
            events.push({ type: EVENT_TYPE.CHARGE_START, fighter: index });
          } else {
            // スタミナ不足で溜められない時は通常押しとして発動
            this._startNormalPush(index, f, events);
          }
        }
        break;
      }

      case FIGHTER_STATE.CHARGING: {
        f.stateTimer += dt;
        f.chargeHoldElapsed += dt;
        f.chargeRatio = clamp(f.chargeHoldElapsed / p.charge.fullChargeDuration, 0.08, 1);
        f.stamina = Math.max(0, f.stamina - p.stamina.chargeDrainPerSec * dt);
        f.telegraphType = 'charge';

        const shouldRelease =
          !input.pushHeld ||
          f.stateTimer >= p.charge.maxHoldDuration ||
          f.stamina <= p.stamina.chargeReleaseCost * 0.5;

        if (shouldRelease) {
          this._startChargePush(index, f, events);
        }
        break;
      }

      case FIGHTER_STATE.PUSH_STARTUP: {
        f.stateTimer += dt;
        f.telegraphType = 'push';
        if (f.stateTimer >= f.stateDuration) {
          this._enterState(f, FIGHTER_STATE.PUSH_ACTIVE, p.push.activeDuration);
          f.attackResolved = false;
          f.telegraphType = null;
        }
        break;
      }

      case FIGHTER_STATE.PUSH_ACTIVE: {
        f.stateTimer += dt;
        if (f.stateTimer >= f.stateDuration) {
          this._enterState(f, FIGHTER_STATE.PUSH_RECOVERY, p.push.recoveryDuration);
        }
        break;
      }

      case FIGHTER_STATE.PUSH_RECOVERY: {
        f.stateTimer += dt;
        f.stamina = Math.min(p.stamina.max, f.stamina + p.stamina.regenRecoveryPerSec * dt);
        if (f.stateTimer >= f.stateDuration) {
          this._enterState(f, FIGHTER_STATE.IDLE, 0);
        }
        break;
      }

      case FIGHTER_STATE.CHARGE_STARTUP: {
        f.stateTimer += dt;
        f.telegraphType = 'charge';
        if (f.stateTimer >= f.stateDuration) {
          this._enterState(f, FIGHTER_STATE.CHARGE_ACTIVE, p.charge.activeDuration);
          f.attackResolved = false;
          f.telegraphType = null;
        }
        break;
      }

      case FIGHTER_STATE.CHARGE_ACTIVE: {
        f.stateTimer += dt;
        if (f.stateTimer >= f.stateDuration) {
          this._enterState(f, FIGHTER_STATE.CHARGE_RECOVERY, p.charge.recoveryDuration);
        }
        break;
      }

      case FIGHTER_STATE.CHARGE_RECOVERY: {
        f.stateTimer += dt;
        f.chargeRatio = Math.max(0, f.chargeRatio - dt * 3);
        f.stamina = Math.min(p.stamina.max, f.stamina + p.stamina.regenRecoveryPerSec * dt);
        if (f.stateTimer >= f.stateDuration) {
          f.chargeRatio = 0;
          this._enterState(f, FIGHTER_STATE.IDLE, 0);
        }
        break;
      }

      case FIGHTER_STATE.PULL_STARTUP: {
        f.stateTimer += dt;
        if (f.stateTimer >= f.stateDuration) {
          this._enterState(f, FIGHTER_STATE.PULL_ACTIVE, p.pull.activeDuration);
          f.attackResolved = false;
        }
        break;
      }

      case FIGHTER_STATE.PULL_ACTIVE: {
        f.stateTimer += dt;
        if (f.stateTimer >= f.stateDuration) {
          // 相手の攻撃に合わせられなかった → 空振り隙！
          f.balance = Math.max(1, f.balance - p.pull.whiffSelfBalanceLoss);
          f.timeSinceLastHit = 0;
          this._enterState(f, FIGHTER_STATE.PULL_WHIFF, p.pull.whiffRecoveryDuration);
          events.push({ type: EVENT_TYPE.PULL_WHIFF, fighter: index });
        }
        break;
      }

      case FIGHTER_STATE.PULL_WHIFF: {
        f.stateTimer += dt;
        f.stamina = Math.min(p.stamina.max, f.stamina + p.stamina.regenRecoveryPerSec * 0.5 * dt);
        if (f.stateTimer >= f.stateDuration) {
          this._enterState(f, FIGHTER_STATE.IDLE, 0);
        }
        break;
      }

      case FIGHTER_STATE.PULL_SUCCESS_RECOVERY: {
        f.stateTimer += dt;
        f.stamina = Math.min(p.stamina.max, f.stamina + p.stamina.regenIdlePerSec * 0.6 * dt);
        if (f.stateTimer >= f.stateDuration) {
          this._enterState(f, FIGHTER_STATE.IDLE, 0);
        }
        break;
      }

      case FIGHTER_STATE.STAGGER: {
        f.stateTimer += dt;
        f.chargeRatio = 0;
        f.telegraphType = null;
        if (f.stateTimer >= f.stateDuration) {
          f.staggerDirX = 0;
          f.staggerDirZ = 0;
          this._enterState(f, FIGHTER_STATE.IDLE, 0);
        }
        break;
      }

      case FIGHTER_STATE.FALLING: {
        this._updateFalling(f, dt);
        break;
      }
    }
  }

  _startNormalPush(index, f, events) {
    const p = this.params;
    f.attackLowStamina = f.stamina < p.stamina.lowStaminaThreshold;
    f.stamina = Math.max(0, f.stamina - p.stamina.pushCost);
    f.attackAngle = f.aimAngle;
    f.attackLean = f.leanForward;
    f.attackChargeRatio = 0;
    f.attackResolved = false;
    f.chargeRatio = 0;
    f.telegraphType = 'push';
    this._enterState(f, FIGHTER_STATE.PUSH_STARTUP, p.push.startupDuration);
    events.push({
      type: EVENT_TYPE.PUSH_START,
      fighter: index,
      angle: f.attackAngle,
      lowStamina: f.attackLowStamina,
    });
  }

  _startChargePush(index, f, events) {
    const p = this.params;
    f.attackLowStamina = f.stamina < p.stamina.chargeReleaseCost;
    f.stamina = Math.max(0, f.stamina - p.stamina.chargeReleaseCost);
    f.attackAngle = f.aimAngle;
    f.attackLean = f.leanForward;
    f.attackChargeRatio = clamp(f.chargeRatio, 0.1, 1);
    f.attackResolved = false;
    f.telegraphType = 'charge';
    this._enterState(f, FIGHTER_STATE.CHARGE_STARTUP, p.charge.startupDuration);
    events.push({
      type: EVENT_TYPE.CHARGE_RELEASE,
      fighter: index,
      chargeRatio: f.attackChargeRatio,
      angle: f.attackAngle,
    });
  }

  _enterState(f, nextState, duration) {
    f.state = nextState;
    f.stateTimer = 0;
    f.stateDuration = duration;
  }

  _isAttackActive(f) {
    return (
      !f.attackResolved &&
      (f.state === FIGHTER_STATE.PUSH_ACTIVE || f.state === FIGHTER_STATE.CHARGE_ACTIVE)
    );
  }

  _resolveInteractions(events) {
    const [f0, f1] = this.state.fighters;
    const a0 = this._isAttackActive(f0);
    const a1 = this._isAttackActive(f1);

    // 1. 相打ち（双方が同時にアクティブ押し）
    if (a0 && a1) {
      this._resolveClash(f0, f1, events);
      return;
    }

    // 2. 片方が攻撃アクティブ
    if (a0) {
      this._resolveSingleAttack(0, 1, events);
    }
    if (a1) {
      this._resolveSingleAttack(1, 0, events);
    }
  }

  _resolveClash(f0, f1, events) {
    const p = this.params;
    f0.attackResolved = true;
    f1.attackResolved = true;

    const power0 = this._computeRawAttackPower(f0, f1).power;
    const power1 = this._computeRawAttackPower(f1, f0).power;
    const diff = power0 - power1;

    const clashDiffThreshold = p.push.clashDiffThreshold ?? 2.5;
    const clashDamage = p.push.clashDamage ?? 2;

    if (Math.abs(diff) < clashDiffThreshold) {
      // 互角の押し合い → 双方少し押し戻され相打ち
      f0.balance = Math.max(1, f0.balance - clashDamage);
      f1.balance = Math.max(1, f1.balance - clashDamage);
      f0.timeSinceLastHit = 0;
      f1.timeSinceLastHit = 0;
      this._enterState(f0, FIGHTER_STATE.PUSH_RECOVERY, p.push.recoveryDuration * 0.85);
      this._enterState(f1, FIGHTER_STATE.PUSH_RECOVERY, p.push.recoveryDuration * 0.85);
      this.state.hitstopTimer = Math.max(this.state.hitstopTimer, p.feedback.hitstopNormal * 1.4);
      events.push({ type: EVENT_TYPE.CLASH, winner: null });
      return;
    }

    // 明確に威力差がある（溜め押し vs 通常押しなど）→ 強い方が押し勝つ
    const winnerIdx = diff > 0 ? 0 : 1;
    const loserIdx = 1 - winnerIdx;
    const winner = this.state.fighters[winnerIdx];
    const loser = this.state.fighters[loserIdx];
    winner.attackResolved = false; // 下の解決に流す
    this._resolveSingleAttack(winnerIdx, loserIdx, events, 0.8);
    events.push({ type: EVENT_TYPE.CLASH, winner: winnerIdx });
    loser.attackResolved = true;
  }

  _resolveSingleAttack(attackerIdx, defenderIdx, events, damageScale = 1.0) {
    const attacker = this.state.fighters[attackerIdx];
    const defender = this.state.fighters[defenderIdx];
    const p = this.params;

    attacker.attackResolved = true;
    const isCharge = attacker.state === FIGHTER_STATE.CHARGE_ACTIVE;

    // 相手が引き技（PULL_ACTIVE）ならカウンター成立！
    if (defender.state === FIGHTER_STATE.PULL_ACTIVE) {
      this._resolvePullCounter(defenderIdx, attackerIdx, isCharge, events);
      return;
    }

    const { power, isCoreHit, isNearCore, angleDiff } = this._computeRawAttackPower(attacker, defender);
    let damage = power * damageScale;
    let isChargeBreak = false;

    // 溜め中に押された → 無防備で大崩れ！
    if (defender.state === FIGHTER_STATE.CHARGING || defender.state === FIGHTER_STATE.CHARGE_STARTUP) {
      damage *= p.charge.vulnerableMultiplier;
      isChargeBreak = true;
      this.state.stats[attackerIdx].chargeBreaks += 1;
    } else if (defender.state === FIGHTER_STATE.PULL_WHIFF) {
      // 引き空振りの隙に押された
      damage *= p.pull.whiffVulnerableMultiplier;
    } else if (defender.leanForward < 0) {
      // 後傾の踏ん張りによる微軽減
      const backRatio = clamp(-defender.leanForward, 0, 1);
      damage *= 1 - backRatio * p.balance.leanBackDefenseBonus;
    }

    damage = Math.round(damage * 10) / 10;
    defender.balance = Math.max(0, defender.balance - damage);
    defender.timeSinceLastHit = 0;
    defender.hitFlashTimer = 0.24;

    this.state.stats[attackerIdx].pushesLanded += 1;
    if (isCharge) this.state.stats[attackerIdx].chargeHits += 1;
    if (isCoreHit) {
      this.state.stats[attackerIdx].coreHits += 1;
      defender.coreHitFlashTimer = 0.36;
    }

    // よろけ・芯シフト・ヒットストップ
    const attackWorldX = attacker.facingSign * attacker.attackAngle;
    defender.staggerDirX = clamp(attackWorldX * 0.7 + (defender.coreWorldX >= 0 ? 0.3 : -0.3), -1, 1);
    defender.staggerDirZ = 1; // 後方へのけぞり
    defender.fallDirection = 1;

    // 被弾後の芯シフト（同じ位置に連打させず読み合いを生む）
    const shiftSign = defender.coreWorldX >= 0 ? -1 : 1;
    defender.coreBias = clamp(
      defender.coreBias * 0.3 + shiftSign * p.core.postHitShift * (0.65 + this.rng() * 0.5),
      -p.core.maxOffset * 0.75,
      p.core.maxOffset * 0.75
    );

    let staggerTime = isCharge ? p.charge.hitStaggerDuration : p.push.hitStaggerDuration;
    let hitstop = p.feedback.hitstopNormal;
    let eventType = EVENT_TYPE.HIT_NORMAL;
    let winReason = isCharge ? 'charge' : 'push';

    if (isChargeBreak) {
      staggerTime = p.charge.breakStaggerDuration;
      hitstop = Math.max(hitstop, p.feedback.hitstopChargeBreak);
      eventType = EVENT_TYPE.HIT_CHARGE_BREAK;
      winReason = 'charge_break';
    }
    if (isCoreHit) {
      staggerTime = Math.max(staggerTime, isCharge ? 0.48 : 0.34);
      hitstop = Math.max(hitstop, p.feedback.hitstopCore);
      eventType = EVENT_TYPE.HIT_CORE;
      winReason = 'core';
    }

    if (defender.balance <= 0) {
      this.state.lastWinReason = winReason;
      this.state.lastKimarite = resolveKimarite({ isCoreHit, isCharge, isCounter: false });
      this._enterState(defender, FIGHTER_STATE.FALLING, p.match.roundEndDuration);
      this.state.hitstopTimer = Math.max(hitstop, p.feedback.hitstopCore);
    } else if (isChargeBreak || isCoreHit || isCharge || defender.state === FIGHTER_STATE.IDLE || defender.state === FIGHTER_STATE.PUSH_HOLD) {
      this._enterState(defender, FIGHTER_STATE.STAGGER, staggerTime);
      this.state.hitstopTimer = Math.max(this.state.hitstopTimer, hitstop);
    } else {
      this.state.hitstopTimer = Math.max(this.state.hitstopTimer, hitstop);
    }

    events.push({
      type: eventType,
      attacker: attackerIdx,
      defender: defenderIdx,
      damage,
      isCharge,
      isCoreHit,
      isNearCore,
      isChargeBreak,
      angleDiff,
      worldHitX: attackWorldX,
    });
  }

  _resolvePullCounter(pullerIdx, attackerIdx, wasChargeAttack, events) {
    const puller = this.state.fighters[pullerIdx];
    const attacker = this.state.fighters[attackerIdx];
    const p = this.params;

    let base = wasChargeAttack ? p.pull.counterVsChargeDamage : p.pull.counterBaseDamage;

    // 相手が前傾しているほど引き技が大ダメージ！後傾なら軽減。
    if (attacker.attackLean > 0) {
      base *= 1 + attacker.attackLean * p.balance.leanForwardPullVuln;
    } else if (attacker.attackLean < 0) {
      base *= 1 - (-attacker.attackLean) * p.balance.leanBackPullResist;
    }

    const damage = Math.round(base * 10) / 10;
    attacker.balance = Math.max(0, attacker.balance - damage);
    attacker.timeSinceLastHit = 0;
    attacker.hitFlashTimer = 0.30;
    attacker.staggerDirX = (this.rng() > 0.5 ? 1 : -1) * 0.45;
    attacker.staggerDirZ = -1; // 前のめりにつんのめる！
    attacker.fallDirection = -1;

    this.state.stats[pullerIdx].counters += 1;
    this._enterState(puller, FIGHTER_STATE.PULL_SUCCESS_RECOVERY, p.pull.counterSuccessRecovery);
    this.state.hitstopTimer = Math.max(this.state.hitstopTimer, p.feedback.hitstopCounter);

    if (attacker.balance <= 0) {
      this.state.lastWinReason = 'counter';
      this.state.lastKimarite = resolveKimarite({ isCounter: true });
      this._enterState(attacker, FIGHTER_STATE.FALLING, p.match.roundEndDuration);
    } else {
      this._enterState(attacker, FIGHTER_STATE.STAGGER, p.pull.counterStaggerDuration);
    }

    events.push({
      type: EVENT_TYPE.COUNTER_PULL,
      puller: pullerIdx,
      victim: attackerIdx,
      damage,
      wasChargeAttack,
      victimLean: attacker.attackLean,
    });
  }

  _computeRawAttackPower(attacker, defender) {
    const p = this.params;
    const isCharge = attacker.state === FIGHTER_STATE.CHARGE_ACTIVE;

    let power = isCharge
      ? lerp(p.charge.minDamage, p.charge.maxDamage, attacker.attackChargeRatio)
      : p.push.baseDamage;

    // 重心（前後）補正
    if (attacker.attackLean >= 0) {
      power *= 1 + attacker.attackLean * p.balance.leanForwardMaxPushBonus;
    } else {
      power *= 1 - (-attacker.attackLean) * p.balance.leanBackMaxPushPenalty;
    }

    // スタミナ不足時は押しが弱い
    if (attacker.attackLowStamina) {
      power *= p.stamina.lowStaminaPowerScale;
    }

    // 芯（コア）判定：攻撃者のワールド押す角度 vs 相手の芯位置
    const attackWorldX = attacker.facingSign * attacker.attackAngle;
    const angleDiff = Math.abs(attackWorldX - defender.coreWorldX);
    const isCoreHit = angleDiff <= p.core.tolerance;
    const isNearCore = !isCoreHit && angleDiff <= p.core.nearTolerance;

    if (isCoreHit) {
      power *= p.core.damageMultiplier;
    } else if (isNearCore) {
      power *= p.core.nearDamageMultiplier;
    }

    return { power, isCoreHit, isNearCore, angleDiff };
  }

  _updatePassiveBalanceRecovery(f, dt) {
    const p = this.params;
    if (
      f.state === FIGHTER_STATE.IDLE &&
      f.balance > 0 &&
      f.balance < p.balance.max &&
      f.timeSinceLastHit >= p.balance.recoveryDelayAfterHit
    ) {
      f.balance = Math.min(p.balance.max, f.balance + p.balance.passiveRecoveryPerSec * dt);
    }
  }

  _updateCoreMotion(f, dt) {
    const p = this.params;
    if (f.state === FIGHTER_STATE.FALLING) return;

    // バランスが低いほど体勢がフラつきやすく、芯が大きく揺れる
    const instability = 1 - f.balance / p.balance.max;
    const speed = p.core.driftSpeed * (1 + instability * 0.55);

    f.corePhaseA += dt * speed;
    f.corePhaseB += dt * speed * 0.57;

    // 緩やかにバイアスを中央へ戻しつつ自然な揺れを作る
    f.coreBias *= Math.max(0, 1 - dt * 0.25);

    const wave =
      Math.sin(f.corePhaseA) * (0.44 + instability * 0.22) +
      Math.cos(f.corePhaseB) * 0.22;

    // 自分のスティック入力もわずかに芯に影響する（偏って押すと傾く）
    const stickInfluence = f.facingSign * f.aimAngle * 0.18;

    f.coreWorldX = clamp(
      wave + f.coreBias + stickInfluence,
      -p.core.maxOffset,
      p.core.maxOffset
    );
  }

  _updateVisualTilt(f, dt) {
    const p = this.params;
    const balanceLost = 1 - f.balance / p.balance.max;
    const follow = Math.min(1, dt * 10);

    // 左右の傾き = 芯の位置を3D姿勢で直感的に読ませる！（マーカー無し設計の要）
    let targetRoll = f.coreWorldX * p.core.leanVisualWeight * (0.75 + balanceLost * 0.5);
    if (f.state === FIGHTER_STATE.STAGGER) {
      targetRoll += f.staggerDirX * 0.45;
    }

    // 前後の傾き = 重心入力 + バランス減少による後ろのけぞり + 状態ごとの構え
    let targetPitch = f.leanForward * 0.34 - balanceLost * 0.36;
    if (f.state === FIGHTER_STATE.CHARGING) {
      targetPitch -= 0.16 + f.chargeRatio * 0.16; // 腰を引いて溜める
    } else if (f.state === FIGHTER_STATE.PUSH_ACTIVE || f.state === FIGHTER_STATE.CHARGE_ACTIVE) {
      targetPitch += 0.34; // 前へ突き出す
    } else if (f.state === FIGHTER_STATE.PULL_ACTIVE) {
      targetPitch -= 0.32; // 身を引いて捌く
    } else if (f.state === FIGHTER_STATE.PULL_WHIFF) {
      targetPitch -= 0.52; // 空振りで大きく後ろへ崩れる
    } else if (f.state === FIGHTER_STATE.STAGGER) {
      targetPitch += f.staggerDirZ < 0 ? 0.55 : -0.52; // カウンターは前のめり、押し被弾は後方へ
    }

    f.visualRoll = lerp(f.visualRoll, targetRoll, follow);
    f.visualPitch = lerp(f.visualPitch, targetPitch, follow);
  }

  _updateFalling(f, dt) {
    if (f.state !== FIGHTER_STATE.FALLING) return;
    f.fallProgress = Math.min(1, f.fallProgress + dt * 1.45);
  }

  _checkRoundOutcome(events) {
    const s = this.state;
    const f0Down = s.fighters[0].balance <= 0;
    const f1Down = s.fighters[1].balance <= 0;
    if (!f0Down && !f1Down) return;

    const winnerIdx = f1Down && !f0Down ? 0 : f0Down && !f1Down ? 1 : 0;
    const loserIdx = 1 - winnerIdx;

    if (s.fighters[loserIdx].state !== FIGHTER_STATE.FALLING) {
      this._enterState(s.fighters[loserIdx], FIGHTER_STATE.FALLING, this.params.match.roundEndDuration);
    }

    const kimarite = s.lastKimarite || resolveKimarite({});
    s.lastKimarite = kimarite;
    s.scores[winnerIdx] += 1;
    s.lastRoundWinner = winnerIdx;
    s.roundHistory.push({
      round: s.roundNumber,
      winner: winnerIdx,
      kimarite,
    });
    s.phase = MATCH_PHASE.ROUND_END;
    s.phaseTimer = this.params.match.roundEndDuration;

    events.push({
      type: EVENT_TYPE.FALL,
      loser: loserIdx,
      winner: winnerIdx,
      reason: s.lastWinReason,
      kimarite,
      fallDirection: s.fighters[loserIdx].fallDirection,
    });
    events.push({
      type: EVENT_TYPE.ROUND_END,
      round: s.roundNumber,
      winner: winnerIdx,
      scores: [...s.scores],
      reason: s.lastWinReason,
      kimarite,
    });
  }

  _advanceAfterRoundEnd(events) {
    const s = this.state;
    const toWin = this.params.match.roundsToWin;

    if (s.scores[0] >= toWin || s.scores[1] >= toWin) {
      s.matchWinner = s.scores[0] >= toWin ? 0 : 1;
      s.phase = MATCH_PHASE.MATCH_END;
      s.phaseTimer = 0;
      events.push({
        type: EVENT_TYPE.MATCH_END,
        winner: s.matchWinner,
        scores: [...s.scores],
        kimarite: s.lastKimarite || resolveKimarite({}),
        roundHistory: s.roundHistory.map((r) => ({ ...r })),
        stats: s.stats.map((st) => ({ ...st })),
      });
      return;
    }

    // 次の取組へ
    s.roundNumber += 1;
    s.lastRoundWinner = null;
    s.lastWinReason = null;
    s.lastKimarite = null;
    this._resetFighterForNextRound(s.fighters[0]);
    this._resetFighterForNextRound(s.fighters[1]);
    s.phase = MATCH_PHASE.ROUND_INTRO;
    s.phaseTimer = this.params.match.roundIntroDuration;

    events.push({
      type: EVENT_TYPE.ROUND_START,
      round: s.roundNumber,
    });
  }
}
