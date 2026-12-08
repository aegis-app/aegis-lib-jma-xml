// ==========================================
// 📦 aegis-lib-jma-xml の型: 気象庁防災情報XML 経路が出す下書きの形
// ==========================================
// 📌 ハブの types.ts から、本経路が担う種別 (warning / flood /
// sediment / tornado / record-rain / linear-rain / volcano /
// quake-advisory / weather-info の9種別に、v0.2.0 で marine-warning /
// marine-forecast / forecast / outlook の4種別を追加) のイベント形を
// 分離したもの。v0.2.3 では遠地地震に関する情報 (VXSE53) を
// quake として追加したが、地震のイベント形は aegis-lib-foreign が
// 正のため、本ファイルでは定義せず QuakeDraft をそのまま使う
// (aegis-lib-dmdss と同じ作法)。v0.3.0 では潮位情報 (VMCJ) を
// tide-info として追加した (本ファイルで定義する。core の
// EventKind へ未昇格のため封筒は Omit で差し替えている)。
// 封筒 (A2sEventBase) は aegis-lib-core が正。下書き (Draft) は
// 封筒のうちストアが付けるフィールドを除いた形で、ハブ側の
// EventDraft から本経路分だけを切り出した共用体が JmaXmlDraft
import type { A2sEventBase } from "aegis-lib-core";
import type { QuakeDraft } from "aegis-lib-foreign";

// 🌍 地震 (遠地地震に関する情報) の下書きは aegis-lib-foreign の
// QuakeDraft そのもの (地震の形の正は同パッケージ。SPLIT-PLAN §2)
export type { QuakeDraft, QuakeEvent } from "aegis-lib-foreign";

// ------------------------------------------
// ⚠️ 気象警報・注意報 (気象庁防災情報XML VPWW53)

// ------------------------------------------
// 📌 同一視キーは "warning:<officeCode>:<areaCode>" で、イベントは
// 一次細分区域ごとに1件。警報はイベントログではなく「現在有効な
// 集合」であり、ストアは有効な区域だけを保持する (保持モデルは
// store.ts の applyWarningSnapshot を参照)。取り込み経路は判断記録
// 18 で bosai 警報 JSON から防災情報XML (VPWW53) へ移行した
export interface WarningEntry {
  // ⚠️ 気象庁の警報コード (例 "14")
  code: string;
  // ⚠️ 警報・注意報の名称。コード表に無いコードは
  // 「その他の警報・注意報（コードXX）」になる (落とさない)
  name: string;
  // 📌 原文の status (「継続」「発表」等)。空・欠落は継続中として扱う
  status: string;
  // 📌 重要度: 特別警報=4 / 警報=3 / 注意報=2
  severity: number;
}

export interface WarningEvent extends A2sEventBase {
  kind: "warning";
  // 🏢 発表官署コード (VPWW53 電文ファイル名末尾のコード)
  officeCode: string;
  // 📍 その官署コードが属する都道府県名 (正式名)
  prefName: string;
  // 📍 一次細分区域コード
  areaCode: string;
  // 📍 一次細分区域名 (電文の Area/Name。読めなければ「区域 <code>」
  // にフォールバックする)
  areaName: string;
  // 🕐 官署の発表日時 (ISO 8601 原表記)
  reportDatetime: string;
  // 📢 官署の headlineText
  headline: string;
  // ⚠️ 発表中の警報・注意報 (重要度降順→名称順)。解除イベントでは空
  warnings: WarningEntry[];
  // 📌 区域内の最大重要度。解除イベントでは 0
  maxSeverity: number;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 📌 解除イベントかどうか。ストアに保持されるのは常に false で、
  // true のものは applyWarningSnapshot が配信専用に生成する
  released: boolean;
}

// ------------------------------------------
// 🌊 指定河川洪水予報 (気象庁防災情報XML VXKO**)

