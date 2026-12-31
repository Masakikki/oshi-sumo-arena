import { GAME_PARAMS } from '../config/params.js';
import { EVENT_TYPE, MATCH_PHASE, createEmptyInput } from '../game/constants.js';

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * プレイヤー入力コントローラ
 * - スマホ：左下スライドパッド（マルチタッチ対応）＋ 右下「押す」「引く」ボタン
 * - PC：WASD / 矢印キー（方向・重心）＋ Space / J / Z / 左クリック（押す・長押し溜め）＋ Shift / K / X / 右クリック（引く）＋ V（視点切替）
 * - マウスでのスライドパッド／ボタン操作とも競合しないよう分離
 */
export class PlayerInputController {
  constructor({ canvasEl, padEl, knobEl, pushBtnEl, pullBtnEl, onToggleCamera, onUnlockAudio }, params = GAME_PARAMS) {
    this.canvasEl = canvasEl;
    this.padEl = padEl;
    this.knobEl = knobEl;
    this.pushBtnEl = pushBtnEl;
    this.pullBtnEl = pullBtnEl;
    this.onToggleCamera = onToggleCamera;
    this.onUnlockAudio = onUnlockAudio;
    this.params = params;

    // タッチ／マウス状態
    this.stickPointerId = null;
    this.stickPointerType = null;
    this._stickDownTimeStamp = null;
    this.stickOrigin = { x: 0, y: 0 };
    this.pointerStickX = 0;
    this.pointerStickY = 0;

    this.pushPointerId = null;
    this.pushPointerType = null;
    this._pushDownTimeStamp = null;
    this.pointerPushHeld = false;

    this.pullPointerId = null;
    this.pullPointerType = null;
    this._pullDownTimeStamp = null;
    this.pointerPullHeld = false;

    // PCマウス（キャンバス上クリック）状態
    this.mousePushHeld = false;
    this.mouseRightHeld = false;

    this.pullQueued = false;

    // キーボード状態
    this.keys = new Set();
    this.keyStickX = 0;
    this.keyStickY = 0;

    // 一本終了・番切り替わり検知用
    this._lastSyncedPhase = null;
    this._lastSyncedRound = null;

    this.enabled = true;
    this._bindEvents();
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled) {
      this.resetState();
    }
  }

  /**
   * スライドパッドのみを確実に終了し、つまみを中央（自然体）へ戻す
   */
  resetPad() {
    const prevPointerId = this.stickPointerId;
    this.stickPointerId = null;
    this.stickPointerType = null;
    this._stickDownTimeStamp = null;
    this.pointerStickX = 0;
    this.pointerStickY = 0;
    this.padEl?.classList.remove('is-active');
    this._renderKnob(0, 0);
    if (prevPointerId !== null) {
      this._safeReleasePointerCapture(this.padEl, prevPointerId);
    }
  }

  /**
   * 一本終了・番の切り替わり時に入力状態（パッド・タッチボタン・引き予約等）をリセットする
   */
  resetRoundState() {
    this.resetPad();
    this._endPush();
    this._endPull();
    this.mousePushHeld = false;
    this.mouseRightHeld = false;
    this.pullQueued = false;
    this.keyStickX = 0;
    this.keyStickY = 0;
    this._syncPushPressedClass();
    this._syncPullPressedClass();
  }

  resetPhaseSync() {
    this._lastSyncedPhase = null;
    this._lastSyncedRound = null;
  }

  /**
   * 試合フェーズ・番数の切り替わりを監視し、一本終了や次の番でパッド状態をリセットする
   */
  syncPhase(state) {
    if (!state) return;
    const phase = state.phase ?? null;
    const round = state.roundNumber ?? null;

    if (this._lastSyncedPhase === null && this._lastSyncedRound === null) {
      this._lastSyncedPhase = phase;
      this._lastSyncedRound = round;
      return;
    }

    const phaseChanged = phase !== this._lastSyncedPhase;
    const roundChanged = round !== this._lastSyncedRound;
    this._lastSyncedPhase = phase;
    this._lastSyncedRound = round;

    if (
      roundChanged ||
      (phaseChanged &&
        (phase === MATCH_PHASE.ROUND_END ||
          phase === MATCH_PHASE.ROUND_INTRO ||
          phase === MATCH_PHASE.MATCH_END))
    ) {
      this.resetRoundState();
    }
  }

  /**
   * ゲームイベント（一本終了・番開始・試合終了）に応じてパッド状態をリセットする
   */
  handleEvents(events) {
    if (!Array.isArray(events) || events.length === 0) return;
    const shouldReset = events.some(
      (ev) =>
        ev &&
        (ev.type === EVENT_TYPE.ROUND_END ||
          ev.type === EVENT_TYPE.ROUND_START ||
          ev.type === EVENT_TYPE.MATCH_END)
    );
    if (shouldReset) {
      this.resetRoundState();
    }
  }

  resetState() {
    this.resetRoundState();
    this.keys.clear();
    this._renderKnob(0, 0);
    this._syncPushPressedClass();
    this._syncPullPressedClass();
  }

  /**
   * 1固定ステップ分の正規化入力を取り出す（pullPressed はエッジ消費）
   */
  sample(dt) {
    const input = createEmptyInput();
    if (!this.enabled) return input;

    // キーボード方向入力を滑らかに反映
    const targetKeyX =
      (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) -
      (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
    const targetKeyY =
      (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) -
      (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);

    const ramp = Math.min(1, dt * this.params.input.keyStickRampSpeed);
    this.keyStickX += (targetKeyX - this.keyStickX) * ramp;
    this.keyStickY += (targetKeyY - this.keyStickY) * ramp;
    if (Math.abs(this.keyStickX) < 0.01 && targetKeyX === 0) this.keyStickX = 0;
    if (Math.abs(this.keyStickY) < 0.01 && targetKeyY === 0) this.keyStickY = 0;

    // スライドパッド優先、無操作ならキーボードを使用
    const usingPointerStick = this.stickPointerId !== null;
    let rawX = usingPointerStick ? this.pointerStickX : this.keyStickX;
    let rawY = usingPointerStick ? this.pointerStickY : this.keyStickY;

    // 円形クランプ＆デッドゾーン
    const mag = Math.hypot(rawX, rawY);
    if (mag > 1) {
      rawX /= mag;
      rawY /= mag;
    }
    const dz = this.params.input.stickDeadzone;
    if (mag < dz) {
      rawX = 0;
      rawY = 0;
    }

    // キーボード入力時も画面のスライドパッドノブが動いて視覚フィードバックになる
    if (!usingPointerStick) {
      this._renderKnob(rawX, rawY);
    }

    input.stickX = clamp(rawX, -1, 1);
    input.stickY = clamp(rawY, -1, 1);
    input.pushHeld = this.pointerPushHeld || this.mousePushHeld || this._isKeyPushHeld();
    input.pullPressed = this.pullQueued;
    this.pullQueued = false;

    return input;
  }

  _isKeyPushHeld() {
    return this.keys.has('Space') || this.keys.has('KeyJ') || this.keys.has('KeyZ');
  }

  _isKeyPullHeld() {
    return (
      this.keys.has('ShiftLeft') ||
      this.keys.has('ShiftRight') ||
      this.keys.has('KeyK') ||
      this.keys.has('KeyX')
    );
  }

  _syncPushPressedClass() {
    const pressed = this.pointerPushHeld || this.mousePushHeld || this._isKeyPushHeld();
    this.pushBtnEl?.classList.toggle('is-pressed', pressed);
  }

  _syncPullPressedClass() {
    const pressed = this.pointerPullHeld || this.mouseRightHeld || this._isKeyPullHeld();
    this.pullBtnEl?.classList.toggle('is-pressed', pressed);
  }

  _isEditableTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || Boolean(target.isContentEditable);
  }

  _safeReleasePointerCapture(el, pointerId) {
    if (!el || pointerId === null || pointerId === undefined) return;
    try {
      if (typeof el.hasPointerCapture === 'function') {
        if (el.hasPointerCapture(pointerId)) {
          el.releasePointerCapture?.(pointerId);
        }
      } else if (typeof el.releasePointerCapture === 'function') {
        el.releasePointerCapture(pointerId);
      }
    } catch {
      // 既に解放済み・非対応環境は無視
    }
  }

  _refreshStickOrigin() {
    if (!this.padEl) return;
    const rect = this.padEl.getBoundingClientRect();
    this.stickOrigin = {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
  }

  _endPush() {
    const prevPointerId = this.pushPointerId;
    this.pushPointerId = null;
    this.pushPointerType = null;
    this._pushDownTimeStamp = null;
    this.pointerPushHeld = false;
    this._syncPushPressedClass();
    if (prevPointerId !== null) {
      this._safeReleasePointerCapture(this.pushBtnEl, prevPointerId);
    }
  }

  _endPull() {
    const prevPointerId = this.pullPointerId;
    this.pullPointerId = null;
    this.pullPointerType = null;
    this._pullDownTimeStamp = null;
    this.pointerPullHeld = false;
    this._syncPullPressedClass();
    if (prevPointerId !== null) {
      this._safeReleasePointerCapture(this.pullBtnEl, prevPointerId);
    }
  }

  _handleMouseRightPress() {
    if (this.mouseRightHeld) return;
    this.mouseRightHeld = true;
    this.pullQueued = true;
    this._syncPullPressedClass();
  }

  _handleMouseRightRelease() {
    if (!this.mouseRightHeld) return;
    this.mouseRightHeld = false;
    this._syncPullPressedClass();
  }

  _bindEvents() {
    // --- ゲーム画面全体でテキスト選択・長押しメニュー・右クリックメニュー・ピンチ拡大を抑止 ---
    const preventDefault = (e) => e.preventDefault();
    const preventNonInputDefault = (e) => {
      if (this._isEditableTarget(e.target)) return;
      e.preventDefault();
    };
    document.addEventListener('selectstart', preventNonInputDefault);
    document.addEventListener('contextmenu', preventNonInputDefault);
    document.addEventListener('gesturestart', preventDefault, { passive: false });
    document.addEventListener('gesturechange', preventDefault, { passive: false });
    document.addEventListener('gestureend', preventDefault, { passive: false });

    // iOS Safari の長押し拡大（ルーペ）は touchstart のデフォルト動作起点のため、
    // Pointer Events で扱う操作要素に対してのみ passive: false で preventDefault する。
    // （オーバーレイの通常クリックボタンは click を壊さないよう対象外にする）
    const guardTouchControl = (el) => {
      if (!el) return;
      el.addEventListener('touchstart', preventDefault, { passive: false });
      el.addEventListener('touchmove', preventDefault, { passive: false });
      el.addEventListener('touchend', preventDefault, { passive: false });
      el.addEventListener('touchcancel', preventDefault, { passive: false });
    };
    guardTouchControl(this.canvasEl);
    guardTouchControl(this.padEl);
    guardTouchControl(this.pushBtnEl);
    guardTouchControl(this.pullBtnEl);

    // --- PCマウス操作（キャンバス上：左クリック＝押し／長押し溜め、右クリック＝引き）---
    // スライドパッドや各ボタン上のクリックは該当要素で受け取るため、キャンバス直撃時のみ発火する。
    if (this.canvasEl) {
      this.canvasEl.addEventListener('contextmenu', preventDefault);

      this.canvasEl.addEventListener('pointerdown', (e) => {
        if (!this.enabled || e.pointerType !== 'mouse') return;
        if (e.button === 0) {
          e.preventDefault();
          this.onUnlockAudio?.();
          this.mousePushHeld = true;
          this._syncPushPressedClass();
        } else if (e.button === 2) {
          e.preventDefault();
          this.onUnlockAudio?.();
          this._handleMouseRightPress();
        }
      });

      // 左クリック押し続け中に右クリックを同時押し（コード入力）した場合にも対応
      this.canvasEl.addEventListener('pointermove', (e) => {
        if (e.pointerType !== 'mouse') return;
        if (!this.enabled) return;
        if (typeof e.buttons === 'number') {
          if ((e.buttons & 2) !== 0 && !this.mouseRightHeld) {
            this.onUnlockAudio?.();
            this._handleMouseRightPress();
          } else if ((e.buttons & 2) === 0 && this.mouseRightHeld) {
            this._handleMouseRightRelease();
          }
          if ((e.buttons & 1) === 0 && this.mousePushHeld) {
            this.mousePushHeld = false;
            this._syncPushPressedClass();
          }
        }
      });
    }

    // キャンバス外でマウスボタンを離しても押しっぱなしにならないよう window で解放を検知
    const releaseCanvasMouse = (e) => {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      const buttons = typeof e.buttons === 'number' ? e.buttons : null;
      if (this.mousePushHeld && (e.button === 0 || (buttons !== null && (buttons & 1) === 0))) {
        this.mousePushHeld = false;
        this._syncPushPressedClass();
      }
      if (this.mouseRightHeld && (e.button === 2 || (buttons !== null && (buttons & 2) === 0))) {
        this._handleMouseRightRelease();
      }
    };
    window.addEventListener('pointerup', releaseCanvasMouse);
    window.addEventListener('pointercancel', releaseCanvasMouse);

    // --- スライドパッド（タッチ＋マウス左ドラッグ）---
    if (this.padEl) {
      let lastStickMoveEvent = null;

      this.padEl.addEventListener('pointerdown', (e) => {
        if (!this.enabled) return;
        if (e.pointerType === 'mouse' && e.button !== 0) {
          // スライドパッド上での右クリックは誤操作を防ぎつつ引き技として受付
          if (e.button === 2) {
            e.preventDefault();
            this.onUnlockAudio?.();
            this._handleMouseRightPress();
          }
          return;
        }
        e.preventDefault();
        this.onUnlockAudio?.();
        // マルチタッチ時：すでに別の指（pointerId）がパッド操作中なら上書きせず無視
        if (this.stickPointerId !== null && this.stickPointerId !== e.pointerId) return;
        this.stickPointerId = e.pointerId;
        this.stickPointerType = e.pointerType || '';
        this._stickDownTimeStamp = typeof e.timeStamp === 'number' ? e.timeStamp : null;
        try {
          this.padEl.setPointerCapture?.(e.pointerId);
        } catch {
          // キャプチャ不可環境でも window リスナーで追従・終了を担保
        }
        this._refreshStickOrigin();
        this.padEl.classList.add('is-active');
        this._updateStickFromPoint(e.clientX, e.clientY);
      });

      const moveStick = (e) => {
        if (this.stickPointerId === null || e.pointerId !== this.stickPointerId) return;
        if (e === lastStickMoveEvent) return;
        lastStickMoveEvent = e;
        if (!this.enabled) {
          this.resetPad();
          return;
        }
        // マウス左ドラッグ中に画面外で離して戻ってきた場合の取りこぼし対策
        if (e.pointerType === 'mouse' && typeof e.buttons === 'number' && (e.buttons & 1) === 0) {
          this.resetPad();
          return;
        }
        if (typeof e.preventDefault === 'function' && e.cancelable !== false) {
          e.preventDefault();
        }
        this._updateStickFromPoint(e.clientX, e.clientY);
        // マウスでスライドパッドをドラッグしながら右クリックで引き技を出せるようにする
        if (e.pointerType === 'mouse' && typeof e.buttons === 'number') {
          if ((e.buttons & 2) !== 0 && !this.mouseRightHeld) {
            this._handleMouseRightPress();
          } else if ((e.buttons & 2) === 0 && this.mouseRightHeld) {
            this._handleMouseRightRelease();
          }
        }
      };

      const endStick = (e) => {
        if (this.stickPointerId === null || e.pointerId !== this.stickPointerId) return;
        if (typeof e.preventDefault === 'function' && e.cancelable !== false) {
          e.preventDefault();
        }
        this.resetPad();
      };

      const onPadLostPointerCapture = (e) => {
        if (this.stickPointerId === null) return;
        if (e.pointerId !== undefined && e.pointerId !== this.stickPointerId) return;
        this.resetPad();
      };

      this.padEl.addEventListener('pointermove', moveStick);
      this.padEl.addEventListener('pointerup', endStick);
      this.padEl.addEventListener('pointercancel', endStick);
      this.padEl.addEventListener('lostpointercapture', onPadLostPointerCapture);

      // キャプチャ失敗・パッド外／画面外での離脱でも確実に追従・終了する
      window.addEventListener('pointermove', moveStick);
      window.addEventListener('pointerup', endStick);
      window.addEventListener('pointercancel', endStick);
    }

    // --- 「押す」ボタン（タップ／マウス左クリックで通常押し・長押しで溜め押し）---
    if (this.pushBtnEl) {
      this.pushBtnEl.addEventListener('pointerdown', (e) => {
        if (!this.enabled) return;
        if (e.pointerType === 'mouse' && e.button !== 0) {
          if (e.button === 2) {
            e.preventDefault();
            this.onUnlockAudio?.();
            this._handleMouseRightPress();
          }
          return;
        }
        e.preventDefault();
        this.onUnlockAudio?.();
        if (this.pushPointerId !== null && this.pushPointerId !== e.pointerId) return;
        this.pushPointerId = e.pointerId;
        this.pushPointerType = e.pointerType || '';
        this._pushDownTimeStamp = typeof e.timeStamp === 'number' ? e.timeStamp : null;
        try {
          this.pushBtnEl.setPointerCapture?.(e.pointerId);
        } catch {
          // 一部ブラウザでキャプチャ不可の場合は無視
        }
        this.pointerPushHeld = true;
        this._syncPushPressedClass();
      });

      const endPush = (e) => {
        if (this.pushPointerId === null || e.pointerId !== this.pushPointerId) return;
        if (typeof e.preventDefault === 'function' && e.cancelable !== false) {
          e.preventDefault();
        }
        this._endPush();
      };

      const onPushLostPointerCapture = (e) => {
        if (this.pushPointerId === null) return;
        if (e.pointerId !== undefined && e.pointerId !== this.pushPointerId) return;
        this._endPush();
      };

      this.pushBtnEl.addEventListener('pointerup', endPush);
      this.pushBtnEl.addEventListener('pointercancel', endPush);
      this.pushBtnEl.addEventListener('lostpointercapture', onPushLostPointerCapture);
      window.addEventListener('pointerup', endPush);
      window.addEventListener('pointercancel', endPush);
    }

    // --- 「引く」ボタン（カウンター）---
    if (this.pullBtnEl) {
      this.pullBtnEl.addEventListener('pointerdown', (e) => {
        if (!this.enabled) return;
        if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
        e.preventDefault();
        this.onUnlockAudio?.();
        if (this.pullPointerId !== null && this.pullPointerId !== e.pointerId) return;
        this.pullPointerId = e.pointerId;
        this.pullPointerType = e.pointerType || '';
        this._pullDownTimeStamp = typeof e.timeStamp === 'number' ? e.timeStamp : null;
        try {
          this.pullBtnEl.setPointerCapture?.(e.pointerId);
        } catch {
          // 一部ブラウザでキャプチャ不可の場合は無視
        }
        this.pullQueued = true;
        this.pointerPullHeld = true;
        this._syncPullPressedClass();
      });

      const endPull = (e) => {
        if (this.pullPointerId === null || e.pointerId !== this.pullPointerId) return;
        this._endPull();
      };

      const onPullLostPointerCapture = (e) => {
        if (this.pullPointerId === null) return;
        if (e.pointerId !== undefined && e.pointerId !== this.pullPointerId) return;
        this._endPull();
      };

      this.pullBtnEl.addEventListener('pointerup', endPull);
      this.pullBtnEl.addEventListener('pointercancel', endPull);
      this.pullBtnEl.addEventListener('lostpointercapture', onPullLostPointerCapture);
      window.addEventListener('pointerup', endPull);
      window.addEventListener('pointercancel', endPull);
    }

    // --- モバイルブラウザ向けフェイルセーフ ---
    // iOS Safari / Android Chrome 等で pointerup / pointercancel が取りこぼされても、
    // 画面上の接触指が0本になった時点でタッチ由来の操作を必ず解放する。
    const releaseStaleTouchesIfEmpty = (e) => {
      if (!e.touches || e.touches.length > 0) return;
      if (this.stickPointerId !== null && this.stickPointerType === 'touch') {
        this.resetPad();
      }
      if (this.pushPointerId !== null && this.pushPointerType === 'touch') {
        this._endPush();
      }
      if (this.pullPointerId !== null && this.pullPointerType === 'touch') {
        this._endPull();
      }
    };
    window.addEventListener('touchend', releaseStaleTouchesIfEmpty, { passive: true });
    window.addEventListener('touchcancel', releaseStaleTouchesIfEmpty, { passive: true });

    // OSジェスチャ等で touchend すら取りこぼされ、次に1本指で触れ直した場合の復旧
    window.addEventListener(
      'touchstart',
      (e) => {
        if (!e.touches || e.touches.length !== 1) return;
        const ts = typeof e.timeStamp === 'number' ? e.timeStamp : null;
        if (
          this.stickPointerId !== null &&
          this.stickPointerType === 'touch' &&
          ts !== null &&
          this._stickDownTimeStamp !== null &&
          ts - this._stickDownTimeStamp > 50
        ) {
          this.resetPad();
        }
        if (
          this.pushPointerId !== null &&
          this.pushPointerType === 'touch' &&
          ts !== null &&
          this._pushDownTimeStamp !== null &&
          ts - this._pushDownTimeStamp > 50
        ) {
          this._endPush();
        }
        if (
          this.pullPointerId !== null &&
          this.pullPointerType === 'touch' &&
          ts !== null &&
          this._pullDownTimeStamp !== null &&
          ts - this._pullDownTimeStamp > 50
        ) {
          this._endPull();
        }
      },
      { passive: true }
    );

    // --- キーボード操作 ---
    window.addEventListener('keydown', (e) => {
      if (this._isEditableTarget(e.target) || this._isEditableTarget(document.activeElement)) {
        return;
      }
      if (e.code === 'KeyV' && !e.repeat) {
        this.onToggleCamera?.();
        return;
      }
      if (!this.enabled) return;

      const gameKeys = [
        'KeyW', 'KeyA', 'KeyS', 'KeyD',
        'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
        'Space', 'KeyJ', 'KeyZ',
        'ShiftLeft', 'ShiftRight', 'KeyK', 'KeyX',
      ];
      if (gameKeys.includes(e.code)) {
        e.preventDefault();
        this.onUnlockAudio?.();
      }

      if (!e.repeat && (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyK' || e.code === 'KeyX')) {
        this.pullQueued = true;
      }

      this.keys.add(e.code);
      this._syncPushPressedClass();
      this._syncPullPressedClass();
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      this._syncPushPressedClass();
      this._syncPullPressedClass();
    });

    window.addEventListener('resize', () => {
      if (this.stickPointerId !== null) {
        this._refreshStickOrigin();
      }
    });

    window.addEventListener('blur', () => {
      this.resetState();
    });
    window.addEventListener('pagehide', () => {
      this.resetState();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.resetState();
      }
    });
  }

  _updateStickFromPoint(clientX, clientY) {
    const maxR = this.params.input.stickMaxRadiusPx;
    const dx = clientX - this.stickOrigin.x;
    const dy = clientY - this.stickOrigin.y;
    const dist = Math.hypot(dx, dy);
    const clampedDist = Math.min(dist, maxR);
    const angle = Math.atan2(dy, dx);

    const nx = dist > 0 ? (Math.cos(angle) * clampedDist) / maxR : 0;
    // 画面上方向（dy < 0）を前傾（stickY = +1）に変換
    const ny = dist > 0 ? -(Math.sin(angle) * clampedDist) / maxR : 0;

    this.pointerStickX = clamp(nx, -1, 1);
    this.pointerStickY = clamp(ny, -1, 1);
    this._renderKnob(this.pointerStickX, this.pointerStickY);
  }

  _renderKnob(nx, ny) {
    if (!this.knobEl) return;
    const maxR = this.params.input.stickMaxRadiusPx * 0.72;
    const tx = nx * maxR;
    const ty = -ny * maxR;
    this.knobEl.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
  }
}
