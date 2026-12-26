# 押し相撲アリーナ（OSHI SUMO ARENA）

- **プレイURL**: https://x.gd/cHdtR

ブラウザで遊べる、ビルド不要の **3D押し相撲ゲーム** です。  
立ち止まって押し合い、相手の体勢（バランス）を 0 にして倒せば一本。**2本先取** で勝敗が決まります。

- **CPU対戦** と **オンライン対戦（ルームコード式・P2P / WebRTC）** に対応（対戦ロジックを通信・描画から分離した設計）
- **一人称視点**（デフォルト）と **斜め上視点** を試合中のボタン／`V` キーで切り替え可能
- **ビルド不要の静的サイト構成** のため、そのまま GitHub Pages で公開できます

---

## 操作方法

スマホのマルチタッチ操作（左手で方向・右手でボタン）を前提とし、PCではキーボード・マウスでも快適に遊べます。

| 操作 | スマホ（タッチ） | PC（キーボード / マウス） | 内容 |
| --- | --- | --- | --- |
| **押す角度（左右）** | 左下スライドパッドを左右にドラッグ | `A` / `D` または `←` / `→`（マウスドラッグ可） | 押す方向を調整。相手が傾いている方向へ押すと**芯**を捉えやすい |
| **重心（前後）** | 左下スライドパッドを前後にドラッグ | `W` / `S` または `↑` / `↓` | 前に倒すほど**前傾で押しが強い**が、相手の**引き技に弱い**。後傾は守備的 |
| **通常押し** | 右下 **「押」ボタンをタップ** | `Space` / `J` / `Z` / **左クリック**（短押し） | 基本の押し技。スタミナを消費（連打要素なし） |
| **溜め押し** | 右下 **「押」ボタンを長押し→離す** | `Space` / `J` / `Z` / **左クリック長押し→離す** | 強力な押し技。**溜め中は無防備**で、相手に押されると大きく崩れる |
| **引き技（カウンター）** | 右下 **「引」ボタンをタップ** | `Shift` / `K` / `X` / **右クリック** | 相手の押しタイミングと合うとカウンター成立。**空振りすると大きな隙**ができる |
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
├── styles.css                  # レスポンシブUI・スマホ向けタッチパッド／ボタン・オンライン画面装飾
├── README.md
├── signaling/                  # ★自前シグナリングサーバー（Cloudflare Workers + Durable Objects）
│   ├── wrangler.toml           # Worker名: oshi-sumo-signaling
│   ├── package.json
│   ├── README.md               # デプロイ手順書
│   └── src/
│       ├── index.js            # Worker & SignalingRoom Durable Object
│       └── room.js             # ルーム管理・SDP/ICE中継の純粋ロジック
├── src/
│   ├── main.js                 # ループ制御・CPU/オンライン切替・各モジュール接続
│   ├── config/
│   │   ├── params.js           # ★ゲーム調整パラメータ一元管理
│   │   └── online.js           # ★シグナリングサーバーURL・WebRTC設定（1か所で差し替え）
│   ├── game/                   # ★純粋な対戦ロジック層（DOM・Three.js・通信から完全分離）
│   │   ├── constants.js        # 状態・フェーズ・イベント定義・InputFrame構造
│   │   ├── engine.js           # 固定ステップ決定論的シミュレーション（MatchEngine）
│   │   ├── cpu.js              # CPU AIコントローラ
│   │   ├── kimarite.js         # 決まり手判定・称号解放・localStorage永続化
│   │   ├── session.js          # セッション抽象（BaseMatchSession / LocalCpuSession）
│   │   └── onlineSession.js    # ホスト計算・ゲスト入力送信セッション＆視点ミラーリング
│   ├── net/
│   │   ├── signalingClient.js  # シグナリング用WebSocketクライアント
│   │   └── p2pTransport.js     # WebRTC DataChannel P2P通信・切断検知
│   ├── input/
│   │   └── controller.js       # タッチスライドパッド・ボタン・キーボード統合
│   ├── render/
│   │   ├── scene.js            # Three.js 3D土俵アリーナ・照明・衝撃パーティクル
│   │   ├── wrestler.js         # 3D力士モデル・傾き（芯）表現・技モーション
│   │   └── camera.js           # 一人称／斜め上カメラ切替・縦画面自動補正・シェイク
│   ├── audio/
│   │   └── sfx.js              # Web Audio API 効果音合成（外部音源不要）
│   └── ui/
│       ├── hud.js              # ゲージ・星取り・テロップ・リザルト・再戦状態制御
│       └── share.js            # 共有ボタン（Web Share API / X共有フォールバック）・GA4送信
└── tests/
    ├── engine.test.mjs         # 対戦ロジック自動テスト
    ├── kimarite.test.mjs       # 決まり手・称号・共有文テスト
    ├── signaling.test.mjs      # シグナリングサーバー単体テスト
    └── online.test.mjs         # オンライン対戦セッション・視点ミラー・P2P接続テスト
```

### オンライン対戦（P2P / 自前シグナリング）の構成と設定

- **ホスト権威方式**: 部屋を作ったホストが `MatchEngine` で対戦ロジックを計算し、ゲストは入力（`InputFrame`）を送信して状態とイベントを受け取ります。ゲスト側で視点を対称ミラーリングするため、両者とも手前＝自分・奥＝相手の自然な一人称／斜め上視点で遊べます。
- **シグナリングサーバー**: `signaling/` の Cloudflare Workers + Durable Objects（`oshi-sumo-signaling`）でルーム管理と WebRTC の SDP / ICE candidate 交換のみを行います。デプロイ手順は [`signaling/README.md`](signaling/README.md) を参照してください。
- **サーバー URL の差し替え**: デプロイ後に **[`src/config/online.js`](src/config/online.js)** の `ONLINE_CONFIG.signalingServerUrl` を書き換えてください。

---

## ローカルでの起動・テスト

ビルドは不要です。リポジトリ直下を静的サーバーで配信してください。

```bash
# 例: Python 3 でローカル起動
python3 -m http.server 8000
# ブラウザで http://localhost:8000/ を開く
```

自動テストの実行（Node.js 18+）：

```bash
node --test tests/*.test.mjs
```

### GitHub Pages での公開

ビルドステップ不要のため、GitHub リポジトリの **Settings → Pages → Source: Deploy from a branch (`main` / root)** を有効にするだけで公開できます。
