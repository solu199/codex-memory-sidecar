# Memory Sidecar

Codex、Claude Code、Antigravity から同じ専用 Obsidian Vault を使う、ローカルの TypeScript 製ツールです。人が保存した Markdown が原本です。ノートに独自の属性を付ける手間も、案件内に指示ファイルを置く手間もありません。

**v1** は案件ごとに、前の判断や失敗事例を次の作業に引き継ぎます。たとえば設定の承認者数が変わると、従来の手順に `[STALE]` が付きます。AI は原文と現行の設定を読み、必要な一文を直せます。その変更だけを後で取り消せます。サーバーの常駐、SQL、Obsidian プラグイン、案件内の `AGENTS.md` は不要です。旧DBは読み込まず、空の専用Vaultから始めます。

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

- `--home`、`MEMORY_SIDECAR_HOME`、OS 既定の順で状態の保存先を選びます。Windows の既定は `%LOCALAPPDATA%/MemorySidecar` です。専用Vaultと状態の保存先は互いに独立させ、Git 作業ツリーの外に置きます。
- `setup`、`bind`、`unbind` は確認用のプレビューを返します。`--yes` で確定します。通常の `setup --yes` で作るのは専用Vault、Vault外の設定と分離Gitです。
- 製品設定まで反映するときだけ、`--profile` にプロファイルのルート、`--clients` に製品一覧を指定します。次の例は上の試験環境の下に専用のユーザーディレクトリを作成します。

```powershell
$profileDir = Join-Path $lab "test-user"
$clients = "codex,claude-code,antigravity"
node dist/cli.js setup --home $state --profile $profileDir --clients $clients --access read
node dist/cli.js setup --home $state --profile $profileDir --clients $clients --access read --yes
node dist/cli.js doctor $project --home $state --profile $profileDir
```

| 製品 | Hook と MCP の設定 | スキル |
| --- | --- | --- |
| Codex | `.codex/hooks.json` と `.codex/config.toml` | `.codex/skills/` |
| Claude Code | `.claude/settings.json` と `.claude.json` | `.claude/skills/` |
| Antigravity | `.gemini/config/hooks.json` と `.gemini/config/mcp_config.json` | `.gemini/config/skills/` |

実際の利用者ディレクトリを明示した場合は `CODEX_HOME` と `CLAUDE_CONFIG_DIR` も確認します。Codex のスキルは `$CODEX_HOME/skills/` に置き、`.agents/skills/` に同じ名前があれば導入を保留します。Claude Code の保存先指定時はその中の `.claude.json` を使います。指定したプロファイルの外にある設定は変更しません。生成したコマンドには Node とビルド済みファイルの絶対パスが入ります。配布先を動かした場合、同名の既存登録との競合は手動で比較してください。

既定の `--access read` は読取3ツールだけを公開します。書込を希望する製品は `--access write` を選び、再度プレビューしてから確定します。製品を再起動し、Hook のコマンドと信頼状態を確認してください。MCP ツールの実行許可は製品側で読取と変更を個別に選びます。導入時に無効化や許可の設定は変更しません。

`bind` はコミットがある Git 作業ツリーを受け付けます。リポジトリ内で使える製品は `--clients` で選びます。新規登録の既定は全3製品、`--clients=` は全拒否です。`--default-branch` にローカルの短名または `refs/remotes/origin/main` のような追跡参照を指定できます。自動提案は手元の `origin/HEAD`、現在ブランチの順です。別worktreeは同じ長期記憶を使い、別cloneには適用されません。

共通領域の利用は初期状態で無効です。`--shared-read` と `--shared-write` を個別に選べます。共通への書込みには両方の許可が必要です。解除は `--no-shared-write --no-shared-read`。`node dist/cli.js unbind $project --home $state --yes` で案件登録と一時参照を解除し、原本と分離Gitを残します。

## Hook と MCP

