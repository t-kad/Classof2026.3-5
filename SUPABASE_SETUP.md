# Supabaseの設定手順

このサイトをSupabaseプロジェクトに接続する手順です。Supabaseプロジェクトは自動では作成されないため、Supabaseアカウントが必要です。

## 1. プロジェクトを作成する

1. [Supabase Dashboard](https://supabase.com/dashboard)を開き、プロジェクトを作成します。
2. プロジェクト名とデータベースのパスワードを設定し、リージョンは選べる場合はTokyoを選択します。データベースのパスワードは安全な場所に保管してください。
3. プロジェクトの作成が完了するまで待ちます。

## 2. テーブルとポリシーを作成する

1. プロジェクトの **SQL Editor** を開き、**New query** を選択します。
2. このリポジトリの [`supabase/schema.sql`](./supabase/schema.sql) を開き、内容をすべてコピーしてSQL Editorに貼り付け、クエリを実行します。すでにテーブルを作成済みの場合も、日付・写真用の列とStorage設定を追加するため、更新後のSQL全体を再実行してください。既存の投稿は削除されず、日付は月の中日（2027年3月分のみ3月5日）として補完されます。
3. **Table Editor** に `posts`、`post_reports`、`post_owners` が表示されることを確認します。`post_owners` は削除権限のハッシュを保持し、ブラウザーからは読み書きできません。

このSQLはRealtimeを有効にし、投稿の読み取りを公開します。写真用の `memory-photos` バケットも公開読み取りで作成しますが、アップロードはEdge Function経由に限定します。ブラウザーからテーブルやStorageへ直接書き込むことはできません。

## 3. サイトの公開接続情報を設定する

1. Supabase Dashboardの **Project Settings → API Keys** を開きます（Dashboardの表示によっては **Project Settings → API** の場合があります）。
2. **Project URL** と **Publishable key** をコピーします。以前からある `anon` キーも利用できます。
3. [`supabase-config.js`](./supabase-config.js) を編集します。

```js
window.CLASSOF2026_SUPABASE = {
    url: "https://YOUR_PROJECT_REF.supabase.co",
    anonKey: "YOUR_PUBLIC_PUBLISHABLE_OR_ANON_KEY"
};
```

URLとPublishable/anonキーは、ウェブサイト上で公開されることを前提とした値です。ここに `secret` キーや `service_role` キーを設定しないでください。

## 4. CLIをインストールし、Edge Functionを公開する（Windows）

Edge Functionは投稿内容と年表の日付を検証し、投稿・通報・削除を受け付けます。`schema.sql` ではIPアドレスごとに10分間で最大100回までに制限し、IPアドレスそのものではなく、ソルトを加えてハッシュ化した値を保存します。この変更は更新後のSQLを実行すると反映されます。写真はブラウザーで最大1600pxのWebPに変換してメタデータを除き、5MB以下にしてから送信します。24時間以上経過した古いレート制限データは、次のリクエスト時に削除されます。

1. 通常権限（管理者として起動していない）のPowerShellで、Scoopをインストールします。実行ポリシーの確認が表示された場合は内容を確認して許可してください。

```powershell
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
irm get.scoop.sh | iex
```

2. インストール後、PowerShellをいったん閉じて開き直します。その後、CLI用のScoopバケットを追加してSupabase CLIをインストールします。

```powershell
scoop bucket add supabase https://github.com/supabase/scoop-bucket.git
scoop install supabase
```

Scoopをインストールしたのに `scoop` が見つからない場合、VS Codeが古いPATHを保持していることがあります。まずVS Codeのターミナルを閉じて開き直してください。それでも見つからない場合は、現在のPowerShellでPATHを一時更新します。

```powershell
$env:Path += ";$env:USERPROFILE\scoop\shims"
Get-Command scoop
```

`Get-Command scoop` でパスが表示されたら、CLI用のScoopバケットを追加してSupabase CLIをインストールします。

3. このプロジェクトのフォルダーでPowerShellを開き、CLIにログインしてプロジェクトを紐付けます。

```powershell
supabase login
supabase link --project-ref qnassprokjvvkbdbbhne
supabase functions deploy submit-post
```

学校などのネットワークでCLIから公開できない場合は、Dashboardの **Edge Functions → `submit-post` → Edit function** を開き、リポジトリの [`supabase/functions/submit-post/index.ts`](./supabase/functions/submit-post/index.ts) の内容に置き換えて **Deploy updates** を選びます。SQL Editorで更新済みの `schema.sql` を実行してからFunctionを更新してください。`verify_jwt = false` の設定も必要です。

FunctionはSupabaseが環境変数として提供する `SUPABASE_URL` とサーバー専用キーを読み込みます。Dashboardの **Edge Functions → Secrets** で、次の値を追加してください。

- `PUBLIC_API_KEY`：`supabase-config.js` の `anonKey` に設定したものと同じ公開キー
- `ALLOWED_ORIGINS`：サイトのHTTPSのURL（Origin）。パスや末尾の `/` は含めません。GitHub Pagesの場合は通常 `https://YOUR_ACCOUNT.github.io` の形式です。
- `RATE_LIMIT_SECRET`：32文字以上のランダムな文字列。Supabase Secrets内だけで管理してください。

必要であれば、PowerShellでランダムな値を生成できます。

```powershell
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
[Convert]::ToBase64String($bytes)
$rng.Dispose()
```

サイトを複数のOriginで公開する場合は、カンマで区切って指定できます。`*` や `file://` は指定しないでください。別の端末から投稿を共有するには、サイトをHTTPSで公開する必要があります。

CLIの別のインストール方法は[Supabase公式CLIガイド](https://supabase.com/docs/guides/local-development/cli/getting-started)を参照してください。Supabaseは `SUPABASE_SECRET_KEYS` などのサーバー用キーを環境変数として提供します。このFunctionは以前の `SUPABASE_SERVICE_ROLE_KEY` も利用できます。どちらのサーバー用キーもウェブサイトのコードに書かないでください。

## 5. サイトを公開して動作を確認する

サイトをHTTPSで公開します。別々のブラウザーまたは端末からサイトを開き、上部の年表スライダーで時期を選ぶか、行事の日付範囲をタップしてその頃を選び、投稿が年表に加わることを確認してください。行事の期間をタップすると、その期間の中ほどが選ばれ、その期間内の日付で投稿すると行事の枠内に表示されます。行事の期間外に選んだ投稿は、行事のあいだの年表に表示されます。投稿カードには日付を表示せず、行事の日付は時期の目安として表示します。写真を選ぶと、投稿と一緒に公開されます。写真はサイトを開ける人が閲覧できるため、写っている人の同意を得てください。投稿したブラウザーには削除ボタンが表示され、削除後は他のブラウザーにも反映されることを確認します。別のブラウザーにも再読み込みなしで新しい投稿が表示されることを確認します。設定したOriginは、ブラウザーに表示されるサイトのOriginと完全に一致する必要があります。

投稿はサイトを開ける人全員にすぐ公開されます。投稿時に発行する削除用の秘密情報は投稿したブラウザーだけに保存され、そのブラウザーからのみ削除できます。ブラウザーの保存データを消去すると削除できなくなります。また、更新前に作成された投稿には削除用情報がないため、Dashboardから管理者が削除してください。Dashboardで投稿を直接削除する場合、写真付き投稿のファイルは `image_path` の値に対応するStorageの `memory-photos` バケットからも削除してください。閲覧者は投稿の **通報** ボタンから報告できます。ニックネームでは本人確認ができないため、本名などの個人情報は収集しないでください。卒業後はEdge Functionを無効にするか公開読み取りを停止し、投稿と写真をいつまで保存するか、いつ削除するかを決めてください。

SupabaseのURLと公開キーを設定するまでは、サイトはブラウザー内だけに保存し、その状態を画面に表示します。

## 6. 投稿と写真を一括削除する

公開前のサンプル投稿を消す場合は、リポジトリのルートでPowerShellを開き、まず確認のみを実行します。

```powershell
.\tools\reset-supabase-data.ps1
```

スクリプトは `supabase-config.js` から対象プロジェクトを読み取り、投稿数と `memory-photos` のファイル数を表示します。実際に削除する場合は `-Execute` を付けます。

```powershell
.\tools\reset-supabase-data.ps1 -Execute
```

実行時はSupabase Dashboardの **Project Settings → API Keys → Legacy API keys** にある `service_role` キーを隠し入力し、画面に表示されたプロジェクトIDを含む確認語を入力します。`anon` / Publishable keyは使わないでください。キーはソースやチャットに貼らず、スクリプトにも保存しないでください。

スクリプトは `memory-photos` の全ファイルを削除して空であることを確認した後、`posts` の全行を削除します。`post_reports` と `post_owners` は外部キーで連動削除されます。テーブル、設定、レート制限データは残ります。削除は取り消せません。処理中にエラーが起きた場合は、一部の写真だけ削除済みの可能性があるため、表示された段階を確認してから再実行してください。実行中に新しい投稿が作られないよう、公開サイトを一時停止してから作業してください。