// ------------------------------------------
// 📌 同一視キーは "flood:<発表官署>:<河川名>:<予報区域名>"。同一河川・
// 区域の続報 (格上げ・格下げ・解除) は発表官署・河川・区域が不変のため
// 自然に1件へ統合される。種別は Headline の Information の Item/Kind に
// Name (氾濫注意情報 等) と Code (10=解除 / 20,21,22=注意 / 30,31=警戒 /
// 40,41=危険 / 51,53=発生) で入る。PublishingOffice は共同発表官署の
// 列挙 (xs:list) の原文をそのまま保持する
export interface FloodStation {
  // 📍 水位観測所名
  name: string;
  // 🌊 現況水位の原文 (m 単位の数値文字列)。電文に水位情報が無ければ null
  waterLevel: string | null;
  // 🌊 現況水位の condition (「上昇」等)。無ければ null
  condition: string | null;
}

export interface FloodEvent extends A2sEventBase {
  kind: "flood";
  // 🏢 発表官署 (Control/PublishingOffice の原文。共同発表の列挙を含む)
  office: string;
  // 🏞️ 河川名 (Headline の河川 Areas。複数ある場合は先頭を代表とし、
  // 全河川は rivers に保持する)
  river: string;
  // 🏞️ 対象河川の全名称
  rivers: string[];
  // 📍 予報区域名 (標題河川名)
  area: string;
  // 📌 種別名 (氾濫注意情報 / 氾濫警戒情報 / 氾濫危険情報 / 氾濫発生情報 /
  // 解除時の種別名 等。新標題 (レベル２氾濫注意報 等) も原文のまま保持する)
  category: string;
  // 📌 種別コード (Kind/Code の原文)
  categoryCode: string;
  // 📌 重要度: 解除=0 / 氾濫注意情報=2 / 氾濫警戒情報=3 / 氾濫危険情報=4 /
  // 氾濫発生情報=5 (コードで判定する)
  severity: number;
  // 📌 解除電文かどうか (種別コード 10、または種別名に「解除」を含む)。
  // ストアでは tsunami の cancelled と同じく終端の事実として粘着する
  cancelled: boolean;
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 📢 標題 (Head/Title。例「小貝川氾濫警戒情報」)
  title: string;
  // 📢 見出し文 (Headline/Text)
  headline: string;
  // 📝 本文 (Body の主文等の Text を連結したもの)
  text: string;
  // 📍 対象観測所と水位状況 (Body の主文 Item の Stations と、水位・
  // 流量情報の現況水位を観測所名で突き合わせたもの)
  stations: FloodStation[];
}

// ------------------------------------------
// 🏔️ 土砂災害警戒情報 (気象庁防災情報XML VXWW50)

// ------------------------------------------
// 📌 同一視キーは "sediment:<都道府県名>:<市町村名>" で、イベントは
// 市町村ごとに1件。warning と同じ「現在有効な集合」であり、ストアは
// 発表中の市町村だけを保持する (保持モデルは store.ts の
// applySedimentSnapshot を参照)。電文は完全集合型 (Body が県内全市町村の
// 警戒 / 解除 / なし を列挙する) のため、Body の警戒集合をそのまま
// 完全集合として取り込む
export interface SedimentEvent extends A2sEventBase {
  kind: "sediment";
  // 📍 都道府県名 (Body/TargetArea の Name)
  prefName: string;
  // 📍 市町村名
  cityName: string;
  // 📍 市町村コード (電文の Area/Code の原文)。気象庁の市町村等
  // コードは7桁で、先頭5桁が JIS X 0402 の市区町村コードに一致
  // する (例: 柏崎市 = "1520500")。読めなければ "" (判断記録 15)
  cityCode: string;
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 📢 見出し文 (Headline/Text)
  headline: string;
  // 📌 解除イベントかどうか。ストアに保持されるのは常に false で、
  // true のものは applySedimentSnapshot が配信専用に生成する
  released: boolean;
}

// ------------------------------------------
// 🌪️ 竜巻注意情報 (気象庁防災情報XML VPHW50 / VPHW51)

// ------------------------------------------
// 📌 同一視キーは "tornado:<発表官署>:<発表日時>"。VPHW50 (目撃情報
// なし) と VPHW51 (目撃情報付き) は同一発表の別電文であり、発表官署と
// 発表日時が同じため1件に統合される (目撃情報の有無は witnessed で表す。
// 発表官署は Control/PublishingOffice が「気象庁」に統一されるため、
// キーと office には実編集官署である EditorialOffice を使う)
export interface TornadoEvent extends A2sEventBase {
  kind: "tornado";
  // 🏢 編集官署 (Control/EditorialOffice)
  office: string;
  // 📍 対象地域 (府県予報区・細分区域名。Headline の Information の Areas)
  areas: string[];
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 🕐 有効期限 (Head/ValidDateTime の ISO 8601 原表記)。無ければ null
  validUntil: string | null;
  // 📢 見出し文 (Headline/Text)
  headline: string;
  // 📝 本文 (Body の Text を連結したもの)
  text: string;
  // 👀 目撃情報付き (VPHW51) かどうか
  witnessed: boolean;
}

