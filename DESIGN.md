# aegis-lib-jma-xml 設計記録 (v0.2.0 追加種別)

v0.2.0 で追加した4種別 — 海上警報 `marine-warning` / 海上予報
`marine-forecast` / 天気予報 `forecast` / 長期見通し `outlook`
— の設計。出典調査・イベントモデル・判断の根拠をここに集約
する。ハブへの組み込みは別段で行い、その際にハブ側の巡回
フィード (定時・その他) の追加も併せて行う。

## 1. 出典の調査結果 (2026-12-03 実地)

- 海上系の電文は **その他フィード**
  (`https://www.data.jma.go.jp/developer/xml/feed/other.xml`)、
  予報系の電文は **定時フィード**
  (`.../feed/regular.xml`) に現れる。従来の随時・地震火山・
  随時 (長期) フィードには現れないため、`source.ts` に
  `JMA_XML_OTHER_FEED_URL` / `JMA_XML_REGULAR_FEED_URL` を追加
  した (巡回そのものは呼び出し側の判断)
- フィクスチャは 2026-12-03 11:16–11:20 JST に実フィードから
  取得した実電文15件 (捏造値なし)。内訳は §2 の表のとおり
- 予報系電文は Headline/Text を原則として持たない (空)。
  例外は季節予報 (VPZK50 / VPCK50) で、見出し文を持つ

## 2. 電文コードと種別・系統の対応

| 種別 | 系統 (category) | 電文コード | フィクスチャ |
|---|---|---|---|
| marine-warning | general (全般海上警報) | VPZU54 / VPZU53 | VPZU54 のみ実電文 |
| marine-warning | local (地方海上警報) | VPCU51 | 長崎・沖縄の2件 |
| marine-forecast | — | VPCY51 | 1件 |
| forecast | daily (府県天気予報) | VPFD51 | 1件 |
| forecast | overview (府県天気概況) | VPFG50 | 1件 |
| forecast | weekly (府県週間天気予報) | VPFW50 | 1件 |
| outlook | possibility (早期注意情報) | VPFD60 / VPFD61 / VPFW60 | 3件 |
| outlook | early-weather (早期天候情報) | VPAW51 | 1件 |
| outlook | seasonal (季節予報) | VPZK50 / VPCK50 | 2件 |
| outlook | two-week (2週間気温予報) | VPZK70 / VPCK70 | 2件 |

## 3. 判断記録

### 3.1 全般海上警報の正は VPZU54 (VPZU52 は対象外)

全般海上警報には VPZU52 (H29 書式) と VPZU54 (R08 書式) が
並行配信されている。VPZU54 を正とし、VPZU52 は分類で対象外
(null) とした:

- VPZU52 には **海上着氷警報の項目が無い** (実電文で確認)。
  旧書式を正にすると警報種別が欠落する
- 両方を取り込むと同一内容が二重にイベント化する。並行配信の
  片方だけを正とする作法は VPWW54 (気象警報の並行配信) の
  対象外判断と同じ

### 3.2 VPZU53 (全般海上警報・臨時) は仕様ベース実装 (未検証)

VPZU53 は公式の電文フォーマット仕様 (解説資料 No.12001) で
VPZU52 / VPZU53 / VPZU54 が同一書式系統とされており、VPZU54
と同じ変換器で処理できる前提で分類・変換を実装した。ただし
取得期間 (2026-12-03 の捕捉ウィンドウ) に実電文が流れなかった
ため **実電文による検証は未実施**。実電文が得られ次第、
フィクスチャを追加して検証すること。

### 3.3 VPFD61 (早期注意情報・明後日まで) を対象に含める

VPFD61 は VPFD60 (明日まで) の兄弟電文で、実フィードに現れる
現行電文のため outlook / possibility に含めた。

### 3.4 イベントキーに電文コードを含める

キーは `<kind>:<code>:<office>:<reportDatetime>`。VPFD60 と
VPFD61 は **同官署 (室蘭地方気象台) から同時刻に並行発表**
される実例があり、コードを含めないとキーが衝突する。4種別
すべてで同じ形に統一した。

### 3.5 発表官署は編集官署 (EditorialOffice) を正とする

