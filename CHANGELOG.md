# 変更履歴

## 0.2.1 (2026-12-03)

- 依存する aegis-lib-core を v0.2.0 へ更新。新4種別
  (marine-warning / marine-forecast / forecast / outlook) が
  core の `EventKind` へ昇格したため、封筒の
  `Omit<A2sEventBase, "kind">` による差し替えを解消し、
  4種別とも通常の `A2sEventBase` 継承に戻した
  (`JmaXmlNewKindBase` は互換のため `A2sEventBase` の
  別名として残す)。公開 API と挙動に変更はない

## 0.2.0 (2026-12-03)

- 種別を4つ追加 (設計の根拠は DESIGN.md):
  - `marine-warning` (海上警報): VPZU54 / VPZU53 (全般)・
    VPCU51 (地方)。VPZU52 は旧書式の並行配信のため対象外
  - `marine-forecast` (海上予報): VPCY51
  - `forecast` (天気予報): VPFD51 / VPFG50 / VPFW50
  - `outlook` (長期見通し): VPFD60 / VPFD61 / VPFW60 /
    VPAW51 / VPZK50 / VPCK50 / VPZK70 / VPCK70
- フィード定数を追加: `JMA_XML_REGULAR_FEED_URL` (定時)、
  `JMA_XML_OTHER_FEED_URL` (その他)
- `TelegramParts` に `targetDateTime` を追加 (追加のみの変更)
- 実フィクスチャ15件を追加し、テストは 47件 → 61件

## 0.1.1 (2026-12-03)

- 初版。ハブ (aegis-alert-system) から気象庁防災情報XML 経路
  (9種別) を分離し、v0.1.1 としてタグ付け