// ------------------------------------------
// 🌧️ 記録的短時間大雨情報 (気象庁防災情報XML VPOA50)

// ------------------------------------------
// 📌 同一視キーは "record-rain:<編集官署>:<発表日時>" (竜巻注意情報と
// 同じく EditorialOffice を使う)。雨量は見出し文の定型 (「珠洲市付近で
// 約１００ミリ」等) から抽出する: 「付近で約」は解析雨量、「で○○ミリ」
// (約なし) は観測を表す文面上の区別があるため、種別 (rainfallType)
// として保持する
export interface RecordRainEvent extends A2sEventBase {
  kind: "record-rain";
  // 🏢 編集官署 (Control/EditorialOffice)
  office: string;
  // 📍 対象地域 (Headline の Information の Areas 名)
  areas: string[];
  // 📍 雨量を観測・解析した地点の原文 (見出し文から抽出。例「珠洲市付近」)
  station: string | null;
  // 🌧️ 雨量 (ミリ、全角数字を半角化した数値)。抽出できなければ null
  rainfallMm: number | null;
  // 🌧️ 雨量の原文 (例「約１００ミリ」)。抽出できなければ null
  rainfallLabel: string | null;
  // 🌧️ 雨量の種別: "observed" (観測) / "analysis" (解析雨量) / null (判別不能)
  rainfallType: "observed" | "analysis" | null;
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 📢 見出し文 (Headline/Text)
  headline: string;
  // 📝 本文 (Body の Text を連結したもの)
  text: string;
}

// ------------------------------------------
// 🌧️ 顕著な大雨に関する情報 / 線状降水帯 (気象庁防災情報XML
// VPZJ50 / VPCJ50 / VPFJ50 のうち該当電文のみ)

// ------------------------------------------
// 📌 独立電文ではなく気象情報電文の一種であり、標題 (Head/Title) に
// 「顕著な大雨に関する」を含むものだけを取り込む。同一視キーは
// "linear-rain:<発表官署>:<発表日時>"
export interface LinearRainEvent extends A2sEventBase {
  kind: "linear-rain";
  // 🏢 発表官署 (Control/PublishingOffice)
  office: string;
  // 📢 標題 (Head/Title。例「顕著な大雨に関する福岡県気象情報」)
  title: string;
  // 📍 対象地域 (Headline の Information の Areas があればそれ、無ければ
  // 空配列とし、地域は title / headline の原文で表す)
  areas: string[];
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 📢 見出し文 (Headline/Text)
  headline: string;
  // 📝 本文 (Body の Text を連結したもの)
  text: string;
}

// ------------------------------------------
// 🌋 火山系 (気象庁防災情報XML VFVO**、地震火山フィード)

// ------------------------------------------
// 📌 同一視キーは "volcano:<火山名>:<category>:<発表日時>"。火山名は
// Body の Areas (codeType="火山名") から取る。category は Control/Title
// から判別する: 噴火速報 / 噴火警報・予報 / 降灰予報 / 解説情報 /
// 観測報 / その他。噴火警戒レベルは取れる場合のみ保持する
export type VolcanoCategory = "噴火速報" | "噴火警報・予報" | "降灰予報" | "解説情報" | "観測報" | "推定噴煙流向報" | "その他";

// 🌋 噴煙の構造化詳細 (推定噴煙流向報 VFVO60 の ColorPlume から取る。
// 地図に流向の矢印を描くための型付きフィールド。本文 (text) への
// 組み立てとは別に保持する (判断記録 21)
export interface VolcanoPlumeInfo {
  // 🧭 噴煙の流向 (16方位の漢字表記。例「東」「北東」)。無ければ null
  direction: string | null;
  // 📏 火口上の噴煙高度 (m)。無ければ null
  heightAboveCraterM: number | null;
}

