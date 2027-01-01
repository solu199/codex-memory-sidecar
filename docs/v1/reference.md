[Memory Sidecar](../../README.md) / 技術資料

# v1 技術リファレンス

[CLI](#cli) · [Hook](#hook) · [MCP](#mcp) · [ノートと鮮度](#ノートと鮮度) · [履歴と復旧](#履歴と復旧) · [配布とテスト](#配布とテスト) · [性能測定](#性能測定)

導入手順は [Windows セットアップ](windows.md) または [Codex](codex.md)・[Claude Code](claude-code.md)・[Antigravity](antigravity.md) を参照してください。CLI の例はビルド済みの Memory Sidecar のルートから実行します。

## CLI

| コマンド | 役割 |
| --- | --- |
| `setup` | 空の専用 Vault、設定、Vault 外の Git 履歴を初期化。`--profile` と `--clients` を指定すると製品の個人設定にも登録 |
| `bind <repo>` | Git リポジトリに案件名、許可製品、基準ブランチを設定 |
| `unbind <repo>` | 登録と一時参照を解除。ノートと履歴、製品側の設定は残る |
| `doctor [repo]` | 登録先、履歴、実行状況を診断。`--profile` で個人設定とスキルの配置も確認 |
| `undo CH-001` | AI の変更 1 件を取り消す。[手順とプレビューの注意](usage.md#ai-の変更を取り消す) |
| `hook` / `mcp` | 標準入出力で製品と接続。通常は専用の `dist/hook.js` と `dist/mcp.js` から起動 |

### 保存場所と権限

- `--vault` は Markdown の原本、`--home` は設定、分離 Git、会話の一時参照や索引を置く場所です。互いに重ならない Git 管理外のフォルダを使います。
- 設定先の優先順は `--home`、環境変数 `MEMORY_SIDECAR_HOME`、OS の既定値です。Windows の既定値は `%LOCALAPPDATA%/MemorySidecar` です。
- `--profile` はユーザーフォルダです。`setup` は `--yes` を付ける前に `profiles[].changes`、`registrations`、`permissions` を確認できます。既存の同名設定やスキルと競合したら差分を手動で確認します。
- `setup --access read` は読取用 3 ツール、`--access write` は変更用を加えた 4 ツールを登録します。直接 `mcp` を起動するときは 4 ツールが既定です。読み取りに限定するには `--read-only` を指定します。

### プロジェクトの登録と解除

登録解除後は、同じ Git 共通ディレクトリの実体を持つリポジトリだけが以前の名前で再登録できます。別のクローンや以前の所有元を確認できない保管庫では、新しい名前を指定してください。同じ場所に別のクローンを作り直した場合も対象です。公開前の v1 から引き継いだ登録に `git_identity` がないときは、元のリポジトリを確認してから `bind` で再登録してください。

`$project` はコミットのある Git 作業ツリーの絶対パスです。`bind` と `unbind` はプレビューを読み、進める場合のみ同じコマンドに `--yes` を付けます。

```powershell
node dist/cli.js bind $project --project kite --clients "codex,claude-code" --default-branch main
```

- 登録名は先頭が英小文字または数字の 1〜48 文字で、以降はハイフンも使えます。登録済みの名前は変更できません。同じ Git 管理領域の worktree は長期ノートを共有し、別の clone は別登録になります。
- `--clients` はその案件で許可する製品の**全リスト**です。省略時は新規なら 3 製品、既存なら従来のままです。`--clients=` で全製品を無効にできます。
- 基準はローカルブランチの短名、または `refs/remotes/origin/main` のような追跡参照です。新規で省略すると、手元の `origin/HEAD`、現在のブランチの順で選びます。
- `Shared/Notes/` は初期状態で無効です。共有の読み取りには `--shared-read`、書き込みにはこれと `--shared-write` の両方が必要です。無効に戻すには `--no-shared-write --no-shared-read` を指定します。

登録を外す場合は対象のリポジトリであることを確認します。取り消しやデータ消去のコマンドとは別です。

```powershell
node dist/cli.js unbind $project
```

## Hook

`node dist/hook.js --client <製品コード> --home <設定先>` が入力を受け取ります。登録時のタイムアウトは 5 秒です。

| 製品コード | イベント | 出力 |
| --- | --- | --- |
| `codex`、`claude-code` | `SessionStart`、`UserPromptSubmit`、`PreCompact` | `hookSpecificOutput.additionalContext`。圧縮前は状態を失効し無出力 |
| `antigravity` | `SessionStart`、`PreInvocation` | `injectSteps[].systemMessage.systemMessage`。複数案件であいまいな場合は無出力 |

- 出力は JSON 全体で UTF-8 の 3,000 B 以内です。題名・ID を中心に、質問の語句、対象パス、別名、見出し、本文などで優先順位を付けます。上位候補の `[TOP]` は最大 2 件。`[STALE]` は最大 3 件を個別に示し、残りは件数で伝えます。
- 長い一覧は `memory_recall` で取得します。候補は参考情報です。実行や保存の許可を与えるものではありません。
- 通常の一覧では 64 件以上で Vault 外に再構築可能なファイル索引を作る場合があります。題名・仮題・別名・タグ・出典・確認値などを含み、ノート全文やコード本文は格納しません。MCP と診断は原本を読みます。

## MCP

`node dist/mcp.js --client <製品コード> --home <設定先>` で起動します。データは標準入出力でやり取りします。

### 作業場所の指定

通常は製品が示すプロジェクトを使います。複数の Git リポジトリを開いている場合や、Git 管理外から照会する場合は次の順で対象を絞ります。

1. 同じ会話の Hook が返した `context` を渡します。
2. 参照がなければ `workspace_path` に登録済みの作業フォルダの絶対パスを渡します。
3. 一覧が返した `context` と `id` を同じ会話で `memory_read` に渡します。

検証できた明示指定は MCP の起動元より優先します。製品の対象フォルダや会話と矛盾すると `scope_unbound` になります。Hook 由来の参照は最長 24 時間、MCP 照会用の参照は同じサーバープロセスで最長 10 分間です。圧縮後に参照が消えたら一覧から取り直します。

### 読み取り

| 読取ツール | 入力例 | 動作 |
| --- | --- | --- |
| `memory_recall` | `{"paths":["src/order.ts"],"task":"再送"}` | 引数なしで一覧。パスは最大 5 本。事例を引用するノートまで 1 段たどる。最大 300 件、16,384 B |
| `memory_search` | `{"query":"注文 再送"}` | `lookup` は語句検索。`conflicts` は同じ話題か正式題名。`inventory` は期間外も含む。`stale` は保留と未照合を区別。変更と消失も表示。既定5件、最大10件 |
| `memory_read` | `{"id":"tmp_0bd635ad"}` | 原文、出典、版、状態、例外、関連候補。見出しは `section`、期間外を整理する場合は `purpose: "curation"` |

一覧に続きがあれば同じ条件と `cursor` を渡します。`changed` なら最初から取り直します。通常の候補は有効期間内の `Notes/` が対象です。下書き、アーカイブ、変更履歴、短期の引き継ぎは通常のノートとは別に扱います。

AI は、保存後に `memory_read` で全文を取得できないサイズの作成・更新・統合を `too_large` で止めます。応答の上限はメタデータ込みで 65,536 バイトです。長いノートは話題ごとに分けてください。

未採番のノートの `tmp_` ID は所属範囲と Vault 内の相対パスで決まります。改名したら一覧を取り直します。読み取るだけでは原本に ID を付けず、履歴も増やしません。

### 変更

`memory_apply` は 1 回につき 1 案件または共通領域の中で変更します。既存ノートは同じ接続と参照で全文を読んで得た `id` と `revision` が必要です。長期の変更には `reason` を添えます。

| 操作 | 追加の指定 |
| --- | --- |
| `create` | `title`、H1を除く `body`、`kind`、必要な `sources`。共通への作成時のみ `scope: "shared"` |
| `update` | `edits` で局所編集。初回 ID 付与だけなら `ensure_id: true` |
| `merge` | 残すノートの `edits` と統合元の `others: [{id, revision}]`。統合元に永続 ID があれば旧 ID から後継へ案内。仮 ID（`tmp_`）は応答の `id_map` で後継を確認 |
| `retire` | 撤回の理由、必要な失効の出典を添える。通常の想起から外し `Archive/` に記録 |
| `verify` | 根拠・条件と本文が今も一致すると確認した場合。本文を変えず検証属性だけ更新 |
| `handoff` | 明示時だけ `done`、`unknown`、`next` を各 1 行 144 バイト以内。必要に応じ日時 `until`。取り下げは代わりに `withdraw` へ作成時の `request_id` |

訂正の例です。参照、ID、版は直前に取得した値に置き換えます。再送するときのみ同じ `request_id` と同じ変更内容を使います。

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

- `replace` は本文中で一意の箇所だけを置き換えます。差分同士が重なると保存できません。
- `append_section` は見出しを指定して追記できます。`create_if_missing` で存在しない節を作ります。
- `frontmatter` の `set` は `memory_pin`、`memory_topic`、`memory_status`、`memory_from`、`memory_until`、初回の `memory_kind`、`sources` を扱います。期間はオフセット付きの日時で指定し、解除は `null` です。`add` と `remove` で別名・タグを部分変更できます。
- `handoff` は同じ worktree とブランチで最新 2 件、最長 168 時間です。`task` と `paths` を省いた `memory_recall` で確認できます。

## ノートと鮮度

人が書く Markdown にプロパティは必須ではありません。根拠を明示する場合は次のように書けます。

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

この例ではリポジトリの `docs/refunds.md` にある「再送」の節が根拠です。**出典の記入だけでは照合済みになりません。** 原文と根拠を確かめ、`verify` などで確認値を保存してから変更を検出できます。

### 何を比較するか

- `decision`、`lesson`、`fact` の作成には出典を 1 件以上指定します。`preference` は任意です。`principle` は同じ範囲の独立した `lesson` を 2 件以上、`note:n_…` で引用します。
- リポジトリの相対パス、Markdown の ATX 見出し、引用した事例を比較します。見出しの範囲は次の同じ深さか浅い見出しの直前までです。事例側の `aliases`・`tags` だけが変わっても、その事例を引用する原則は古くなりません。外部 URL や報告書番号は自動取得しません。
- ファイルの確認値を保存するには、基準ブランチが HEAD の祖先で、対象が基準・HEAD・作業ファイルで一致する必要があります。自動で fetch や checkout は行いません。
- 改行は CRLF から LF にそろえます。原文の版は SHA-256 の先頭 12 桁で表示します。保存直前には元のバイト列、パス、根拠も確認します。

| 状態 | 意味と次の確認 |
| --- | --- |
| `fresh` | 自動で照合できる範囲は確認値と一致。今回も同じ条件で使えるかは原文で判断 |
| `stale_modified` / `stale_missing` | 確認済みの根拠が変更・消失。`[STALE]` の付いた手順を再確認 |
| `null` / `unverified` | 未照合または照合不能。変更が見つかったとは限らない |
| `[REVIEW]` | 反例や条件が未確定。`memory_review` の理由と次の確認点を参照 |
| `[CONFLICT]` | 同じ範囲で `memory_topic` または正規化した正式な題名が一致。原文で違いを確認 |

保留には `set.memory_status` を `review` にし、`reason` に理由と次の確認点を書きます。解除は根拠を確かめて `update` で `active` を明示します。Obsidian で手動解除した後に残った `memory_review` は想起に使わず、次の通常編集で整理します。

## 履歴と復旧

Vault 外の `vault.git` に、対象範囲で先に保存された人の編集と、AI の変更を順番に記録します。同時刻・同サイズの変更も、追跡する Markdown と Git の内容を照合します。検証だけ、または ID 付与だけの変更は Git に番号を残し、`Changes/` に Markdown を増やしません。短期の引き継ぎは長期履歴の対象外です。

[取り消し](usage.md#ai-の変更を取り消す) は Vault 外の一時 worktree で 3 方向の照合を試し、確定時にも再検査します。競合や状態の変化がある場合は取り消しを反映しません。削除や撤回の後も過去の本文は履歴に残ります。端末故障に備えるバックアップは別途必要です。

| 応答 | 対処 |
| --- | --- |
| `changed` | 版や根拠を再取得してから変更を組み立て直す |
| `conflict` | 対象ノートや既存の登録と差分を照合する |
| `busy` | ほかの書き込みの完了後に再試行する |
| `recovery_required` | 自動編集を止め、Vault と状態ディレクトリを退避。`pending.json`、履歴の HEAD、索引、原本を比較する |

応答が途切れたときは同一の `request_id` と同一の内容で結果を照合できます。変更番号・親コミット・対象・内容が一致する場合は、次の変更時に確定済みと認識できます。未確定のまま保留ファイルを削除しないでください。

`doctor` は成功なら終了値 0、要対応なら 1、引数などの誤りなら 2 を返します。表示の読み方は [困ったとき](usage.md#困ったとき) を参照してください。

## 配布とテスト

### Windows x64 のセットアップを作る

`npm ci --ignore-scripts` の後に `npm run package:windows` を実行すると、`output/windows/` に `Memory-Sidecar-Setup.exe` と配布用の `Memory-Sidecar-Windows-x64.zip` ができます。ZIP にはセットアップと日本語の案内だけが入ります。ビルド終了時に表示される ZIP の SHA-256 で配布物を照合できます。Windows x64、Node.js 26 x64（`node.exe` と同じ場所に配布元の `LICENSE` が必要）、npm、.NET Framework 4.8 の C# コンパイラを使います。ルートの `Setup.cmd` からはビルド後に画面が開きます。

EXE にはビルド済み npm パッケージ、Node.js とライセンス、設定用プログラムを格納します。ビルドにコード署名や外部公開は含まれません。インストール先は `%LOCALAPPDATA%\Programs\MemorySidecar\node_modules\codex-memory-sidecar` です。個人設定には常設した本体の絶対パスを登録します。

### npm パッケージを作る

ビルド後に `npm pack --ignore-scripts` で作る配布物には実行時の依存、CLI・Hook・MCP、スキル、導入ガイドが入ります。次の例はパッケージのある場所から一時領域に展開して、初期化のプレビューだけを行います。ファイル名は手元のものに合わせます。

```powershell
$package = (Resolve-Path -LiteralPath ".\codex-memory-sidecar-1.0.0.tgz").Path
$trial = Join-Path ([System.IO.Path]::GetTempPath()) ("memory-test-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $trial | Out-Null
npm install --prefix $trial --cache (Join-Path $trial "cache") --offline --ignore-scripts --omit=dev --no-audit --no-fund $package
$cli = Join-Path $trial "node_modules/codex-memory-sidecar/dist/cli.js"
node $cli setup --home (Join-Path $trial "state") --vault (Join-Path $trial "vault")
```

永続利用には移動しない場所へインストールします。パッケージのルートで `node dist/cli.js` を実行するか、各ガイドの `node dist/cli.js` を `node $cli` に置き換えます。ソースからのビルドは不要です。

### 開発時の確認

ソースのルートで `npm ci --ignore-scripts` の後に実行します。

```powershell
npm run format:check
npm run typecheck
npm run lint
npm test
npm run benchmark
```

`npm test` は 3 つの入口をビルドし、一時フォルダ、合成ノート、Git と標準入出力で検証します。実際の製品の起動や個人設定への登録は含みません。

## 性能測定

v1 の Windows 検証時点（`60f7d21`）の参考値です。3 製品の CLI を起動し、モデルの応答にはローカルの固定応答を使いました。Node.js 26.10.0、別々の根拠を持つ日本語ノート 200 件で、各条件 100 回のうち短い順で 95 番目の時間（p95）を示します。モデルの回答時間や製品の初期化は含みません。

| CLI | 会話開始の p95 | 質問入力の p95 |
| --- | ---: | ---: |
| Codex 0.142.5 | 489 ms | 459 ms |
| Codex 0.180.0-alpha.5.1 | 461 ms | 485 ms |
| Claude Code 2.1.318 | 341.1 ms | 307.2 ms |
| Claude Code 2.1.133 | 387 ms | 394.4 ms |
| Antigravity 1.5.24 | 286.8 ms | 237.7 ms |

Codex は `hook/completed.durationMs`、ほかの 2 製品はシェルを含むプロセス時間です。Antigravity の入力は最初の `PreInvocation` です。測る範囲が違うため、各製品の同じ版・条件で改善前後を比較してください。

- Codex の開始を Node.js から直接測った p95 は **225 ms**。製品経由の 489 ms とは別試行です。差のすべてをシェルの処理時間とは断定できません。
- 連続呼び出しで追加出力のない Antigravity は 134.4 ms、起動済み MCP への一覧照会は 140.1 ms でした。
- p95 の目標は開始・入力とも 500 ms です。最大値を保証するものではありません。後の `accce5d` で登録時のタイムアウトを 2 秒から 5 秒に緩和しました。待ち時間の目標は同じです。
- `npm run benchmark` は直接起動と MCP を測ります。5 回の予熱後に各 100 回実行します。短い確認は `node scripts/benchmark.mjs 5`。上の製品経由の表を再計測するには、各 CLI で別途確認が必要です。

[使い方に戻る](usage.md) · [README に戻る](../../README.md)
