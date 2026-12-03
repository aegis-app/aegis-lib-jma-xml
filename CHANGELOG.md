# 変更履歴

## 0.2.3 (2026-12-03)

- 種別 `quake` (遠地地震に関する情報) を追加 (判断記録
  3.13): VXSE53 は国内の震源・震度に関する情報と共通コード
  のため、分類は候補 (`distant-quake`) として受け、Head
  標題が「遠地地震に関する情報」の電文だけを地震の共通形
  (aegis-lib-foreign の `QuakeDraft`) へ変換する。国内の
  VXSE53 は従来どおり対象外 (P2P / DMDSS 経路が担当) で、
  ソース側では意図的な対象外として既読になる
- 変換規則は DMDSS 経路にそろえた: 同一視キーは
  `551:<発生時刻>|@<緯度1桁>,<経度1桁>`、telegramId は
  EventID、time は発表時刻、津波の見通しは ForecastComment
  の定型文から判定する (`tsunamiKindFromComment` を公開。
  「若干の海面変動」は `Forecast`)。座標は遠地電文の
  10進数度表記を読む `parseDecimalCoordinate` を追加
- 依存に aegis-lib-foreign (v0.1.1、地震の形・津波の語彙)
  と aegis-lib-wolfx (v0.1.1、P2P 時刻表記) を追加
- 実フィクスチャ3件を追加 (2026-11-30 アリューシャン列島
  M7.5 の初報・更新報、国内 VXSE53 の対照) し、テストは
  69件 → 75件

## 0.2.2 (2026-12-03)

- イベントキーの衝突対策 (判断記録 3.12): 「官署 + 発表日時」
  だけでキーを作っていた種別は、同官署・同時刻の別電文と
  キーが衝突し、ハブ側で別イベントが1件へ統合されて失われる
  問題があった。対象種別 (weather-info / tornado /
  record-rain / linear-rain / quake-advisory / marine-warning /
  marine-forecast / forecast / outlook) のキー末尾へ、電文の
  内容から決定的に決まる識別子を追加した (標題+対象区域。
  quake-advisory は電文コード)。再配信・訂正では同じキーに
  なり、tornado の VPHW50 / VPHW51 が1件へ統合される従来の
  挙動も維持される。**キーの形式が変わるため、旧キーで保存
  されたイベントとは同一視されない** (ハブ側の再ピン時に
  扱う)
- 識別子整形ヘルパー `keySegment` / `keyDiscriminator` /
  `appendDiscriminator` を公開 API へ追加
- 契約テスト用 expected の生成 (`gen-expected.mjs`) が
  既存種別分 (竜巻・記録的短時間大雨・線状降水帯・気象情報・
  地震解説情報) も対象にするよう拡張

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