// 🌋 噴火そのものの構造化詳細 (VolcanoInfo の EventTime / 火口名
// から取る。観測報・噴火速報・推定噴煙流向報が持つ)
export interface VolcanoEruptionInfo {
  // 🕐 噴火時刻 (ISO 8601 原表記)。無ければ null
  time: string | null;
  // 📍 火口名 (例「南岳山頂火口」)。無ければ null
  craterName: string | null;
}

// 🌋 降灰予報 (VFVO53 系) の時間帯ごとの降灰範囲。電文の AshInfo
// (予報 N時間後) に対応し、範囲ポリゴンは電文自身が持つ
// jmx_eb:Polygon (10進数度) をそのまま運ぶ (判断記録 21)
export interface VolcanoAshfallWindow {
  // 🕐 予報の開始時刻 (ISO 8601 原表記)
  startTime: string;
  // 🕐 予報の終了時刻 (ISO 8601 原表記)
  endTime: string;
  // 🗾 降灰範囲ポリゴン (頂点列。10進数度、小数4桁)
  polygon: { lat: number; lon: number }[];
  // 🧭 降灰の方向 (例「北東」)。無ければ null
  direction: string | null;
  // 📏 降灰の到達距離 (km)。無ければ null
  distanceKm: number | null;
  // 📍 その時間帯・範囲の対象市町村 (都道府県名つき)
  areas: string[];
}

// 🌋 降灰予報の構造化詳細 (時間帯別の範囲 + 小さな噴石の落下)
export interface VolcanoAshfallInfo {
  // 🗾 時間帯ごとの降灰範囲 (ポリゴンが読めたものだけ)
  windows: VolcanoAshfallWindow[];
  // 📏 小さな噴石の到達距離 (km、全時間帯の最大)。無ければ null
  ejectaDistanceKm: number | null;
  // 📏 小さな噴石の大きさ (cm)。無ければ null
  ejectaSizeCm: number | null;
}

export interface VolcanoEvent extends A2sEventBase {
  kind: "volcano";
  // 🌋 火山名
  volcanoName: string;
  // 🌋 火山コード (気象庁の火山名コード。例: 桜島=506、霧島山=551)。
  // 電文の火山名 Area の Code から取る。読めなければ null
  volcanoCode: string | null;
  // 📍 火山の座標 (10進数)。電文の火山名 Area の座標を ISO 6709 形式
  // ("+3135.55+13039.40+1117/") から変換したもの。火口座標
  // (CraterCoordinate) があれば実際の火口としてそちらを優先し、
  // 無ければ火山の代表座標 (Coordinate) を使う。座標が読めなければ
  // lat / lon ともに null (判断記録 15)
  lat: number | null;
  lon: number | null;
  // 📌 電文の分類 (Control/Title から判別)
  category: VolcanoCategory;
  // 📌 噴火警戒レベル (1〜5)。電文に無ければ null
  level: number | null;
  // 📌 噴火警戒レベルの名称 (例「入山規制」)。無ければ null
  levelName: string | null;
  // 📍 対象市町村 (降灰予報の対象市町村等。無ければ空配列)
  areas: string[];
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 📢 標題 (Head/Title)
  title: string;
  // 📢 見出し文 (Headline/Text)
  headline: string;
  // 📝 本文 (Body の本文要素を連結したもの)
  text: string;
  // 🌋 噴煙の構造化詳細 (推定噴煙流向報のみ。それ以外は null)
  plume: VolcanoPlumeInfo | null;
  // 🌋 噴火の構造化詳細 (噴火時刻・火口名。持たない電文は null)
  eruption: VolcanoEruptionInfo | null;
  // 🌋 降灰予報の構造化詳細 (降灰予報のみ。それ以外は null)
  ashfall: VolcanoAshfallInfo | null;
}

// ------------------------------------------
// 🌏 地震関連の臨時・解説情報 (気象庁防災情報XML VYSE50〜52 / VYSE60)

// ------------------------------------------
// 📌 南海トラフ地震臨時情報 (VYSE50)、南海トラフ地震関連解説情報
// (VYSE51 / VYSE52)、北海道・三陸沖後発地震注意情報 (VYSE60) は、
// いずれも地震火山フィード (eqvol) で配信される平文電文であり、
// 種別は1つ (quake-advisory) にまとめ、電文ごとの系統は category
// で区別する。同一視キーは線状降水帯と同じ作法で
// "quake-advisory:<発表官署>:<発表日時>"
export type QuakeAdvisoryCategory = "nankai-temporary" | "nankai-commentary" | "hokkaido-sanriku";

