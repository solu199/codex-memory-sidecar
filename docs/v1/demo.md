[Memory Sidecar](../../README.md) / お試し

# 設定を変えずに試す

AI 製品や Obsidian を開かずに、質問に合うノートが選ばれるところまで試せます。仮のプロジェクトと Vault は新しい一時フォルダに作ります。個人用の Hook・MCP・スキルや、既存のノートは変更しません。

## 1. v1 をビルドする

Windows・PowerShell 7 の例です。Node.js 26、npm、Git を用意してください。v1 をビルド済みなら、そのフォルダで次に進みます。

```powershell
git clone https://github.com/solu199/codex-memory-sidecar.git
cd codex-memory-sidecar
npm ci --ignore-scripts
npm run build
```

## 2. 試験用の Git リポジトリを作る

ここからは同じ PowerShell で、Memory Sidecar のフォルダから実行します。下の空コミットは一時フォルダ内のサンプルだけに作ります。

```powershell
$lab = Join-Path ([IO.Path]::GetTempPath()) ("sidecar-" + [guid]::NewGuid())
$state = Join-Path $lab "state"
$vault = Join-Path $lab "vault"
$project = Join-Path $lab "kite"

git -c core.quotepath=false init --quiet --initial-branch=main $project
git -c core.quotepath=false -C $project -c user.name=Demo -c user.email=demo@example.invalid commit --quiet --allow-empty -m "Demo"
node dist/cli.js setup --home $state --vault $vault --yes
node dist/cli.js bind $project --home $state --project kite --clients codex --yes
```

`--home` で試験専用の設定と履歴の場所を指定しています。`--profile` を付けていないので、製品の個人設定には登録されません。

## 3. ノートを 2 件書く

```powershell
$notes = Join-Path $vault "Projects/kite/Notes"
$port = Join-Path $notes "プレビューのポート.md"
$release = Join-Path $notes "リリースの手順.md"
Set-Content -LiteralPath $port -Encoding utf8 "プレビューは 4319 番。4173 番は決済モック用。"
Set-Content -LiteralPath $release -Encoding utf8 "公開前に変更履歴を確認する。"
```

## 4. 質問に近いノートを確認する

Codex が送る形式で、開始と質問の 2 回、Hook を呼びます。モデルには接続しません。日本語が文字化けしないよう、このシェルの入出力を UTF-8 にします。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$start = @{
  hook_event_name = "SessionStart"
  session_id = "demo"
  source = "startup"
  cwd = $project
}
$ask = @{
  hook_event_name = "UserPromptSubmit"
  session_id = "demo"
  prompt = "プレビューは何番？"
  cwd = $project
}
foreach ($event in @($start, $ask)) {
  $json = $event | ConvertTo-Json -Compress
  $reply = $json | node dist/hook.js --client codex --home $state
  ($reply | ConvertFrom-Json).hookSpecificOutput.additionalContext
}
```

最初の出力に 2 件の題名が並び、次の出力で **`[TOP]` が「プレビューのポート」に付く** ことを確認します。番号と理由はノート本文にあります。実際の会話では AI が `memory_read` で必要な本文を開きます。

## 5. 同じファイルを直してみる

```powershell
Set-Content -LiteralPath $port -Encoding utf8 "プレビューは 4320 番に変更した。"
$reply = $ask | ConvertTo-Json -Compress | node dist/hook.js --client codex --home $state
($reply | ConvertFrom-Json).hookSpecificOutput.additionalContext
node dist/cli.js doctor $project --home $state
$lab
```

同じノートに `[UPDATED]` が付き、`doctor` の `workspaces` には `"notes": 2` と出ます。編集してもノートは増えません。デモを終えたら、最後に表示された試験用フォルダの中身を確認して片付けられます。

実際の製品で試す場合は、次のガイドの手順 2 から進みます。デモの `$state` と `$vault` は一時保存用です。

[Codex](codex.md) · [Claude Code](claude-code.md) · [Antigravity](antigravity.md)
