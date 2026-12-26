import * as THREE from 'three';
import { GAME_PARAMS } from '../config/params.js';
import { CAMERA_MODE, FIGHTER_STATE, MATCH_PHASE } from '../game/constants.js';

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * カメラコントローラ
 * - デフォルトは一人称視点（FIRST_PERSON）、試合中に斜め上視点（OVERHEAD）へ滑らかに切替可能
 * - タイトル時は土俵をゆっくり見渡すライブカメラ
 * - 一人称視点でやられた（倒れた）時は、押された方向へカメラが傾いて倒れ込む演出を行う
 * - ヒット時のシェイク＆芯ヒット時の一瞬のズームパンチを演出
 */
export class CameraRig {
  constructor(camera, params = GAME_PARAMS) {
    this.camera = camera;
    this.params = params;
    this.mode = CAMERA_MODE.FIRST_PERSON;

    this.currentPos = new THREE.Vector3(...params.camera.firstPerson.position);
    this.currentLook = new THREE.Vector3(...params.camera.firstPerson.lookAt);
    this.currentUp = new THREE.Vector3(0, 1, 0);

    this.targetPos = this.currentPos.clone();
    this.targetLook = this.currentLook.clone();
    this.targetUp = new THREE.Vector3(0, 1, 0);

    this.shakeIntensity = 0;
    this.punchFov = 0;
    this.titleAngle = 0.55;
  }

  setMode(mode) {
    if (mode === CAMERA_MODE.FIRST_PERSON || mode === CAMERA_MODE.OVERHEAD) {
      this.mode = mode;
    }
  }

  toggleMode() {
    this.mode =
      this.mode === CAMERA_MODE.OVERHEAD ? CAMERA_MODE.FIRST_PERSON : CAMERA_MODE.OVERHEAD;
    return this.mode;
  }

  addShake(amount, punchFov = 0) {
    this.shakeIntensity = Math.min(0.42, Math.max(this.shakeIntensity, amount));
    if (punchFov !== 0) {
      this.punchFov = punchFov;
    }
  }

  update(state, dt) {
    const camP = this.params.camera;

    if (!state || state.phase === MATCH_PHASE.TITLE) {
      // タイトル画面：土俵を優雅に見渡すオービット
      this.titleAngle += dt * 0.22;
      const radius = 4.15;
      this.targetPos.set(
        Math.sin(this.titleAngle) * radius,
        2.55,
        Math.cos(this.titleAngle) * radius
      );
      this.targetLook.set(0, 1.05, 0);
      this.targetUp.set(0, 1, 0);
      this._applySmooth(dt, 4.0, 44);
      return;
    }

    const p1 = state.fighters[0];
    const p2 = state.fighters[1];
    // スマホ縦画面（aspect < 1）では横視野が狭くなるため、距離とFOVを自動補正する
    const aspect = this.camera.aspect || 1;
    const portraitFactor = aspect < 0.95 ? Math.min(1, (0.95 - aspect) / 0.5) : 0;

    if (this.mode === CAMERA_MODE.FIRST_PERSON) {
      const fp = camP.firstPerson;
      const extraZ = portraitFactor * 0.22;

      // 自分がやられて倒れる時：押された方向に合わせてカメラが傾き倒れ込む！
      const isPlayerFalling =
        p1.state === FIGHTER_STATE.FALLING || p1.fallProgress > 0.001;

      if (isPlayerFalling) {
        this._updateFirstPersonFallCamera(p1, fp, extraZ, portraitFactor, dt);
        return;
      }

      // 通常の一人称視点：プレイヤーの重心・バランスを酔わない範囲で繊細に反映
      const leanZ = -p1.leanForward * 0.14;
      const leanY = -Math.abs(p1.leanForward) * 0.05 - (1 - p1.balance / 100) * 0.08;
      const shiftX = p1.visualRoll * 0.14;

      this.targetPos.set(
        fp.position[0] + shiftX,
        fp.position[1] + leanY,
        fp.position[2] + leanZ + extraZ
      );
      this.targetLook.set(
        fp.lookAt[0] + p1.aimAngle * 0.22,
        fp.lookAt[1] - p2.fallProgress * 0.55,
        fp.lookAt[2]
      );
      // 通常の傾きはほんのりロールに反映（被弾ぐらつきの臨場感、酔わない極小範囲）
      const subtleRoll = p1.visualRoll * 0.07;
      this.targetUp.set(Math.sin(subtleRoll), Math.cos(subtleRoll), 0).normalize();
      this._applySmooth(dt, camP.transitionSpeed, fp.fov + portraitFactor * 14);
    } else {
      const ov = camP.overhead;
      // 斜め俯瞰：両力士の構えと傾きが最も見やすい角度（縦画面は少し引いて全景を収める）
      const distScale = 1 + portraitFactor * 0.44;
      this.targetPos.set(
        ov.position[0] * distScale + p1.aimAngle * 0.12,
        ov.position[1] * (1 + portraitFactor * 0.22),
        ov.position[2] * distScale
      );
      this.targetLook.set(
        ov.lookAt[0],
        ov.lookAt[1] - Math.max(p1.fallProgress, p2.fallProgress) * 0.25,
        ov.lookAt[2]
      );
      this.targetUp.set(0, 1, 0);
      this._applySmooth(dt, camP.transitionSpeed, ov.fov + portraitFactor * 8);
    }
  }

