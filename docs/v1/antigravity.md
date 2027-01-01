[Memory Sidecar](../../README.md) / 導入ガイド

# Antigravity で使う

対象は **Antigravity CLI（`agy`）** です。初回は登録した Git リポジトリを 1 つだけ開きます。複数の案件を区別できないときは、候補を自動で送りません。

**Windows x64 の方へ**　[セットアップ画面](windows.md) で「Antigravity」とプロジェクトを選ぶと、手順 1〜3 が完了します。設定後は [手順 4 へ](#4-antigravity-の-2-件の-hook-を確認する) 進んでください。

手動で導入する場合は手順 1 から進めます。個人設定を変えずに試すには [一時環境のデモ](demo.md) をお使いください。

## 1. v1 をビルドする

Windows・PowerShell 7 の例です。Node.js 26、npm、Git と Antigravity CLI を用意してください。v1 をビルド済みなら、そのフォルダで手順 2 に進みます。

```powershell
git clone https://github.com/solu199/codex-memory-sidecar.git
cd codex-memory-sidecar
npm ci --ignore-scripts
npm run build
```

以降は同じ PowerShell で実行します。起動コマンドに Node.js とビルド先の絶対パスが入るため、登録後もこのフォルダを残してください。

## 2. 変更先をプレビューする

- `$project` は記憶を使いたい **Git リポジトリ** のパスに変えます。1 件以上のコミットが必要です。
- `$name` はノートの保存先に使う名前です。英小文字・数字・ハイフンを使います。
- `$vault` は Git 管理外に置きます。初回は空のフォルダか新規のパスを指定します。ほかの製品で v1 を導入済みなら同じ Vault を指定します。

```powershell
$project = "C:\src\kite"
$name = "kite"
$vault = Join-Path $HOME "Memory Sidecar"
$client = "antigravity"

node dist/cli.js setup --vault $vault --profile $HOME --clients $client --access read
```

`--profile` はユーザーフォルダです。出力の `vault` と `profiles` を見て、変更予定の場所を確認します。標準の登録先は次のとおりです。

| 対象 | ユーザーフォルダからの場所 |
| --- | --- |
| Hook | `.gemini/config/hooks.json` の `memory-sidecar` |
| MCP | `.gemini/config/mcp_config.json` の `mcpServers.memory-sidecar` |
| スキル | `.gemini/config/skills/` |

この手順は Windows 上の Antigravity CLI 1.5.24 で確認した設定に基づいています。App や IDE の画面での動作は未確認です。

## 3. 設定を反映し、プロジェクトを登録する

プレビューが正しければ `--yes` を付けます。既定の `read` では AI に読み取り用の MCP ツールだけを公開します。

```powershell
node dist/cli.js setup --vault $vault --profile $HOME --clients $client --access read --yes
```

次に `bind` でリポジトリとノートの保存先を結びます。既存の登録に製品を追加するときは、**利用を続ける製品も含めて** `$allowed` を指定します。3 製品を併用するなら、次の 1 行目を `$allowed = "codex,claude-code,antigravity"` に変えます。

```powershell
$allowed = $client
node dist/cli.js bind $project --project $name --clients $allowed
```

案件名・対象リポジトリ・許可する製品を確認してから確定します。`unchanged` は同じ設定がすでにあるという意味です。

```powershell
node dist/cli.js bind $project --project $name --clients $allowed --yes
node dist/cli.js doctor $project --profile $HOME
```

診断結果が `status: ok`、`registration: bound` なら、登録したリポジトリを認識できています。実際の会話への反映は次の 2 ステップで確かめます。

## 4. Antigravity の 2 件の Hook を確認する

作業を保存し、起動中の CLI を終了してください。Hook の実行先は `dist/hook.js`、MCP は `dist/mcp.js` です。どちらにも `--client antigravity` が付くことを確認します。

| イベント | 役割 |
| --- | --- |
| `SessionStart` | 最初の入力が渡された場合は、その内容も使って候補を選ぶ |
| `PreInvocation` | モデルを呼ぶ前に候補を更新する。同じ入力で変更がなければ、重複する案内を省く |

**複数の作業フォルダに注意。** `--add-dir` で別の案件を追加すると、開始したフォルダと Hook が受け取る作業場所が異なる場合があります。まずは対象の 1 件だけで試してください。複数のまま照会する方法は [作業場所の指定](reference.md#作業場所の指定) にあります。

## 5. 新しいチャットで試す

完了画面の「**Notes を開く**」から `接続テスト.md` を作り、次の例を書き込んでください。Obsidian でも普段のエディタでも構いません。手動で導入した場合は `$vault` の `Projects/kite/Notes/` に保存します。`kite` は手順 2 の `$name` に合わせます。

```markdown
# 接続テスト

今回の目印は、青い自転車と 17 枚の切手。
```

「青い自転車」と数字は好きなものに変えてください。README の例と区別でき、原文を読んだか確かめやすくなります。候補や取得した本文は AI 製品に渡るため、秘密情報は使いません。

登録した Git フォルダでターミナルを開き、`agy` を実行します。初回は `--add-dir` を付けません。手動導入に使った PowerShell から起動する場合は次のとおりです。

```powershell
Push-Location $project
agy
Pop-Location
```

新しい会話で聞いてください。

> このプロジェクトの接続テストの目印は何？

**確認のポイント**　書いた目印が返り、ツール履歴で `memory_read` を確認できれば、原文まで届いています。数字を変えて保存し、別の新しいチャットで同じ質問をすると、更新の反映も試せます。確認後、このテスト用ノートは削除できます。

自動圧縮直後は、候補 ID が再送されない場合があります。「`memory_recall` で一覧を取り直し、該当ノートを `memory_read` で確認して」と頼んでください。古い ID を推測する必要はありません。

[日々の使い方](usage.md) · [AI に編集を許可する](usage.md#ai-に編集を許可する) · [困ったとき](usage.md#困ったとき)
