import { GAME_PARAMS } from '../config/params.js';
import { createEmptyInput } from '../game/constants.js';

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
    this.stickOrigin = { x: 0, y: 0 };
    this.pointerStickX = 0;
    this.pointerStickY = 0;

    this.pushPointerId = null;
    this.pointerPushHeld = false;
    this.pointerPullHeld = false;

    // PCマウス（キャンバス上クリック）状態
    this.mousePushHeld = false;
    this.mouseRightHeld = false;

    this.pullQueued = false;

    // キーボード状態
    this.keys = new Set();
    this.keyStickX = 0;
    this.keyStickY = 0;

    this.enabled = true;
    this._bindEvents();
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled) {
      this.resetState();
    }
  }

  resetState() {
    this.stickPointerId = null;
    this.pointerStickX = 0;
    this.pointerStickY = 0;
    this.pushPointerId = null;
    this.pointerPushHeld = false;
    this.pointerPullHeld = false;
    this.mousePushHeld = false;
    this.mouseRightHeld = false;
    this.pullQueued = false;
    this.keys.clear();
    this.keyStickX = 0;
    this.keyStickY = 0;
    this._renderKnob(0, 0);
    this.pushBtnEl?.classList.remove('is-pressed');
    this.pullBtnEl?.classList.remove('is-pressed');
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
        if (this.stickPointerId !== null) return;
        this.stickPointerId = e.pointerId;
        try {
          this.padEl.setPointerCapture(e.pointerId);
        } catch {
          // キャプチャ不可環境は無視
        }
        const rect = this.padEl.getBoundingClientRect();
        this.stickOrigin = {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        };
        this.padEl.classList.add('is-active');
        this._updateStickFromPoint(e.clientX, e.clientY);
      });

      this.padEl.addEventListener('pointermove', (e) => {
        if (e.pointerId !== this.stickPointerId) return;
        e.preventDefault();
        this._updateStickFromPoint(e.clientX, e.clientY);
        // マウスでスライドパッドをドラッグしながら右クリックで引き技を出せるようにする
        if (e.pointerType === 'mouse' && typeof e.buttons === 'number') {
          if ((e.buttons & 2) !== 0 && !this.mouseRightHeld) {
            this._handleMouseRightPress();
          } else if ((e.buttons & 2) === 0 && this.mouseRightHeld) {
            this._handleMouseRightRelease();
          }
        }
      });

      const endStick = (e) => {
        if (e.pointerId !== this.stickPointerId) return;
        e.preventDefault();
        this.stickPointerId = null;
        this.pointerStickX = 0;
        this.pointerStickY = 0;
        this.padEl.classList.remove('is-active');
        this._renderKnob(0, 0);
      };
      this.padEl.addEventListener('pointerup', endStick);
      this.padEl.addEventListener('pointercancel', endStick);
      this.padEl.addEventListener('lostpointercapture', endStick);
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
        if (this.pushPointerId !== null) return;
        this.pushPointerId = e.pointerId;
        try {
          this.pushBtnEl.setPointerCapture(e.pointerId);
        } catch {
          // 一部ブラウザでキャプチャ不可の場合は無視
        }
        this.pointerPushHeld = true;
        this._syncPushPressedClass();
      });

      const endPush = (e) => {
        if (e.pointerId !== this.pushPointerId) return;
        e.preventDefault();
        this.pushPointerId = null;
        this.pointerPushHeld = false;
        this._syncPushPressedClass();
      };
      this.pushBtnEl.addEventListener('pointerup', endPush);
      this.pushBtnEl.addEventListener('pointercancel', endPush);
      this.pushBtnEl.addEventListener('lostpointercapture', endPush);
    }

    // --- 「引く」ボタン（カウンター）---
    if (this.pullBtnEl) {
      this.pullBtnEl.addEventListener('pointerdown', (e) => {
        if (!this.enabled) return;
        if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
        e.preventDefault();
        this.onUnlockAudio?.();
        this.pullQueued = true;
        this.pointerPullHeld = true;
        this._syncPullPressedClass();
      });

      const endPull = () => {
        this.pointerPullHeld = false;
        this._syncPullPressedClass();
      };
      this.pullBtnEl.addEventListener('pointerup', endPull);
      this.pullBtnEl.addEventListener('pointercancel', endPull);
    }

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

    window.addEventListener('blur', () => {
      this.resetState();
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
