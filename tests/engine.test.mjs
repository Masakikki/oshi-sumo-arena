import test from 'node:test';
import assert from 'node:assert/strict';
import { MatchEngine } from '../src/game/engine.js';
import { GAME_PARAMS } from '../src/config/params.js';
import { FIGHTER_STATE, MATCH_PHASE, EVENT_TYPE, createEmptyInput } from '../src/game/constants.js';

const DT = GAME_PARAMS.match.fixedTimeStep;

function advanceToFighting(engine) {
  engine.startMatch(42);
  let guard = 0;
  while (engine.getSnapshot().phase !== MATCH_PHASE.FIGHTING && guard < 300) {
    engine.step(DT, [createEmptyInput(), createEmptyInput()]);
    guard++;
  }
  assert.equal(engine.getSnapshot().phase, MATCH_PHASE.FIGHTING);
}

function stepFrames(engine, frames, inputProvider) {
  const allEvents = [];
  for (let i = 0; i < frames; i++) {
    const inputs = typeof inputProvider === 'function' ? inputProvider(i) : inputProvider;
    const evs = engine.step(DT, inputs);
    allEvents.push(...evs);
  }
  return allEvents;
}

test('タップで通常押し、長押しで溜め押しが発動する', () => {
  const engine = new MatchEngine(GAME_PARAMS, 100);
  advanceToFighting(engine);

  // タップ（3フレーム押して離す）→ 通常押し
  const tapEvents = stepFrames(engine, 25, (i) => [
    { ...createEmptyInput(), pushHeld: i < 3 },
    createEmptyInput(),
  ]);
  assert.ok(tapEvents.some((e) => e.type === EVENT_TYPE.PUSH_START && e.fighter === 0));
  assert.ok(!tapEvents.some((e) => e.type === EVENT_TYPE.CHARGE_START));

  // 硬直明けまで待機
  stepFrames(engine, 40, [createEmptyInput(), createEmptyInput()]);

  // 長押し（25フレーム押して離す）→ 溜め開始＆溜め押し発動
  const chargeEvents = stepFrames(engine, 45, (i) => [
    { ...createEmptyInput(), pushHeld: i < 25 },
    createEmptyInput(),
  ]);
  assert.ok(chargeEvents.some((e) => e.type === EVENT_TYPE.CHARGE_START && e.fighter === 0));
  assert.ok(chargeEvents.some((e) => e.type === EVENT_TYPE.CHARGE_RELEASE && e.fighter === 0));
});

test('芯を捉えた押しは通常より大きく崩せ、ヒットストップが発生する', () => {
  // ケースA: 芯ぴったりを狙う
  const eCore = new MatchEngine(GAME_PARAMS, 777);
  advanceToFighting(eCore);
  const targetCoreX = eCore.getSnapshot().fighters[1].coreWorldX;

  const coreEvents = stepFrames(eCore, 30, (i) => [
    { ...createEmptyInput(), stickX: targetCoreX, pushHeld: i < 3 },
    createEmptyInput(),
  ]);
  const coreHit = coreEvents.find((e) => e.type === EVENT_TYPE.HIT_CORE);
  assert.ok(coreHit, '芯ヒットイベントが発生すること');

  // ケースB: 芯と反対側を押す
  const eMiss = new MatchEngine(GAME_PARAMS, 777);
  advanceToFighting(eMiss);
  const oppositeX = targetCoreX >= 0 ? -0.9 : 0.9;

  const normalEvents = stepFrames(eMiss, 30, (i) => [
    { ...createEmptyInput(), stickX: oppositeX, pushHeld: i < 3 },
    createEmptyInput(),
  ]);
  const normalHit = normalEvents.find((e) => e.type === EVENT_TYPE.HIT_NORMAL);
  assert.ok(normalHit, '芯を外した通常ヒットが発生すること');
  assert.ok(coreHit.damage > normalHit.damage * 1.3, '芯ヒットの方が大幅にダメージが高い');
});

test('溜め中に押されると無防備崩れ（大ダメージ＋溜め中断）になる', () => {
  const engine = new MatchEngine(GAME_PARAMS, 555);
  advanceToFighting(engine);

  // P2が溜めに入る（20フレーム長押し）
  stepFrames(engine, 18, [
    createEmptyInput(),
    { ...createEmptyInput(), pushHeld: true },
  ]);
  assert.equal(engine.getSnapshot().fighters[1].state, FIGHTER_STATE.CHARGING);

  // 溜め中のP2をP1が押す
  const events = stepFrames(engine, 25, (i) => [
    { ...createEmptyInput(), pushHeld: i < 3 },
    { ...createEmptyInput(), pushHeld: true },
  ]);
  const breakEvent = events.find(
    (e) => (e.type === EVENT_TYPE.HIT_CHARGE_BREAK || e.type === EVENT_TYPE.HIT_CORE) && e.isChargeBreak
  );
  assert.ok(breakEvent, '溜め潰しが発生すること');
  assert.notEqual(engine.getSnapshot().fighters[1].state, FIGHTER_STATE.CHARGING);
});

