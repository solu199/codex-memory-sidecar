# Changelog

このプロジェクトの主な変更を記録します。

## [1.0.0] - Memory Sidecar

- Windows x64 向けの [セットアップ](docs/v1/windows.md) を追加した。ZIP を展開して使う AI と Git プロジェクトを選ぶと、個人設定の変更内容を確認してから導入できる。Node.js とビルド済み本体を同梱。
- 専用 Obsidian Vault の Markdown を原本にし、3製品で同じ記憶を使えるようにした。新規の導入先を用意し、旧版のデータは読み込まない。
- 個人用 Hook、MCP の読取3ツールと変更1ツール、5つの共通スキルを追加した。製品ごとに読取専用を選べる。
- コード、Markdown の見出し、引用元の事例に基づく鮮度を表示する。訂正、統合、撤回、保留、検証と短期の引き継ぎを扱う。
- 分離 Git で人の保存と AI の変更を区別し、変更番号単位の取り消しを別の作業ツリーで試せるようにした。
- `npm run benchmark` で200ノートの起動・無出力・一覧取得を測定できる。

## 旧 0.x 系の未公開変更

以下は旧版の開発記録。現行版の操作は [README](README.md) を参照。

### 追加

- Dashboard shell を React/Vite 製のローカルWebアプリへ分離し、`dist/dashboard-app` を `/dashboard-assets/` から配信する構成に変更。
- 通常メモリに `valid_from` / `invalidated_at` / `invalidated_by_ref` / `invalidation_reason` を追加し、bi-temporal invalidation の schema migration と旧データ backfill の土台を整備。
- 旧 schema backup は optional bi-temporal columns missing として警告しつつ、`inspect_backup` で互換的に読めるようにした。

### 改善

- Memory Observatory のノード名をホバー時表示にし、観測ビュー外・非表示タブ・アイドル時の 3D 描画負荷を下げた。
- リプレイ中の時刻表示とスライダーを React state と同期し、再開時に時間がまとめて進まないようにした。

## [0.1.0] - 2026-06-16

初回公開準備版です。AIエージェントが作業をまたいで使える、ローカル保存型の MCP メモリ基盤として使える状態を整えました。

### 追加

- MCP server として `write_memory`、`search_memory`、`read_memory`、`update_memory`、`forget_memory`、`memory_digest`、`memory_stats`、`audit_memory` を提供。
- `start_memory_session` で health、SQLite integrity、FTS、WAL、backup retention、関連メモリ、directive memory、メモリ鮮度、auto memory curation をまとめて確認。
- AGENTS.md に近い強い運用ルールを扱う directive memory を追加。`global` と `project` を分けて管理可能。
- `memory_auto_write = "off" | "review" | "safe"` による 3段階の auto memory curation を追加。
- `safe` mode では、高信頼、非重複、sourceRef良好、secret検出通過の候補だけ自動保存。
- SQLite FTS trigram と短語LIKE fallback により、Ollamaなしでも基本検索を利用可能。
- Ollama がある場合は embedding による semantic search と Dashboard のモデル状態確認に対応。
- Dashboard で health、メモリ統計、メモリ鮮度、保存候補、directive memory、backup、warnings、Ollama 状態を日本語で確認可能。
- Memory Observatory を追加。通常メモリ同士の関係、検索イベント由来の共起、embedding 類似度、忘却予測を読み取り専用の 3D graph として確認可能。
- `backup_memory`、`verify_backup`、`inspect_backup`、`plan_backup_retention`、`plan_backup_restore`、`repair_memory_index` を追加。
- Memory Observatory 3D runtime の vendored bundle について、再生成コマンド、checksum、third-party notice、CI検証を追加。
- public-readiness audit、SECURITY、CONTRIBUTING、Skill、AGENTS-memory-protocol を整備。

### 安全性

- MCP memory は README、実ファイル、git 履歴、ユーザーの最新指示の代替ではなく、補助情報として扱う設計。
- `propose_memory_update` と `propose_directive_update` により、保存前に重複、scope、sourceRef、リスクを確認可能。
- secret 検出、`externalAuthor` のレビュー誘導、audit log、backup verify、restore plan を追加。
- Dashboard はローカル運用を想定し、Host header 検証と警告表示を備える。
- Memory Observatory の `/api/graph` と Dashboard 表示は読み取り専用とし、通常メモリ本文や audit payload は返さない。

### ドキュメント

- README を日本語のまま、公開・ポートフォリオ向けに概要、3分セットアップ、Dashboard画像、安全設計、詳細docs導線が見える構成へ整理。
- `docs/assets/dashboard-overview.png` を追加。
- `docs/memory-observatory.md` と `vendor/observatory-3d.bundle.NOTICE.md` を追加。
- v0.1.0 GitHub Release draft 用の本文を追加。
