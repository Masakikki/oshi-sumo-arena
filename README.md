# 押し相撲アリーナ（OSHI SUMO ARENA）

ブラウザで遊べる、ビルド不要の **3D押し相撲ゲーム** です。  
立ち止まって押し合い、相手の体勢（バランス）を 0 にして倒せば一本。**2本先取** で勝敗が決まります。

- 現在は **CPU対戦** を実装済み（将来のルームコード式オンライン対戦を見据え、対戦ロジックを通信・描画から分離した設計です）
- **一人称視点**（デフォルト）と **斜め上視点** を試合中のボタン／`V` キーで切り替え可能
- **ビルド不要の静的サイト構成** のため、そのまま GitHub Pages で公開できます

---

## 操作方法

スマホのマルチタッチ操作（左手で方向・右手でボタン）を前提とし、PCではキーボード・マウスでも快適に遊べます。

| 操作 | スマホ（タッチ） | PC（キーボード / マウス） | 内容 |
| --- | --- | --- | --- |
| **押す角度（左右）** | 左下スライドパッドを左右にドラッグ | `A` / `D` または `←` / `→`（マウスドラッグ可） | 押す方向を調整。相手が傾いている方向へ押すと**芯**を捉えやすい |
| **重心（前後）** | 左下スライドパッドを前後にドラッグ | `W` / `S` または `↑` / `↓` | 前に倒すほど**前傾で押しが強い**が、相手の**引き技に弱い**。後傾は守備的 |
| **通常押し** | 右下 **「押」ボタンをタップ** | `Space` / `J` / `Z` を短押し | 基本の押し技。スタミナを消費（連打要素なし） |
| **溜め押し** | 右下 **「押」ボタンを長押し→離す** | `Space` / `J` / `Z` を長押し→離す | 強力な押し技。**溜め中は無防備**で、相手に押されると大きく崩れる |
| **引き技（カウンター）** | 右下 **「引」ボタンをタップ** | `Shift` / `K` / `X` | 相手の押しタイミングと合うとカウンター成立。**空振りすると大きな隙**ができる |
| **視点切替** | 画面上部の **「視点」ボタン** | `V` キー / 上部ボタン | デフォルトの「一人称視点」と「斜め上視点」を試合中に切り替え |

---

## ゲームシステム

- **バランス（体勢）ゲージ**：押されると減少し、0 で倒れて負け。残量や重心・芯の偏りは 3D 力士の傾きにリアルタイム反映されます。
- **スタミナ（気力）ゲージ**：押し・溜め・引きで消費し、時間で回復します。不足時は押しが弱体化、または出せなくなります。
- **芯（コア）**：相手には左右の芯の位置があり、押す角度が芯と合うとヒットストップ・衝撃演出と共に大きく崩せます。**芯の位置を示すマーカーは表示されません**（相手の体の傾きや揺れから読み取ってください）。
- **CPU**：押し・溜め押し・引き技を使い分け、攻撃前に予備動作（テレグラフ）を見せます。
- **決まり手と称号**：倒し方に応じて決まり手（通常押し＝**押し倒し**、溜め押し＝**突き倒し**、引きカウンター＝**引き落とし**、芯ヒット＝**寄り倒し**）を判定し、累計回数に応じて称号（例：`引き落とし名人`）が解放されます。累計と称号は `localStorage` に保存されます。

---

## 調整パラメータの場所

すべてのバランス・操作感・CPU・カメラ・演出パラメータは、以下の 1 ファイルにまとめて管理しています。

- **[`src/config/params.js`](src/config/params.js)**（`GAME_PARAMS`）

主な調整項目：

