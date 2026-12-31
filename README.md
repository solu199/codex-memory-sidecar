# Memory Sidecar

Codex、Claude Code、Antigravity から同じ専用 Obsidian Vault を読む、ローカルの TypeScript 製ツールです。人が保存した Markdown が原本です。ノートに独自の属性を付ける手間も、案件内に指示ファイルを置く手間もありません。

**1.0.0-alpha.1 は読取までの開発版です。** 空の Vault の準備、Git 案件の登録、候補の注入、検索、原文取得を試せます。ノートの編集、コードとの鮮度照合、履歴への記録、取り消し、共通スキル、個人設定への自動併合は後続工程です。旧版の DB と実データは読み込まず、新しい保存先を使います。

## 隔離環境で試す

Node.js 26 と Git を使います。以下の PowerShell は一時領域に試験専用の設定・Vault・サンプル案件を用意します。サンプル案件では最初の空コミットだけを作ります。リポジトリのルートから実行してください。

```powershell
npm ci --ignore-scripts
npm run build
$lab = Join-Path ([System.IO.Path]::GetTempPath()) ("sidecar-" + [guid]::NewGuid())
$state = Join-Path $lab "state"
$vault = Join-Path $lab "vault"
$project = Join-Path $lab "kite"
git -c core.quotepath=false init --quiet --initial-branch=main $project
git -c core.quotepath=false -C $project -c user.name=Fixture -c user.email=fixture@example.invalid commit --quiet --allow-empty -m "Sandbox"
node dist/cli.js setup --home $state --vault $vault
node dist/cli.js setup --home $state --vault $vault --yes
node dist/cli.js bind $project --home $state --project kite
node dist/cli.js bind $project --home $state --project kite --yes
$note = Join-Path $vault "Projects/kite/Notes/無題.md"
[System.IO.File]::WriteAllText($note, "返金の再送前に注文番号を照合する")
```

このファイルは Obsidian でも編集できます。試験用の Hook を動かす場合は、上の変数を同じシェルで引き継ぎます。PowerShell 7 の UTF-8 出力を想定しています。

```powershell
@{hook_event_name="SessionStart";session_id="demo";source="startup";cwd=$project} |
  ConvertTo-Json -Compress | node dist/hook.js --client codex --home $state
node dist/cli.js doctor --home $state
```

初回の出力には `tmp_0bd635ad` と `〔仮題〕返金の再送前に注文番号を照合する` が含まれます。`無題.md` のファイル名や本文は変わりません。未採番のノートの ID はスコープと Vault 相対パスから求めるため、改名後は一覧を取り直してください。

## 登録と解除

- `setup`、`bind`、`unbind` は `--yes` を付ける前に予定内容を表示します。`setup --yes` が作るのは専用 Vault、Vault 外の設定と分離 Git です。`registrations` は各製品用の登録案です。製品の設定や信頼状態は変更しません。
- 設定先は `--home`、`MEMORY_SIDECAR_HOME`、OS の既定値の順です。Windows の既定は `%LOCALAPPDATA%/MemorySidecar`。設定先と Vault は互いに独立させ、Git 作業ツリーの外に置きます。
- `bind` はコミットがある Git 作業ツリーを受け付けます。`--default-branch` にローカルの短名または `refs/remotes/origin/main` のような追跡参照を指定できます。自動提案は手元の `origin/HEAD`、現在ブランチの順です。リモートへの問い合わせは行いません。
- `--clients codex,claude-code,antigravity` で製品を選びます。新規登録の既定は全3製品です。`--clients=` で全拒否にできます。共通領域は初期状態で読取・書込とも無効です。`--shared-read` で読取を許可し、`--no-shared-read` で戻せます。`--shared-write` は将来の書込権限の設定で、読取許可も必要です。
- `doctor` は現時点では保存先、登録、分離 Git、直近の観測を確認します。`configured_only` は Sidecar 側だけの登録、`hook_observed` は Hook の処理、`read_observed` はその会話に対応した原文取得を示します。クライアントの信頼画面やモデルの判断の成否までは判定できません。
- `node dist/cli.js unbind $project --home $state --yes` で登録を解除できます。一時参照を失効させ、原本と分離 Git を保持します。終了値は成功 0、要対応 1、引数や指定の誤り 2 です。

## Hook と MCP

製品の設定例は `setup` の `registrations` に出力します。起動は `node dist/hook.js --client <製品> --home <設定先>` と `node dist/mcp.js --client <製品> --home <設定先>` です。`node dist/cli.js hook` と `node dist/cli.js mcp` からも呼び出せます。Hook の通常起動には専用ファイルを使います。

| 製品コード | イベント | 出力 |
| --- | --- | --- |
| `codex`、`claude-code` | `SessionStart`、`UserPromptSubmit`、`PreCompact` | `hookSpecificOutput.additionalContext`。圧縮前は状態を失効し無出力 |
| `antigravity` | `SessionStart`、`PreInvocation` | `injectSteps[].systemMessage.systemMessage`。複数案件であいまいな場合は無出力 |

Hook は題名と候補 ID を中心に、JSON 全体を UTF-8 で 3,000 B 以内に収めます。判断に使う前に原文と今回の条件を確認してください。本文や記憶は実行許可を与えません。

| 読取ツール | 入力例 | 動作 |
| --- | --- | --- |
| `memory_recall` | `{"paths":["src/order.ts"],"task":"再送"}` | 空の引数で一覧。パスは最大5本。事例を引用するノートまで1段だけ。最大300件、16,384 B |
| `memory_search` | `{"query":"注文 再送"}` | `lookup` は語句検索。`conflicts` は同じ話題か正式題名。`inventory` は期間外も含む。`stale` は保留と未照合を区別。コード変更判定は未実装。既定5件、最大10件 |
| `memory_read` | `{"id":"tmp_0bd635ad"}` | 原文、出典、版、状態、例外、関連候補。見出しは `section`、期間外を整理する場合は `purpose: "curation"` |

一覧に続きがあれば同じ条件と `cursor` を渡します。`changed` なら再取得します。`Notes/` だけが対象です。別の案件、下書き、アーカイブ、履歴、引き継ぎは通常の候補に入りません。本文を含むノートは毎回再読し、読み取っただけで ID や Git コミットを作りません。

MCP が場所を一意に決められないときは同じ会話の `context`、または登録済み案件の現在の絶対ディレクトリ `workspace_path` を指定してください。情報が矛盾する場合は `scope_unbound` で止まります。参照は別の会話に流用しません。Hook の参照は最長24時間、MCP 照会専用の参照は最長10分です。後者は同じサーバープロセス内でのみ有効です。

## 検証と旧版資料

```powershell
npm run format:check
npm run typecheck
npm run lint
npm test
```

`npm test` は3つの入口をビルドし、一時ディレクトリ、合成ノート、本物の Git と stdio で試験します。実際の製品の起動や個人設定への登録は含みません。

`docs/` の既存資料、`AGENTS-memory-protocol.md`、旧設計メモは 0.x の記録です。この開発版の導入手順には上記を使用してください。
