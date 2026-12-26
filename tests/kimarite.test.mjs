import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MatchEngine } from '../src/game/engine.js';
import { GAME_PARAMS } from '../src/config/params.js';
import { EVENT_TYPE, MATCH_PHASE, createEmptyInput } from '../src/game/constants.js';
import {
  KIMARITE,
  KimariteProfileStore,
  getTitleCatalog,
  resolveKimarite,
} from '../src/game/kimarite.js';
import {
  GAME_SHARE_URL,
  buildShareText,
  buildXShareIntentUrl,
} from '../src/ui/share.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('勝ち方に応じた4種類の決まり手が正しく判定される', () => {
  assert.equal(resolveKimarite({}).id, KIMARITE.OSHITAOSHI.id);
  assert.equal(resolveKimarite({}).name, '押し倒し');

  assert.equal(resolveKimarite({ isCharge: true }).id, KIMARITE.TSUKITAOSHI.id);
  assert.equal(resolveKimarite({ isCharge: true }).name, '突き倒し');

  assert.equal(resolveKimarite({ isCounter: true }).id, KIMARITE.HIKIOTOSHI.id);
  assert.equal(resolveKimarite({ isCounter: true }).name, '引き落とし');

  assert.equal(resolveKimarite({ isCoreHit: true }).id, KIMARITE.YORITAOSHI.id);
  assert.equal(resolveKimarite({ isCoreHit: true, isCharge: true }).name, '寄り倒し');
});

test('MatchEngine の決着イベントに決まり手が含まれる（芯ヒット＝寄り倒し）', () => {
  const engine = new MatchEngine(GAME_PARAMS, 12345);
  engine.startMatch(12345);
  const dt = GAME_PARAMS.match.fixedTimeStep;

  let matchEndEv = null;
  for (let f = 0; f < 3000; f++) {
    const s = engine.getSnapshot();
    const p1 = createEmptyInput();
    if (s.phase === MATCH_PHASE.FIGHTING) {
      p1.stickX = s.fighters[1].coreWorldX; // 芯を狙う → 寄り倒し
      p1.stickY = 0.8;
      p1.pushHeld = (f % 45) < 3;
    }
    const evs = engine.step(dt, [p1, createEmptyInput()]);
    const found = evs.find((e) => e.type === EVENT_TYPE.MATCH_END);
    if (found) {
      matchEndEv = found;
      break;
    }
  }

  assert.ok(matchEndEv, '試合終了イベントが発生すること');
  assert.equal(matchEndEv.kimarite.name, '寄り倒し');
});

test('決まり手累計で称号が解放され、localStorage 相当に保存・復元される（番付風ワード未使用）', () => {
  const storage = createMemoryStorage();
  const store = new KimariteProfileStore(storage, GAME_PARAMS);

  assert.equal(store.getProfile().currentTitle.name, '見習い押し手');

  // 引き落としを adeptCount 回決める → 引き落とし巧者
  for (let i = 0; i < GAME_PARAMS.titles.adeptCount; i++) {
    store.recordKimarite(KIMARITE.HIKIOTOSHI.id);
  }
  assert.equal(store.getProfile().currentTitle.name, '引き落とし巧者');

  // 引き落としを masterCount 回まで積み上げる → 引き落とし名人
  let lastRes = null;
  for (let i = GAME_PARAMS.titles.adeptCount; i < GAME_PARAMS.titles.masterCount; i++) {
    lastRes = store.recordKimarite(KIMARITE.HIKIOTOSHI.id);
  }
  assert.equal(store.getProfile().currentTitle.name, '引き落とし名人');
  assert.ok(lastRes.newlyUnlocked.some((t) => t.name === '引き落とし名人'));

  // 別インスタンスでストレージから正しく復元されること
  const restored = new KimariteProfileStore(storage, GAME_PARAMS);
  assert.equal(restored.getProfile().counts.hikiotoshi, GAME_PARAMS.titles.masterCount);
  assert.equal(restored.getProfile().currentTitle.name, '引き落とし名人');

  // 番付風ワード（横綱・大関・関脇・小結・前頭・十両など）が含まれないこと
  const forbidden = ['横綱', '大関', '関脇', '小結', '前頭', '十両', '幕下', '三段目', '序二段', '序ノ口'];
  for (const title of getTitleCatalog(GAME_PARAMS)) {
    for (const word of forbidden) {
      assert.ok(!title.name.includes(word), `称号「${title.name}」に番付語「${word}」が含まれないこと`);
    }
  }
});

test('共有文に決まり手・称号が既存フォーマットを崩さず含まれる', () => {
  const text = buildShareText({
    won: true,
    scores: [2, 0],
    kimarite: KIMARITE.HIKIOTOSHI,
    titleName: '引き落とし名人',
    stats: { coreHits: 2, counters: 1 },
  });
  assert.ok(text.includes('3D押し相撲「押し相撲アリーナ」CPU戦に 2-0 で勝利！'));
  assert.ok(text.includes('決まり手：引き落とし'));
  assert.ok(text.includes('称号：引き落とし名人'));
  assert.ok(text.endsWith('#押し相撲アリーナ'));
});

test('共有URLとOGPメタタグが短縮URL https://x.gd/cHdtR に統一されている', () => {
  assert.equal(GAME_SHARE_URL, 'https://x.gd/cHdtR');

  const intent = buildXShareIntentUrl({
    won: true,
    scores: [2, 0],
    kimarite: KIMARITE.OSHITAOSHI,
    titleName: '押し倒し巧者',
    stats: { coreHits: 0, counters: 0 },
  });
  const parsed = new URL(intent);
  assert.equal(parsed.searchParams.get('url'), 'https://x.gd/cHdtR');

  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('<meta property="og:url" content="https://x.gd/cHdtR" />'));
});
