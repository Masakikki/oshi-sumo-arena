# oshi-sumo-signaling（WebRTC シグナリングサーバー）

「押し相撲アリーナ」のオンライン対戦（P2P / WebRTC）で使用する、最小構成のシグナリングサーバーです。  
**Cloudflare Workers + Durable Objects** 上で動作し、ルームコード式の部屋管理と WebRTC 接続情報（SDP offer/answer・ICE candidate）の交換のみを行います。対戦本体の通信は WebRTC DataChannel による P2P で直接行われます。

## 構成ファイル

- `wrangler.toml` — Worker 設定（Worker 名：`oshi-sumo-signaling`、Durable Object バインディング：`SIGNALING_ROOMS` / `MATCHMAKING_QUEUE`）
- `src/index.js` — Cloudflare Worker エントリポイント & `SignalingRoom` / `MatchmakingQueue` Durable Object
- `src/room.js` — ルーム管理・SDP/ICE 中継の純粋ロジック（Node.js テスト対象）
- `src/queue.js` — ランダムマッチ待機キューの純粋ロジック（Node.js テスト対象）
- `package.json` — `wrangler` 実行用スクリプト

---

## デプロイ手順

### 前提条件

- Node.js 18 以上がインストールされていること
- Cloudflare アカウントを作成済みであること（Workers 無料プランで利用可能：`wrangler.toml` は無料プラン対応の `new_sqlite_classes` を使用しています）

### 1. 依存パッケージをインストール

```bash
cd signaling
npm install
```

### 2. Cloudflare にログイン

```bash
npx wrangler login
```

ブラウザが開くので、Cloudflare アカウントで認証を許可してください。

### 3. デプロイを実行

```bash
npm run deploy
```

（または `npx wrangler deploy`）

デプロイに成功すると、以下のような Worker URL が表示されます。

```text
https://oshi-sumo-signaling.<あなたのサブドメイン>.workers.dev
```

### 4. 疎通確認

ブラウザまたは `curl` で `/health` にアクセスし、JSON が返ることを確認します。

```bash
curl https://oshi-sumo-signaling.<あなたのサブドメイン>.workers.dev/health
# 期待される応答: {"ok":true,"service":"oshi-sumo-signaling"}
```

### 5. ゲーム側のシグナリングサーバー URL を差し替える

リポジトリ直下の **`src/config/online.js`** を開き、`signalingServerUrl` を手順 3 で発行された URL に書き換えてください。

```js
// src/config/online.js
export const ONLINE_CONFIG = Object.freeze({
  signalingServerUrl: 'wss://oshi-sumo-signaling.<あなたのサブドメイン>.workers.dev',
  // ...
});
```

> **補足**: `https://...` を指定してもクライアント側で自動的に `wss://...` へ変換して接続しますが、`wss://...` での指定を推奨します。

---

## ローカル開発・動作確認

ローカル環境でシグナリングサーバーを起動したい場合：

```bash
cd signaling
npm run dev
```

デフォルトでは `http://localhost:8787`（WebSocket は `ws://localhost:8787`）で待ち受けます。  
テスト時に `src/config/online.js` の `signalingServerUrl` を `'ws://localhost:8787'` に変更するか、ブラウザの URL クエリ `?signaling=ws://localhost:8787` を付けることでローカルのシグナリングサーバーに接続できます。

---

## プロトコル概要

### ルームコード対戦（`/ws`）
- 接続先: `GET /ws?room=<ROOM_CODE>&role=host|guest`（WebSocket Upgrade）
- サーバー → クライアント:
  - `room_created` / `room_joined` / `peer_joined` / `peer_left`
  - `signal`（相手からの `offer` / `answer` / `candidate`）
  - `pong` / `error`（`ROOM_NOT_FOUND`, `ROOM_FULL`, `ROOM_ALREADY_EXISTS` 等）
- クライアント → サーバー:
  - `{ "type": "signal", "signal": { "type": "offer" | "answer" | "candidate", ... } }`
  - `{ "type": "ping", "ts": 1234567890 }`

### ランダムマッチ待機キュー（`/matchmaking`）
- 接続先: `GET /matchmaking?clientId=<CLIENT_ID>&title=<PLAYER_TITLE>`（WebSocket Upgrade）
- サーバー → クライアント:
  - `queued`（待機登録完了）
  - `matched`（`{ roomCode, role: "host" | "guest", opponentTitle }` — 先に待っていた側が `host`）
  - `cancelled` / `pong` / `error`（`INVALID_CLIENT_ID`, `DUPLICATE_QUEUE` 等）
- クライアント → サーバー:
  - `{ "type": "cancel" }`（明示キャンセル）
  - `{ "type": "ping", "ts": 1234567890 }`（待機維持）