export interface QuakeAdvisoryEvent extends A2sEventBase {
  kind: "quake-advisory";
  // 📌 電文の系統: VYSE50 = "nankai-temporary" (南海トラフ地震
  // 臨時情報) / VYSE51・VYSE52 = "nankai-commentary" (南海トラフ
  // 地震関連解説情報) / VYSE60 = "hokkaido-sanriku" (北海道・三陸沖
  // 後発地震注意情報)
  category: QuakeAdvisoryCategory;
  // 📌 臨時情報のキーワード (VYSE50 のみ): 標題に含まれる
  // 「巨大地震警戒」「巨大地震注意」「調査中」「調査終了」の
  // いずれか。標題に無ければ null、VYSE50 以外も null
  keyword: string | null;
  // 🏢 発表官署 (Control/PublishingOffice)
  office: string;
  // 📢 標題 (Head/Title)
  title: string;
  // 📢 見出し文 (Headline/Text)
  headline: string;
  // 📝 本文 (Body の Text を連結したもの)
  text: string;
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
}

// ------------------------------------------
// 🌦️ 気象情報 (気象庁防災情報XML VPZJ50 / VPCJ50 / VPFJ50 の
// 顕著な大雨以外、および早期天候情報 VPZI50 / VPCI50 / VPFI50)

// ------------------------------------------
// 📌 気象情報電文のうち、顕著な大雨に関する情報は linear-rain が
// 優先して取り込み、それ以外を weather-info として取り込む
// (変換器の振り分けは convert/jma-xml.ts 参照)。同一視キーは
// linear-rain と同じ作法で "weather-info:<発表官署>:<発表日時>"
export type WeatherInfoCategory =
  | "大雨"
  | "大雪・暴風雪"
  | "台風"
  | "高温"
  | "低温"
  | "少雨"
  | "早期天候"
  | "その他";

export interface WeatherInfoEvent extends A2sEventBase {
  kind: "weather-info";
  // 🏢 発表官署 (Control/PublishingOffice)
  office: string;
  // 📢 標題 (Head/Title)
  title: string;
  // 📌 分類 (標題のキーワードから導出する。導出規則は
  // convert/jma-xml.ts の weatherInfoCategory 参照)
  category: WeatherInfoCategory;
  // 📍 対象地域 (Headline の Information の Areas があればそれ)
  areas: string[];
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 📢 見出し文 (Headline/Text)
  headline: string;
  // 📝 本文 (Body の Text を連結したもの)
  text: string;
}


// ------------------------------------------
// 🌊 潮位情報 (気象庁防災情報XML VMCJ50 / VMCJ51 / VMCJ52 /
// VMCJ55、その他フィード)

// ------------------------------------------
// 📌 潮位の「観測値」は aegis-lib-tide の tide 種別が担い、本種別は
// 官署が文章で出す解説 (異常潮位・副振動・大潮など) を担う別
// レイヤーである (quake に対する quake-advisory と同じ切り分け。
// DESIGN.md §3.14)。電文は平文系 (VYSE と同系統) で、府県版には
// 平文の VMCJ52 と構造化された VMCJ55 が同一現象・同一 EventID・
// 同一 Serial で並行配信される。両方がそろった場合は構造化版の
// VMCJ55 を正とし、VMCJ52 は落とす (変換層の
// dedupeTideInfoDrafts が同一ポーリング内のペアを処理する)。
// 片方しか無い場合はそれを使う
// 📌 同一視キーは "tide-info:<EventID>"。EventID は Serial を
// またいで同一現象を指すため、続報は自然に1件へ統合される
// (官署+発表日時+コードの判断記録 3.12 の作法とは異なる判断。
// 根拠は DESIGN.md §3.14)。EventID が読めない電文では
// "tide-info:<発表官署>:<発表日時>:<電文コード>" にフォール
// バックする
// 📌 core の EventKind へ tide-info がまだ無いため、v0.2.0 の
// 新種別と同じく封筒を Omit で差し替える (DESIGN.md §3.11 の
// 作法。core へ昇格した時点で通常の A2sEventBase 継承へ解消
// する)
export type TideInfoScope = "general" | "regional" | "prefectural";

