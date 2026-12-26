import * as THREE from 'three';
import { GAME_PARAMS } from '../config/params.js';
import { CAMERA_MODE, EVENT_TYPE, MATCH_PHASE } from '../game/constants.js';
import { WrestlerRig } from './wrestler.js';
import { CameraRig } from './camera.js';

/**
 * 土俵の土テクスチャを Canvas2D でプロシージャル生成（外部画像不要）
 */
function createDohyoClayTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // 温かみのある赤土ベース
  const grad = ctx.createRadialGradient(size / 2, size / 2, 20, size / 2, size / 2, size * 0.56);
  grad.addColorStop(0, '#d8b888');
  grad.addColorStop(0.65, '#c69f6c');
  grad.addColorStop(1, '#a98252');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // 砂粒ノイズと掃き目
  for (let i = 0; i < 6500; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = Math.random() * 1.8 + 0.4;
    ctx.fillStyle = Math.random() > 0.5 ? 'rgba(255,240,210,0.16)' : 'rgba(90,58,28,0.16)';
    ctx.fillRect(x, y, r, r);
  }

  // うっすら同心円の掃き目
  ctx.strokeStyle = 'rgba(120, 82, 42, 0.08)';
  ctx.lineWidth = 2;
  for (let rad = 32; rad < size * 0.48; rad += 18) {
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, rad, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 仕切り線（2本の白い線）
  ctx.fillStyle = 'rgba(252, 248, 240, 0.88)';
  const lineW = 84;
  const lineH = 9;
  const cx = size / 2 - lineW / 2;
  ctx.fillRect(cx, size / 2 - 42, lineW, lineH);
  ctx.fillRect(cx, size / 2 + 33, lineW, lineH);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * 俵（藁縄）のプロシージャルテクスチャ
 */
function createStrawTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#c8a86b';
  ctx.fillRect(0, 0, 256, 64);

  for (let x = 0; x < 256; x += 6) {
    ctx.fillStyle = x % 12 === 0 ? 'rgba(130, 95, 42, 0.35)' : 'rgba(248, 232, 185, 0.3)';
    ctx.fillRect(x, 0, 3, 64);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * 3Dアリーナ全体・力士・衝撃エフェクト・カメラを統括するレンダラー
 */
export class ArenaRenderer {
  constructor(canvas, params = GAME_PARAMS) {
    this.canvas = canvas;
    this.params = params;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x161312);
    this.scene.fog = new THREE.FogExp2(0x161312, 0.055);

    this.camera = new THREE.PerspectiveCamera(44, 1, 0.04, 60);
    this.cameraRig = new CameraRig(this.camera, params);

    this.effects = [];
    this.elapsedSec = 0;

    this._setupLighting();
    this._buildDohyo();
    this._buildRoofAndTassels();
    this._buildArenaBackdrop();
    this._buildWrestlers();

    this.resize();
  }

  _setupLighting() {
    // 柔らかな環境光（暗すぎず肌と傾きがしっかり読める）
    const hemi = new THREE.HemisphereLight(0xfff1dc, 0x3b2c23, 0.85);
    this.scene.add(hemi);

    // 本場所の土俵を照らすメインスポットライト（影をくっきり落とす）
    const mainLight = new THREE.DirectionalLight(0xfff4e0, 1.95);
    mainLight.position.set(3.2, 7.8, 3.8);
    mainLight.castShadow = true;
    mainLight.shadow.mapSize.set(1024, 1024);
    mainLight.shadow.camera.near = 1;
    mainLight.shadow.camera.far = 20;
    const d = 4.2;
    mainLight.shadow.camera.left = -d;
    mainLight.shadow.camera.right = d;
    mainLight.shadow.camera.top = d;
    mainLight.shadow.camera.bottom = -d;
    mainLight.shadow.bias = -0.0005;
    this.scene.add(mainLight);

    // 背面リムライト（力士の輪郭と左右の傾きを背景からクッキリ際立たせる！）
    const rimLight = new THREE.DirectionalLight(0xffcb8c, 0.85);
    rimLight.position.set(-3.5, 4.5, -4.5);
    this.scene.add(rimLight);

    // 暖色のアリーナ補助光
    const warmFill = new THREE.PointLight(0xff9e52, 0.7, 14);
    warmFill.position.set(0, 3.6, 0);
    this.scene.add(warmFill);
  }

  _buildDohyo() {
    const clayTex = createDohyoClayTexture();
    const strawTex = createStrawTexture();

    const dohyoGroup = new THREE.Group();

    // 土俵の四角い盛土（台座）
    const moundMat = new THREE.MeshStandardMaterial({
      color: 0xa67e4f,
      roughness: 0.92,
      metalness: 0.02,
    });
    const mound = new THREE.Mesh(new THREE.BoxGeometry(5.8, 0.56, 5.8), moundMat);
    mound.position.y = -0.28;
    mound.receiveShadow = true;
    dohyoGroup.add(mound);

    // 上面の土俵面
    const topMat = new THREE.MeshStandardMaterial({
      map: clayTex,
      roughness: 0.9,
      metalness: 0.02,
    });
    const topPlane = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 5.6), topMat);
    topPlane.rotation.x = -Math.PI / 2;
    topPlane.position.y = 0.004;
    topPlane.receiveShadow = true;
    dohyoGroup.add(topPlane);

    // 勝負俵（円形の藁リング）
    const strawMat = new THREE.MeshStandardMaterial({
      map: strawTex,
      roughness: 0.88,
      metalness: 0.02,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.22, 0.085, 10, 48), strawMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.055;
    ring.castShadow = true;
    ring.receiveShadow = true;
    dohyoGroup.add(ring);

    // 四隅の角俵（外周フレーム）
    const edgeLength = 5.65;
    const edgeOffsets = [
      [0, 0.04, 2.82, 0],
      [0, 0.04, -2.82, 0],
      [2.82, 0.04, 0, Math.PI / 2],
      [-2.82, 0.04, 0, Math.PI / 2],
    ];
    for (const [x, y, z, ry] of edgeOffsets) {
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, edgeLength, 10), strawMat);
      bar.rotation.z = Math.PI / 2;
      bar.rotation.y = ry;
      bar.position.set(x, y, z);
      bar.receiveShadow = true;
      dohyoGroup.add(bar);
    }

    // 周囲の床（暗い木目調アリーナフロア）
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(36, 36),
      new THREE.MeshStandardMaterial({ color: 0x1b1614, roughness: 0.9 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.56;
    floor.receiveShadow = true;
    dohyoGroup.add(floor);

    this.scene.add(dohyoGroup);
  }

  _buildRoofAndTassels() {
    // 土俵上空の吊り屋根（屋形）と四房（青・赤・白・黒）
    const roofGroup = new THREE.Group();
    roofGroup.position.y = 4.65;

    const woodMat = new THREE.MeshStandardMaterial({
      color: 0x5c3c22,
      roughness: 0.7,
      metalness: 0.08,
    });
    const roofBase = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.24, 5.6), woodMat);
    roofGroup.add(roofBase);

    // 紫の幕（水引幕）
    const curtainMat = new THREE.MeshStandardMaterial({
      color: 0x3b2247,
      roughness: 0.8,
    });
    const curtain = new THREE.Mesh(new THREE.BoxGeometry(5.72, 0.42, 5.72), curtainMat);
    curtain.position.y = -0.26;
    roofGroup.add(curtain);

    // 四房（青・赤・白・黒）
    const tasselSpecs = [
      { pos: [-2.72, -1.02, -2.72], color: 0x2e7d5b }, // 青房（緑）
      { pos: [2.72, -1.02, -2.72], color: 0xc93838 },  // 赤房
      { pos: [2.72, -1.02, 2.72], color: 0xebe6dc },   // 白房
      { pos: [-2.72, -1.02, 2.72], color: 0x242329 },  // 黒房
    ];
    for (const spec of tasselSpecs) {
      const mat = new THREE.MeshStandardMaterial({ color: spec.color, roughness: 0.65 });
      const tassel = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.16, 1.12, 12), mat);
      tassel.position.set(...spec.pos);
      roofGroup.add(tassel);
    }

    this.scene.add(roofGroup);
  }

  _buildArenaBackdrop() {
    // 周囲の桟敷席シルエット＋暖かい提灯
    const tierMat = new THREE.MeshStandardMaterial({ color: 0x231c19, roughness: 0.92 });
    for (let i = 0; i < 3; i++) {
      const radius = 8.2 + i * 2.1;
      const tier = new THREE.Mesh(
        new THREE.CylinderGeometry(radius, radius + 0.5, 0.7, 24, 1, true),
        tierMat
      );
      tier.position.y = -0.15 + i * 0.72;
      tier.material.side = THREE.BackSide;
      this.scene.add(tier);
    }

    // 提灯リング（和の雰囲気と奥行き）
    const lanternMat = new THREE.MeshBasicMaterial({ color: 0xffc67a });
    const capMat = new THREE.MeshBasicMaterial({ color: 0x231a15 });
    const lanternCount = 12;
    for (let i = 0; i < lanternCount; i++) {
      const angle = (i / lanternCount) * Math.PI * 2 + 0.25;
      const r = 7.4;
      const x = Math.cos(angle) * r;
      const z = Math.sin(angle) * r;

      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.42, 10), lanternMat);
      body.position.set(x, 3.4, z);
      this.scene.add(body);

      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.06, 10), capMat);
      cap.position.set(x, 3.62, z);
      this.scene.add(cap);
    }
  }

  _buildWrestlers() {
    // P1（東・プレイヤー）：藍色の廻し、+Z側に立ち -Z（相手）を向く
    this.p1Rig = new WrestlerRig({
      mawashiColor: 0x1d4b8c,
      trimColor: 0xd9b25f,
      skinColor: 0xe6b58f,
      isPlayer: true,
    });
    this.p1Rig.root.position.set(0, 0, 0.86);
    this.p1Rig.root.rotation.y = 0;
    this.scene.add(this.p1Rig.root);

    // P2（西・CPU）：朱色（臙脂）の廻し、-Z側に立ち +Z（プレイヤー）を向く
    this.p2Rig = new WrestlerRig({
      mawashiColor: 0xa62626,
      trimColor: 0xe5c16c,
      skinColor: 0xdeaa83,
      isPlayer: false,
    });
    this.p2Rig.root.position.set(0, 0, -0.86);
    this.p2Rig.root.rotation.y = Math.PI;
    this.scene.add(this.p2Rig.root);
  }

  setCameraMode(mode) {
    this.cameraRig.setMode(mode);
  }

  toggleCameraMode() {
    return this.cameraRig.toggleMode();
  }

  getCameraMode() {
    return this.cameraRig.mode;
  }

  /**
   * エンジンから発生したイベントに応じて3D衝撃エフェクト＆カメラシェイクを発生
   */
  handleEvents(events) {
    const fb = this.params.feedback;
    for (const ev of events) {
      switch (ev.type) {
        case EVENT_TYPE.HIT_NORMAL:
          this.cameraRig.addShake(fb.shakeNormal, -1.2);
          this._spawnImpactRing(ev.worldHitX * 0.45, 1.18, 0, 0xfff0d1, 0.9);
          this._spawnDustBurst(0, 0.25, ev.defender === 1 ? -0.8 : 0.8, 8, 0xd8ba8c);
          break;
        case EVENT_TYPE.HIT_CORE:
          this.cameraRig.addShake(fb.shakeCore, -4.5);
          this._spawnImpactRing(ev.worldHitX * 0.45, 1.22, 0, 0xffcf40, 1.85);
          this._spawnImpactRing(ev.worldHitX * 0.45, 1.22, 0, 0xffffff, 1.25);
          this._spawnDustBurst(ev.worldHitX * 0.35, 1.15, 0, 16, 0xffd766);
          this._spawnDustBurst(0, 0.2, ev.defender === 1 ? -0.85 : 0.85, 14, 0xd8ba8c);
          break;
        case EVENT_TYPE.HIT_CHARGE_BREAK:
          this.cameraRig.addShake(fb.shakeCore * 0.9, -3.5);
          this._spawnImpactRing(ev.worldHitX * 0.4, 1.15, 0, 0xff6233, 1.6);
          this._spawnDustBurst(0, 1.0, 0, 14, 0xff8a4c);
          break;
        case EVENT_TYPE.COUNTER_PULL:
          this.cameraRig.addShake(fb.shakeCounter, 3.8);
          this._spawnImpactRing(0, 1.15, 0, 0x5cd3ff, 1.75);
          this._spawnDustBurst(0, 0.9, 0, 16, 0x8be2ff);
          break;
        case EVENT_TYPE.CLASH:
          this.cameraRig.addShake(fb.shakeNormal * 1.3, -1.8);
          this._spawnImpactRing(0, 1.2, 0, 0xffffff, 1.2);
          this._spawnDustBurst(0, 1.2, 0, 10, 0xffe9b3);
          break;
        case EVENT_TYPE.FALL:
          this.cameraRig.addShake(fb.shakeFall, 2.0);
          this._spawnDustBurst(0, 0.18, ev.loser === 1 ? -1.15 : 1.15, 22, 0xd9bc8c);
          break;
      }
    }
  }

  _spawnImpactRing(x, y, z, colorHex, maxScale) {
    const geo = new THREE.RingGeometry(0.12, 0.22, 28);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.lookAt(this.camera.position);
    this.scene.add(mesh);

    this.effects.push({
      kind: 'ring',
      mesh,
      age: 0,
      life: 0.32,
      maxScale,
    });
  }

  _spawnDustBurst(x, y, z, count, colorHex) {
    const geo = new THREE.DodecahedronGeometry(0.06, 0);
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 0.85,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(
        x + (Math.random() - 0.5) * 0.35,
        y + (Math.random() - 0.5) * 0.2,
        z + (Math.random() - 0.5) * 0.35
      );
      this.scene.add(mesh);

      const angle = Math.random() * Math.PI * 2;
      const speed = 1.2 + Math.random() * 2.4;
      this.effects.push({
        kind: 'particle',
        mesh,
        vel: new THREE.Vector3(
          Math.cos(angle) * speed,
          0.9 + Math.random() * 1.9,
          Math.sin(angle) * speed
        ),
        age: 0,
        life: 0.38 + Math.random() * 0.28,
      });
    }
  }

  _updateEffects(dt) {
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      fx.age += dt;
      const t = fx.age / fx.life;
      if (t >= 1) {
        this.scene.remove(fx.mesh);
        fx.mesh.geometry.dispose();
        fx.mesh.material.dispose();
        this.effects.splice(i, 1);
        continue;
      }

      if (fx.kind === 'ring') {
        const s = 0.4 + (1 - Math.pow(1 - t, 3)) * fx.maxScale;
        fx.mesh.scale.set(s, s, 1);
        fx.mesh.material.opacity = (1 - t) * 0.9;
        fx.mesh.lookAt(this.camera.position);
      } else if (fx.kind === 'particle') {
        fx.mesh.position.addScaledVector(fx.vel, dt);
        fx.vel.y -= 4.8 * dt;
        const s = 1 - t * 0.7;
        fx.mesh.scale.set(s, s, s);
        fx.mesh.material.opacity = (1 - t) * 0.85;
      }
    }
  }

  resize() {
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  render(state, dt) {
    this.elapsedSec += dt;

    // 一人称視点（タイトル以外）の時は自分の体だけ隠し、腕を表示
    const hideSelfBody =
      state &&
      state.phase !== MATCH_PHASE.TITLE &&
      this.cameraRig.mode === CAMERA_MODE.FIRST_PERSON;
    this.p1Rig.setFirstPersonSelfView(hideSelfBody);
    this.p2Rig.setFirstPersonSelfView(false);

    if (state) {
      this.p1Rig.update(state.fighters[0], dt, this.elapsedSec);
      this.p2Rig.update(state.fighters[1], dt, this.elapsedSec);
    }

    this.cameraRig.update(state, dt);
    this._updateEffects(dt);
    this.renderer.render(this.scene, this.camera);
  }
}
