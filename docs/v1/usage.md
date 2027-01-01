[Memory Sidecar](../../README.md) / 使い方

# 前回の判断を次の作業に活かす

[ノートを書く](#ノートを書く) · [スキルを使う](#スキルを使う) · [編集を許可する](#ai-に編集を許可する) · [取り消す](#ai-の変更を取り消す) · [困ったとき](#困ったとき)

## ノートを書く

専用の Vault を Obsidian で開き、`Projects/<登録名>/Notes/` に Markdown を保存します。`kite` という名前で登録した場合の例です。

```text
Memory Sidecar/
└── Projects/
    └── kite/
        ├── Notes/       ← 自分のノートはここへ
        ├── Changes/     ← AI が何を変えたか
        ├── Archive/     ← 統合・撤回したノート
        └── Handoffs/    ← 作業の引き継ぎ
```

### 結論に理由を添える

たとえば `Notes/プレビューのポート.md` に次のように書きます。理由があると、環境が変わったときに同じ判断を使えるか確かめられます。

```markdown
# プレビューのポート

プレビューには 4319 番を使う。4173 番は決済のモックが使っている。

## 次の一手

ポートの競合が起きたら、まず決済のモックが起動しているか確認する。
```

- 見出しやプロパティがない 1 行だけのノートも読めます。保存後の再登録は不要です。
- 題名は先頭のレベル 1 見出し（`# 題名`）を優先し、なければファイル名を使います。`無題.md` や `Untitled.md` は本文の冒頭から仮題を作れる場合があります。
- 日本語版 Obsidian 1.16.2 の `無題のファイル.md` は、そのままの名前で表示されます。題名が分かりにくいときは見出しを入れるか、ファイル名を変えてください。
- 下書きを候補から外すには、先頭の YAML に `memory_status: draft` を指定します。登録した案件の `Notes/` 内にある UTF-8 の `.md` が対象です。

## スキルを使う

まずは普通に質問できます。目的が決まっているときは、スキル名を添えると何をしてほしいか明確になります。

| こんなとき | スキル | 依頼の例 |
| --- | --- | --- |
| 着手前 | [memory-plan](../../skills/memory-plan/SKILL.md) | 「過去の障害を踏まえて、今回の変更とテストの順序を考えて」 |
| レビュー | [memory-review](../../skills/memory-review/SKILL.md) | 「前回の二重送信がこの差分でも起きるか、根拠を確認して」 |
| 作業後 | [memory-reflect](../../skills/memory-reflect/SKILL.md) | 「今回の修正を振り返って、次にも役立つ判断を既存のノートに反映して」 |
| 整理 | [memory-meditate](../../skills/memory-meditate/SKILL.md) | 「返金処理の古いノートを見直して。例外は残して重複をまとめて」 |
| 中断・再開 | [memory-handoff](../../skills/memory-handoff/SKILL.md) | 「完了したこと、未確認のこと、次にすることを次のチャットに引き継いで」 |

**振り返りの目安**　再発をテストや型で防げるなら、まず仕組みで防ぐ方法を検討します。次の判断が変わるときに、コードからは分からない理由や例外をノートに残します。

引き継ぎは明示的に依頼したときだけ作成します。同じ作業ツリー・同じブランチで最新 2 件、最長 7 日間です。別の作業ツリーでも使いたい判断は長期ノートに残します。

## AI に編集を許可する

`read` では検索・原文確認や編集案の相談ができます。保存、統合、撤回、引き継ぎには、対象製品で `memory_apply` を有効にします。

**セットアップ画面を使う場合**　[Windows セットアップ](windows.md) をもう一度開き、編集を許可する製品とプロジェクトを選びます。「AI にノートの作成・編集を許可する」をオンにし、確認画面で「読み書き」と表示されることを確かめて反映します。権限は製品単位です。読み取り専用に戻すには下の CLI を使います。

**CLI を使う場合**　EXE で導入した方は [同梱の CLI](windows.md#同梱の-cli-を使う) を使います。手動導入した方は導入時と同じ Memory Sidecar のフォルダから実行します。`$client` は `codex`、`claude-code`、`antigravity` のいずれかです。状態の場所を変更している場合は、導入時と同じ `--home` を指定します。

```powershell
$client = "codex"
node dist/cli.js setup --profile $HOME --clients $client --access write
```

出力の `permissions.write` に `memory_apply` があることを確認してから反映します。

```powershell
node dist/cli.js setup --profile $HOME --clients $client --access write --yes
```

製品を再起動してください。書き込みツールの公開と、製品側での実行の承認は別です。自動承認の設定は変わりません。読み取りだけに戻すには、両方のコマンドで `write` を `read` に置き換えます。

## AI の変更を取り消す

EXE で導入した場合は [同梱の CLI](windows.md#同梱の-cli-を使う) を使います。変更番号は AI の応答や `Changes/` を見てください。たとえば `CH-001` を取り消すなら、まず影響を確認します。

```powershell
node dist/cli.js undo CH-001
```

プレビューでも、対象範囲の人の未記録の編集は Vault 外の Git 履歴に先に保存されます。取り消したい変更と差分が一致したら確定します。

```powershell
node dist/cli.js undo CH-001 --yes
```

人が「承認者 1 人」を「2 人」に直し、その後 AI が「3 人」に変えた場合、AI の変更を取り消すと「2 人」に戻ります。後の編集と競合すると、取り消しは反映されません。先に原文を確認してください。

## 困ったとき

EXE で導入した場合は [診断コマンド](windows.md#同梱の-cli-を使う) を実行します。手動で導入した場合は導入時の PowerShell で、Memory Sidecar のルートから実行します。`$project` は登録した Git リポジトリのパスです。

```powershell
node dist/cli.js doctor $project --profile $HOME
```

| 症状 | 最初に見るところ |
| --- | --- |
| 新しいチャットに記憶が届かない | 登録した Git フォルダで会話を開いたか、対象製品が `projects[].enabled` にあるか、製品側で Hook が有効かを確認 |
| ノートが出てこない | `workspaces[].notes` と `skipped` を確認。登録名、`Notes/` の位置、YAML、重複 ID、下書きや期限を点検 |
| `scope_unbound` | リポジトリを 1 つだけ開き直す。複数案件や Git 管理外からの照会は [作業場所の指定](reference.md#作業場所の指定) を参照 |
| `no_match` | 案件は特定済み。ノートが空か、検索条件に合うものがありません |
| 会話の圧縮後に候補が消えた | 「`memory_recall` で現在の一覧を取り直し、該当する原文を `memory_read` で確認して」と依頼 |
| 回答が古い | `[STALE]`、`[REVIEW]`、`[CONFLICT]` の付いた原文と現在のコードを照合。タイトルだけで判断しない |
| 読めるのに保存できない | 対象製品の `--access write`、再起動、ツールの実行許可を確認 |
| `recovery_required` | 自動編集を止め、[復旧時の確認事項](reference.md#履歴と復旧) へ |

`hook_observed` は Hook を処理した記録、`hook_and_mcp_observed` はその製品で MCP の利用記録もあることを示します。今回の回答に特定の記憶が使われたかは、会話側のツール履歴と回答を見てください。

[Codex の設定](codex.md) · [Claude Code の設定](claude-code.md) · [Antigravity の設定](antigravity.md) · [技術リファレンス](reference.md)