製品の設定例は `setup` の `registrations` に出力します。起動は `node dist/hook.js --client <製品> --home <設定先>` と `node dist/mcp.js --client <製品> --home <設定先>` です。`node dist/cli.js hook` と `node dist/cli.js mcp` からも呼び出せます。手動の MCP 起動は4ツールが既定です。`--read-only` を付けると読取3ツールに限定します。Hook の通常起動には専用ファイルを使います。

| 製品コード | イベント | 出力 |
| --- | --- | --- |
| `codex`、`claude-code` | `SessionStart`、`UserPromptSubmit`、`PreCompact` | `hookSpecificOutput.additionalContext`。圧縮前は状態を失効し無出力 |
| `antigravity` | `SessionStart`、`PreInvocation` | `injectSteps[].systemMessage.systemMessage`。複数案件であいまいな場合は無出力 |

Hook は題名と候補 ID を中心に、JSON 全体を UTF-8 で 3,000 B 以内に収めます。判断に使う前に原文と今回の条件を確認してください。本文や記憶は実行許可を与えません。

| 読取ツール | 入力例 | 動作 |
| --- | --- | --- |
| `memory_recall` | `{"paths":["src/order.ts"],"task":"再送"}` | 空の引数で一覧。パスは最大5本。事例を引用するノートまで1段だけ。最大300件、16,384 B |
| `memory_search` | `{"query":"注文 再送"}` | `lookup` は語句検索。`conflicts` は同じ話題か正式題名。`inventory` は期間外も含む。`stale` は保留と未照合を区別。変更と消失も表示。既定5件、最大10件 |
| `memory_read` | `{"id":"tmp_0bd635ad"}` | 原文、出典、版、状態、例外、関連候補。見出しは `section`、期間外を整理する場合は `purpose: "curation"` |

一覧に続きがあれば同じ条件と `cursor` を渡します。`changed` なら再取得します。`Notes/` だけが対象です。別の案件、下書き、アーカイブ、履歴、引き継ぎは通常の候補に入りません。通常候補は原本から取得し、読み取っただけで ID や Git コミットを作りません。

MCP が場所を一意に決められないときは同じ会話の `context`、または登録済み案件の現在の絶対ディレクトリ `workspace_path` を指定してください。検証済みの明示指定はランチャーの起動場所より優先します。製品が伝えた案件や会話と矛盾する場合は `scope_unbound` で止まります。参照は別の会話に流用しません。Hook の参照は最長24時間、MCP 照会専用の参照は最長10分です。後者は同じサーバープロセス内でのみ有効です。

自動圧縮で候補IDが見えなくなったら、まず `memory_recall` で現在の一覧を取得し、その結果の `context` と `id` を使って `memory_read` で原文を確認します。Antigravityでは自動圧縮直後に追加のHookが発火しない場合があります。古い要約からIDを推測しません。

## 記憶を残す

`Projects/kite/Notes/` に素の Markdown を保存すると、次の照会で候補になります。最初のH1、なければファイル名から題名を取り、無題でH1もない場合は冒頭の自然な1行から仮題を表示します。Obsidianのプロパティは必要なものだけで構いません。

```markdown
---
memory_kind: decision
memory_topic: refunds
memory_sources: ["docs/refunds.md#再送"]
aliases: [返金のやり直し]
tags: [会計]
---
# 返金の再送条件

同じ注文番号に未処理の依頼があれば、処理状況を確認してから判断する。

## 次の一手
再送前に注文番号で現在の状態を照合する。
```

`memory_apply` は1回1スコープで変更します。変更時に同じ会話または直前の照会の `context` を使い、長期の変更に `reason` を添えます。既存ノートには `memory_read` で全文を読んで得た `id` と `revision` が必要です。原文の版は改行を LF に揃えてから SHA-256 の先頭12桁で表示します。保存直前には元のバイト列、パスと根拠も照合します。

