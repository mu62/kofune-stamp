# KOFUNE SAKE スタンプカード

店頭で飲んだSAKEを集めるスタンプカードです(ボトル購入は対象外)。

- `index.html` … アプリ本体(1ファイル。GitHub Pagesなどにそのまま置けます)
- `apps-script/Code.gs` … 保存先(Google Apps Script + スプレッドシート)
- `dev/` … 編集用ソースとビルド(`python3 -I dev/build.py`)

## しくみ
- スタッフは最強DBから「取り込む」ボタンでSAKEを登録します(提供済み/次回予定を選ぶ)。手で追加もできます。提供期間は持ちません。
- 現在提供中のお酒は、`index.html` の `MENU_URL` に入れたWEBメニューへのリンクで案内します。
- お会計のあと、スタッフが飲んだSAKEを選んで「QRを作る」。お客さんが読み取ると、選んだ全部のスタンプが押されます。QRは3時間有効で、1枚のカードだけ使えます。過去のSAKEも選べます。
- スタンプは銘柄(例: 直6)ごとにスプレッドシートへ保存。復元コードでカードを戻せます。
- 画面は日本語/英語(お客さん側)。スタッフ画面は日本語です。

## セットアップ
1. 新しいGoogleスプレッドシートを作成(シャンカラ堂さんとは別)。
2. 拡張機能 → Apps Script に `Code.gs` を貼り付けて保存。
3. プロジェクトの設定 → スクリプトプロパティに `STAFF_PASS`(8文字以上のスタッフ用パスワード)を追加。
4. デプロイ → ウェブアプリ(実行ユーザー=自分 / アクセス=全員)。このアカウントは最強DBとメニューマスターを読める必要があります(初回に承認)。
5. `index.html`(元は `dev/src.html`)の `const API_URL = '';` に発行URLを入れて、`python3 -I dev/build.py` で再ビルド。
6. 公開(GitHub Pages)。スタッフ画面は `公開URL/#staff`。

`API_URL` が空のままなら、端末内だけで動く試用モードです(試用パスワード `kofune-test`)。

## お客さんの任意ログイン(LINE / Google)
復元コードはそのまま使え、ログインは「あれば便利」の追加機能です。ログインしたアカウントは、いまのカードに結び付きます(別の端末でログインすると同じカードが開きます)。保存するのは各サービスの利用者IDだけです。
設定しないあいだは、ログインのボタンは表示されません。

**Google**
1. Google Cloud Console で「OAuth クライアントID」(種類: ウェブアプリケーション)を作成。承認済みのJavaScript生成元に `https://mu62.github.io` を追加。
2. クライアントIDを、Apps Scriptのスクリプトプロパティ `GOOGLE_CLIENT_ID` と、`dev/src.html` の `GOOGLE_CLIENT_ID` の両方に入れる。

**LINE**
1. LINE Developers で「LINEログイン」のチャネルを作成(公開済みにする)。コールバックURLに `https://mu62.github.io/kofune-stamp/` を登録。
2. チャネルIDを `LINE_CHANNEL_ID`(スクリプトプロパティと `dev/src.html` の両方)、チャネルシークレットをスクリプトプロパティ `LINE_CHANNEL_SECRET`(HTMLには入れない)に入れる。

`dev/src.html` を直したら `python3 -I dev/build.py` で `index.html` を作り直します。
