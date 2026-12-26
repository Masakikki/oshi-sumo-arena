import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PlayerInputController } from '../src/input/controller.js';
import { GAME_PARAMS } from '../src/config/params.js';

const DT = GAME_PARAMS.match.fixedTimeStep;

function createMockElement() {
  const listeners = new Map();
  const classes = new Set();
  return {
    style: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c) => classes.has(c),
    },
    addEventListener(type, cb) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(cb);
    },
    dispatch(type, event = {}) {
      let prevented = false;
      const ev = {
        preventDefault() {
          prevented = true;
        },
        ...event,
      };
      for (const cb of listeners.get(type) || []) {
        cb(ev);
      }
      return { prevented, ev };
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 120, height: 120 };
    },
    setPointerCapture() {},
  };
}

function setupControllerEnv() {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  const mockWindow = createMockElement();
  const mockDocument = createMockElement();
  mockDocument.activeElement = null;

  globalThis.window = mockWindow;
  globalThis.document = mockDocument;

  const canvasEl = createMockElement();
  const padEl = createMockElement();
  const knobEl = createMockElement();
  const pushBtnEl = createMockElement();
  const pullBtnEl = createMockElement();

  const controller = new PlayerInputController(
    { canvasEl, padEl, knobEl, pushBtnEl, pullBtnEl },
    GAME_PARAMS
  );

  const cleanup = () => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  };

  return {
    controller,
    mockWindow,
    mockDocument,
    canvasEl,
    padEl,
    pushBtnEl,
    pullBtnEl,
    cleanup,
  };
}

test('index.html で「押す」ボタンが左、「引く」ボタンが右に配置されている', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const pushIdx = html.indexOf('id="push-btn"');
  const pullIdx = html.indexOf('id="pull-btn"');
  assert.ok(pushIdx > 0 && pullIdx > 0, '押す・引くボタンが存在すること');
  assert.ok(pushIdx < pullIdx, '押すボタンが引くボタンより先（左側）に配置されていること');
});

test('PCマウス操作：キャンバス左クリックで押し・長押し溜め、右クリックで引き＆コンテキストメニュー抑止が動作する', () => {
  const env = setupControllerEnv();
  try {
    const { controller, mockWindow, mockDocument, canvasEl, pushBtnEl, pullBtnEl } = env;

    // キャンバス左クリック押し始め → pushHeld = true（長押し維持）
    const downRes = canvasEl.dispatch('pointerdown', {
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
    });
    assert.equal(downRes.prevented, true);
    assert.equal(pushBtnEl.classList.contains('is-pressed'), true);

    assert.equal(controller.sample(DT).pushHeld, true);
    assert.equal(controller.sample(DT).pushHeld, true);

    // キャンバス外（window）で左ボタンを離しても解除される
    mockWindow.dispatch('pointerup', { pointerType: 'mouse', button: 0, buttons: 0 });
    assert.equal(controller.sample(DT).pushHeld, false);
    assert.equal(pushBtnEl.classList.contains('is-pressed'), false);

    // キャンバス右クリック → pullPressed が1フレーム発火し、contextmenu が抑止される
    const rDown = canvasEl.dispatch('pointerdown', {
      pointerType: 'mouse',
      button: 2,
      buttons: 2,
    });
    assert.equal(rDown.prevented, true);
    assert.equal(pullBtnEl.classList.contains('is-pressed'), true);
    assert.equal(controller.sample(DT).pullPressed, true);
    assert.equal(controller.sample(DT).pullPressed, false);

    mockWindow.dispatch('pointerup', { pointerType: 'mouse', button: 2, buttons: 0 });
    assert.equal(pullBtnEl.classList.contains('is-pressed'), false);

    const ctxCanvas = canvasEl.dispatch('contextmenu', { target: canvasEl });
    assert.equal(ctxCanvas.prevented, true);
    const ctxDoc = mockDocument.dispatch('contextmenu', { target: canvasEl });
    assert.equal(ctxDoc.prevented, true);

    // テキスト入力欄での contextmenu は抑止しない（コピーペースト維持）
    const ctxInput = mockDocument.dispatch('contextmenu', { target: { tagName: 'INPUT' } });
    assert.equal(ctxInput.prevented, false);

    // タッチでキャンバスに触れても押しは誤発動しない
    canvasEl.dispatch('pointerdown', { pointerType: 'touch', button: 0 });
    assert.equal(controller.sample(DT).pushHeld, false);
  } finally {
    env.cleanup();
  }
});

test('マウスでのスライドパッド・ボタン操作および J/K キー割り当てと競合しない', () => {
  const env = setupControllerEnv();
  try {
    const { controller, mockWindow, padEl, pushBtnEl } = env;

    // スライドパッドを左ドラッグしても押し（pushHeld）は発動せずスティック入力のみ動く
    padEl.dispatch('pointerdown', {
      pointerType: 'mouse',
      pointerId: 1,
      button: 0,
      buttons: 1,
      clientX: 110,
      clientY: 60,
    });
    const dragSample = controller.sample(DT);
    assert.ok(dragSample.stickX > 0.5, 'スライドパッドのマウスドラッグが動作すること');
    assert.equal(dragSample.pushHeld, false, 'スライドパッドドラッグで押しが誤発動しないこと');

    // スライドパッドを右クリックしてもパッドは掴まず引き技になる
    padEl.dispatch('pointerup', { pointerType: 'mouse', pointerId: 1, button: 0, buttons: 0 });
    padEl.dispatch('pointerdown', {
      pointerType: 'mouse',
      pointerId: 2,
      button: 2,
      buttons: 2,
      clientX: 110,
      clientY: 60,
    });
    const rPadSample = controller.sample(DT);
    assert.equal(rPadSample.stickX, 0);
    assert.equal(rPadSample.pullPressed, true);
    mockWindow.dispatch('pointerup', { pointerType: 'mouse', button: 2, buttons: 0 });

    // 「押す」ボタンの左クリックは通常通り動作
    pushBtnEl.dispatch('pointerdown', { pointerType: 'mouse', pointerId: 3, button: 0, buttons: 1 });
    assert.equal(controller.sample(DT).pushHeld, true);
    pushBtnEl.dispatch('pointerup', { pointerType: 'mouse', pointerId: 3, button: 0, buttons: 0 });
    assert.equal(controller.sample(DT).pushHeld, false);

    // J / K キー割り当てが維持されていること
    mockWindow.dispatch('keydown', { code: 'KeyJ', repeat: false });
    assert.equal(controller.sample(DT).pushHeld, true);
    mockWindow.dispatch('keyup', { code: 'KeyJ' });
    assert.equal(controller.sample(DT).pushHeld, false);

    mockWindow.dispatch('keydown', { code: 'KeyK', repeat: false });
    assert.equal(controller.sample(DT).pullPressed, true);
    mockWindow.dispatch('keyup', { code: 'KeyK' });
  } finally {
    env.cleanup();
  }
});
