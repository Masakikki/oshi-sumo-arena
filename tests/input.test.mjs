import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PlayerInputController } from '../src/input/controller.js';
import { bindRoomCodeInput } from '../src/ui/roomCodeInput.js';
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

function createMockTextInput(initialValue = '') {
  const listeners = new Map();
  let currentValue = initialValue;
  const writes = [];
  const input = {
    selectionStart: initialValue.length,
    selectionEnd: initialValue.length,
    get value() {
      return currentValue;
    },
    set value(next) {
      writes.push(next);
      currentValue = String(next);
      this.selectionStart = currentValue.length;
      this.selectionEnd = currentValue.length;
    },
    // ブラウザ側のユーザー入力（IME/キーボード操作）を模倣して value を更新（アプリ書き戻し記録には含めない）
    setBrowserValue(next, caretPos = next.length) {
      currentValue = String(next);
      this.selectionStart = caretPos;
      this.selectionEnd = caretPos;
    },
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
    addEventListener(type, cb) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(cb);
    },
    removeEventListener(type, cb) {
      listeners.get(type)?.delete(cb);
    },
    dispatch(type, event = {}) {
      for (const cb of listeners.get(type) || []) {
        cb(event);
      }
    },
    writes,
  };
  return input;
}

test('index.html の #online-room-input にスマホ英字キーボード用の属性がすべて付いている', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const match = html.match(/<input\b[^>]*id="online-room-input"[^>]*>/i);
  assert.ok(match, '#online-room-input が存在すること');
  const tag = match[0];
  assert.ok(tag.includes('inputmode="latin"'), 'inputmode="latin" が設定されていること');
  assert.ok(
    tag.includes('autocapitalize="characters"'),
    'autocapitalize="characters" が設定されていること'
  );
  assert.ok(tag.includes('autocomplete="off"'), 'autocomplete="off" が設定されていること');
  assert.ok(tag.includes('autocorrect="off"'), 'autocorrect="off" が設定されていること');
  assert.ok(tag.includes('spellcheck="false"'), 'spellcheck="false" が設定されていること');
});

test('ルームコード入力：IME変換中は value を書き戻さず、compositionend 後に整形される', () => {
  const input = createMockTextInput('');
  let clearErrorCalls = 0;
  const unbind = bindRoomCodeInput(input, {
    onClearError: () => {
      clearErrorCalls += 1;
    },
  });

  try {
    // 日本語IMEで変換開始〜未確定入力（Chrome/Firefox順: compositionstart -> input -> compositionend）
    input.dispatch('compositionstart');
    input.setBrowserValue('あ');
    input.dispatch('input', { isComposing: true, inputType: 'insertCompositionText' });
    assert.equal(input.value, 'あ', '変換中は未確定文字を書き戻して破壊しないこと');
    assert.equal(input.writes.length, 0, '変換中は value への書き戻しが一切走らないこと');

    // isComposing が false 相当の古い実装でも compositionstart〜end の間は書き戻さない
    input.setBrowserValue('あ7k3');
    input.dispatch('input', { isComposing: false });
    assert.equal(input.value, 'あ7k3');
    assert.equal(input.writes.length, 0);

    // 変換候補で英数字へ確定（compositionend）
    input.setBrowserValue('a7k3m9');
    input.dispatch('compositionend');
    assert.equal(input.value, 'A7K3M9', '変換確定後に大文字英数字へ正規化されること');
    assert.deepEqual(input.writes, ['A7K3M9']);
    assert.ok(clearErrorCalls > 0, '入力時にエラー表示がクリアされること');

    // Safari順: compositionend の直後に isComposing: false の input が来ても二重書き戻し・多重入力にならない
    input.dispatch('input', { isComposing: false, inputType: 'insertFromComposition' });
    assert.equal(input.value, 'A7K3M9');
    assert.deepEqual(input.writes, ['A7K3M9']);

    // compositionstart 無しで event.isComposing === true だけ飛ぶ環境でも書き戻さない
    input.setBrowserValue('A7K3M9あ');
    input.dispatch('input', { isComposing: true, inputType: 'insertCompositionText' });
    assert.equal(input.value, 'A7K3M9あ');
    assert.deepEqual(input.writes, ['A7K3M9']);

    // 日本語文字のまま確定した場合は非英数字が除去され既存コードのみ残る
    input.dispatch('compositionend');
    assert.equal(input.value, 'A7K3M9');
  } finally {
    unbind();
  }
});

test('ルームコード入力：通常の英数字入力・小文字→大文字化・貼り付け・途中編集が正常に動作する', () => {
  const input = createMockTextInput('');
  let clearErrorCalls = 0;
  const unbind = bindRoomCodeInput(input, {
    onClearError: () => {
      clearErrorCalls += 1;
    },
  });

  try {
    // 小文字1文字入力 → 即時大文字化
    input.setBrowserValue('a');
    input.dispatch('input', { isComposing: false, inputType: 'insertText' });
    assert.equal(input.value, 'A');

    // すでに大文字英数字なら不要な書き戻しをしない
    const writesBefore = input.writes.length;
    input.setBrowserValue('A7');
    input.dispatch('input', { isComposing: false, inputType: 'insertText' });
    assert.equal(input.value, 'A7');
    assert.equal(input.writes.length, writesBefore);

    // ハイフン・空白・小文字を含む貼り付け
    input.setBrowserValue(' a7-k3m9 ');
    input.dispatch('input', { isComposing: false, inputType: 'insertFromPaste' });
    assert.equal(input.value, 'A7K3M9');

    // 文字列途中の小文字挿入でもカーソル位置が維持される
    input.setBrowserValue('A7k3M9', 3);
    input.dispatch('input', { isComposing: false, inputType: 'insertText' });
    assert.equal(input.value, 'A7K3M9');
    assert.equal(input.selectionStart, 3);
    assert.equal(input.selectionEnd, 3);

    assert.equal(clearErrorCalls, 4);
  } finally {
    unbind();
  }
});

