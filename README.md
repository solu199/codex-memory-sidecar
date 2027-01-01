# Memory Sidecar

**前に決めたことを、理由ごと次のチャットへ。**

Memory Sidecar は、Codex・Claude Code・Antigravity でプロジェクトごとの記憶を共有するツールです。記憶は手元の Markdown ファイルに保存され、Obsidian や普段のエディタで直接編集できます。

**[Windows x64 版をダウンロード（ZIP）](https://github.com/solu199/codex-memory-sidecar/releases/latest/download/Memory-Sidecar-Windows-x64.zip)**　·　[セットアップ手順](docs/v1/windows.md)

ZIP を「すべて展開」し、`Memory-Sidecar-Setup.exe` をダブルクリック。使う AI と Git プロジェクトを選びます。

**製品別ガイド**　[Codex](docs/v1/codex.md)　·　[Claude Code](docs/v1/claude-code.md)　·　[Antigravity](docs/v1/antigravity.md)　｜　[個人設定を変えずに試す](docs/v1/demo.md)

## どう動く？

<picture>
  <source media="(max-width: 640px)" srcset="docs/v1/flow-mobile.svg">
  <img src="docs/v1/flow.svg" alt="プレビューは 4319 番、4173 番は決済モック用とノートに保存。新しいチャットでポートを尋ねると、Memory Sidecar が関連ノートを提示し、AI が原文を読んで番号と理由を答える。">
</picture>

たとえば、Codex と作業中に決めたポート番号をメモしておきます。後日、Obsidian で **4319 を 4320 に変更** して保存すれば、Claude Code で始めた新しいチャットでも最新の番号を確認できます。

- **会話を始めると**　登録した Git リポジトリに対応するノートの題名と ID が、短い一覧で AI に届きます。
- **質問すると**　関連するノートが優先候補になります（Hook）。AI は必要に応じて原文や出典を確認できます（MCP）。
- **根拠が変わると**　照合済みのコードや仕様書に紐づくノートに `[STALE]` が付きます。手順を見直す目印です。

## 実例　前回の計測結果を新しいチャットで聞く

Memory Sidecar の開発中に、Codex と交わした会話の要約です。

> **質問**　Hook を速くしたい。前回の実測結果と注意点を教えて。
>
> **回答**　前回の起動時間（p95）は、Node.js から直接測ると **225 ms**、Codex 経由では **489 ms** でした。目標の 500 ms まで、あと 11 ms しか余裕がありません。改善後も Codex 経由で測りましょう。

「記憶を検索して」とは頼んでいません。**9 件のノートから 2 件** が優先候補になり、Codex は両方の原文を読んでから、各 100 回の計測データで数値を確かめました。[起動時間の測り方と結果（p95）](docs/v1/reference.md#性能測定)

## こんな頼み方ができます

| こんなとき | AI への頼み方 |
| --- | --- |
| 作業を始める | 「前回の失敗を踏まえて、テストの順序を考えて」 |
| 判断が変わった | 「手順が変わったので、前のノートの該当箇所を直して」 |
| 似たメモが増えた | 「例外は残して、重複したノートをまとめて」 |
| 続きは明日 | 「完了したことと次にやることを引き継いで」 |

初回の設定では、AI は読み取り専用です。[編集を許可する](docs/v1/usage.md#ai-に編集を許可する) と、既存のノートも更新できます。AI が加えた変更は [1 件ずつ取り消せます](docs/v1/usage.md#ai-の変更を取り消す)。

## 使い始める前に

- **準備**　Git と使いたい AI 製品を用意してください。Windows 版には Node.js とビルド済みの本体が入っています。
- **保存先**　v1 では空の専用フォルダ（Vault）から始めます。[旧版からの切り替え](docs/v1/windows.md#旧版をお使いの方へ) で DB の移行や削除は行いません。SQL、Obsidian プラグイン、プロジェクトの `AGENTS.md` への追記は不要です。
- **データの扱い**　候補と取得した本文は利用中の AI 製品に渡ります。秘密情報は保存しないでください。[セキュリティ方針](SECURITY.md)

[ノートの書き方と 5 つのスキル](docs/v1/usage.md) · [自動想起が動かないとき](docs/v1/usage.md#困ったとき) · [技術リファレンス](docs/v1/reference.md) · [MIT ライセンス](LICENSE)