VPCU51 の PublishingOffice は管区気象台 (例: 福岡管区気象台)
で、実際に警報を発表するのは編集官署 (例: 長崎地方気象台)。
竜巻注意情報と同じ作法で `editorialOffice || publishingOffice`
を採用した。

### 3.6 見出しの作法

- marine-warning: Headline/Text が空のため、警報項目から
  **決定的に生成**する (種別ごとに海域を文書順に統合し
  「海上強風警報（日本海、黄海）」の形、種別間は「、」連結)。
  火山系の生成見出しと同じ作法。警報項目が無い電文では
  Headline/Text → 標題へフォールバックする
- 他の3種別: `headlineText || headTitle`。季節予報は
  Headline/Text を持つため原文がそのまま見出しになる

### 3.7 時系列・確率表はイベントへ展開しない

予報系電文の本体は時系列の予報値 (天気・気温・降水確率) や
確率表 (VPFD60 の PossibilityRankOfWarningPart、VPZK50 の
ClimateProbabilityValues、VPCK70 の Comparison 等) だが、
本ライブラリのイベントは **対象区域 + 散文 + 構造化された
警報項目** までとし、予報値の全展開はしない。予報値が必要に
なったら表示側 (ハブ / クライアント) の要件が固まった時点で
別途設計する。

### 3.8 VPZU54 の海域名「低気圧」は原文どおり

VPZU54 の海上強風警報の項目のうち1件は、対象海域として
海域名ではなく「低気圧」を持つ (低気圧に伴う警報として発表
される電文の原文)。変換器の不具合ではないため原文どおり
保持する。実際の海上範囲は Body の円領域で示されるが、
§3.7 の方針により展開しない。

### 3.9 VPCY51 の警報項目は Body/Warning 由来

海上予報には Headline 情報項目が無く、予報時点で有効な警報は
Body/Warning (発表状況) の Item にある。種別名・コードが空で
Status が「海上警報なし」の Kind は警報なしの印なので落とす。

### 3.10 TelegramParts への targetDateTime 追加

予報系電文の対象時刻 (Head/TargetDateTime) を読むため
`TelegramParts.targetDateTime` を追加した (追加のみの変更)。
電文共通部の正は本パッケージ (SPLIT-PLAN §6) だが、
aegis-lib-dmdss は Stage 4 時点の複製を保持しており、本変更は
そちらへ伝播していない (dmdss 側に予報系の需要が無いため
意図的に非同期)。

### 3.11 新種別の型は本ライブラリ内で定義する

aegis-lib-core の `EventKind` 共用体に新4種別がまだ無いため、
封筒は `Omit<A2sEventBase, "kind">` で差し替えて本ライブラリ
内にイベント型を定義した。core へ種別が昇格した時点で
差し替えを解消する。

→ 解消済み (v0.2.1、2026-12-03): core v0.2.0 で新4種別が
`EventKind` へ昇格したため、4種別とも通常の `A2sEventBase`
継承へ戻した。`JmaXmlNewKindBase` は v0.2.0 で公開した名前
のため `A2sEventBase` の別名として互換のために残す。

## 4. 対象外 (意図的に取り込まないもの)

- **VPZU52**: §3.1 のとおり (並行配信の旧書式)
- **天気図 (VZSA50 / VZSF50 / VZSF51)**: 画像 (GIF) への
  リンク電文であり、テキスト情報を持たない
- **火山の海上警報 (VFSV**)**: 海上警報の火山版。火山系は
  VFVO** で担当済みであり、海上版の需要が固まるまで対象外
- **英語版電文 (WWJP**)**: 全般海上警報等の英語版。日本語版で
  充足するため対象外

## 5. フィクスチャと検証

- 実電文15件を `tests/fixtures/` に置く。VPCK70 のフィクスチャ
  は 755,365 バイト (16区域分) と大きいが、実電文そのままを
  契約として保持する
- Node 版が正。Python 版は Node 版変換器の出力 JSON
  (`aegis-lib-jma-xml-py/tests/fixtures/expected/`、生成手順は
  本リポジトリの `gen-expected.mjs`) との完全一致を契約テスト
  で固定する
- テスト数: Node 61件 / Python 72件 (いずれも従来分を含む)
