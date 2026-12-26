import { GAME_PARAMS } from '../config/params.js';

/**
 * 決まり手定義
 * - 通常押しで倒す ＝ 押し倒し
 * - 溜め押しで倒す ＝ 突き倒し
 * - 引き技カウンターで倒す ＝ 引き落とし
 * - 芯を捉えた一撃で倒す ＝ 寄り倒し
 */
export const KIMARITE = Object.freeze({
  OSHITAOSHI: Object.freeze({
    id: 'oshitaoshi',
    name: '押し倒し',
    shortLabel: '押し倒し',
    description: '通常押しで相手を押し倒した',
  }),
  TSUKITAOSHI: Object.freeze({
    id: 'tsukitaoshi',
    name: '突き倒し',
    shortLabel: '突き倒し',
    description: '溜め押しで相手を突き倒した',
  }),
  HIKIOTOSHI: Object.freeze({
    id: 'hikiotoshi',
    name: '引き落とし',
    shortLabel: '引き落とし',
    description: '引き技カウンターで相手を落とした',
  }),
  YORITAOSHI: Object.freeze({
    id: 'yoritaoshi',
    name: '寄り倒し',
    shortLabel: '寄り倒し',
    description: '芯を捉えた一撃で相手を崩し倒した',
  }),
});

export const KIMARITE_LIST = Object.freeze([
  KIMARITE.OSHITAOSHI,
  KIMARITE.TSUKITAOSHI,
  KIMARITE.HIKIOTOSHI,
  KIMARITE.YORITAOSHI,
]);

export const KIMARITE_BY_ID = Object.freeze({
  [KIMARITE.OSHITAOSHI.id]: KIMARITE.OSHITAOSHI,
  [KIMARITE.TSUKITAOSHI.id]: KIMARITE.TSUKITAOSHI,
  [KIMARITE.HIKIOTOSHI.id]: KIMARITE.HIKIOTOSHI,
  [KIMARITE.YORITAOSHI.id]: KIMARITE.YORITAOSHI,
});

/**
 * 決着時の技・ヒット情報から決まり手を決定する
 */
export function resolveKimarite({ isCounter = false, isCoreHit = false, isCharge = false } = {}) {
  if (isCounter) return KIMARITE.HIKIOTOSHI;
  if (isCoreHit) return KIMARITE.YORITAOSHI;
  if (isCharge) return KIMARITE.TSUKITAOSHI;
  return KIMARITE.OSHITAOSHI;
}

/**
 * 称号定義を生成する（番付風ワードは将来のオンラインランク用に一切使用しない）
 */
