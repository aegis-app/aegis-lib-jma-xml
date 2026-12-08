# aegis-lib-jma-xml

気象庁防災情報XML 経路の取り込みライブラリ。Aegis ハブ
(aegis-alert-system) の `src/sources/jma-xml.ts` /
`src/convert/jma-xml.ts` / `src/convert/xml.ts` の電文共通部 /
`src/convert/jma.ts` の警報共通表から分離した経路ライブラリ
(SPLIT-PLAN Stage 5、最後の経路分離)。Atom フィード (随時 /
地震火山 / 定時 / その他) をポーリングし、電文を15種別の
下書きへ変換する、ファミリー最大の共有塊。

担当種別と電文コード:

| 種別 | 電文コード |
|---|---|
| warning (気象警報・注意報) | VPWW53 のみ (判断記録 18) |
| flood (指定河川洪水予報) | VXKO50〜89 |
| sediment (土砂災害警戒情報) | VXWW50 |
| tornado (竜巻注意情報) | VPHW50 / VPHW51 |
| record-rain (記録的短時間大雨情報) | VPOA50 |
| linear-rain (顕著な大雨に関する情報) | VPZJ50 / VPCJ50 / VPFJ50 のうち該当電文 |
| weather-info (気象情報) | 同上コード + 早期天候情報 VPZI50 / VPCI50 / VPFI50 のうち顕著な大雨以外 (定常の気象解説情報は意図的に対象外) |
| volcano (火山系) | VFVO** (噴火速報 / 噴火警報・予報 / 降灰予報 / 解説情報 / 観測報 / 推定噴煙流向報) |
| quake-advisory (地震関連の臨時・解説情報) | VYSE50 / VYSE51 / VYSE52 / VYSE60 |
| quake (遠地地震に関する情報) | VXSE53 のうち Head 標題が「遠地地震に関する情報」のもの (国内の VXSE53 は対象外。DESIGN.md §3.13) |
| tide-info (潮位情報) | VMCJ50 (全般) / VMCJ51 (地方) / VMCJ52 (府県・平文) / VMCJ55 (府県・構造化の並行配信。両方がそろえば VMCJ55 が正。DESIGN.md §3.14) |
| marine-warning (海上警報) | VPZU54 / VPZU53 (全般) / VPCU51 (地方)。VPZU52 は対象外 (DESIGN.md §3.1) |
| marine-forecast (海上予報) | VPCY51 |
| forecast (天気予報) | VPFD51 (府県天気予報) / VPFG50 (天気概況) / VPFW50 (週間天気予報) |
| outlook (長期見通し) | VPFD60 / VPFD61 / VPFW60 (早期注意情報) / VPAW51 (早期天候情報) / VPZK50 / VPCK50 (季節予報) / VPZK70 / VPCK70 (2週間気温予報) |

海上系と潮位情報は その他フィード、予報系は 定時フィードに現れる
(定数 `JMA_XML_OTHER_FEED_URL` / `JMA_XML_REGULAR_FEED_URL`)。
v0.2.0 の追加種別の設計判断は `DESIGN.md` 参照。

- 変換 (`convert`): フィード entry の分類 (`classifyDataCode`)
  と、電文ごとの変換器。完全集合型の sediment / warning は
  「有効集合の下書き + スコープ (都道府県 / 官署)」を返す。
  解釈できないフィード・電文は「新規0件の正常」に化けさせない
  (判断記録 37 の構造の番人)
- 巡回 (`source`): `JmaXmlSource` がフィード取得と既読管理
  (entry の `<id>`、ファイル永続化つき) を担う。既読化は
  変換の後 (判断記録 37): 変換できた電文と、共通部が読める
  意図的な対象外電文だけを既読にし、変換できない電文は
  failures に残して次回ポーリングで再試行する。警報の初期
  スナップショット (`pollLatestWarningSnapshot`) は長期
  フィードから全58官署の最新 VPWW53 を集める (判断記録 18)
- 電文共通部 (`telegram`): Control / Head / Body への分解
  (`parseTelegramParts`)。**本パッケージが正** (SPLIT-PLAN
  §6)。aegis-lib-dmdss は Stage 4 時点の複製を保持している
  ため、挙動を変える場合は両者の一致を確認すること
- 警報共通表 (`tables`): 官署コード表 (全58官署)・警報
  コード表・重要度 (`warningSeverity`)。ハブの convert/jma.ts
  で台風変換と同居していた表の正の置き場 (判断記録 18)
- 型 (`types`): 14種別の形は本パッケージが正 (封筒
  `A2sEventBase` は aegis-lib-core)。v0.2.0 の新4種別も
  core v0.2.0 で `EventKind` へ昇格済みのため、通常の
  `A2sEventBase` 継承で定義している (v0.2.1)。quake の形は
  aegis-lib-foreign が正のため定義せず、同パッケージの
  `QuakeDraft` をそのまま使う (v0.2.3)。v0.3.0 の tide-info は
  core へ未昇格のため、封筒を `Omit` で差し替えて定義して
  いる (DESIGN.md §3.14)

依存: `aegis-lib-core` (汎用 XML パーサ・User-Agent) /
`aegis-lib-foreign` (地震の形・津波の語彙) / `aegis-lib-wolfx`
(P2P 時刻表記)

Python 版: 兄弟リポジトリ `aegis-lib-jma-xml-py` (同じ
フィクスチャを契約として、出力の一致を契約テストで固定して
いる。二言語方針は `https://github.com/aegis-app/aegis-lib-core/blob/main/SPLIT-PLAN.md` 参照)

## 使い方

```ts
import { JmaXmlSource, JMA_XML_EXTRA_FEED_URL } from "aegis-lib-jma-xml";

const source = new JmaXmlSource({ seenFilePath: "data/jma-xml-seen.json" });
const result = await source.pollFeed(JMA_XML_EXTRA_FEED_URL);
for (const draft of result.drafts) {
  console.log(draft.kind, draft.key);
}
```

```python
# Python 版 (aegis-lib-jma-xml-py)。変換だけを使う場合
from aegis_lib_jma_xml import parse_warning_telegram

w = parse_warning_telegram(open("vpww53.xml", encoding="utf-8").read(), "130000")
if w is not None:
    for draft in w.drafts:
        print(draft.area_name, draft.max_severity)
```

## テスト

```sh
npm test   # tsc ビルド + node --test (84件、実フィクスチャ使用)
```
