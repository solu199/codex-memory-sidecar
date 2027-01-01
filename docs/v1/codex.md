[Memory Sidecar](../../README.md) / 導入ガイド

# Codex で使う

登録した Git リポジトリを Codex で開くと、新しいチャットにそのプロジェクトの記憶が届きます。自動想起には **3 件の Hook の信頼設定** が必要です。

**Windows x64 の方へ**　[セットアップ画面](windows.md) で「Codex」とプロジェクトを選ぶと、手順 1〜3 が完了します。設定後は [手順 4 へ](#4-codex-で-3-件の-hook-を確認する) 進んでください。

手動で導入する場合は手順 1 から進めます。個人設定を変えずに試すには [一時環境のデモ](demo.md) をお使いください。

## 1. v1 をビルドする

Windows・PowerShell 7 の例です。Node.js 26、npm、Git と Codex を用意してください。v1 をビルド済みなら、そのフォルダで手順 2 に進みます。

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
$client = "codex"

node dist/cli.js setup --vault $vault --profile $HOME --clients $client --access read
```

`--profile` はユーザーフォルダです。出力の `vault` と `profiles` を見て、変更予定の場所を確認します。標準の登録先は次のとおりです。

| 対象 | ユーザーフォルダからの場所 |
| --- | --- |
| Hook | `.codex/hooks.json` |
| MCP | `.codex/config.toml` の `mcp_servers.memory-sidecar` |
| スキル | `.codex/skills/` |

`CODEX_HOME` を指定している場合はその場所を使います。`.agents/skills/` に同名のスキルがあると、重複を防ぐため登録が止まります。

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

## 4. Codex で 3 件の Hook を確認する

Codex を再起動して Hook の一覧を開きます。未信頼のままでは自動想起が動きません。次の 3 件について、実行先がセットアップ完了画面に表示された `dist/hook.js`（手動の場合は自分でビルドしたもの）で、`--client codex` と意図した `--home` が付いていることを確認し、その定義だけを信頼します。

| イベント | 役割 |
| --- | --- |
| `SessionStart` | 会話の開始時にプロジェクトの候補一覧を渡す |
| `UserPromptSubmit` | 質問に関連する候補を優先して渡す |
| `PreCompact` | 会話を圧縮する前に古い参照を破棄する。出力なしで正常 |

Windows では登録コマンドの先頭に PowerShell の呼び出し演算子 `&` が付きます。Hook の信頼設定と、MCP ツールの実行許可は別々です。

## 5. 新しいチャットで試す

完了画面の「**Notes を開く**」から `接続テスト.md` を作り、次の例を書き込んでください。Obsidian でも普段のエディタでも構いません。手動で導入した場合は `$vault` の `Projects/kite/Notes/` に保存します。`kite` は手順 2 の `$name` に合わせます。

```markdown
# 接続テスト

今回の目印は、青い自転車と 17 枚の切手。
```

「青い自転車」と数字は好きなものに変えてください。README の例と区別でき、原文を読んだか確かめやすくなります。候補や取得した本文は AI 製品に渡るため、秘密情報は使いません。

Codex アプリで登録した Git フォルダをプロジェクトとして開き、新しいチャットで聞いてください。プロジェクトに属さないチャットでは自動想起は働きません。

> このプロジェクトの接続テストの目印は何？

**確認のポイント**　書いた目印が返り、ツール履歴で `memory_read` を確認できれば、原文まで届いています。数字を変えて保存し、別の新しいチャットで同じ質問をすると、更新の反映も試せます。確認後、このテスト用ノートは削除できます。

`doctor` に `trust_unconfirmed` と出ても、それだけでは未信頼と断定できません。Codex 側の表示を確認します。登録後もツールが見えない場合は、開いている作業を保存し、製品を再起動して新しいチャットで確認してください。

[日々の使い方](usage.md) · [AI に編集を許可する](usage.md#ai-に編集を許可する) · [困ったとき](usage.md#困ったとき)