export interface TideInfoEvent extends Omit<A2sEventBase, "kind"> {
  kind: "tide-info";
  // 📌 電文の範囲: VMCJ50 = "general" (全般潮位情報) /
  // VMCJ51 = "regional" (地方潮位情報) / VMCJ52・VMCJ55 =
  // "prefectural" (府県)
  scope: TideInfoScope;
  // 📌 現象名 (副振動 / 大潮 など)。VMCJ55 の Headline の
  // 情報タグ (Kind/Condition) を正とし、無ければ Head 標題の
  // 末尾の括弧書きから取る。どちらからも取れなければ「その他」
  category: string;
  // 🏷️ 元の電文コード (VMCJ50 / VMCJ51 / VMCJ52 / VMCJ55)
  code: string;
  // 🆔 Head の EventID (同一現象の同一視キー)。読めなければ null
  eventId: string | null;
  // 🔢 Head の Serial (続報の版)。読めなければ null
  serial: number | null;
  // 🏢 発表官署 (Control/PublishingOffice。欠落時は EditorialOffice)
  office: string;
  // 📢 標題 (Head/Title)
  title: string;
  // 📢 見出し文 (Headline/Text。空なら標題)
  headline: string;
  // 📝 本文。平文版は Body の Text の連結、構造化版 (VMCJ55) は
  // セクション (Property/Type) ごとに散文と潮位表
  // (TidalLevelPart) を再構成したもの (DESIGN.md §3.14)
  text: string;
  // 📍 対象区域名 (VMCJ55 の Headline の情報タグの Areas)。
  // 平文版は区域を持たないため空配列
  areas: string[];
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
}

// ------------------------------------------
// 🚢 海上警報 (気象庁防災情報XML VPZU54 / VPZU53 / VPCU51、
// その他フィード)

// ------------------------------------------
// 📌 v0.2.0 で追加した4種別 (marine-warning / marine-forecast /
// forecast / outlook) は当初 aegis-lib-core の EventKind 共用体に
// 無く、封筒を Omit で差し替えていた。core v0.2.0 で4種別が
// 共用体へ昇格したため、v0.2.1 で通常の A2sEventBase 継承へ
// 解消した。JmaXmlNewKindBase は v0.2.0 で公開した名前のため、
// A2sEventBase の別名として互換のために残す
export type JmaXmlNewKindBase = A2sEventBase;

// 📌 同一視キーは "marine-warning:<電文コード>:<編集官署>:<発表
// 日時>"。電文コードをキーに含めるのは、同日同時刻に同官署から
// 定時 (VPZU54) と臨時 (VPZU53) が並行しうるため (forecast /
// outlook も同じ理由でコードを含む)。対象の正本は Headline の
// Information (Item = 種別 × 海域)。Body はじょう乱の詳細であり
// 集合の正本には使わない
export type MarineWarningCategory = "general" | "local";

export interface MarineWarningEntry {
  // ⚠️ 警報種別名 (海上強風警報 / 海上濃霧警報 / 海上着氷警報 /
  // 海上風警報 / 海上波浪警報 等、電文の原文)
  name: string;
  // ⚠️ 警報種別コード (電文の原文)
  code: string;
  // 📍 その種別の対象海域名 (電文の Areas の文書順)
  areas: string[];
}

export interface MarineWarningEvent extends A2sEventBase {
  kind: "marine-warning";
  // 📌 電文の系統: VPZU54・VPZU53 (全般海上警報) = "general" /
  // VPCU51 (地方海上警報) = "local"
  category: MarineWarningCategory;
  // 🏢 編集官署 (Control/EditorialOffice。地方海上警報では
  // PublishingOffice が管区気象台になり粒度が落ちるため、
  // 実発表官署である編集官署を正とする。欠落時は PublishingOffice)
  office: string;
  // 📢 標題 (Head/Title。例「全般海上警報」「長崎海上気象」)
  title: string;
  // 📍 対象海域の和集合 (warnings の areas を文書順に統合)
  areas: string[];
  // ⚠️ 発表中の海上警報 (Headline の Item の文書順)
  warnings: MarineWarningEntry[];
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 🕐 有効期限 (Head/ValidDateTime)。無ければ null
  validUntil: string | null;
  // 📢 見出し文。Headline/Text は海上系では空のため、warnings
  // から決定的に生成する (種別ごとに海域をまとめ
  // 「海上強風警報（日本海、黄海）」の形を「、」で連結する。
  // warnings が空なら標題にフォールバック)
  headline: string;
  // 📝 本文 (Body の Text を連結したもの。持たない電文では "")
  text: string;
}

