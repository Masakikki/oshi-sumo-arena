import * as THREE from 'three';
import { FIGHTER_STATE } from '../game/constants.js';

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * 3D力士モデル＆アニメーションコントローラ
 *
 * - ローカル -Z 方向が正面（相手側）
 * - 体の左右傾き・肩の偏り・重心の揺れで「芯（コア）」をマーカー無しで視覚的に表現する
 * - 一人称視点時はプレイヤー本人の頭部・胴体を隠し、両腕・手のひらのみを表示する
 */
export class WrestlerRig {
  constructor({ mawashiColor, trimColor, skinColor, isPlayer = false }) {
    this.isPlayer = isPlayer;
    this.root = new THREE.Group();

    // 共有マテリアル（溜め・被弾時の発光演出用に個別生成）
    this.skinMat = new THREE.MeshStandardMaterial({
      color: skinColor,
      roughness: 0.62,
      metalness: 0.04,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0,
    });
    this.mawashiMat = new THREE.MeshStandardMaterial({
      color: mawashiColor,
      roughness: 0.48,
      metalness: 0.14,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0,
    });
    this.trimMat = new THREE.MeshStandardMaterial({
      color: trimColor,
      roughness: 0.35,
      metalness: 0.35,
    });
    this.hairMat = new THREE.MeshStandardMaterial({
      color: 0x16141a,
      roughness: 0.35,
      metalness: 0.15,
    });
    this.palmGlowMat = new THREE.MeshStandardMaterial({
      color: skinColor,
      roughness: 0.55,
      metalness: 0.05,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0,
    });

    this.bodyMeshes = [];
    this.armMeshes = [];

    // 転倒・腰落としの基準ピボット
    this.fallPivot = new THREE.Group();
    this.root.add(this.fallPivot);

    // 下半身（四股・踏ん張り）
    this.hipsPivot = new THREE.Group();
    this.hipsPivot.position.set(0, 0.72, 0);
    this.fallPivot.add(this.hipsPivot);

    this._buildLowerBody();

    // 上半身（傾き・重心・芯の表現の主役）
    this.torsoPivot = new THREE.Group();
    this.torsoPivot.position.set(0, 0.12, 0);
    this.hipsPivot.add(this.torsoPivot);

    this._buildTorsoAndHead();
    this._buildArms();

    // 足元の気合いリング（溜め時のみうっすら表示。芯マーカーではない！）
    const ringGeo = new THREE.RingGeometry(0.56, 0.72, 32);
    this.chargeRingMat = new THREE.MeshBasicMaterial({
      color: 0xff5a2a,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.chargeRing = new THREE.Mesh(ringGeo, this.chargeRingMat);
    this.chargeRing.rotation.x = -Math.PI / 2;
    this.chargeRing.position.y = 0.025;
    this.root.add(this.chargeRing);

    this.breathTime = Math.random() * Math.PI * 2;
    this.firstPersonHidden = false;
  }

  _addShadow(mesh, isArm = false) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (isArm) {
      this.armMeshes.push(mesh);
    } else {
      this.bodyMeshes.push(mesh);
    }
    return mesh;
  }

  _buildLowerBody() {
    // 廻し（腰回り）
    const mawashiBelt = this._addShadow(
      new THREE.Mesh(new THREE.CylinderGeometry(0.41, 0.44, 0.28, 20), this.mawashiMat)
    );
    mawashiBelt.position.set(0, 0.02, 0);
    this.hipsPivot.add(mawashiBelt);

    // 廻しの下がり（前垂れアクセント）
    for (let i = -2; i <= 2; i++) {
      const sagari = this._addShadow(
        new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.018, 0.24, 8), this.trimMat)
      );
      sagari.position.set(i * 0.07, -0.14, -0.39);
      sagari.rotation.x = -0.16;
      this.hipsPivot.add(sagari);
    }