| セクション | 主なパラメータ例 |
| --- | --- |
| `match` | `roundsToWin`（勝利本数）、`roundIntroDuration`、`roundEndDuration` |
| `balance` | `max`、`passiveRecoveryPerSec`、`leanForwardMaxPushBonus`、`leanForwardPullVuln` |
| `stamina` | `regenIdlePerSec`、`pushCost`、`chargeDrainPerSec`、`lowStaminaPowerScale` |
| `push` | `baseDamage`、`startupDuration`、`activeDuration`、`recoveryDuration` |
| `charge` | `holdThreshold`（長押し判定秒数）、`fullChargeDuration`、`minDamage` / `maxDamage`、`vulnerableMultiplier`（溜め中無防備倍率） |
| `pull` | `activeDuration`（カウンター受付時間）、`whiffRecoveryDuration`（空振り隙）、`counterBaseDamage` |
| `core` | `tolerance`（芯の許容範囲）、`damageMultiplier`（芯ヒット倍率）、`driftSpeed`、`leanVisualWeight` |
| `feedback` | `hitstopCore`（芯ヒットストップ秒数）、`hitstopCounter`、`shakeCore` |
| `cpu` | `decisionIntervalMin` / `Max`（攻撃間隔）、`telegraphBeforePush`、`pullReactionChance`、`coreAimAccuracy` |
| `camera` | `firstPerson` / `overhead` の座標・注視点・FOV、`transitionSpeed` |
| `titles` | `adeptCount`（〜巧者）、`masterCount`（〜名人）、`allRounderCount`、`grandMasterCount`、`ironTotalCount` |

---

## ファイル構成（通信分離アーキテクチャ）

```text
.
├── index.html                  # エントリポイント（GA4 G-ZWB1CMSTXF、Three.js importmap、UI）
├── styles.css                  # レスポンシブUI・スマホ向けタッチパッド／ボタン装飾
├── README.md
├── src/
│   ├── main.js                 # ループ制御・各モジュール接続
│   ├── config/
│   │   └── params.js           # ★調整パラメータ一元管理
│   ├── game/                   # ★純粋な対戦ロジック層（DOM・Three.js・通信から完全分離）
│   │   ├── constants.js        # 状態・フェーズ・イベント定義・InputFrame構造
│   │   ├── engine.js           # 固定ステップ決定論的シミュレーション（MatchEngine）
│   │   ├── cpu.js              # CPU AIコントローラ
│   │   └── session.js          # セッション抽象（LocalCpuSession / 将来用 OnlineRoomSessionStub）
│   ├── input/
│   │   └── controller.js       # タッチスライドパッド・ボタン・キーボード統合
│   ├── render/
│   │   ├── scene.js            # Three.js 3D土俵アリーナ・照明・衝撃パーティクル
│   │   ├── wrestler.js         # 3D力士モデル・傾き（芯）表現・技モーション
│   │   └── camera.js           # 一人称／斜め上カメラ切替・縦画面自動補正・シェイク
│   ├── audio/
│   │   └── sfx.js              # Web Audio API 効果音合成（外部音源不要）
│   └── ui/
│       ├── hud.js              # ゲージ・星取り・テロップ・リザルト制御
│       └── share.js            # 共有ボタン（Web Share API / X共有フォールバック）・GA4送信
└── tests/
    └── engine.test.mjs         # Node標準テストランナーによる対戦ロジック自動テスト
```

### 将来のオンライン対戦（ルームコード式）追加に向けて

- `src/game/engine.js` は DOM や Three.js に依存せず、決定論的 PRNG とシリアライズ可能な `InputFrame`（`{ stickX, stickY, pushHeld, pullPressed }`）のみで動作します。
- `src/game/session.js` の `BaseMatchSession` を継承したルーム通信セッションに差し替えるだけで、描画・UI・判定ロジックを変えずにオンライン対戦へ拡張できます。

---

## ローカルでの起動・テスト

ビルドは不要です。リポジトリ直下を静的サーバーで配信してください。

```bash
# 例: Python 3 でローカル起動
python3 -m http.server 8000
# ブラウザで http://localhost:8000/ を開く
```

対戦ロジックの自動テスト（Node.js 18+）：

```bash
node --test tests/engine.test.mjs
```

### GitHub Pages での公開

ビルドステップ不要のため、GitHub リポジトリの **Settings → Pages → Source: Deploy from a branch (`main` / root)** を有効にするだけで公開できます。