// ------------------------------------------
// 🚢 海上予報 (気象庁防災情報XML VPCY51、その他フィード)

// ------------------------------------------
// 📌 同一視キーは "marine-forecast:<電文コード>:<編集官署>:
// <発表日時>"。予報海域は Body の Item/Area 名の和集合 (文書順)。
// Body/Warning (地方海上警報発表状況) があれば、現在有効な警報を
// warnings として併せて運ぶ (「海上警報なし」の Kind は落とす)
export interface MarineForecastEvent extends A2sEventBase {
  kind: "marine-forecast";
  // 🏢 編集官署 (海上警報と同じく EditorialOffice を正とする)
  office: string;
  // 📢 標題 (Head/Title。例「長崎海上気象」)
  title: string;
  // 📍 予報海域名 (Body の Area 名の和集合、文書順)
  areas: string[];
  // ⚠️ 予報時点で有効な海上警報 (Body/Warning の Item 順)。
  // Warning ブロックが無ければ空配列
  warnings: MarineWarningEntry[];
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 🕐 予報の対象時刻 (Head/TargetDateTime)。無ければ null
  targetDateTime: string | null;
  // 🕐 有効期限 (Head/ValidDateTime)。無ければ null
  validUntil: string | null;
  // 📢 見出し文 (Headline/Text。空なら標題)
  headline: string;
  // 📝 本文 (Body の Text を連結したもの。持たない電文では "")
  text: string;
}

// ------------------------------------------
// 🌤️ 天気予報 (気象庁防災情報XML VPFD51 / VPFG50 / VPFW50、
// 定時フィード)

// ------------------------------------------
// 📌 同一視キーは "forecast:<電文コード>:<編集官署>:<発表日時>"。
// コードをキーに含めるのは、同官署・同時刻に府県天気予報と
// 週間予報が並行発表されるため (実フィクスチャ: 名古屋地方
// 気象台 11:00 の VPFW50 と各官署 11:00 の VPFD51)。詳細な
// 時系列予報値 (天気・気温・降水確率の全要素) はイベントには
// 展開せず、対象区域と概況文を運ぶ (利用側が全量を必要とする
// 場合は電文そのものを参照する)
export type ForecastCategory = "daily" | "overview" | "weekly";

export interface ForecastEvent extends A2sEventBase {
  kind: "forecast";
  // 📌 電文の系統: VPFD51 = "daily" (府県天気予報) /
  // VPFG50 = "overview" (府県天気概況) / VPFW50 = "weekly"
  // (府県週間天気予報)
  category: ForecastCategory;
  // 🏢 編集官署 (Control/EditorialOffice。欠落時は PublishingOffice)
  office: string;
  // 📢 標題 (Head/Title)
  title: string;
  // 📍 対象区域名 (Body の Area 名の和集合、文書順。概況には無い)
  areas: string[];
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 🕐 予報の対象時刻 (Head/TargetDateTime)。無ければ null
  targetDateTime: string | null;
  // 🕐 有効期限 (Head/ValidDateTime)。無ければ null
  validUntil: string | null;
  // 📢 見出し文 (Headline/Text。空なら標題)
  headline: string;
  // 📝 本文 (Body の Text を連結したもの。天気概況の概況文が
  // ここに入る。時系列のみの電文では "")
  text: string;
}

// ------------------------------------------
// 🔭 長期見通し (気象庁防災情報XML VPFD60 / VPFD61 / VPFW60 /
// VPAW51 / VPZK50 / VPCK50 / VPZK70 / VPCK70、定時フィード)

