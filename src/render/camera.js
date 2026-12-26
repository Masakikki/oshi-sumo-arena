import * as THREE from 'three';
import { GAME_PARAMS } from '../config/params.js';
import { CAMERA_MODE, MATCH_PHASE } from '../game/constants.js';

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * カメラコントローラ
 * - 一人称視点（FIRST_PERSON）と斜め上視点（OVERHEAD）を滑らかに切り替え
 * - タイトル時は土俵をゆっくり見渡すライブカメラ
 * - ヒット時のシェイク＆芯ヒット時の一瞬のズームパンチを演出
 */
export class CameraRig {
  constructor(camera, params = GAME_PARAMS) {
    this.camera = camera;
    this.params = params;
    this.mode = CAMERA_MODE.OVERHEAD;

    this.currentPos = new THREE.Vector3(...params.camera.overhead.position);
    this.currentLook = new THREE.Vector3(...params.camera.overhead.lookAt);
    this.targetPos = this.currentPos.clone();
    this.targetLook = this.currentLook.clone();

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
      // プレイヤーの重心・バランスを酔わない範囲で繊細に反映
      const leanZ = -p1.leanForward * 0.14;
      const leanY = -Math.abs(p1.leanForward) * 0.05 - (1 - p1.balance / 100) * 0.08;
      const shiftX = p1.visualRoll * 0.14;
      const extraZ = portraitFactor * 0.22;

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
      this._applySmooth(dt, camP.transitionSpeed, ov.fov + portraitFactor * 8);
    }
  }

  _applySmooth(dt, speed, baseFov) {
    const t = Math.min(1, dt * speed);
    this.currentPos.lerp(this.targetPos, t);
    this.currentLook.lerp(this.targetLook, t);

    // シェイク＆FOVパンチ減衰
    this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 1.65);
    this.punchFov = lerp(this.punchFov, 0, Math.min(1, dt * 11));

    const sx = (Math.random() * 2 - 1) * this.shakeIntensity;
    const sy = (Math.random() * 2 - 1) * this.shakeIntensity * 0.7;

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