| 操作 | 追加の指定 |
| --- | --- |
| `create` | `title`、H1を除く `body`、`kind`、必要な `sources`。共通への作成時のみ `scope: "shared"` |
| `update` | `edits` で局所編集。初回ID付与だけなら `ensure_id: true` |
| `merge` | 残すノートの `edits` と統合元の `others: [{id, revision}]`。旧IDから後継へ案内 |
| `retire` | 撤回の理由、必要な失効の出典を添える。通常の想起から外し `Archive/` に記録 |
| `verify` | 根拠・条件と本文が今も一致すると確認した場合。本文を変えず検証属性だけ更新 |
| `handoff` | 明示時だけ `done`、`unknown`、`next` を各1行144バイト以内。必要に応じ日時 `until`。取り下げは代わりに `withdraw` へ作成時の `request_id` |

たとえば、以下は同一のノートを訂正する入力です。ID・版・参照は実際に取得した値を使います。

```json
{
  "context": "ctx_0123456789ab",
  "request_id": "refund-rule-01",
  "action": "update",
  "id": "n_0123abcd",
  "revision": "rev_0123456789ab",
  "edits": [
    {"op":"replace","before":"処理状況を確認してから判断する。","after":"処理完了を確認するまでは再送しない。"},
    {"op":"append_section","heading":"例外","create_if_missing":true,"text":"取消済みの場合は担当者に確認する。"},
    {"op":"frontmatter","add":{"tags":["再確認"]}}
  ],
  "reason": "返金手順に取消時の例外が加わった"
}
```

本文の置換は一意な部分に限り、同じ配列内の差分が重なる場合は保存しません。`frontmatter` の `set` は `memory_pin`、`memory_topic`、`memory_status`、`memory_from`、`memory_until`、初回の `memory_kind` と `sources` を扱えます。日時はオフセット付きで、期間の解除は `null`。`add` と `remove` は別名・タグの差分です。引き継ぎは同一worktreeとブランチで最新2件、最長168時間です。無条件の `memory_recall` で照会できます。

### 根拠と適用範囲

- decision、lesson、fact は確認できる出典を1件以上、preference は任意です。principle は同一範囲の独立した lesson を2件以上 `note:n_…` で引用します。出典の一致は機械で調べ、出来事の独立性や反例は原文を読んで判断します。
- 対象は案件からの相対パス、MarkdownのATX見出し、引用した事例です。見出しの比較は、その行から次の同じ深さか浅い見出しの直前までです。事例の確認版では最上位の別名・タグだけを除きます。URLや外部番号は自動取得しません。
- `fresh` はローカルで比較できる範囲が確認値と一致する状態です。`stale_modified` は変更、`stale_missing` は消失、`null` は未確認や照合不能などを示します。確認値の保存には基準ブランチが HEAD の祖先で、対象が基準、HEAD、作業ファイルで一致する必要があります。fetch と checkout は実行しません。
- 反例や未確定条件があれば `set.memory_status: "review"` を指定し、理由と次の確認点を `reason` に書きます。解除は根拠を確認した `update` で `active` を明示します。Obsidianで手動解除したあとに残った `memory_review` は想起に使わず、次回の通常編集で整理します。

共通の5スキルは `skills/` が原本です。`memory-plan` と `memory-review` で過去の判断を作業に当て、`memory-reflect` で結果と依頼を照合します。整理には `memory-meditate`、明示的な引き継ぎには `memory-handoff` を使います。

## 履歴、取り消し、診断

分離Gitに対象スコープの人の変更とAIの差分を順番に記録します。同期や手動保存で時刻とサイズが変わらなくても、記録の前に同じスコープの追跡対象をGitの内容と照合します。確認とID付与だけのときは Git に番号を残し、`Changes/` にファイルを増やしません。引き継ぎは長期履歴から除外します。過去の本文は同じ端末上に残ります。秘密は保存しないでください。秘密候補の除外は完全ではありません。別端末やディスク故障への対策には別途バックアップが必要です。

```powershell
node dist/cli.js undo CH-001 --home $state
# 差分と影響を読んで確定する場合だけ実行
node dist/cli.js undo CH-001 --home $state --yes
```

