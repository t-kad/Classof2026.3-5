# Supabaseの設定手順

このサイトをSupabaseプロジェクトに接続する手順です。Supabaseプロジェクトは自動では作成されないため、Supabaseアカウントが必要です。

## 1. プロジェクトを作成する

1. [Supabase Dashboard](https://supabase.com/dashboard)を開き、プロジェクトを作成します。
2. プロジェクト名とデータベースのパスワードを設定し、リージョンは選べる場合はTokyoを選択します。データベースのパスワードは安全な場所に保管してください。
3. プロジェクトの作成が完了するまで待ちます。

## 2. テーブルとポリシーを作成する

1. プロジェクトの **SQL Editor** を開き、**New query** を選択します。
2. このリポジトリの [`supabase/schema.sql`](./supabase/schema.sql) を開き、内容をすべてコピーしてSQL Editorに貼り付け、クエリを実行します。
3. **Table Editor** に `posts` と `post_reports` が表示されることを確認します。

このSQLはRealtimeを有効にし、投稿の読み取りを公開します。ブラウザーからテーブルへ直接書き込むことはできません。投稿と通報はEdge Functionを経由します。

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

Edge Functionは投稿内容を検証し、IPアドレスごとに10分間で最大20件までの投稿を許可します。IPアドレスそのものではなく、ソルトを加えてハッシュ化した値を保存します。通報もこのFunctionで受け付けます。24時間以上経過した古いレート制限データは、次のリクエスト時に削除されます。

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

サイトをHTTPSで公開します。別々のブラウザーまたは端末からサイトを開き、一方で投稿した内容が、再読み込みなしでもう一方に表示されることを確認してください。設定したOriginは、ブラウザーに表示されるサイトのOriginと完全に一致する必要があります。

投稿はサイトを開ける人全員にすぐ公開されます。閲覧者は投稿の **通報** ボタンから報告できます。Supabase Dashboardで `post_reports` と `posts` を確認し、不適切な投稿は `posts` から削除してください。削除は接続中のブラウザーにも反映されます。ニックネームでは本人確認ができないため、本名などの個人情報は収集しないでください。卒業後はEdge Functionを無効にするか公開読み取りを停止し、投稿をいつまで保存するか、いつ削除するかを決めてください。

SupabaseのURLと公開キーを設定するまでは、サイトはブラウザー内だけに保存し、その状態を画面に表示します。
