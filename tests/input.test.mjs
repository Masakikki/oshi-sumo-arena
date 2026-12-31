import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PlayerInputController } from '../src/input/controller.js';
import { bindRoomCodeInput } from '../src/ui/roomCodeInput.js';
import { GAME_PARAMS } from '../src/config/params.js';
import { EVENT_TYPE, MATCH_PHASE, createEmptyInput } from '../src/game/constants.js';
import { MatchEngine } from '../src/game/engine.js';

const DT = GAME_PARAMS.match.fixedTimeStep;

function createMockElement() {
  const listeners = new Map();
  const classes = new Set();
  const captured = new Set();
  const released = [];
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
    setPointerCapture(id) {
      captured.add(id);
    },
    hasPointerCapture(id) {
      return captured.has(id);
    },
    releasePointerCapture(id) {
      captured.delete(id);
      released.push(id);
    },
    _captured: captured,
    _released: released,
  };
}

function setupControllerEnv() {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  const mockWindow = createMockElement();
  const mockDocument = createMockElement();
  mockDocument.activeElement = null;
  mockDocument.hidden = false;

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
    knobEl,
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

test('スライドパッド：pointercancel・lostpointercapture・パッド外/画面外でのpointerupで確実に中央へ戻る', () => {
  const env = setupControllerEnv();
  try {
    const { controller, mockWindow, mockDocument, padEl, knobEl } = env;

    const assertNeutral = (msg) => {
      const s = controller.sample(DT);
      assert.equal(s.stickX, 0, `${msg}: stickXが0に戻ること`);
      assert.equal(s.stickY, 0, `${msg}: stickYが0に戻ること`);
      assert.equal(padEl.classList.contains('is-active'), false, `${msg}: is-activeが解除されること`);
      assert.equal(knobEl.style.transform, 'translate3d(0.0px, 0.0px, 0)', `${msg}: つまみが中央へ戻ること`);
    };

    const dragTopRight = (pointerId, timeStamp = 100) => {
      padEl.dispatch('pointerdown', {
        pointerType: 'touch',
        pointerId,
        clientX: 60,
        clientY: 60,
        timeStamp,
      });
      // パッド外（右上＝前傾・右寄り）へドラッグ（window 経由でも追従できること）
      mockWindow.dispatch('pointermove', {
        pointerType: 'touch',
        pointerId,
        clientX: 160,
        clientY: -30,
        timeStamp: timeStamp + 10,
      });
      const active = controller.sample(DT);
      assert.ok(active.stickX > 0.5 && active.stickY > 0.5, '右上（前傾・右寄り）に入力されていること');
      assert.equal(padEl.classList.contains('is-active'), true);
    };

    // 1) パッド外・画面外で pointerup が window にのみ届いた場合
    dragTopRight(10, 100);
    mockWindow.dispatch('pointerup', { pointerType: 'touch', pointerId: 10 });
    assertNeutral('画面外pointerup');

    // 2) pointercancel（window / padEl）が届いた場合
    dragTopRight(11, 200);
    mockWindow.dispatch('pointercancel', { pointerType: 'touch', pointerId: 11 });
    assertNeutral('window pointercancel');

    dragTopRight(12, 300);
    padEl.dispatch('pointercancel', { pointerType: 'touch', pointerId: 12 });
    assertNeutral('padEl pointercancel');

    // 3) lostpointercapture のみ発火した場合
    dragTopRight(13, 400);
    padEl.dispatch('lostpointercapture', { pointerType: 'touch', pointerId: 13 });
    assertNeutral('lostpointercapture');

    // 4) setPointerCapture が失敗する環境でも window 側で追従・終了できる
    const origCapture = padEl.setPointerCapture;
    padEl.setPointerCapture = () => {
      throw new Error('capture unsupported');
    };
    dragTopRight(14, 500);
    mockWindow.dispatch('pointerup', { pointerType: 'touch', pointerId: 14 });
    assertNeutral('capture失敗環境での画面外pointerup');
    padEl.setPointerCapture = origCapture;

    // 5) モバイルで pointerup/pointercancel が取りこぼされても、全指離脱の touchend / touchcancel で復帰する
    dragTopRight(15, 600);
    mockWindow.dispatch('touchend', { touches: [] });
    assertNeutral('全指離脱touchendフェイルセーフ');

    // 6) touchend すら取りこぼされた場合でも、次の1本指 touchstart で古いタッチが解放される
    dragTopRight(16, 700);
    mockWindow.dispatch('touchstart', { touches: [{ identifier: 99 }], timeStamp: 900 });
    assertNeutral('取りこぼし後の1本指touchstart復旧');

    // 7) タブ非表示（visibilitychange）や pagehide でもリセットされる
    dragTopRight(17, 1000);
    mockDocument.hidden = true;
    mockDocument.dispatch('visibilitychange');
    mockDocument.hidden = false;
    assertNeutral('visibilitychange(hidden)');

    // 終了後に新しいタッチで再び正常操作できる（張り付き固定されない）
    dragTopRight(18, 1100);
    padEl.dispatch('pointerup', { pointerType: 'touch', pointerId: 18 });
    assertNeutral('復帰後の再操作');
  } finally {
    env.cleanup();
  }
});

test('スライドパッド：マルチタッチ時もパッド担当のpointerIdだけを追跡し、別の指で固定されない', () => {
  const env = setupControllerEnv();
  try {
    const { controller, mockWindow, padEl, knobEl, pushBtnEl, pullBtnEl } = env;

    // 指1（pointerId: 100）でスライドパッドを右上（前傾・右寄り）へ倒す
    padEl.dispatch('pointerdown', {
      pointerType: 'touch',
      pointerId: 100,
      clientX: 140,
      clientY: -10,
      timeStamp: 100,
    });
    const beforeMulti = controller.sample(DT);
    assert.ok(beforeMulti.stickX > 0.5 && beforeMulti.stickY > 0.5);

    // 指2（pointerId: 101）で「押す」ボタンを連打・離脱（残り1本指あり）
    pushBtnEl.dispatch('pointerdown', { pointerType: 'touch', pointerId: 101, timeStamp: 120 });
    assert.equal(controller.sample(DT).pushHeld, true);
    mockWindow.dispatch('pointerup', { pointerType: 'touch', pointerId: 101 });
    mockWindow.dispatch('touchend', { touches: [{ identifier: 100 }] });

    // パッドは指1のまま維持され、「押す」だけ解放されていること
    const afterPush = controller.sample(DT);
    assert.equal(afterPush.pushHeld, false);
    assert.ok(afterPush.stickX > 0.5 && afterPush.stickY > 0.5, '別指の押しボタン離脱でパッドが途切れないこと');

    // 指3（pointerId: 102）が誤ってパッド上を触って左下へ動かし離しても、指1を上書き・終了しない
    padEl.dispatch('pointerdown', {
      pointerType: 'touch',
      pointerId: 102,
      clientX: -40,
      clientY: 160,
      timeStamp: 150,
    });
    mockWindow.dispatch('pointermove', {
      pointerType: 'touch',
      pointerId: 102,
      clientX: -40,
      clientY: 160,
    });
    mockWindow.dispatch('pointerup', { pointerType: 'touch', pointerId: 102 });
    padEl.dispatch('pointercancel', { pointerType: 'touch', pointerId: 102 });

    const afterThirdFinger = controller.sample(DT);
    assert.ok(
      afterThirdFinger.stickX > 0.5 && afterThirdFinger.stickY > 0.5,
      '別の指がパッドを触って離しても元の指の入力が維持されること'
    );

    // 指4（pointerId: 103）で「引く」ボタンを押して画面外で離す
    pullBtnEl.dispatch('pointerdown', { pointerType: 'touch', pointerId: 103, timeStamp: 170 });
    assert.equal(controller.sample(DT).pullPressed, true);
    mockWindow.dispatch('pointerup', { pointerType: 'touch', pointerId: 103 });
    assert.equal(pullBtnEl.classList.contains('is-pressed'), false);

    // 最後に指1（pointerId: 100）がパッド外で離れる → 確実に中央へ戻る
    mockWindow.dispatch('pointerup', { pointerType: 'touch', pointerId: 100 });
    const afterRelease = controller.sample(DT);
    assert.equal(afterRelease.stickX, 0);
    assert.equal(afterRelease.stickY, 0);
    assert.equal(padEl.classList.contains('is-active'), false);
    assert.equal(knobEl.style.transform, 'translate3d(0.0px, 0.0px, 0)');

    // 次の新しい指（pointerId: 104）で即座に再操作できること
    padEl.dispatch('pointerdown', {
      pointerType: 'touch',
      pointerId: 104,
      clientX: 10,
      clientY: 110,
      timeStamp: 200,
    });
    const nextStick = controller.sample(DT);
    assert.ok(nextStick.stickX < -0.3 && nextStick.stickY < -0.3, '解放後に新しい指で左下へ操作できること');
  } finally {
    env.cleanup();
  }
});

test('一本終了・番の切り替わり時にスライドパッド状態と力士の傾きが自然体へリセットされる', () => {
  const env = setupControllerEnv();
  try {
    const { controller, mockWindow, padEl, knobEl } = env;

    // 一番目：試合中にパッドを右上へ倒したまま一本終了を迎える
    controller.resetPhaseSync();
    controller.syncPhase({ phase: MATCH_PHASE.ROUND_INTRO, roundNumber: 1 });
    controller.syncPhase({ phase: MATCH_PHASE.FIGHTING, roundNumber: 1 });

    padEl.dispatch('pointerdown', {
      pointerType: 'touch',
      pointerId: 200,
      clientX: 140,
      clientY: -10,
    });
    assert.ok(controller.sample(DT).stickY > 0.5);

    // 1) 一本終了（EVENT_TYPE.ROUND_END）で即座にリセット＆キャプチャ解放
    controller.handleEvents([{ type: EVENT_TYPE.ROUND_END, round: 1, winner: 0 }]);
    controller.syncPhase({ phase: MATCH_PHASE.ROUND_END, roundNumber: 1 });
    assert.equal(controller.sample(DT).stickX, 0);
    assert.equal(controller.sample(DT).stickY, 0);
    assert.equal(padEl.classList.contains('is-active'), false);
    assert.equal(knobEl.style.transform, 'translate3d(0.0px, 0.0px, 0)');
    assert.ok(padEl._released.includes(200), 'キャプチャが解放されていること');

    // リセット前の古い pointerId の pointermove が来ても再固定されない
    mockWindow.dispatch('pointermove', {
      pointerType: 'touch',
      pointerId: 200,
      clientX: 150,
      clientY: -20,
    });
    assert.equal(controller.sample(DT).stickY, 0);

    // 2) 余韻中に触れたまま次の番（ROUND_INTRO / roundNumber: 2）へ切り替わってもリセットされる
    padEl.dispatch('pointerdown', {
      pointerType: 'touch',
      pointerId: 201,
      clientX: 140,
      clientY: -10,
    });
    assert.ok(controller.sample(DT).stickY > 0.5);

    controller.syncPhase({ phase: MATCH_PHASE.ROUND_INTRO, roundNumber: 2 });
    assert.equal(controller.sample(DT).stickX, 0);
    assert.equal(controller.sample(DT).stickY, 0);
    assert.equal(knobEl.style.transform, 'translate3d(0.0px, 0.0px, 0)');

    // 3) 次の番の ROUND_INTRO 中に改めて構えた入力は FIGHTING 開始で消されないこと
    padEl.dispatch('pointerdown', {
      pointerType: 'touch',
      pointerId: 202,
      clientX: 120,
      clientY: 10,
    });
    controller.syncPhase({ phase: MATCH_PHASE.FIGHTING, roundNumber: 2 });
    assert.ok(controller.sample(DT).stickY > 0.3, 'はっけよい中の新規入力はのこったへ引き継がれること');
  } finally {
    env.cleanup();
  }

  // MatchEngine 側も次の番へ移る際に力士の leanForward / aimAngle が自然体へリセットされること
  const engine = new MatchEngine(GAME_PARAMS, 1234);
  engine.startMatch(1234);
  let sawRound2 = false;
  for (let i = 0; i < 1500; i++) {
    const s = engine.getSnapshot();
    const p1 = createEmptyInput();
    if (s.phase === MATCH_PHASE.FIGHTING) {
      p1.stickX = 0.8;
      p1.stickY = 1.0;
      p1.pushHeld = (i % 40) < 3;
    }
    const evs = engine.step(DT, [p1, createEmptyInput()]);
    if (evs.some((e) => e.type === EVENT_TYPE.ROUND_START && e.round === 2)) {
      sawRound2 = true;
      const f0 = engine.getSnapshot().fighters[0];
      assert.equal(f0.stickX, 0);
      assert.equal(f0.stickY, 0);
      assert.equal(f0.leanForward, 0);
      assert.equal(f0.aimAngle, 0);
      break;
    }
  }
  assert.equal(sawRound2, true, '2番目への切り替わりを検証できたこと');
});