  /**
   * 敗北転倒時の一人称カメラ演出
   * - 後方へ押されて倒れた時（fallDirection >= 0）：押された横方向へ傾きながら後ろへ倒れ、屋根を見上げる
   * - 引き技で前のめりに倒れた時（fallDirection < 0）：斜め前へつんのめって土俵に視線が落ちる
   */
  _updateFirstPersonFallCamera(p1, fp, extraZ, portraitFactor, dt) {
    const t = Math.min(1, p1.fallProgress);
    // 重力で加速して倒れ込み、t=0.72付近で土俵へドスンと着地するカーブ
    const impactT = 0.72;
    const fallEase = t < impactT ? Math.pow(t / impactT, 1.85) : 1;
    const postT = Math.max(0, t - impactT);
    const bounce =
      postT > 0 ? Math.sin(postT * 26) * Math.exp(-postT * 9.5) * 0.085 : 0;

    // 押された横方向（staggerDirX）に合わせて傾く。ほぼ正面なら体勢の傾き側へ倒れる
    const rawDir =
      Math.abs(p1.staggerDirX) > 0.08
        ? p1.staggerDirX
        : p1.visualRoll >= 0
          ? 0.45
          : -0.45;
    const sideSign = rawDir >= 0 ? 1 : -1;
    const sideMag = Math.min(1, 0.48 + Math.abs(rawDir) * 0.52);

    const dropY = fp.fallDropHeight ?? 0.26;
    const maxRoll = fp.fallMaxRollRad ?? 0.96;

    if (p1.fallDirection >= 0) {
      // 後方へ押されて仰向け・斜め後ろに倒れる
      const backDist = fp.fallBackDistance ?? 1.08;
      const lookUp = fp.fallLookUpOffset ?? 2.35;

      this.targetPos.set(
        fp.position[0] + p1.visualRoll * 0.14 + sideSign * sideMag * 0.72 * fallEase,
        lerp(fp.position[1], dropY, fallEase) + Math.abs(bounce),
        fp.position[2] + extraZ + backDist * fallEase
      );
      this.targetLook.set(
        fp.lookAt[0] + sideSign * sideMag * 1.15 * fallEase,
        fp.lookAt[1] + lookUp * fallEase + bounce * 1.6,
        fp.lookAt[2] + 0.55 * fallEase
      );

      const rollAngle = sideSign * sideMag * maxRoll * fallEase;
      this.targetUp.set(Math.sin(rollAngle), Math.cos(rollAngle), 0).normalize();
    } else {
      // 引き技カウンターで前のめりに土俵へつんのめる
      const fwdDist = fp.fallForwardDistance ?? 0.68;

      this.targetPos.set(
        fp.position[0] + sideSign * sideMag * 0.48 * fallEase,
        lerp(fp.position[1], dropY, fallEase) + Math.abs(bounce),
        fp.position[2] + extraZ - fwdDist * fallEase
      );
      this.targetLook.set(
        fp.lookAt[0] + sideSign * sideMag * 0.65 * fallEase,
        lerp(fp.lookAt[1], 0.12, fallEase) + bounce,
        fp.lookAt[2] - 0.18 * fallEase
      );

      const rollAngle = sideSign * sideMag * (maxRoll * 0.75) * fallEase;
      this.targetUp.set(Math.sin(rollAngle), Math.cos(rollAngle), 0).normalize();
    }

    this._applySmooth(dt, 13.0, fp.fov + portraitFactor * 14 + fallEase * 5);
  }

  _applySmooth(dt, speed, baseFov) {
    const t = Math.min(1, dt * speed);
    this.currentPos.lerp(this.targetPos, t);
    this.currentLook.lerp(this.targetLook, t);
    this.currentUp.lerp(this.targetUp, t).normalize();

    // シェイク＆FOVパンチ減衰
    this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 1.65);
    this.punchFov = lerp(this.punchFov, 0, Math.min(1, dt * 11));

    const sx = (Math.random() * 2 - 1) * this.shakeIntensity;
    const sy = (Math.random() * 2 - 1) * this.shakeIntensity * 0.7;

    this.camera.up.copy(this.currentUp);
    this.camera.position.set(
      this.currentPos.x + sx,
      this.currentPos.y + sy,
      this.currentPos.z
    );
    this.camera.lookAt(
      this.currentLook.x + sx * 0.35,
      this.currentLook.y + sy * 0.35,
      this.currentLook.z
    );

    const nextFov = baseFov + this.punchFov;
    if (Math.abs(this.camera.fov - nextFov) > 0.05) {
      this.camera.fov = lerp(this.camera.fov, nextFov, Math.min(1, dt * 10));
      this.camera.updateProjectionMatrix();
    }
  }
}
