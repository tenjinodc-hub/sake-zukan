# 日本酒図鑑

飲んだ日本酒のラベルを撮るだけで記録できる、iPhoneのホーム画面に置けるWebアプリ。

- 記録と写真は **iPhoneの中（ブラウザの保存領域）だけ** に保存。どこのサーバーにも送らない
- ラベル読み取りのときだけ、縮小した写真を自分の中継サーバー（Cloudflare Worker）経由でClaudeに送る
- このリポジトリにはプログラムだけが入っていて、個人の記録は入っていない

## ファイル

| ファイル | 役割 |
|---|---|
| `index.html` | アプリ本体 |
| `manifest.webmanifest` / `icon-*.png` / `apple-touch-icon.png` | ホーム画面のアイコンと名前 |
| `sw.js` | 圏外でもアプリを開けるようにする |
| `worker/worker.js` | ラベル読み取りの中継サーバー（Cloudflareに置く。GitHub Pagesでは使わない） |

## 中継サーバーの設定（Cloudflare Workers・無料枠で足りる）

1. https://dash.cloudflare.com でアカウントを作る
2. 「Workers & Pages」→「作成」→「Workerを作成」→ 名前を `sake-label` にしてデプロイ
3. 「コードを編集」で中身を全部消し、`worker/worker.js` を貼り付けて「デプロイ」
4. Workerの「設定」→「変数とシークレット」に次を追加
   - `ANTHROPIC_API_KEY`（種類：シークレット）… https://console.anthropic.com で発行したAPIキー
   - `APP_TOKEN`（種類：シークレット）… 自分で決める長めの合言葉
   - `ALLOWED_ORIGIN`（種類：テキスト）… `https://tenjinodc-hub.github.io`
5. WorkerのURL（`https://sake-label.＜アカウント名＞.workers.dev`）を控える

## iPhoneでの使い方

1. SafariでアプリのURLを開く
2. 共有ボタン →「ホーム画面に追加」
3. ホーム画面のアイコンから開き、右上の歯車 → 中継サーバーのURLと合言葉を入れて保存
4. 「撮って記録」→ 撮影 → ★とメモ → 登録

## 注意

- **機種変更・アプリ削除の前に**、歯車 →「書き出す」でバックアップを取る（「ファイルに保存」でiCloud Driveへ）
- Anthropic側の料金：1枚の読み取りで数円程度。console.anthropic.com で月の上限額を設定しておくと安心