export function getTitleCatalog(params = GAME_PARAMS) {
  const t = params.titles || {
    adeptCount: 3,
    masterCount: 10,
    allRounderCount: 1,
    grandMasterCount: 3,
    ironTotalCount: 25,
  };

  return [
    {
      id: 'rookie',
      name: '見習い押し手',
      rank: 0,
      kimariteId: null,
      conditionText: '初期称号',
      check: () => true,
    },
    {
      id: 'oshitaoshi_adept',
      name: '押し倒し巧者',
      rank: 1,
      kimariteId: KIMARITE.OSHITAOSHI.id,
      conditionText: `押し倒し累計 ${t.adeptCount} 回`,
      check: (counts) => (counts.oshitaoshi || 0) >= t.adeptCount,
    },
    {
      id: 'tsukitaoshi_adept',
      name: '突き倒し巧者',
      rank: 1,
      kimariteId: KIMARITE.TSUKITAOSHI.id,
      conditionText: `突き倒し累計 ${t.adeptCount} 回`,
      check: (counts) => (counts.tsukitaoshi || 0) >= t.adeptCount,
    },
    {
      id: 'hikiotoshi_adept',
      name: '引き落とし巧者',
      rank: 1,
      kimariteId: KIMARITE.HIKIOTOSHI.id,
      conditionText: `引き落とし累計 ${t.adeptCount} 回`,
      check: (counts) => (counts.hikiotoshi || 0) >= t.adeptCount,
    },
    {
      id: 'yoritaoshi_adept',
      name: '寄り倒し巧者',
      rank: 1,
      kimariteId: KIMARITE.YORITAOSHI.id,
      conditionText: `寄り倒し累計 ${t.adeptCount} 回`,
      check: (counts) => (counts.yoritaoshi || 0) >= t.adeptCount,
    },
    {
      id: 'all_rounder',
      name: '技の達人',
      rank: 2,
      kimariteId: null,
      conditionText: `全4種の決まり手を各 ${t.allRounderCount} 回以上`,
      check: (counts) =>
        KIMARITE_LIST.every((k) => (counts[k.id] || 0) >= t.allRounderCount),
    },
    {
      id: 'oshitaoshi_master',
      name: '押し倒し名人',
      rank: 3,
      kimariteId: KIMARITE.OSHITAOSHI.id,
      conditionText: `押し倒し累計 ${t.masterCount} 回`,
      check: (counts) => (counts.oshitaoshi || 0) >= t.masterCount,
    },
    {
      id: 'tsukitaoshi_master',
      name: '突き倒し名人',
      rank: 3,
      kimariteId: KIMARITE.TSUKITAOSHI.id,
      conditionText: `突き倒し累計 ${t.masterCount} 回`,
      check: (counts) => (counts.tsukitaoshi || 0) >= t.masterCount,
    },
    {
      id: 'hikiotoshi_master',
      name: '引き落とし名人',
      rank: 3,
      kimariteId: KIMARITE.HIKIOTOSHI.id,
      conditionText: `引き落とし累計 ${t.masterCount} 回`,
      check: (counts) => (counts.hikiotoshi || 0) >= t.masterCount,
    },
    {
      id: 'yoritaoshi_master',
      name: '寄り倒し名人',
      rank: 3,
      kimariteId: KIMARITE.YORITAOSHI.id,
      conditionText: `寄り倒し累計 ${t.masterCount} 回`,
      check: (counts) => (counts.yoritaoshi || 0) >= t.masterCount,
    },
    {
      id: 'grand_master',
      name: '押し相撲の極み',
      rank: 4,
      kimariteId: null,
      conditionText: `全4種の決まり手を各 ${t.grandMasterCount} 回以上`,
      check: (counts) =>
        KIMARITE_LIST.every((k) => (counts[k.id] || 0) >= t.grandMasterCount),
    },
    {
      id: 'iron_wrestler',
      name: '土俵の鉄人',
      rank: 5,
      kimariteId: null,
      conditionText: `決まり手累計 ${t.ironTotalCount} 本達成`,
      check: (counts) => getTotalKimariteCount(counts) >= t.ironTotalCount,
    },
  ];
}

export function createEmptyKimariteCounts() {
  return {
    oshitaoshi: 0,
    tsukitaoshi: 0,
    hikiotoshi: 0,
    yoritaoshi: 0,
  };
}

export function getTotalKimariteCount(counts) {
  return KIMARITE_LIST.reduce((sum, k) => sum + (Number(counts?.[k.id]) || 0), 0);
}

/**
 * 累計回数から解放済み称号一覧と現在の代表称号を計算する
 */
export function evaluateTitles(counts, lastKimariteId = null, params = GAME_PARAMS) {
  const catalog = getTitleCatalog(params);
  const unlocked = catalog.filter((entry) => entry.check(counts));

  // 最もランクが高く、同ランク内では累計回数が多い決まり手（同数なら直近）を代表称号にする
  const sorted = [...unlocked].sort((a, b) => {
    if (b.rank !== a.rank) return b.rank - a.rank;
    const countA = a.kimariteId ? counts[a.kimariteId] || 0 : 0;
    const countB = b.kimariteId ? counts[b.kimariteId] || 0 : 0;
    if (countB !== countA) return countB - countA;
    if (a.kimariteId === lastKimariteId && b.kimariteId !== lastKimariteId) return -1;
    if (b.kimariteId === lastKimariteId && a.kimariteId !== lastKimariteId) return 1;
    return 0;
  });

  const currentTitle = sorted[0] || catalog[0];
  return {
    currentTitle,
    unlockedTitles: unlocked,
    unlockedIds: unlocked.map((u) => u.id),
  };
}