プレビュー時点で対象内の人の編集を先に保全します。取り消しはVault外の一時worktreeで3方向の照合を試し、確定時に再検査します。後の追記が競合した場合や確認後に対象が変わった場合は、本体への逆差分を適用しません。

`doctor [repo]` は実際に確認した作業場所、基準ブランチ、対象件数、鮮度、保留、衝突、重複ID、不正YAML、分離Gitを報告します。`--profile` を明示すると設定とスキルの配置も確認します。信頼の画面は利用者が確認します。`hook_observed` や `hook_and_mcp_observed` はローカルで処理した記録です。クライアント側が出力を採用したかは別途確認してください。終了値は成功0、要対応1、引数などの誤り2です。

- `changed` は再読、`conflict` は差分と根拠を比較します。`busy` は時間をおいて再試行します。応答を失ったときは同じ `request_id` と同じ入力で確定済みの結果を照合できます。
- `recovery_required` なら自動編集を止め、原本・状態ディレクトリを退避してください。状態下の `pending.json` の基準HEADと対象パス、索引、作業ファイル、残った一時ファイルを比較します。番号、親、対象、コミット内容が一致する場合は次回の変更時に確定を認識できます。未確定分は自動で人の編集とみなさないため、保全して手動で照合するまでマーカーを消さないでください。
- 64件以上の通常の一覧では、短命なHook用に題名・仮題・タグ・出典・検証値などを含むファイル索引を状態下に作る場合があります。ノートの全文やコードそのものは格納しません。通常の起動ではノートの原文と根拠の変更時刻・サイズなどを照合し、索引の失効・破損時は再解析します。索引を削除しても原本は維持されます。MCPと診断は毎回原本を読みます。

## 配布パッケージを手元で試す

ビルド後に `npm pack --ignore-scripts` で作るローカル配布物には、実行時の依存、3つの入口と5本のスキルが含まれます。ビルド済みの配布物を使う場合は Node.js 26、npm と Git を用意してください。次の例ではパッケージのあるディレクトリで、ファイル名を手元の名前に合わせて実行します。

```powershell
$package = (Resolve-Path -LiteralPath ".\Memory-Sidecar-Phase1-v1.tgz").Path
$trial = Join-Path ([System.IO.Path]::GetTempPath()) ("memory-test-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $trial | Out-Null
npm install --prefix $trial --cache (Join-Path $trial "cache") --offline --ignore-scripts --omit=dev --no-audit --no-fund $package
$cli = Join-Path $trial "node_modules/codex-memory-sidecar/dist/cli.js"
node $cli setup --home (Join-Path $trial "state") --vault (Join-Path $trial "vault")
```

ここまでは専用Vaultのプレビューです。製品を登録する設定は変更しません。試験を続ける場合は同じディレクトリで `node $cli` を使い、上記の導入手順に沿って `--home` と `--vault` を試験用のパスに揃えます。試験ディレクトリは一時領域なので、永続利用時には設定前に移動しない保存先へ導入してください。

## 検証と旧版資料

```powershell
npm run format:check
npm run typecheck
npm run lint
npm test
npm run benchmark
```

`npm test` は3つの入口をビルドし、一時ディレクトリ、合成ノート、本物の Git と stdio で試験します。実際の製品の起動や個人設定への登録は含みません。

`npm run benchmark` は200件、別々の根拠200ファイルで、5回の予熱後に各100回測ります。未登録、索引の初回作成、通常の起動、連続無出力、一覧照会を別々に集計します。短い試験は `node scripts/benchmark.mjs 5`。直接起動は Node.js の起動から終了まで、常駐中の MCP は stdio の往復を含みます。各製品のシェル起動時間は別途測定が必要です。

`docs/` の既存資料、`AGENTS-memory-protocol.md`、旧設計メモは 0.x の記録です。v1の導入手順には上記を使用してください。