    // 廻しの結び目（背面）
    const knot = this._addShadow(
      new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.16), this.mawashiMat)
    );
    knot.position.set(0, 0.0, 0.42);
    this.hipsPivot.add(knot);

    // 左右の脚（どっしり開いた相撲立ち）
    this.leftLeg = this._createLeg(-1);
    this.rightLeg = this._createLeg(+1);
    this.hipsPivot.add(this.leftLeg, this.rightLeg);
  }

  _createLeg(side) {
    const legGroup = new THREE.Group();
    legGroup.position.set(side * 0.27, -0.06, 0);

    const thigh = this._addShadow(
      new THREE.Mesh(new THREE.CapsuleGeometry(0.155, 0.24, 8, 14), this.skinMat)
    );
    thigh.position.set(side * 0.06, -0.18, -0.04);
    thigh.rotation.z = side * 0.24;
    thigh.rotation.x = -0.18;
    legGroup.add(thigh);

    const calf = this._addShadow(
      new THREE.Mesh(new THREE.CapsuleGeometry(0.115, 0.24, 8, 12), this.skinMat)
    );
    calf.position.set(side * 0.12, -0.45, 0.02);
    calf.rotation.z = -side * 0.05;
    legGroup.add(calf);

    const foot = this._addShadow(
      new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.09, 0.30), this.skinMat)
    );
    foot.position.set(side * 0.13, -0.62, -0.05);
    foot.rotation.y = -side * 0.25;
    legGroup.add(foot);

    return legGroup;
  }

  _buildTorsoAndHead() {
    // どっしりした腹部・胸郭
    const belly = this._addShadow(
      new THREE.Mesh(new THREE.SphereGeometry(0.45, 22, 18), this.skinMat)
    );
    belly.scale.set(1.06, 0.94, 0.96);
    belly.position.set(0, 0.24, -0.02);
    this.torsoPivot.add(belly);

    const chest = this._addShadow(
      new THREE.Mesh(new THREE.SphereGeometry(0.42, 22, 18), this.skinMat)
    );
    chest.scale.set(1.16, 0.88, 0.86);
    chest.position.set(0, 0.56, -0.01);
    this.torsoPivot.add(chest);

    // 胸板アクセント（左右の大胸筋シルエットで体の傾き・向きが読みやすい）
    for (const side of [-1, 1]) {
      const pec = this._addShadow(
        new THREE.Mesh(new THREE.SphereGeometry(0.20, 14, 12), this.skinMat)
      );
      pec.scale.set(1.1, 0.82, 0.72);
      pec.position.set(side * 0.19, 0.56, -0.25);
      this.torsoPivot.add(pec);
    }

    // 肩のライン（左右傾き・予備動作がとても見やすくなる）
    for (const side of [-1, 1]) {
      const shoulderCap = this._addShadow(
        new THREE.Mesh(new THREE.SphereGeometry(0.18, 14, 12), this.skinMat)
      );
      shoulderCap.position.set(side * 0.48, 0.68, 0);
      this.torsoPivot.add(shoulderCap);
    }

    // 首・頭・髷（大銀杏）
    this.headPivot = new THREE.Group();
    this.headPivot.position.set(0, 0.86, -0.03);
    this.torsoPivot.add(this.headPivot);

    const neck = this._addShadow(
      new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.20, 0.16, 14), this.skinMat)
    );
    neck.position.set(0, 0.04, 0);
    this.headPivot.add(neck);

    const head = this._addShadow(
      new THREE.Mesh(new THREE.SphereGeometry(0.21, 18, 16), this.skinMat)
    );
    head.scale.set(0.98, 1.06, 1.0);
    head.position.set(0, 0.22, 0);
    this.headPivot.add(head);

    // 髪（生え際〜後頭部）
    const hairCap = this._addShadow(
      new THREE.Mesh(
        new THREE.SphereGeometry(0.215, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.58),
        this.hairMat
      )
    );
    hairCap.position.set(0, 0.23, 0.02);
    hairCap.rotation.x = 0.22;
    this.headPivot.add(hairCap);

    // 髷（大銀杏：傾きの視認性をぐっと上げる和の象徴！）
    const mageBase = this._addShadow(
      new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.14, 10), this.hairMat)
    );
    mageBase.position.set(0, 0.43, 0.03);
    mageBase.rotation.x = 0.35;
    this.headPivot.add(mageBase);

    const mageTop = this._addShadow(
      new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.14, 6, 10), this.hairMat)
    );
    mageTop.position.set(0, 0.47, -0.04);
    mageTop.rotation.x = Math.PI * 0.46;
    this.headPivot.add(mageTop);

    // 精悍な眉と目（相手の視線と傾きがはっきり分かる）
    const browMat = this.hairMat;
    for (const side of [-1, 1]) {
      const brow = this._addShadow(new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.024, 0.025), browMat));
      brow.position.set(side * 0.068, 0.265, -0.195);
      brow.rotation.z = -side * 0.22;
      this.headPivot.add(brow);

      const eye = this._addShadow(new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 8), browMat));
      eye.position.set(side * 0.065, 0.23, -0.198);
      this.headPivot.add(eye);
    }

    // 頬の輪郭を引き締める鼻・口
    const nose = this._addShadow(new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8), this.skinMat));
    nose.position.set(0, 0.20, -0.21);
    this.headPivot.add(nose);
  }

  _buildArms() {
    this.leftArmPivot = this._createArm(-1);
    this.rightArmPivot = this._createArm(+1);
    this.torsoPivot.add(this.leftArmPivot, this.rightArmPivot);
  }

  _createArm(side) {
    const armPivot = new THREE.Group();
    armPivot.position.set(side * 0.50, 0.64, -0.04);

    // 上腕
    const upperArm = this._addShadow(
      new THREE.Mesh(new THREE.CapsuleGeometry(0.115, 0.28, 8, 12), this.skinMat),
      true
    );
    upperArm.position.set(0, -0.06, -0.18);
    upperArm.rotation.x = Math.PI * 0.45;
    armPivot.add(upperArm);

    // 前腕
    const foreArm = this._addShadow(
      new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.26, 8, 12), this.palmGlowMat),
      true
    );
    foreArm.position.set(-side * 0.06, -0.06, -0.44);
    foreArm.rotation.x = Math.PI * 0.48;
    foreArm.rotation.z = side * 0.16;
    armPivot.add(foreArm);

    // 大きな押し手（丸みのある自然な手のひら＋親指）
    const palm = this._addShadow(
      new THREE.Mesh(new THREE.SphereGeometry(0.128, 14, 12), this.palmGlowMat),
      true
    );
    palm.scale.set(0.88, 1.04, 0.44);
    palm.position.set(-side * 0.11, -0.04, -0.64);
    palm.rotation.y = side * 0.14;
    armPivot.add(palm);

    const thumb = this._addShadow(
      new THREE.Mesh(new THREE.CapsuleGeometry(0.032, 0.065, 6, 8), this.palmGlowMat),
      true
    );
    thumb.position.set(-side * 0.19, 0.01, -0.62);
    thumb.rotation.z = side * 0.72;
    thumb.rotation.x = 0.2;
    armPivot.add(thumb);

    return armPivot;
  }

  /**
   * 一人称視点時のプレイヤー本体表示切替（腕・手のひらをしっかり見せて押す実感を出す）
   */
  setFirstPersonSelfView(enabled) {
    if (this.firstPersonHidden === enabled) return;
    this.firstPersonHidden = enabled;
    for (const m of this.bodyMeshes) {
      m.visible = !enabled;
    }
    for (const m of this.armMeshes) {
      m.visible = true;
      m.castShadow = !enabled;
    }
    const armScale = enabled ? 1.06 : 1.0;
    this.leftArmPivot.scale.setScalar(armScale);
    this.rightArmPivot.scale.setScalar(armScale);
  }

  /**
   * エンジン状態から3D姿勢・予備動作・傾き・エフェクトを更新
   */
  update(fighter, dt, timeSec) {
    this.breathTime += dt * 2.6;
    const breath = Math.sin(this.breathTime) * 0.018;

    const balanceLost = 1 - fighter.balance / 100;

    // 1. 転倒アニメーション
    if (fighter.state === FIGHTER_STATE.FALLING) {
      const t = Math.min(1, fighter.fallProgress);
      const easeOut = 1 - Math.pow(1 - t, 3);
      // fallDirection: +1は後方転倒(+X回転)、-1は前のめり転倒(-X回転)
      this.fallPivot.rotation.x = fighter.fallDirection * easeOut * 1.48;
      this.fallPivot.rotation.z = -fighter.facingSign * fighter.staggerDirX * easeOut * 0.45;
      this.fallPivot.position.y = -easeOut * 0.18;
      this.fallPivot.position.z = fighter.fallDirection * easeOut * 0.55;
      if (this.firstPersonHidden) {
        // 一人称で倒れる時は腕が画面中央を塞がないよう外側へ投げ出す
        this.leftArmPivot.position.set(-0.62, 0.48, -0.18);
        this.rightArmPivot.position.set(0.62, 0.48, -0.18);
      }
      this.chargeRingMat.opacity = 0;
      this._resetEmissives();
      return;
    }

    // 通常立ち位置の復帰
    this.fallPivot.rotation.x = lerp(this.fallPivot.rotation.x, 0, Math.min(1, dt * 12));
    this.fallPivot.rotation.z = lerp(this.fallPivot.rotation.z, 0, Math.min(1, dt * 12));
    this.fallPivot.position.y = lerp(this.fallPivot.position.y, 0, Math.min(1, dt * 12));
    this.fallPivot.position.z = lerp(this.fallPivot.position.z, 0, Math.min(1, dt * 12));

    // 2. 腰の高さ（溜め中はグッと腰を落とす）
    let hipY = 0.72 + breath;
    if (fighter.state === FIGHTER_STATE.CHARGING) {
      hipY -= 0.12 + fighter.chargeRatio * 0.08;
    } else if (fighter.state === FIGHTER_STATE.PUSH_STARTUP || fighter.telegraphType === 'push') {
      hipY -= 0.05;
    } else if (fighter.state === FIGHTER_STATE.PULL_ACTIVE) {
      hipY -= 0.08;
    }
    this.hipsPivot.position.y = lerp(this.hipsPivot.position.y, hipY, Math.min(1, dt * 16));

    // 3. 芯（コア）とバランス低下による体の左右傾き＆ぐらつき（マーカー無しの視覚ヒント！）
    const wobble =
      balanceLost > 0.25
        ? Math.sin(timeSec * (7.5 + balanceLost * 7)) * balanceLost * 0.075
        : 0;

    // ワールド+X方向への傾きをローカル座標系へ変換
    const localRollZ = -fighter.facingSign * (fighter.visualRoll * 0.54 + wobble);
    const localShiftX = fighter.facingSign * fighter.visualRoll * 0.22;

    // 前後傾き（重心＋バランス後傾）
    const localPitchX = -fighter.visualPitch;

    // 溜め中の細かい力み震え
    let tremorX = 0;
    let tremorZ = 0;
    if (fighter.state === FIGHTER_STATE.CHARGING) {
      const amp = 0.014 + fighter.chargeRatio * 0.022;
      tremorX = Math.sin(timeSec * 52) * amp;
      tremorZ = Math.cos(timeSec * 47) * amp;
    }

    this.torsoPivot.rotation.z = localRollZ;
    this.torsoPivot.rotation.x = localPitchX;
    this.torsoPivot.position.x = localShiftX + tremorX;
    this.torsoPivot.position.z = tremorZ;

    // 押す方向へのわずかな体のひねり（一人称・俯瞰双方で狙い方向が見える）
    const twistY = -fighter.aimAngle * 0.28;
    this.torsoPivot.rotation.y = lerp(this.torsoPivot.rotation.y, twistY, Math.min(1, dt * 14));

    // 頭は相手を睨みつつ、傾きを少し強調して見やすくする
    this.headPivot.rotation.z = localRollZ * 0.35;
    this.headPivot.rotation.x = -localPitchX * 0.4;

    // 4. 両腕アニメーション（構え・予備動作・押し・溜め・引き・空振り・のけぞり）
    this._updateArms(fighter, dt, timeSec);

    // 5. 発光・気合いリング表現（予備動作テレグラフ・溜め・被弾フラッシュ）
    this._updateVisualFeedback(fighter, timeSec);
  }

  _updateArms(fighter, dt, timeSec) {
    const f = Math.min(1, dt * 22);
    const fp = this.firstPersonHidden;
    const st = fighter.state;

    // 基本の構え（スティック方向へ両手が少し寄る）
    const aimShiftX = fighter.aimAngle * (fp ? 0.22 : 0.16);
    const leanReachZ = fp ? -fighter.leanForward * 0.12 : 0;

    let leftPos = fp
      ? { x: -0.52 + aimShiftX, y: 0.45, z: -0.38 + leanReachZ }
      : { x: -0.50 + aimShiftX, y: 0.64, z: -0.04 };
    let rightPos = fp
      ? { x: 0.52 + aimShiftX, y: 0.45, z: -0.38 + leanReachZ }
      : { x: 0.50 + aimShiftX, y: 0.64, z: -0.04 };
    let leftRot = fp
      ? { x: 0.04, y: -0.05 - fighter.aimAngle * 0.22, z: -0.08 }
      : { x: 0.05, y: -fighter.aimAngle * 0.22, z: 0.05 };
    let rightRot = fp
      ? { x: 0.04, y: 0.05 - fighter.aimAngle * 0.22, z: 0.08 }
      : { x: 0.05, y: -fighter.aimAngle * 0.22, z: -0.05 };

    if (fighter.telegraphType === 'push' || st === FIGHTER_STATE.PUSH_STARTUP) {
      // 押しの予備動作：両腕を肩幅のままグッと手前へ引き絞る（見てから引き技で合わせられる！）
      leftPos.z += fp ? 0.15 : 0.24;
      rightPos.z += fp ? 0.15 : 0.24;
      leftPos.y += fp ? -0.04 : 0.06;
      rightPos.y += fp ? -0.04 : 0.06;
      leftRot.x = fp ? 0.04 : 0.26;
      rightRot.x = fp ? 0.04 : 0.26;
    } else if (st === FIGHTER_STATE.PUSH_ACTIVE) {
      // 通常押し：肩幅を保ったまま前方へ突き出し、相手の左右の胸板をガシッと押す！
      const aimX = fighter.attackAngle * (fp ? 0.34 : 0.36);
      leftPos.x = (fp ? -0.44 : -0.34) + aimX;
      rightPos.x = (fp ? 0.44 : 0.34) + aimX;
      leftPos.y = fp ? 0.52 : 0.64;
      rightPos.y = fp ? 0.52 : 0.64;
      leftPos.z = fp ? -0.82 : -0.52;
      rightPos.z = fp ? -0.82 : -0.52;
      leftRot.x = fp ? -0.08 : -0.18;
      rightRot.x = fp ? -0.08 : -0.18;
      leftRot.y = (fp ? -0.04 : 0) - fighter.attackAngle * 0.32;
      rightRot.y = (fp ? 0.04 : 0) - fighter.attackAngle * 0.32;
    } else if (st === FIGHTER_STATE.CHARGING || fighter.telegraphType === 'charge' || st === FIGHTER_STATE.CHARGE_STARTUP) {
      // 溜め押し準備：肩幅よりやや広く低く両肘を引き、視界を塞がず力を蓄える
      const r = st === FIGHTER_STATE.CHARGING ? fighter.chargeRatio : 0.4;
      const pullBack = (fp ? 0.16 : 0.26) + r * (fp ? 0.12 : 0.20);
      leftPos.x = (fp ? -0.58 : -0.60) - r * 0.05;
      rightPos.x = (fp ? 0.58 : 0.60) + r * 0.05;
      leftPos.z += pullBack;
      rightPos.z += pullBack;
      leftPos.y -= fp ? 0.10 : 0.08;
      rightPos.y -= fp ? 0.10 : 0.08;
      leftRot.x = fp ? -0.06 : 0.35;
      rightRot.x = fp ? -0.06 : 0.35;
      leftRot.z = fp ? 0.08 : 0.22;
      rightRot.z = fp ? -0.08 : -0.22;
    } else if (st === FIGHTER_STATE.CHARGE_ACTIVE) {
      // 溜め押し発射：肩幅を保ちつつ渾身の全力突き出しで相手の胸に叩き込む！
      const aimX = fighter.attackAngle * (fp ? 0.38 : 0.42);
      leftPos.x = (fp ? -0.41 : -0.28) + aimX;
      rightPos.x = (fp ? 0.41 : 0.28) + aimX;
      leftPos.z = fp ? -0.92 : -0.68;
      rightPos.z = fp ? -0.92 : -0.68;
      leftPos.y = fp ? 0.54 : leftPos.y + 0.05;
      rightPos.y = fp ? 0.54 : rightPos.y + 0.05;
      leftRot.x = fp ? -0.12 : -0.25;
      rightRot.x = fp ? -0.12 : -0.25;
      leftRot.y = (fp ? -0.05 : 0) - fighter.attackAngle * 0.38;
      rightRot.y = (fp ? 0.05 : 0) - fighter.attackAngle * 0.38;
    } else if (st === FIGHTER_STATE.PULL_STARTUP || st === FIGHTER_STATE.PULL_ACTIVE) {
      // 引き技：両腕を素早く手前＆横に捌く
      leftPos.x = fp ? -0.62 : -0.66;
      rightPos.x = fp ? 0.62 : 0.66;
      leftPos.z = fp ? -0.06 : 0.28;
      rightPos.z = fp ? -0.06 : 0.28;
      leftPos.y -= 0.07;
      rightPos.y -= 0.07;
      leftRot.y = fp ? 0.42 : 0.55;
      rightRot.y = fp ? -0.42 : -0.55;
    } else if (st === FIGHTER_STATE.PULL_WHIFF) {
      // 空振り：大きく後ろにバランスを崩し腕が泳ぐ（一人称時はカメラ上部クリップ防止で控えめ）
      const flail = Math.sin(timeSec * 18) * 0.22;
      leftPos.x = fp ? -0.52 : -0.70;
      rightPos.x = fp ? 0.52 : 0.70;
      leftPos.z = fp ? -0.18 : leftPos.z;
      rightPos.z = fp ? -0.18 : rightPos.z;
      leftPos.y += fp ? -0.12 : 0.22;
      rightPos.y += fp ? -0.12 : 0.22;
      leftRot.z = (fp ? 0.22 : 0.65) + flail;
      rightRot.z = -(fp ? 0.22 : 0.65) - flail;
    } else if (st === FIGHTER_STATE.STAGGER) {
      // のけぞり・つんのめり（一人称時は視界を遮らないよう下に引く）
      leftPos.x = fp ? -0.50 : -0.68;
      rightPos.x = fp ? 0.50 : 0.68;
      leftPos.z = fp ? -0.20 : leftPos.z;
      rightPos.z = fp ? -0.20 : rightPos.z;
      leftPos.y += fp ? -0.15 : 0.16;
      rightPos.y += fp ? -0.15 : 0.16;
      leftRot.z = fp ? 0.20 : 0.55;
      rightRot.z = fp ? -0.20 : -0.55;
      if (!fp) {
        leftRot.x = fighter.staggerDirZ < 0 ? -0.45 : 0.45;
        rightRot.x = fighter.staggerDirZ < 0 ? -0.45 : 0.45;
      }
    }

    this.leftArmPivot.position.x = lerp(this.leftArmPivot.position.x, leftPos.x, f);
    this.leftArmPivot.position.y = lerp(this.leftArmPivot.position.y, leftPos.y, f);
    this.leftArmPivot.position.z = lerp(this.leftArmPivot.position.z, leftPos.z, f);
    this.leftArmPivot.rotation.x = lerp(this.leftArmPivot.rotation.x, leftRot.x, f);
    this.leftArmPivot.rotation.y = lerp(this.leftArmPivot.rotation.y, leftRot.y, f);
    this.leftArmPivot.rotation.z = lerp(this.leftArmPivot.rotation.z, leftRot.z, f);

    this.rightArmPivot.position.x = lerp(this.rightArmPivot.position.x, rightPos.x, f);
    this.rightArmPivot.position.y = lerp(this.rightArmPivot.position.y, rightPos.y, f);
    this.rightArmPivot.position.z = lerp(this.rightArmPivot.position.z, rightPos.z, f);
    this.rightArmPivot.rotation.x = lerp(this.rightArmPivot.rotation.x, rightRot.x, f);
    this.rightArmPivot.rotation.y = lerp(this.rightArmPivot.rotation.y, rightRot.y, f);
    this.rightArmPivot.rotation.z = lerp(this.rightArmPivot.rotation.z, rightRot.z, f);
  }

  _updateVisualFeedback(fighter, timeSec) {
    this._resetEmissives();

    // 溜め中：体が赤く力み、足元の気合いリングが広がる（無防備の合図にもなる）
    if (fighter.state === FIGHTER_STATE.CHARGING || fighter.state === FIGHTER_STATE.CHARGE_STARTUP) {
      const pulse = 0.5 + 0.5 * Math.sin(timeSec * 20);
      const strength = 0.18 + fighter.chargeRatio * 0.45 + pulse * 0.12;
      this.skinMat.emissive.setHex(0xd9381e);
      this.skinMat.emissiveIntensity = strength * 0.55;
      this.palmGlowMat.emissive.setHex(0xff6b2b);
      this.palmGlowMat.emissiveIntensity = strength * 0.9;

      this.chargeRingMat.color.setHex(fighter.chargeRatio > 0.85 ? 0xffc83d : 0xff5a2a);
      this.chargeRingMat.opacity = 0.25 + fighter.chargeRatio * 0.55;
      const scale = 0.85 + fighter.chargeRatio * 0.35 + pulse * 0.06;
      this.chargeRing.scale.set(scale, scale, 1);
    } else if (fighter.telegraphType === 'push' || fighter.state === FIGHTER_STATE.PUSH_STARTUP) {
      // 通常押し予備動作：手のひらが淡く光る（引きカウンターを狙うサイン）
      this.palmGlowMat.emissive.setHex(0xffe0a3);
      this.palmGlowMat.emissiveIntensity = 0.55;
      this.chargeRingMat.opacity = 0;
    } else if (fighter.state === FIGHTER_STATE.PULL_ACTIVE) {
      // 引き技受付中：青い捌き気配
      this.palmGlowMat.emissive.setHex(0x52c7ff);
      this.palmGlowMat.emissiveIntensity = 0.65;
      this.chargeRingMat.color.setHex(0x52c7ff);
      this.chargeRingMat.opacity = 0.32;
      this.chargeRing.scale.set(1.05, 1.05, 1);
    } else {
      this.chargeRingMat.opacity = 0;
    }

    // 被弾フラッシュ（芯ヒットは金色、通常は白朱）
    if (fighter.coreHitFlashTimer > 0) {
      this.skinMat.emissive.setHex(0xffd24c);
      this.skinMat.emissiveIntensity = Math.min(1, fighter.coreHitFlashTimer * 3.2);
    } else if (fighter.hitFlashTimer > 0) {
      this.skinMat.emissive.setHex(0xffffff);
      this.skinMat.emissiveIntensity = Math.min(0.6, fighter.hitFlashTimer * 2.5);
    }
  }

  _resetEmissives() {
    this.skinMat.emissiveIntensity = 0;
    this.palmGlowMat.emissiveIntensity = 0;
    this.mawashiMat.emissiveIntensity = 0;
  }
}