test('引き技は相手の攻撃タイミングに合えばカウンター成立、空振りすると隙と自損が発生する', () => {
  // 空振りテスト
  const eWhiff = new MatchEngine(GAME_PARAMS, 303);
  advanceToFighting(eWhiff);
  const balBefore = eWhiff.getSnapshot().fighters[0].balance;
  const whiffEvents = stepFrames(eWhiff, 30, (i) => [
    { ...createEmptyInput(), pullPressed: i === 0 },
    createEmptyInput(),
  ]);
  assert.ok(whiffEvents.some((e) => e.type === EVENT_TYPE.PULL_WHIFF && e.fighter === 0));
  assert.ok(eWhiff.getSnapshot().fighters[0].balance < balBefore);

  // カウンターテスト（P2が前傾で押し、P1がタイミング合わせて引く）
  const eCounter = new MatchEngine(GAME_PARAMS, 303);
  advanceToFighting(eCounter);
  const counterEvents = stepFrames(eCounter, 30, (i) => [
    { ...createEmptyInput(), pullPressed: i === 4 },
    { ...createEmptyInput(), stickY: 1.0, pushHeld: i < 3 },
  ]);
  const counter = counterEvents.find((e) => e.type === EVENT_TYPE.COUNTER_PULL && e.puller === 0);
  assert.ok(counter, '引きカウンターが成立すること');
  assert.ok(counter.damage > GAME_PARAMS.pull.counterBaseDamage, '前傾相手には引き技ダメージが増加すること');
});

test('2本先取で試合が決着し、同じシードと入力で決定論的に一致する', () => {
  const runSim = () => {
    const engine = new MatchEngine(GAME_PARAMS, 9999);
    engine.startMatch(9999);
    const events = [];
    for (let f = 0; f < 3000; f++) {
      const s = engine.getSnapshot();
      if (s.phase === MATCH_PHASE.MATCH_END) break;
      const p1Input = createEmptyInput();
      if (s.phase === MATCH_PHASE.FIGHTING) {
        p1Input.stickX = s.fighters[1].coreWorldX;
        p1Input.stickY = 0.8;
        // リズムよくタップ押し
        p1Input.pushHeld = (f % 45) < 3;
      }
      events.push(...engine.step(DT, [p1Input, createEmptyInput()]));
    }
    return { state: engine.getSnapshot(), events };
  };

  const r1 = runSim();
  const r2 = runSim();

  assert.equal(r1.state.phase, MATCH_PHASE.MATCH_END);
  assert.equal(r1.state.matchWinner, 0);
  assert.deepEqual(r1.state.scores, [2, 0]);
  assert.deepEqual(r1.state.scores, r2.state.scores);
  assert.equal(r1.state.frame, r2.state.frame);
});

test('一回押した直後（動作中・硬直中）から長押しし続けても確実に溜めへ移行できる', () => {
  const engine = new MatchEngine(GAME_PARAMS, 2026);
  advanceToFighting(engine);

  // 1) まず短押し（3フレーム押して離す）→ 通常押し発動
  const firstPushEvents = stepFrames(engine, 6, (i) => [
    { ...createEmptyInput(), pushHeld: i < 3 },
    createEmptyInput(),
  ]);
  assert.ok(firstPushEvents.some((e) => e.type === EVENT_TYPE.PUSH_START && e.fighter === 0));
  assert.notEqual(engine.getSnapshot().fighters[0].state, FIGHTER_STATE.IDLE);

  // 2) 通常押しの動作中・硬直中からすぐ長押しを開始し、50フレーム押し続ける
  const bufferedChargeEvents = stepFrames(engine, 50, [
    { ...createEmptyInput(), pushHeld: true },
    createEmptyInput(),
  ]);
  assert.ok(
    bufferedChargeEvents.some((e) => e.type === EVENT_TYPE.CHARGE_START && e.fighter === 0),
    '押し直後の長押しで硬直明けに溜め状態へ移行すること'
  );
  assert.equal(engine.getSnapshot().fighters[0].state, FIGHTER_STATE.CHARGING);

  // 3) 離すと溜め押しが発動する
  const releaseEvents = stepFrames(engine, 10, [createEmptyInput(), createEmptyInput()]);
  assert.ok(
    releaseEvents.some((e) => e.type === EVENT_TYPE.CHARGE_RELEASE && e.fighter === 0),
    '溜め後に離すと溜め押しが発動すること'
  );
});

