# コントリビューションガイド

Codex Memory Sidecar への変更は、Issue起点で小さく進めます。ポートフォリオとしても読みやすいように、Issue、PR、コミットメッセージは日本語を基本にします。

## 開発フロー

1. 先にIssueを作り、目的、背景、完了条件を書きます。
2. `haru-codex/<issue-number>-<topic>` のようなブランチを切ります。
3. 変更は小さく、意図が追える単位でコミットします。
4. PR本文には概要、検証、関連Issueを書きます。
5. CIが通ってからマージします。

## ローカル確認

Node.js 26 と Git を用意し、次を実行します。

```powershell
npm ci --ignore-scripts
npm run format:check
npm run typecheck
npm run lint
npm test
```

`npm test` はビルドと、合成ノート・一時リポジトリでの結合テストを含みます。実機疎通は製品ごとに隔離した設定と試験専用 Vault で行います。個人の設定、実データ、認証情報を試験に流用しません。

## 変更時の注意

- Hook の専用入口には MCP SDK、CLI、設定併合処理、編集用パーサーを追加しません。
- MCP の起動経路を変えたらビルドし直し、新しいサーバーで確認します。
- README、Issue、PR、コミットメッセージは日本語を基本にします。
- Vault、外部 Git、設定、一時参照、旧 DB、バックアップ、認証情報をコミットしません。

## PR前チェック

- `git status` で意図しない差分がない
- `git diff --check` が通る
- 必要なテストとsmokeが通る
- README/docsに古い手順や個人環境依存の説明が残っていない
- secret、token、実DB、個人情報が含まれていない

## Issue / PR の書き方

Issueには「背景」「やること」「完了条件」を書きます。PRには「概要」「検証」「関連Issue」を書きます。判断に迷った点や残したリスクがあれば、PR本文に明記してください。
