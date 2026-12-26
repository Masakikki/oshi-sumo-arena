/**
 * 押し相撲アリーナ - ゲーム調整パラメータ一元管理ファイル
 *
 * バランス調整・操作感・CPUの強さ・演出などはすべてこのファイルで変更できます。
 * 対戦ロジック・CPU AI・3D描画・UI はこのオブジェクトを参照します。
 */
export const GAME_PARAMS = Object.freeze({
  /** 試合ルール */
  match: {
    roundsToWin: 2,              // 勝利に必要な本数（2本先取）
    roundIntroDuration: 1.1,     // 「はっけよい！」開始演出の秒数
    roundEndDuration: 1.8,       // 決着後の余韻秒数（次の取組または結果画面へ）
    fixedTimeStep: 1 / 60,       // シミュレーション固定刻み（秒）
    maxFrameDelta: 0.05,         // 1フレームの最大経過時間（タブ復帰時の暴走防止）
  },

  /** バランス（体勢）パラメータ */
  balance: {
    max: 100,                    // 最大バランス値（0で倒れて敗北）
    passiveRecoveryPerSec: 1.1,  // ニュートラル待機時のごく緩やかな立て直し速度（/秒）
    recoveryDelayAfterHit: 1.4,  // 被弾後に立て直しが始まるまでの秒数
    leanForwardMaxPushBonus: 0.28, // 前傾（stickY=+1）時の押し威力最大ボーナス（+28%）
    leanBackMaxPushPenalty: 0.22,  // 後傾（stickY=-1）時の押し威力減少（-22%）
    leanBackDefenseBonus: 0.14,    // 後傾（stickY=-1）時の押し被ダメージ軽減（-14%）
    leanForwardPullVuln: 0.60,     // 前傾（stickY=+1）時の引き技被ダメージ増加（+60%）
    leanBackPullResist: 0.35,      // 後傾（stickY=-1）時の引き技被ダメージ軽減（-35%）
  },

  /** スタミナパラメータ */
  stamina: {
    max: 100,                    // 最大スタミナ
    regenIdlePerSec: 26,         // 通常構え時の回復量（/秒）
    regenRecoveryPerSec: 8,      // 硬直中の回復量（/秒）
    pushCost: 16,                // 通常押しの消費スタミナ
    pushMinToExecute: 10,        // 通常押しを出せる最低スタミナ（未満は出せない）
    lowStaminaThreshold: 22,     // この値未満だと押しが弱体化するしきい値
    lowStaminaPowerScale: 0.55,  // スタミナ不足時の押し威力倍率
    chargeDrainPerSec: 24,       // 溜め中のスタミナ消費（/秒）
    chargeReleaseCost: 12,       // 溜め押し発動時の追加消費
    chargeMinToStart: 22,        // 溜め開始に必要な最低スタミナ
    pullCost: 14,                // 引き技の消費スタミナ
    pullMinToExecute: 8,         // 引き技を出せる最低スタミナ
  },

  /** 通常押し */
  push: {
    baseDamage: 7,               // 基本バランスダメージ（1本が長く続くよう控えめに調整）
    clashDamage: 2,              // 互角の相打ち時の双方バランス減少
    clashDiffThreshold: 2.5,     // 相打ちとみなす威力差のしきい値
    startupDuration: 0.14,       // 予備動作（秒）※引き技の読み合い・テレグラフ用
    activeDuration: 0.10,        // 当たり判定持続（秒）
    recoveryDuration: 0.30,      // 押し後の硬直（秒）※連打防止
    hitStaggerDuration: 0.22,    // 相手ののけぞり時間（秒）
  },

  /** 溜め押し */
  charge: {
    holdThreshold: 0.22,         // この秒数以上「押す」長押しで溜め状態へ移行
    fullChargeDuration: 0.72,    // 溜め開始から最大威力になるまでの秒数
    maxHoldDuration: 1.45,       // 最大維持秒数（これを超えると自動発射）
    minDamage: 10,               // 最小溜め時のバランスダメージ
    maxDamage: 17,               // 最大溜め時のバランスダメージ
    startupDuration: 0.15,       // 溜め発射時の踏み込み予備動作（秒）
    activeDuration: 0.12,        // 当たり判定持続（秒）
    recoveryDuration: 0.44,      // 溜め押し後の硬直（秒）
    hitStaggerDuration: 0.36,    // 相手ののけぞり時間（秒）
    vulnerableMultiplier: 1.75,  // 溜め中に押された時の被ダメージ倍率（無防備崩れ）
    breakStaggerDuration: 0.46,  // 溜め潰し時の硬直時間（秒）
  },

  /** 引き技（カウンター専用） */
  pull: {
    startupDuration: 0.04,       // 出始め（秒）
    activeDuration: 0.26,        // カウンター成立受付時間（秒）
    whiffRecoveryDuration: 0.50, // 空振り時の大きな隙（秒）
    whiffSelfBalanceLoss: 2,     // 空振り時の自損バランス
    whiffVulnerableMultiplier: 1.45, // 空振り隙に押された時の被ダメージ倍率
    counterBaseDamage: 11,       // 通常押しへの引きカウンター基本ダメージ
    counterVsChargeDamage: 16,   // 溜め押しへの引きカウンター基本ダメージ
    counterStaggerDuration: 0.50,// カウンターされた相手のつんのめり硬直（秒）
    counterSuccessRecovery: 0.24,// カウンター成功後の自分の硬直（秒）
  },

  /** 芯（コア）システム（マーカー非表示・体の傾きで読む） */
  core: {
    maxOffset: 0.78,             // 芯の最大左右オフセット（-0.78 .. +0.78）
    tolerance: 0.30,             // 芯を捉えたと判定する角度許容範囲（|押す角度 - 芯| <= tolerance）
    nearTolerance: 0.52,         // 惜しい（かすり）範囲：少しだけボーナス
    damageMultiplier: 1.65,      // 芯ヒット時のダメージ倍率
    nearDamageMultiplier: 1.15,  // かすりヒット時のダメージ倍率
    driftSpeed: 0.85,            // 芯の自然な揺れ速度（ゆっくり読める速度）
    postHitShift: 0.45,          // 被弾時に芯が反対・別方向へずれる強さ
    leanVisualWeight: 0.75,      // 3Dモデルの左右傾きに芯の位置がどれだけ強く現れるか
  },

  /** ヒットストップ・演出 */
  feedback: {
    hitstopNormal: 0.035,        // 通常ヒット時の軽いヒットストップ（秒）
    hitstopCore: 0.125,          // 芯ヒット時の気持ちいいヒットストップ（秒）
    hitstopCounter: 0.135,       // 引きカウンター成功時のヒットストップ（秒）
    hitstopChargeBreak: 0.110,   // 溜め潰し時のヒットストップ（秒）
    shakeNormal: 0.08,           // 通常ヒットのカメラ揺れ強さ
    shakeCore: 0.26,             // 芯ヒットのカメラ揺れ強さ
    shakeCounter: 0.24,          // 引きカウンターのカメラ揺れ強さ
    shakeFall: 0.32,             // 転倒時のカメラ揺れ強さ
  },

  /** CPU AI（まず1段階の標準強さ） */
  cpu: {
    decisionIntervalMin: 0.55,   // 行動判断の最短間隔（秒）
    decisionIntervalMax: 1.15,   // 行動判断の最長間隔（秒）
    telegraphBeforePush: 0.26,   // 通常押し前のわかりやすい予備構え時間（秒）
    telegraphBeforeCharge: 0.22, // 溜め押し前の予備構え時間（秒）
    chargeHoldMin: 0.45,         // CPUが溜め押しを溜める最短秒数
    chargeHoldMax: 0.95,         // CPUが溜め押しを溜める最長秒数
    pullReactionChance: 0.44,    // プレイヤーの攻撃・前傾に引き技を合わせる確率
    punishChargeChance: 0.72,    // プレイヤーの溜めを見て押しで潰しにいく確率
    coreAimAccuracy: 0.62,       // プレイヤーの芯を狙う精度（0=ランダム, 1=完璧）
    coreAimJitter: 0.34,         // 狙い角度のぶれ幅
    leanAggression: 0.48,        // CPUの基本的な前傾しやすさ
    staminaReserve: 24,          // スタミナがこの値以下なら回復優先
  },

  /** 操作・入力 */
  input: {
    stickDeadzone: 0.10,         // スライドパッドのデッドゾーン
    stickMaxRadiusPx: 54,        // バーチャルスティックの最大ドラッグ半径（px）
    keyStickRampSpeed: 9.0,      // キーボード入力時のスティック追従速度
  },

  /** カメラ設定（デフォルト：一人称 / 試合中に斜め俯瞰へ切替可能） */
  camera: {
    transitionSpeed: 7.5,        // 視点切替の補間スピード
    firstPerson: {
      position: [0, 1.48, 0.96],
      lookAt: [0, 1.32, -0.95],
      fov: 58,
      fallDropHeight: 0.26,      // 敗北転倒時のカメラ到達高さ（土俵すれすれ）
      fallBackDistance: 1.08,    // 後方へ押されて倒れた時の後退距離
      fallForwardDistance: 0.68, // 引きカウンターで前のめりに倒れた時の前進距離
      fallMaxRollRad: 0.96,      // 押された方向へ倒れる最大カメラロール角（ラジアン）
      fallLookUpOffset: 2.35,    // 仰向け転倒時に見上げる高さオフセット
    },
    overhead: {
      position: [2.55, 2.75, 2.65],
      lookAt: [0, 0.95, -0.10],
      fov: 44,
    },
  },

  /** 決まり手・称号の解放条件（番付風は将来のオンライン対戦ランク用に未使用） */
  titles: {
    adeptCount: 3,               // 各決まり手「〜巧者」の累計達成回数
    masterCount: 10,             // 各決まり手「〜名人」の累計達成回数
    allRounderCount: 1,          // 全4種の決まり手を決めた「技の達人」の最低回数
    grandMasterCount: 3,         // 全4種を一定回数ずつ決めた「押し相撲の極み」の最低回数
    ironTotalCount: 25,          // 決まり手累計本数による「土俵の鉄人」の必要回数
  },
});