// ------------------------------------------
// 📌 同一視キーは "outlook:<電文コード>:<編集官署>:<発表日時>"。
// コードをキーに含めるのは、早期注意情報の VPFD60 (明日まで)
// と VPFD61 (明後日まで) が同官署・同時刻に並行発表される
// ため (実フィクスチャ: 室蘭地方気象台 2026-12-03 11:00 の
// 両電文)。確率値の全表 (PossibilityRankOfWarningPart /
// ClimateProbabilityValues / Comparison 等) はイベントには
// 展開せず、対象区域と本文を運ぶ
export type OutlookCategory = "possibility" | "early-weather" | "seasonal" | "two-week";

export interface OutlookEvent extends A2sEventBase {
  kind: "outlook";
  // 📌 電文の系統: VPFD60・VPFD61・VPFW60 = "possibility"
  // (早期注意情報) / VPAW51 = "early-weather" (早期天候情報) /
  // VPZK50・VPCK50 = "seasonal" (季節予報) / VPZK70・VPCK70
  // = "two-week" (2週間気温予報)
  category: OutlookCategory;
  // 🏢 編集官署 (Control/EditorialOffice。欠落時は PublishingOffice)
  office: string;
  // 📢 標題 (Head/Title。早期注意情報では対象期間 (明日まで /
  // 明後日まで / 明々後日以降) を含む原文)
  title: string;
  // 📍 対象区域名 (Body の Area 名の和集合、文書順)
  areas: string[];
  // 🕐 発表日時 (Head/ReportDateTime の ISO 8601 原表記)
  reportDatetime: string;
  // 🕐 代表時刻 (= reportDatetime)
  time: string;
  // 🕐 予報の対象時刻 (Head/TargetDateTime)。無ければ null
  targetDateTime: string | null;
  // 🕐 有効期限 (Head/ValidDateTime)。早期天候情報が持つ。
  // 無ければ null
  validUntil: string | null;
  // 📢 見出し文 (Headline/Text。季節予報は原文を持ち、それ以外は
  // 空のため標題にフォールバックする)
  headline: string;
  // 📝 本文 (Body の Text を連結したもの。確率表のみの電文では "")
  text: string;
}


// ------------------------------------------
// 📥 下書き (封筒のうちストアが付けるフィールドを除いた形)
// ------------------------------------------
export type WarningDraft = Omit<WarningEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type FloodDraft = Omit<FloodEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type SedimentDraft = Omit<SedimentEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type TornadoDraft = Omit<TornadoEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type RecordRainDraft = Omit<RecordRainEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type LinearRainDraft = Omit<LinearRainEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type VolcanoDraft = Omit<VolcanoEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type QuakeAdvisoryDraft = Omit<QuakeAdvisoryEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type WeatherInfoDraft = Omit<WeatherInfoEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type TideInfoDraft = Omit<TideInfoEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type MarineWarningDraft = Omit<MarineWarningEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type MarineForecastDraft = Omit<MarineForecastEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type ForecastDraft = Omit<ForecastEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;
export type OutlookDraft = Omit<OutlookEvent, "id" | "source" | "sources" | "receivedAt" | "updatedAt">;

// ------------------------------------------
// 🌍 遠地地震に関する情報 (気象庁防災情報XML VXSE53 のうち
// Head/Title が「遠地地震に関する情報」のもの)
// ------------------------------------------
// 📌 専用コードは無く、国内の震源・震度に関する情報と VXSE53 を
// 共用する。国内地震は P2P / DMDSS 経路が担うため、本経路では
// 遠地電文だけを quake の下書き (aegis-lib-foreign の QuakeDraft)
// へ変換する。同一視キーは他経路と同じ "551:<発生時刻>|@<緯度
// 1桁>,<経度1桁>" で、気象庁発表を遠方地震の正本として他経路
// (USGS / EMSC 等) の同一地震と統合できるようにする
// (判断記録 3.13)

// 📦 本経路がイベント型ドメインとして出す下書きの判別共用体
// (ソースの JmaXmlPollResult.drafts の要素型)。完全集合型の
// sediment / warning は poll 結果の別フィールドで返るため含まない
export type JmaXmlDraft =
  | QuakeDraft
  | FloodDraft
  | TornadoDraft
  | RecordRainDraft
  | LinearRainDraft
  | VolcanoDraft
  | QuakeAdvisoryDraft
  | WeatherInfoDraft
  | TideInfoDraft
  | MarineWarningDraft
  | MarineForecastDraft
  | ForecastDraft
  | OutlookDraft;