export const PROFILE_STORAGE_KEY = 'oshi-sumo-arena:profile:v1';

/**
 * 決まり手累計と称号を localStorage に保存・復元するストア
 * （テスト容易性のため storage インスタンスを外部注入可能にしている）
 */
export class KimariteProfileStore {
  constructor(storage = null, params = GAME_PARAMS, storageKey = PROFILE_STORAGE_KEY) {
    this.params = params;
    this.storageKey = storageKey;
    this.storage = storage || this._resolveDefaultStorage();
    this.profile = this.load();
  }

  _resolveDefaultStorage() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage;
      }
    } catch {
      // プライベートモード等でアクセス不可の場合はメモリ動作
    }
    return null;
  }

  load() {
    const fallbackCounts = createEmptyKimariteCounts();
    let raw = null;
    if (this.storage) {
      try {
        const text = this.storage.getItem(this.storageKey);
        if (text) raw = JSON.parse(text);
      } catch {
        raw = null;
      }
    }

    const counts = {
      oshitaoshi: Math.max(0, Number(raw?.counts?.oshitaoshi) || 0),
      tsukitaoshi: Math.max(0, Number(raw?.counts?.tsukitaoshi) || 0),
      hikiotoshi: Math.max(0, Number(raw?.counts?.hikiotoshi) || 0),
      yoritaoshi: Math.max(0, Number(raw?.counts?.yoritaoshi) || 0),
    };
    const lastKimariteId =
      raw?.lastKimariteId && KIMARITE_BY_ID[raw.lastKimariteId] ? raw.lastKimariteId : null;

    const evaluated = evaluateTitles(counts, lastKimariteId, this.params);
    const savedUnlocked = Array.isArray(raw?.unlockedIds)
      ? raw.unlockedIds
      : evaluated.unlockedIds;

    return {
      counts: { ...fallbackCounts, ...counts },
      lastKimariteId,
      unlockedIds: Array.from(new Set([...savedUnlocked, ...evaluated.unlockedIds])),
      currentTitle: evaluated.currentTitle,
    };
  }

  save() {
    if (!this.storage) return;
    try {
      this.storage.setItem(
        this.storageKey,
        JSON.stringify({
          counts: this.profile.counts,
          lastKimariteId: this.profile.lastKimariteId,
          unlockedIds: this.profile.unlockedIds,
          currentTitleId: this.profile.currentTitle.id,
        })
      );
    } catch {
      // ストレージ容量制限等は無視してゲーム継続
    }
  }

  getProfile() {
    return {
      counts: { ...this.profile.counts },
      totalCount: getTotalKimariteCount(this.profile.counts),
      lastKimariteId: this.profile.lastKimariteId,
      unlockedIds: [...this.profile.unlockedIds],
      currentTitle: this.profile.currentTitle,
    };
  }

  /**
   * プレイヤーが一本（ラウンド）を取った時の決まり手を累計に記録し、新規解放称号を返す
   */
  recordKimarite(kimariteId) {
    if (!KIMARITE_BY_ID[kimariteId]) {
      return { profile: this.getProfile(), newlyUnlocked: [] };
    }

    const prevSet = new Set(this.profile.unlockedIds);
    this.profile.counts[kimariteId] = (this.profile.counts[kimariteId] || 0) + 1;
    this.profile.lastKimariteId = kimariteId;

    const evaluated = evaluateTitles(this.profile.counts, kimariteId, this.params);
    const newlyUnlocked = evaluated.unlockedTitles.filter((t) => !prevSet.has(t.id));

    this.profile.unlockedIds = Array.from(
      new Set([...this.profile.unlockedIds, ...evaluated.unlockedIds])
    );
    this.profile.currentTitle = evaluated.currentTitle;
    this.save();

    return {
      profile: this.getProfile(),
      newlyUnlocked,
    };
  }
}
