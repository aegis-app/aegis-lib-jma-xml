// ==========================================
// 🔀 気象庁防災情報XML の変換 (フィード分類と電文)
// ==========================================
// 📌 気象庁が公開する Atom フィード (随時 / 地震火山) の entry を、
// リンク先 URL のファイル名に含まれるデータ種類コードで分類し、対象
// ドメインの電文 XML (Control / Head / Body) を共通フォーマットへ
// 変換する。対象は電文系ドメイン: 指定河川洪水予報 (VXKO**) /
// 土砂災害警戒情報 (VXWW50) / 竜巻注意情報 (VPHW50・51) / 記録的
// 短時間大雨情報 (VPOA50) / 顕著な大雨に関する情報 (VPZJ50・VPCJ50・
// VPFJ50 の一部) / 火山系 (VFVO**) / 気象警報・注意報 (VPWW53) /
// 海上警報 (VPZU54・VPCU51) / 海上予報 (VPCY51) / 天気予報
// (VPFD51・VPFG50・VPFW50) / 長期見通し (VPFD60・VPFD61・VPFW60・
// VPAW51・VPZK50・VPCK50・VPZK70・VPCK70) / 遠地地震に関する情報
// (VXSE53 のうち Head 標題で判別するもの) / 潮位情報
// (VMCJ50・VMCJ51・VMCJ52・VMCJ55)。
// 取得と既読管理は source.ts の領分で、ここは純粋な変換だけを行う。
// 📌 ハブの convert/jma-xml.ts から分離 (SPLIT-PLAN Stage 5)。
import {
  childOf,
  childText,
  descendants,
  depthOrNull,
  firstDescendant,
  joinTexts,
  numOrNull,
  parseXml,
  roundedCoordKey,
  toHalfDigits,
  type XmlNode,
} from "aegis-lib-core";
import { normalizeTsunamiKind, type QuakeDraft } from "aegis-lib-foreign";
import { formatP2pTime } from "aegis-lib-wolfx";
import { bodyTextOf, parseTelegramParts } from "./telegram.js";
import type {
  FloodDraft,
  FloodStation,
  ForecastCategory,
  ForecastDraft,
  LinearRainDraft,
  MarineForecastDraft,
  MarineWarningCategory,
  MarineWarningDraft,
  MarineWarningEntry,
  OutlookCategory,
  OutlookDraft,
  QuakeAdvisoryCategory,
  QuakeAdvisoryDraft,
  RecordRainDraft,
  TideInfoDraft,
  TideInfoScope,
  WeatherInfoCategory,
  WeatherInfoDraft,
  SedimentDraft,
  TornadoDraft,
  VolcanoAshfallInfo,
  VolcanoAshfallWindow,
  VolcanoCategory,
  VolcanoDraft,
  VolcanoEruptionInfo,
  VolcanoPlumeInfo,
  WarningDraft,
  WarningEntry,
} from "./types.js";
import { JMA_WARNING_CODES, OFFICE_PREF_NAMES, warningSeverity } from "./tables.js";

// ------------------------------------------
// 🔑 イベントキーの識別子セグメント (判断記録 3.12)
// ------------------------------------------
// 📌 「官署 + 発表日時」だけでは、同官署が同時刻に別内容の電文を
// 出した場合にキーが衝突し、ハブ側で別イベントが1件へ統合されて
// しまう。対象の変換器はキーの末尾へ、電文の内容から決定的に
// 決まる識別子 (標題と対象区域) を追加する。再配信・訂正では
// 同じ値になり、別電文では異なる値になることが要件。
// 📌 整形: 標題・区域名に ASCII コロンが混ざるとセグメント境界が
// 壊れるため全角へ寄せる (既存セグメントの官署名・河川名等は
// 原文のままの既存作法を変えない)。区域の連結は見出し生成と
// 同じ「、」を使う
export function keySegment(text: string): string {
  return text.replace(/:/g, "：");
}

// 🔑 識別子セグメント列を作る: 標題 → 区域 (文書順) の順に、
// 空でないものだけを ":" で連結する。両方とも空なら空文字列
export function keyDiscriminator(title: string, areas: string[]): string {
  const parts: string[] = [];
  if (title) parts.push(keySegment(title));
  if (areas.length > 0) parts.push(areas.map(keySegment).join("、"));
  return parts.join(":");
}

// 🔑 キーへ識別子を末尾追加する (識別子が空ならキーは不変)
export function appendDiscriminator(key: string, title: string, areas: string[]): string {
  const disc = keyDiscriminator(title, areas);
  return disc ? `${key}:${disc}` : key;
}

// ------------------------------------------
// 📰 Atom フィードの解析と電文の分類
// ------------------------------------------
// 📰 フィードの entry 1件分
export interface FeedEntry {
  // 🆔 entry の <id> (気象庁フィードでは電文 URL そのもの)。既読管理の軸
  id: string;
  // 📢 entry の <title> (電文の情報名称)
  title: string;
  // 🔗 電文 XML の URL (link の href)
  url: string;
  // 🏷️ URL のファイル名から取り出したデータ種類コード (例 VXKO50)
  code: string;
  // 🕐 entry の <updated> (ISO 8601)
  updated: string;
}

// 🏷️ URL のファイル名からデータ種類コードを取り出す
// (ファイル名は "<日時>_<版>_<コード>_<官署コード>.xml" の形式)
export function extractDataCode(url: string): string {
  const base = url.split("/").pop() ?? "";
  const m = /_(V[A-Z]{3}\d{2})_/.exec(base) ?? /(V[A-Z]{3}\d{2})/.exec(base);
  return m ? m[1] : "";
}

// 🏢 URL のファイル名から発表官署コード (末尾の6桁) を取り出す。
// 警報電文 (VPWW53) は本文に官署コードを持たないため、ファイル名の
// 末尾が唯一の出典になる (旧 bosai 警報 JSON の URL の官署コードと
// 同じ空間)。取れなければ ""
export function extractOfficeCode(url: string): string {
  const base = url.split("/").pop() ?? "";
  const m = /_(\d{6})\.xml$/.exec(base);
  return m ? m[1] : "";
}

// 📰 Atom フィード XML を entry 一覧へ変換する
// 🛡️ 構造の番人 (判断記録 37): ルートが Atom フィード (feed 要素) で
// ない応答は形式変更として例外にする。解釈できないフィードが
// 「新規 entry 0件の正常」に化けると、電文の取りこぼしに気づけない
export function parseFeedEntries(xml: string): FeedEntry[] {
  const root = parseXml(xml);
  if (!root || root.name !== "feed") {
    throw new Error("気象庁 XML フィードを Atom フィードとして解釈できませんでした (形式変更の疑い)");
  }
  const out: FeedEntry[] = [];
  for (const entry of descendants(root, "entry")) {
    const id = childText(entry, "id");
    const link = childOf(entry, "link");
    const url = link?.attrs.href ?? id;
    if (!id || !url) continue;
    out.push({
      id,
      title: childText(entry, "title"),
      url,
      code: extractDataCode(url),
      updated: childText(entry, "updated"),
    });
  }
  return out;
}

// 📌 電文コード → 取り込み対象の分類。"linear-rain-candidate" は気象情報
// 電文であり、本文の標題・見出しを確認するまで取り込むか決まらない
export type JmaXmlClass =
  | "flood"
  | "sediment"
  | "tornado"
  | "record-rain"
  | "linear-rain-candidate"
  | "volcano"
  | "warning"
  | "quake-advisory"
  | "tide-info"
  | "distant-quake"
  | "marine-warning"
  | "marine-forecast"
  | "forecast"
  | "outlook"
  | null;

// 🏷️ データ種類コードを分類する。対象外コードは null (本文を取得しない)
export function classifyDataCode(code: string): JmaXmlClass {
  const vxko = /^VXKO(\d{2})$/.exec(code);
  if (vxko) {
    const ii = Number(vxko[1]);
    return ii >= 50 && ii <= 89 ? "flood" : null;
  }
  if (code === "VXWW50") return "sediment";
  if (code === "VPHW50" || code === "VPHW51") return "tornado";
  if (code === "VPOA50") return "record-rain";
  if (code === "VPZJ50" || code === "VPCJ50" || code === "VPFJ50") return "linear-rain-candidate";
  // 🌦️ 早期天候情報 (VPZI50 / VPCI50 / VPFI50) も気象情報電文の
  // 候補として同じ振り分けに乗せる (顕著な大雨にはならないため、
  // 実質は weather-info 変換器行きになる)
  if (code === "VPZI50" || code === "VPCI50" || code === "VPFI50") return "linear-rain-candidate";
  if (/^VFVO\d{2}$/.test(code)) return "volcano";
  // ⚠️ 警報・注意報は VPWW53 (気象特別警報・警報・注意報) のみを対象に
  // する。VPWW54 は同じ内容の旧書式 (H27) 並行配信で二重取り込みに
  // なるため対象外。現象別分割電文 VPWW55〜61 は警戒レベル付きの新
  // 名称を持つが、名称・コードの互換を優先して採用しない (判断記録 18)
  if (code === "VPWW53") return "warning";
  // 🌏 地震関連の臨時・解説情報 (地震火山フィードで配信される平文
  // 電文): VYSE50 = 南海トラフ地震臨時情報 / VYSE51・VYSE52 = 南海
  // トラフ地震関連解説情報 / VYSE60 = 北海道・三陸沖後発地震注意情報
  if (code === "VYSE50" || code === "VYSE51" || code === "VYSE52" || code === "VYSE60") {
    return "quake-advisory";
  }
  // 🌍 遠地地震に関する情報 (地震火山フィード): 専用コードは無く、
  // 国内の震源・震度に関する情報と VXSE53 を共用する (気象庁
  // 配信資料に関する技術情報 (地震火山編) 第323号)。分類は候補
  // として受け、変換時に Head 標題が「遠地地震に関する情報」の
  // ものだけを quake 化する。国内の VXSE53 は P2P / DMDSS 経路が
  // 担うため、ここで全量を変換すると二重取り込みになる
  // (判断記録 3.13)
  if (code === "VXSE53") return "distant-quake";
  // 🚢 海上警報 (その他フィード): 全般海上警報の正は VPZU54
  // (R08 書式)。VPZU52 は同じ内容の旧書式 (H29) 並行配信であり、
  // 海上着氷警報の項目を欠くうえ二重取り込みになるため対象外
  // (VPWW54 を外した判断記録 18 と同じ作法。2026-12-03 の同時
  // 発行ペアで実比較済み)。VPZU53 (臨時) は VPZU54 と同一書式
  // 系統 (公式仕様 No.12001) のため対象に含める
  if (code === "VPZU54" || code === "VPZU53" || code === "VPCU51") return "marine-warning";
  // 🚢 海上予報 (その他フィード)
  if (code === "VPCY51") return "marine-forecast";
  // 🌊 潮位情報 (その他フィード): 全般 (VMCJ50) / 地方
  // (VMCJ51) / 府県 (VMCJ52)。VMCJ55 は VMCJ52 と同一現象・
  // 同一 EventID の構造化された並行配信であり、分類としては
  // 同じ tide-info へ入れ、どちらを正とするかは変換層の
  // dedupeTideInfoDrafts が決める (DESIGN.md §3.14)
  if (code === "VMCJ50" || code === "VMCJ51" || code === "VMCJ52" || code === "VMCJ55") {
    return "tide-info";
  }
  // 🌤️ 天気予報 (定時フィード): 府県天気予報 / 府県天気概況 /
  // 府県週間天気予報
  if (code === "VPFD51" || code === "VPFG50" || code === "VPFW50") return "forecast";
  // 🔭 長期見通し (定時フィード): 早期注意情報 (VPFD60 = 明日
  // まで / VPFD61 = 明後日まで / VPFW60 = 明後日以降) / 早期
  // 天候情報 / 季節予報 / 2週間気温予報
  if (
    code === "VPFD60" || code === "VPFD61" || code === "VPFW60" ||
    code === "VPAW51" ||
    code === "VPZK50" || code === "VPCK50" ||
    code === "VPZK70" || code === "VPCK70"
  ) {
    return "outlook";
  }
  return null;
}

// ------------------------------------------
// 🌊 指定河川洪水予報 (VXKO**) の変換
// ------------------------------------------
// 📌 種別コード (気象庁「洪水予報 XML の解説」表1) から重要度を決める:
// 10=解除 / 20・21・22=氾濫注意情報 / 30・31=氾濫警戒情報 /
// 40・41=氾濫危険情報 / 51・53=氾濫発生情報。新標題 (レベル２
// 氾濫注意報 等) でもコードの段階は同じため、コード優先で判定し、
// コードが読めない場合のみ種別名から推定する
export function floodSeverity(categoryCode: string, category: string): number {
  switch (categoryCode) {
    case "10": return 0;
    case "20": case "21": case "22": return 2;
    case "30": case "31": return 3;
    case "40": case "41": return 4;
    case "51": case "53": return 5;
    default: break;
  }
  if (category.includes("発生")) return 5;
  if (category.includes("危険")) return 4;
  if (category.includes("警戒")) return 3;
  if (category.includes("注意")) return 2;
  if (category.includes("解除")) return 0;
  return 1;
}

// 🌊 水位・流量情報から観測所ごとの現況水位を取り出す。TimeSeriesInfo の
// TimeDefine で Name が「現況」の refID を引き、WaterLevel (type="水位")
// のうちその refID のものを現況とする (無ければ先頭の水位)
function floodWaterLevels(body: XmlNode): Map<string, { level: string; condition: string | null }> {
  const out = new Map<string, { level: string; condition: string | null }>();
  for (const tsi of descendants(body, "TimeSeriesInfo")) {
    let currentRef: string | null = null;
    for (const td of descendants(tsi, "TimeDefine")) {
      if (childText(td, "Name") === "現況" && td.attrs.timeId) currentRef = td.attrs.timeId;
    }
    for (const item of tsi.children.filter((c) => c.name === "Item")) {
      const station = childOf(item, "Station");
      const name = station ? childText(station, "Name") : "";
      if (!name || out.has(name)) continue;
      const levels = descendants(item, "WaterLevel").filter((w) => w.attrs.type === "水位");
      if (levels.length === 0) continue;
      const cur = levels.find((w) => currentRef !== null && w.attrs.refID === currentRef) ?? levels[0];
      out.set(name, { level: cur.text.trim(), condition: cur.attrs.condition ?? null });
    }
  }
  return out;
}

// 🌊 洪水予報電文を下書きへ変換する。必須部 (標題・発表日時・予報区域)
// が読めなければ null
export function parseFloodTelegram(xml: string): FloodDraft | null {
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime) return null;
  // 📌 予報区域の Information が種別と区域名の正本 (解説の構成どおり)
  const areaInfo =
    t.headlineInfos.find((i) => i.type.includes("予報区域")) ?? t.headlineInfos[0];
  const areaItem = areaInfo?.items[0];
  const area = areaItem?.areas[0]?.name ?? "";
  const category = areaItem?.kindName ?? "";
  if (!area || !category) return null;
  const riverInfo = t.headlineInfos.find((i) => i.type === "指定河川洪水予報（河川）");
  const rivers = riverInfo
    ? [...new Set(riverInfo.items.flatMap((it) => it.areas.map((a) => a.name)))]
    : [];
  const river = rivers[0] ?? area;
  const office = t.publishingOffice || t.editorialOffice;
  // 📍 観測所: 主文 Item の Stations を正とし、水位情報の現況を突き合わせる
  const stations: FloodStation[] = [];
  const seenStation = new Set<string>();
  const levels = t.body ? floodWaterLevels(t.body) : new Map<string, { level: string; condition: string | null }>();
  if (t.body) {
    for (const st of descendants(t.body, "Station")) {
      const name = childText(st, "Name");
      if (!name || seenStation.has(name)) continue;
      seenStation.add(name);
      const lv = levels.get(name);
      stations.push({ name, waterLevel: lv?.level ?? null, condition: lv?.condition ?? null });
    }
  }
  const categoryCode = areaItem?.kindCode ?? "";
  return {
    kind: "flood",
    key: `flood:${office}:${river}:${area}`,
    office,
    river,
    rivers: rivers.length > 0 ? rivers : [river],
    area,
    category,
    categoryCode,
    severity: floodSeverity(categoryCode, category),
    // 📌 解除は種別コード 10、または種別名が「〜解除」で終わる形
    // (「氾濫注意情報 (警戒情報解除)」は格下げであり解除ではない)
    cancelled: categoryCode === "10" || /解除$/.test(category),
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
    title: t.headTitle,
    headline: t.headlineText,
    text: bodyTextOf(t.body),
    stations,
  };
}

// ------------------------------------------
// 🏔️ 土砂災害警戒情報 (VXWW50) の変換
// ------------------------------------------
// 📌 完全集合型: Body/Warning が都道府県内の全市町村を列挙し、各 Item の
// Kind が 警戒 / 解除 / なし を示す。Headline の Information は差分
// (今回変わった市町村) のみのため集合の正本には使わない。ここでは
// 「現在警戒中の市町村」の下書き一覧と、差分計算のスコープになる
// 都道府県名を返す。警戒中が0件 (全解除) でも都道府県名は返し、
// スナップショット側で解除を生成できるようにする
export interface SedimentTelegram {
  prefName: string;
  drafts: SedimentDraft[];
}

// 🏔️ 土砂災害警戒情報の電文を、有効集合の下書き一覧 + スコープへ変換する
export function parseSedimentTelegram(xml: string): SedimentTelegram | null {
  const t = parseTelegramParts(xml);
  if (!t || !t.body || !t.reportDateTime) return null;
  const targetArea = firstDescendant(t.body, "TargetArea");
  const prefName = targetArea ? childText(targetArea, "Name") : "";
  if (!prefName) return null;
  const warning = firstDescendant(t.body, "Warning");
  const drafts: SedimentDraft[] = [];
  if (warning) {
    for (const item of warning.children.filter((c) => c.name === "Item")) {
      const kind = childOf(item, "Kind");
      const kindName = kind ? childText(kind, "Name") : "";
      if (kindName !== "警戒") continue; // 📌 警戒中のみが有効集合の要素
      const areaNode = childOf(item, "Area");
      const cityName = areaNode ? childText(areaNode, "Name") : "";
      if (!cityName) continue;
      // 📍 市町村コード (Area/Code) も保持する。地図表示で市町村
      // マスターと引き合わせるためのキー (判断記録 15)
      const cityCode = areaNode ? childText(areaNode, "Code").trim() : "";
      drafts.push({
        kind: "sediment",
        key: `sediment:${prefName}:${cityName}`,
        prefName,
        cityName,
        cityCode,
        reportDatetime: t.reportDateTime,
        time: t.reportDateTime,
        headline: t.headlineText,
        released: false,
      });
    }
  }
  return { prefName, drafts };
}

// ------------------------------------------
// ⚠️ 気象警報・注意報 (VPWW53) の変換
// ------------------------------------------
// 📌 完全集合型: Body の Warning のうち type が「一次細分区域等」を
// 含むブロックが、官署管内の一次細分区域ごとの完全な現況を持つ
// (Headline は今回の差分のみのため集合の正本には使わない)。
// 1電文 = 1官署分のスナップショットで、下書きが0件 (全区域で有効な
// 警報・注意報なし) でも官署コードと発表日時は返し、スナップ
// ショット側で解除を生成できるようにする (土砂と同じ作法)。
// 種別の写像は旧 bosai 警報 JSON 変換 (廃止) と同じ規則:
// - Kind の Code / Name は旧 JSON と同じ空間。Name は電文の表記を
//   そのまま使い、欠けていればコード表から補う。コード表に無い
//   コードは落とさず「その他の警報・注意報（コードXX）」にする
// - Status が「解除」「発表警報・注意報はなし」の種別は有効集合に
//   入れない (Code を持たない「なし」だけの Kind もここで落ちる)。
//   Status が空・欠落の種別は継続中として扱う (旧変換と同じ)
// - 同一区域で同名の種別が重なれば重要度の高い方を残し、並びは
//   重要度降順 → 名称順 (旧変換と同じ)
// - 区域名は電文の Area/Name をそのまま使う (一次細分区域名は
//   class10s の名称と一致するため、area.json の解決は不要になった)
export interface WarningTelegram {
  // 🏢 発表官署コード (ファイル名末尾。変換へ渡されたものをそのまま返す)
  officeCode: string;
  // 🕐 電文の発表日時 (ISO 8601 原表記)。全解除の電文でも鮮度判定の
  // 軸になるため、下書きが無くても返す
  reportDatetime: string;
  drafts: WarningDraft[];
}

// ⚠️ 警報・注意報の電文を、官署単位の有効集合の下書き一覧へ変換する
export function parseWarningTelegram(xml: string, officeCode: string): WarningTelegram | null {
  const t = parseTelegramParts(xml);
  if (!t || !t.body || !t.reportDateTime) return null;
  // 📌 一次細分区域のブロックだけが対象。府県予報区等 (都道府県単位)
  // や市町村等のブロックは粒度が違うため使わない
  const primary = t.body.children
    .filter((c) => c.name === "Warning")
    .find((w) => (w.attrs.type ?? "").includes("一次細分区域等"));
  if (!primary) return null;
  const prefName = OFFICE_PREF_NAMES.get(officeCode) ?? "";
  const drafts: WarningDraft[] = [];
  for (const item of primary.children.filter((c) => c.name === "Item")) {
    const areaNode = childOf(item, "Area");
    const areaCode = areaNode ? childText(areaNode, "Code") : "";
    if (!areaCode) continue;
    const found = new Map<string, WarningEntry>();
    for (const kindNode of item.children.filter((c) => c.name === "Kind")) {
      const code = childText(kindNode, "Code");
      // 📌 Code を持たない Kind は「発表警報・注意報はなし」の表明のみ
      if (!code) continue;
      const status = childText(kindNode, "Status");
      if (status === "解除" || status === "発表警報・注意報はなし") continue;
      const name =
        childText(kindNode, "Name") || JMA_WARNING_CODES[code] || `その他の警報・注意報（コード${code}）`;
      const entry: WarningEntry = { code, name, status, severity: warningSeverity(code, name) };
      const prev = found.get(name);
      if (!prev || entry.severity > prev.severity) found.set(name, entry);
    }
    if (found.size === 0) continue; // 📌 有効な種別が残らない区域は下書きにしない
    const warnings = [...found.values()].sort(
      (a, b) => b.severity - a.severity || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
    const areaName = areaNode ? childText(areaNode, "Name") : "";
    drafts.push({
      kind: "warning",
      key: `warning:${officeCode}:${areaCode}`,
      officeCode,
      prefName,
      areaCode,
      areaName: areaName || `区域 ${areaCode}`,
      reportDatetime: t.reportDateTime,
      headline: t.headlineText,
      warnings,
      maxSeverity: warnings.reduce((m, w) => Math.max(m, w.severity), 0),
      time: t.reportDateTime,
      released: false,
    });
  }
  return { officeCode, reportDatetime: t.reportDateTime, drafts };
}

// ------------------------------------------
// 🌪️ 竜巻注意情報 (VPHW50 / VPHW51) の変換
// ------------------------------------------
export function parseTornadoTelegram(xml: string, code: string): TornadoDraft | null {
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime) return null;
  // 🏢 発表官署は技術情報により PublishingOffice が「気象庁」に統一される
  // ため、実編集官署である EditorialOffice を軸にする
  const office = t.editorialOffice || t.publishingOffice;
  if (!office) return null;
  // 📍 対象地域は Headline の最初の Information (発表細分) の Areas
  const areas = t.headlineInfos[0]
    ? [...new Set(t.headlineInfos[0].items.flatMap((it) => it.areas.map((a) => a.name)))]
    : [];
  return {
    kind: "tornado",
    // 📌 識別子は Head 標題 + 対象区域 (判断記録 3.12)。Control
    // 標題は VPHW51 で「（目撃情報付き）」が付くため使うと目撃
    // あり/なしでキーが割れてしまうが、Head 標題は両コードで
    // 同一のため従来どおり1件へ統合される
    key: appendDiscriminator(`tornado:${office}:${t.reportDateTime}`, t.headTitle, areas),
    office,
    areas,
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
    validUntil: t.validDateTime,
    headline: t.headlineText,
    text: bodyTextOf(t.body),
    // 👀 目撃情報付きはコード VPHW51 (標題にも「目撃情報付き」が入る)
    witnessed: code === "VPHW51" || t.controlTitle.includes("目撃"),
  };
}

// ------------------------------------------
// 🌧️ 記録的短時間大雨情報 (VPOA50) の変換
// ------------------------------------------
// 📌 雨量は見出し文の定型から抽出する。文面の区別: 観測 (アメダス等) は
// 「<地点>で<数値>ミリ」、解析雨量は「<地点>付近で約<数値>ミリ」と
// 「付近」「約」が付く
export function parseRecordRainTelegram(xml: string): RecordRainDraft | null {
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime) return null;
  const office = t.editorialOffice || t.publishingOffice;
  if (!office) return null;
  const areas = t.headlineInfos[0]
    ? [...new Set(t.headlineInfos[0].items.flatMap((it) => it.areas.map((a) => a.name)))]
    : [];
  let station: string | null = null;
  let rainfallMm: number | null = null;
  let rainfallLabel: string | null = null;
  let rainfallType: RecordRainDraft["rainfallType"] = null;
  const m = /([^\s　]+?)で(約)?([０-９0-9]+)\s*ミリ/.exec(t.headlineText);
  if (m) {
    station = m[1];
    rainfallMm = Number(toHalfDigits(m[3]));
    if (!Number.isFinite(rainfallMm)) rainfallMm = null;
    rainfallLabel = `${m[2] ?? ""}${m[3]}ミリ`;
    rainfallType = station.endsWith("付近") || m[2] ? "analysis" : "observed";
  }
  return {
    kind: "record-rain",
    // 📌 識別子は Head 標題 + 対象区域 (判断記録 3.12)
    key: appendDiscriminator(`record-rain:${office}:${t.reportDateTime}`, t.headTitle, areas),
    office,
    areas,
    station,
    rainfallMm,
    rainfallLabel,
    rainfallType,
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
    headline: t.headlineText,
    text: bodyTextOf(t.body),
  };
}

// ------------------------------------------
// 🌧️ 顕著な大雨に関する情報 (線状降水帯) の変換
// ------------------------------------------
// 📌 気象情報電文 (VPZJ50 / VPCJ50 / VPFJ50) のうち、標題が
// 「顕著な大雨に関する〜」のもの、または見出しに「顕著な大雨に関する」
// を含むものだけが対象。それ以外は null を返し取り込まない
export function parseLinearRainTelegram(xml: string): LinearRainDraft | null {
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime) return null;
  if (!t.headTitle.includes("顕著な大雨") && !t.headlineText.includes("顕著な大雨に関する")) {
    return null;
  }
  const office = t.publishingOffice || t.editorialOffice;
  if (!office) return null;
  const areas = t.headlineInfos[0]
    ? [...new Set(t.headlineInfos[0].items.flatMap((it) => it.areas.map((a) => a.name)))]
    : [];
  return {
    kind: "linear-rain",
    // 📌 識別子は Head 標題 + 対象区域 (判断記録 3.12)
    key: appendDiscriminator(`linear-rain:${office}:${t.reportDateTime}`, t.headTitle, areas),
    office,
    title: t.headTitle,
    areas,
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
    headline: t.headlineText,
    text: bodyTextOf(t.body),
  };
}

// ------------------------------------------
// 🌦️ 気象情報 (顕著な大雨以外) の変換 → weather-info
// ------------------------------------------
// 📌 気象情報電文の振り分け: 顕著な大雨に関する情報は
// parseLinearRainTelegram が優先して linear-rain として取り込み
// (従来どおり)、残りをここで weather-info として取り込む。
// 📌 スコープの線引き (意図的な除外): 標題に「気象解説情報」を
// 含む電文 (日々の府県気象解説情報) は定常的な解説であり、災害性
// のある気象情報とは性質が違うため取り込まない (null を返す)。
// 既存フィクスチャ jma-xml-vpfj50-weather.xml (標題「宮古島地方
// 気象解説情報」) はこの除外で null になることが仕様である
export function weatherInfoCategory(title: string): WeatherInfoCategory {
  if (title.includes("早期天候")) return "早期天候";
  if (title.includes("大雪") || title.includes("暴風雪")) return "大雪・暴風雪";
  if (title.includes("台風第")) return "台風";
  if (title.includes("大雨")) return "大雨";
  if (title.includes("高温")) return "高温";
  if (title.includes("低温")) return "低温";
  if (title.includes("少雨")) return "少雨";
  return "その他";
}

export function parseWeatherInfoTelegram(xml: string): WeatherInfoDraft | null {
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime) return null;
  // 📌 定常解説 (気象解説情報) は意図的に対象外とする (上記コメント)
  if (t.headTitle.includes("気象解説情報")) return null;
  const office = t.publishingOffice || t.editorialOffice;
  if (!office) return null;
  const areas = t.headlineInfos[0]
    ? [...new Set(t.headlineInfos[0].items.flatMap((it) => it.areas.map((a) => a.name)))]
    : [];
  return {
    kind: "weather-info",
    // 📌 識別子は Head 標題 + 対象区域 (判断記録 3.12)。同官署が
    // 同時刻に別地方の気象情報を出す実例がある本命の対策対象
    key: appendDiscriminator(`weather-info:${office}:${t.reportDateTime}`, t.headTitle, areas),
    office,
    title: t.headTitle,
    category: weatherInfoCategory(t.headTitle),
    areas,
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
    headline: t.headlineText,
    text: bodyTextOf(t.body),
  };
}

// ------------------------------------------
// 🌏 地震関連の臨時・解説情報 (VYSE50〜52 / VYSE60) の変換
// ------------------------------------------
// 📌 線状降水帯 (parseLinearRainTelegram) と同じ平文電文の作法:
// Control / Head / Body の共通部から標題・見出し・本文を取り、
// 同一視キーは「発表官署 + 発表日時 + 電文コード」で作る
// (判断記録 3.12)。category はコードで
// 決まり、keyword は VYSE50 (臨時情報) の標題に含まれる場合だけ
// 抽出する (解説情報・後発地震注意情報には付けない)
export function quakeAdvisoryCategoryOf(code: string): QuakeAdvisoryCategory | null {
  switch (code) {
    case "VYSE50": return "nankai-temporary";
    case "VYSE51": case "VYSE52": return "nankai-commentary";
    case "VYSE60": return "hokkaido-sanriku";
    default: return null;
  }
}

// 📌 臨時情報のキーワード候補 (標題の表記そのまま)
const QUAKE_ADVISORY_KEYWORDS = ["巨大地震警戒", "巨大地震注意", "調査中", "調査終了"] as const;

export function parseQuakeAdvisoryTelegram(xml: string, code: string): QuakeAdvisoryDraft | null {
  const category = quakeAdvisoryCategoryOf(code);
  if (!category) return null;
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime) return null;
  const office = t.publishingOffice || t.editorialOffice;
  if (!office) return null;
  // 📌 キーワードは VYSE50 の標題 (Head/Title、無ければ Control/Title)
  // に含まれる場合だけ抽出する
  let keyword: string | null = null;
  if (code === "VYSE50") {
    keyword =
      QUAKE_ADVISORY_KEYWORDS.find((k) => t.headTitle.includes(k) || t.controlTitle.includes(k)) ?? null;
  }
  return {
    kind: "quake-advisory",
    // 📌 識別子は電文コード (判断記録 3.12)。category では
    // VYSE51 と VYSE52 が同じ nankai-commentary になり区別
    // できないため、category の由来であるコード自体を使う
    key: `quake-advisory:${office}:${t.reportDateTime}:${code}`,
    category,
    keyword,
    office,
    title: t.headTitle,
    headline: t.headlineText,
    text: bodyTextOf(t.body),
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
  };
}

// ------------------------------------------
// 🌊 潮位情報 (VMCJ50 / VMCJ51 / VMCJ52 / VMCJ55) の変換
// ------------------------------------------
// 📌 地震関連の臨時・解説情報 (parseQuakeAdvisoryTelegram) と同じ
// 平文電文の作法で組む。府県版は平文 (VMCJ52) と構造化版
// (VMCJ55) が同一現象・同一 EventID・同一 Serial で並行配信
// されるため、同一視キーは EventID 主体にする (続報が Serial を
// またいで1件へ統合される。判断記録 3.12 の「官署+発表日時+
// コード」とは異なる判断で、根拠は DESIGN.md §3.14)
// 📌 全般 (VMCJ50)・地方 (VMCJ51) は実電文が未捕捉のため、
// 府県版と同系統の平文という前提で同じ変換に乗せる。未知の
// 構造に対しては必須部が読めない時点で null を返し、ソース側で
// 既読にせず再試行させる (判断記録 37 の作法)
export function tideInfoScopeOf(code: string): TideInfoScope | null {
  switch (code) {
    case "VMCJ50": return "general";
    case "VMCJ51": return "regional";
    case "VMCJ52": case "VMCJ55": return "prefectural";
    default: return null;
  }
}

// 📌 現象名の導出: VMCJ55 の Headline の情報タグ
// (Kind/Condition。例「副振動」「大潮」) を正とし、無ければ
// Head 標題の末尾の括弧書き (例「和歌山県気象解説情報
// （副振動）」) から取る。どちらも無ければ「その他」
export function tideInfoCategory(title: string, tagCondition: string): string {
  if (tagCondition) return tagCondition;
  const m = /（([^（）]+)）\s*$/.exec(title.trim());
  return m ? m[1] : "その他";
}

// 🌊 潮位表・観測表 (TidalLevelPart) を行へ再構成する。
// 形は2通り: Sequence を持たない直接の Sentence (観測実況の
// 1行分) と、Base/Sequence の時系列 (予報の満潮・干潮時刻)。
// 時系列は TimeDefine の Name (日付) を先頭に、同じ refID の
// Sentence を「、　」で連結し、平文版の表の並びに寄せる
function tidalLevelPartLines(
  part: XmlNode,
  timeDefineNames: Map<string, string>,
): string[] {
  const lines: string[] = [];
  for (const s of part.children.filter((c) => c.name === "Sentence")) {
    const text = s.text.trim();
    if (text) lines.push(text);
  }
  const base = childOf(part, "Base");
  if (base) {
    const byRef = new Map<string, string[]>();
    const noRef: string[] = [];
    for (const seq of base.children.filter((c) => c.name === "Sequence")) {
      const sentence = childText(seq, "Sentence").trim();
      if (!sentence) continue;
      const ref = seq.attrs.refID ?? "";
      if (!ref) {
        noRef.push(sentence);
        continue;
      }
      const arr = byRef.get(ref) ?? [];
      arr.push(sentence);
      byRef.set(ref, arr);
    }
    // 📌 TimeDefine の文書順に出し、対応する TimeDefine が無い
    // refID は後ろへ回す
    for (const [ref, name] of timeDefineNames) {
      const arr = byRef.get(ref);
      if (arr) lines.push(`${name}　${arr.join("、　")}`);
    }
    for (const [ref, arr] of byRef) {
      if (!timeDefineNames.has(ref)) lines.push(arr.join("、　"));
    }
    lines.push(...noRef);
  }
  return lines;
}

// 🌊 構造化版 (VMCJ55) の本文を再構成する。Body は
// MeteorologicalInfos (セクション) ごとに Property/Type の
// 見出しを持ち、散文は Text、潮位表は TidalLevelPart に分かれて
// いるため、そのまま Text を連結すると潮位表 (Sentence の中身)
// が落ちる。セクションごとに「［<Type>］」見出し + 散文 +
// 潮位表の行へ組み直し、平文版 (VMCJ52) の本文レイアウトに
// 寄せる。潮位表のラベル (Text の type="気象要素") は
// セクション内で最初の潮位表の直前に1回だけ出す
function tideInfoStructuredText(body: XmlNode): string {
  const sections: string[] = [];
  for (const infos of body.children.filter((c) => c.name === "MeteorologicalInfos")) {
    const containers = infos.children.filter(
      (c) => c.name === "MeteorologicalInfo" || c.name === "TimeSeriesInfo",
    );
    const lines: string[] = [];
    let sectionType = "";
    let label: string | null = null;
    let labelEmitted = false;
    for (const container of containers.length > 0 ? containers : [infos]) {
      // 🕐 時系列の軸 (TimeDefine の timeId → 日付名)
      const timeDefineNames = new Map<string, string>();
      for (const td of descendants(container, "TimeDefine")) {
        const name = childText(td, "Name");
        if (td.attrs.timeId && name) timeDefineNames.set(td.attrs.timeId, name);
      }
      for (const item of container.children.filter((c) => c.name === "Item")) {
        const property = firstDescendant(item, "Property");
        if (!property) continue;
        const type = childText(property, "Type");
        if (type && !sectionType) sectionType = type;
        const texts = descendants(property, "Text");
        if (label === null) {
          const labelNode = texts.find(
            (x) => x.attrs.type === "気象要素" && x.text.trim() !== "",
          );
          if (labelNode) label = labelNode.text.trim();
        }
        const tidal = firstDescendant(property, "TidalLevelPart");
        if (tidal) {
          if (label !== null && !labelEmitted) {
            lines.push(label);
            labelEmitted = true;
          }
          // 📍 観測点・地点名。平文版の「七尾（石川県）」の形に
          // 寄せ、地点名自体に括弧書きがある場合 (「敦賀
          // （港湾局）」) は所在地を重ねない
          const station = childOf(item, "Station");
          if (station) {
            const name = childText(station, "Name");
            const location = childText(station, "Location");
            if (name) {
              lines.push(location && !name.includes("（") ? `${name}（${location}）` : name);
            }
          }
          lines.push(...tidalLevelPartLines(tidal, timeDefineNames));
        } else {
          // 📝 散文の Item: ラベル類 (気象要素 = 潮位表の題、
          // 時系列解説 = 時間軸の見出しで、潮位表の行の先頭に
          // TimeDefine の Name として再現される) 以外の空で
          // ない Text を文書順に運ぶ
          for (const x of texts) {
            if (x.attrs.type === "気象要素" || x.attrs.type === "時系列解説") continue;
            const text = x.text.trim();
            if (text) lines.push(text);
          }
        }
      }
    }
    if (lines.length > 0) {
      sections.push(sectionType ? `［${sectionType}］\n${lines.join("\n")}` : lines.join("\n"));
    }
  }
  return sections.join("\n\n");
}

// 🌊 潮位情報の電文を下書きへ変換する。必須部 (発表日時・
// 発表官署) が読めなければ null
export function parseTideInfoTelegram(xml: string, code: string): TideInfoDraft | null {
  const scope = tideInfoScopeOf(code);
  if (!scope) return null;
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime) return null;
  const office = t.publishingOffice || t.editorialOffice;
  if (!office) return null;
  const head = childOf(t.root, "Head");
  const eventId = head ? childText(head, "EventID").trim() : "";
  const serialRaw = head ? childText(head, "Serial").trim() : "";
  const serial = /^\d+$/.test(serialRaw) ? Number(serialRaw) : null;
  // 📍 対象区域と現象タグは VMCJ55 の Headline の情報タグが持つ
  // (平文版には無いため空になる)
  let tagCondition = "";
  const areas: string[] = [];
  for (const info of t.headlineInfos) {
    for (const item of info.items) {
      if (item.kindCondition && !tagCondition) tagCondition = item.kindCondition;
      for (const a of item.areas) {
        if (a.name && !areas.includes(a.name)) areas.push(a.name);
      }
    }
  }
  // 📝 本文: 構造化版 (MeteorologicalInfos を持つ Body) は
  // セクション再構成、平文版は Body の Text の連結 (従来作法)
  const structured = t.body !== null && descendants(t.body, "MeteorologicalInfos").length > 0;
  return {
    kind: "tide-info",
    // 📌 同一視は EventID 主体 (続報の統合のため)。EventID が
    // 読めない電文だけ官署+発表日時+コードへフォールバック
    // する (その場合は52/55でキーが割れるが、EventID を持た
    // ない電文の並行配信は実例が無い)
    key: eventId
      ? `tide-info:${eventId}`
      : `tide-info:${office}:${t.reportDateTime}:${code}`,
    scope,
    category: tideInfoCategory(t.headTitle, tagCondition),
    code,
    eventId: eventId || null,
    serial,
    office,
    title: t.headTitle,
    headline: t.headlineText || t.headTitle,
    text: structured && t.body ? tideInfoStructuredText(t.body) : bodyTextOf(t.body),
    areas,
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
  };
}

// 🌊 潮位情報の並行配信の重複排除: 同一ポーリングの結果内に、
// 同じ EventID・同じ Serial の VMCJ55 (構造化版) と VMCJ52
// (平文版) が両方ある場合、VMCJ55 を正として VMCJ52 の
// 下書きを落とす。VMCJ55 の変換に失敗した回では VMCJ52 が
// そのまま残り、次回 VMCJ55 が変換できた時点で構造化版が
// 同じキーで上書きされる (落とすのは「両方そろった場合」だけ)
export function dedupeTideInfoDrafts<
  T extends { kind: string; code?: string; eventId?: string | null; serial?: number | null },
>(drafts: T[]): T[] {
  const structured = new Set<string>();
  for (const d of drafts) {
    if (d.kind === "tide-info" && d.code === "VMCJ55" && d.eventId) {
      structured.add(`${d.eventId}:${d.serial ?? ""}`);
    }
  }
  if (structured.size === 0) return drafts;
  return drafts.filter(
    (d) =>
      !(
        d.kind === "tide-info" &&
        d.code === "VMCJ52" &&
        d.eventId &&
        structured.has(`${d.eventId}:${d.serial ?? ""}`)
      ),
  );
}

// ------------------------------------------
// 🌋 火山系 (VFVO**) の変換
// ------------------------------------------
// 📌 分類は Control/Title から判別する (電文対応: VFVO56=噴火速報 /
// VFVO50=噴火警報・予報 / VFVO53・54・55=降灰予報 / VFVO51=解説情報 /
// VFVO52=観測報 / VFVO60=推定噴煙流向報)。コードより標題の方が利用者
// 向けの分類として安定するため標題を正とし、読めない場合はコードで
// 補う
export function volcanoCategory(controlTitle: string, code: string): VolcanoCategory {
  if (controlTitle.includes("噴火速報")) return "噴火速報";
  if (controlTitle.includes("噴火警報") || controlTitle.includes("噴火予報")) return "噴火警報・予報";
  if (controlTitle.includes("降灰予報")) return "降灰予報";
  if (controlTitle.includes("解説情報")) return "解説情報";
  if (controlTitle.includes("観測報")) return "観測報";
  if (controlTitle.includes("推定噴煙流向報")) return "推定噴煙流向報";
  switch (code) {
    case "VFVO56": return "噴火速報";
    case "VFVO50": return "噴火警報・予報";
    case "VFVO53": case "VFVO54": case "VFVO55": return "降灰予報";
    case "VFVO51": return "解説情報";
    case "VFVO52": return "観測報";
    case "VFVO60": return "推定噴煙流向報";
    default: return "その他";
  }
}

// 🌋 噴火警戒レベルを抽出する。対象火山の Kind 名 (「レベル３
// (入山規制)」) を優先し、無ければ見出し・標題の
// 「噴火警戒レベル３(火口周辺規制)」表記から取る
function volcanoLevel(
  body: XmlNode | null,
  headline: string,
  title: string,
): { level: number | null; levelName: string | null } {
  const re = /レベル\s*([1-5１-５])\s*(?:（([^）]+)）)?/;
  if (body) {
    for (const kind of descendants(body, "Kind")) {
      const m = re.exec(childText(kind, "Name"));
      if (m) {
        return { level: Number(toHalfDigits(m[1])), levelName: m[2] ?? null };
      }
    }
  }
  const m = re.exec(headline) ?? re.exec(title);
  if (m) return { level: Number(toHalfDigits(m[1])), levelName: m[2] ?? null };
  return { level: null, levelName: null };
}

// 📍 ISO 6709 形式の座標表記 ("+3135.55+13039.40+1117/") を10進数の
// 緯度経度へ変換する。気象庁電文の Coordinate は「符号+度(2〜3桁)+
// 分(2桁+小数)」の連結で、末尾に標高が続くことがある (標高は捨てる)。
// 読めない・範囲外の値は null に倒し、NaN を残さない。精度は小数
// 4桁 (約11m) に丸める (判断記録 15)
export function parseIso6709Coordinate(text: string): { lat: number; lon: number } | null {
  const m = /^([+-])(\d+(?:\.\d+)?)([+-])(\d+(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?\/?$/.exec(
    (text ?? "").trim(),
  );
  if (!m) return null;
  // 📍 度と分への分解: 整数部の末尾2桁が分、残りが度 (緯度は度2桁、
  // 経度は度3桁だが、この規則なら両方を同じ手順で読める)
  const toDecimal = (sign: string, digits: string): number | null => {
    const dot = digits.indexOf(".");
    const intPart = dot >= 0 ? digits.slice(0, dot) : digits;
    const fracPart = dot >= 0 ? digits.slice(dot) : "";
    if (intPart.length < 3) return null;
    const deg = Number(intPart.slice(0, -2));
    const min = Number(intPart.slice(-2) + fracPart);
    if (!Number.isFinite(deg) || !Number.isFinite(min) || min >= 60) return null;
    const v = deg + min / 60;
    return sign === "-" ? -v : v;
  };
  const lat = toDecimal(m[1], m[2]);
  const lon = toDecimal(m[3], m[4]);
  if (lat === null || lon === null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const round4 = (v: number): number => Math.round(v * 10000) / 10000;
  return { lat: round4(lat), lon: round4(lon) };
}

// 🌋 噴火の構造化詳細 (噴火時刻・火口名) を VolcanoInfo から取る。
// 観測報・噴火速報・推定噴煙流向報が持ち、どちらも無ければ null
function volcanoEruption(body: XmlNode): VolcanoEruptionInfo | null {
  const time = descendants(body, "EventDateTime")[0]?.text.trim() ?? "";
  const craterName = descendants(body, "CraterName")[0]?.text.trim() ?? "";
  if (time === "" && craterName === "") return null;
  return { time: time !== "" ? time : null, craterName: craterName !== "" ? craterName : null };
}

// 🌋 噴煙の構造化詳細 (流向・火口上高度) を ColorPlume から取る。
// 推定噴煙流向報 (VFVO60) のみが持ち、どちらも無ければ null。
// heightText は本文組み立て用の原文表記 (判断記録 19 の行形式)
function volcanoPlume(body: XmlNode): (VolcanoPlumeInfo & { heightText: string }) | null {
  const direction = descendants(body, "PlumeDirection")[0];
  const directionText = direction?.text.trim() || (direction?.attrs.description ?? "").trim();
  const height = descendants(body, "PlumeHeightAboveCrater")[0];
  const heightText =
    (height?.attrs.description ?? "").trim() ||
    (height?.text.trim() ? `${height.text.trim()}${(height.attrs.unit ?? "").trim()}` : "");
  const heightRaw = height?.text.trim() ?? "";
  const heightM = /^\d+(?:\.\d+)?$/.test(heightRaw) ? Number(heightRaw) : null;
  if (directionText === "" && heightText === "") return null;
  return {
    direction: directionText !== "" ? directionText : null,
    heightAboveCraterM: heightM,
    heightText,
  };
}

// 🌋 推定噴煙流向報 (VFVO60) の本文を構造化要素から組み立てる。
// この電文は設計上散文を持たない (Headline の Text も Body の
// Text も空要素。2026-11-30 桜島の実電文で確認) ため、散文の
// 収集だけでは本文が空になり、下流 (Bot の Embed) には発表
// 日時しか残らない。中身は VolcanoInfo (噴火時刻・火口名) と
// VolcanoObservation の ColorPlume (噴煙の流向・噴煙高度) に
// あるため、観測報の本文 ("火口：南岳山頂火口" 等) と同じ行
// 形式へ起こす。値の無い行は出さず、全て無ければ空文字を返す
// (判断記録 19)
function plumeDirectionText(body: XmlNode): string {
  const lines: string[] = [];
  const eruption = volcanoEruption(body);
  const m = eruption?.time ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(eruption.time) : null;
  if (m) {
    lines.push(`噴火日時：${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日${m[4]}時${m[5]}分`);
  }
  if (eruption?.craterName) lines.push(`火口：${eruption.craterName}`);
  const plume = volcanoPlume(body);
  if (plume?.direction) lines.push(`噴煙の流向：${plume.direction}`);
  if (plume?.heightText) lines.push(`噴煙高度：${plume.heightText}`);
  return lines.join("\n");
}

// 🗾 降灰範囲ポリゴン (jmx_eb:Polygon) を頂点列へ変換する。
// 表記は ISO 6709 と違い「符号つき10進数度」のペアを "/" で
// 連ねたもの (属性 type="位置（度）"。例 "+32.3201+131.4400/…")。
// 読めない頂点は捨て、3点未満なら範囲として成立しないため
// 空配列を返す。精度は座標と同じ小数4桁に丸める
export function parseAshfallPolygon(text: string): { lat: number; lon: number }[] {
  const points: { lat: number; lon: number }[] = [];
  for (const token of (text ?? "").split("/")) {
    const m = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)$/.exec(token.trim());
    if (!m) continue;
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    const round4 = (v: number): number => Math.round(v * 10000) / 10000;
    points.push({ lat: round4(lat), lon: round4(lon) });
  }
  return points.length >= 3 ? points : [];
}

// 🌋 降灰予報 (VFVO53 系) の構造化詳細を AshInfos から取る。
// AshInfo (予報 N時間後) ごとに「降灰」Item の範囲ポリゴン・
// 方向・到達距離・対象市町村を時間帯として保持し、「小さな
// 噴石の落下」Item からは到達距離 (最大) と大きさを取る。
// ポリゴンが1つも読めず噴石情報も無ければ null (判断記録 21)
function volcanoAshfall(body: XmlNode): VolcanoAshfallInfo | null {
  const windows: VolcanoAshfallWindow[] = [];
  let ejectaDistanceKm: number | null = null;
  let ejectaSizeCm: number | null = null;
  const numberOrNull = (s: string): number | null => {
    const t = toHalfDigits(s).trim();
    return /^\d+(?:\.\d+)?$/.test(t) ? Number(t) : null;
  };
  for (const ashInfo of descendants(body, "AshInfo")) {
    const startTime = childText(ashInfo, "StartTime");
    const endTime = childText(ashInfo, "EndTime");
    for (const item of ashInfo.children.filter((c) => c.name === "Item")) {
      const kindName = childText(childOf(item, "Kind") ?? item, "Name");
      const property = firstDescendant(item, "Property");
      if (!property) continue;
      if (kindName === "降灰") {
        const polygonNode = firstDescendant(property, "Polygon");
        const polygon = polygonNode ? parseAshfallPolygon(polygonNode.text) : [];
        if (polygon.length === 0) continue;
        const directionNode = firstDescendant(property, "PlumeDirection");
        const directionText =
          directionNode?.text.trim() || (directionNode?.attrs.description ?? "").trim();
        const areas: string[] = [];
        for (const areasNode of item.children.filter((c) => c.name === "Areas")) {
          for (const a of areasNode.children.filter((c) => c.name === "Area")) {
            const nm = childText(a, "Name");
            if (nm && !areas.includes(nm)) areas.push(nm);
          }
        }
        windows.push({
          startTime,
          endTime,
          polygon,
          direction: directionText !== "" ? directionText : null,
          distanceKm: numberOrNull(childText(property, "Distance")),
          areas,
        });
      } else if (kindName === "小さな噴石の落下") {
        const d = numberOrNull(childText(property, "Distance"));
        if (d !== null) ejectaDistanceKm = Math.max(ejectaDistanceKm ?? 0, d);
        const size = numberOrNull(childText(property, "Size"));
        if (size !== null && ejectaSizeCm === null) ejectaSizeCm = size;
      }
    }
  }
  if (windows.length === 0 && ejectaDistanceKm === null) return null;
  return { windows, ejectaDistanceKm, ejectaSizeCm };
}

// 🌋 火山系電文を下書きへ変換する。火山名が読めなければ null
export function parseVolcanoTelegram(xml: string, code: string): VolcanoDraft | null {
  const t = parseTelegramParts(xml);
  if (!t || !t.body || !t.reportDateTime) return null;
  // 🌋 火山名は Areas (codeType="火山名") の Area が正本 (実電文で確認)。
  // 同じ Area が火山コード (Code) と座標 (Coordinate、観測報では
  // CraterCoordinate も) を常に持つため、併せて取る (判断記録 15)
  let volcanoName = "";
  let volcanoCode: string | null = null;
  let lat: number | null = null;
  let lon: number | null = null;
  const cityAreas: string[] = [];
  for (const areasNode of descendants(t.body, "Areas")) {
    const codeType = areasNode.attrs.codeType ?? "";
    const areaNodes = areasNode.children.filter((c) => c.name === "Area");
    const names = areaNodes.map((a) => childText(a, "Name")).filter(Boolean);
    if (codeType === "火山名" && !volcanoName && names.length > 0) {
      volcanoName = names[0];
      const areaNode = areaNodes.find((a) => childText(a, "Name") === volcanoName) ?? areaNodes[0];
      const codeText = childText(areaNode, "Code").trim();
      volcanoCode = codeText !== "" ? codeText : null;
      // 📍 火口座標があれば実際の火口として優先し、読めない・無い
      // 場合は火山の代表座標へフォールバックする
      const crater = childText(areaNode, "CraterCoordinate").trim();
      const representative = childText(areaNode, "Coordinate").trim();
      const coord =
        (crater !== "" ? parseIso6709Coordinate(crater) : null) ??
        (representative !== "" ? parseIso6709Coordinate(representative) : null);
      if (coord) {
        lat = coord.lat;
        lon = coord.lon;
      }
    }
    if (codeType.includes("市町村")) {
      for (const nm of names) if (!cityAreas.includes(nm)) cityAreas.push(nm);
    }
  }
  if (!volcanoName) return null;
  const { level, levelName } = volcanoLevel(t.body, t.headlineText, t.headTitle);
  // 📝 本文は火山系 Body の本文要素 (Text のほか VolcanoActivity 等の
  // 平文要素) を連結する
  const textParts = [
    ...descendants(t.body, "Text"),
    ...descendants(t.body, "VolcanoHeadline"),
    ...descendants(t.body, "VolcanoActivity"),
    ...descendants(t.body, "VolcanoPrevention"),
    ...descendants(t.body, "OtherObservation"),
  ];
  const category = volcanoCategory(t.controlTitle, code);
  const proseText = joinTexts(textParts);
  // 🌋 構造化詳細 (地図の図化用)。本文への組み立てとは別に
  // 型付きで運ぶ (判断記録 21)。噴煙は推定噴煙流向報のみ、
  // 降灰範囲は降灰予報のみが持つ
  const plumeInfo = category === "推定噴煙流向報" ? volcanoPlume(t.body) : null;
  return {
    kind: "volcano",
    key: `volcano:${volcanoName}:${category}:${t.reportDateTime}`,
    volcanoName,
    volcanoCode,
    lat,
    lon,
    category,
    level,
    levelName,
    areas: cityAreas.filter((a) => a !== volcanoName),
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
    title: t.headTitle,
    headline: t.headlineText,
    // 📌 推定噴煙流向報は散文を持たないため、散文が空なら
    // 構造化要素から本文を組み立てる (判断記録 19)
    text: proseText !== "" ? proseText : category === "推定噴煙流向報" ? plumeDirectionText(t.body) : "",
    plume: plumeInfo
      ? { direction: plumeInfo.direction, heightAboveCraterM: plumeInfo.heightAboveCraterM }
      : null,
    eruption: volcanoEruption(t.body),
    ashfall: category === "降灰予報" ? volcanoAshfall(t.body) : null,
  };
}

// ------------------------------------------
// 🚢 海上警報 (VPZU54 / VPZU53 / VPCU51) の変換
// ------------------------------------------
// 📌 対象の正本は Headline の Information (Item = 警報種別 ×
// 対象海域)。Body はじょう乱 (低気圧等) の詳細であり集合の
// 正本には使わない。Headline/Text は海上系では空のため、
// 見出しは warnings から決定的に生成する (火山の推定噴煙
// 流向報が構造化要素から本文を組み立てる作法と同じ)
export function marineWarningCategoryOf(code: string): MarineWarningCategory | null {
  switch (code) {
    case "VPZU54": case "VPZU53": return "general";
    case "VPCU51": return "local";
    default: return null;
  }
}

// 📢 海上警報の見出しを生成する: 種別ごとに海域を文書順に
// まとめ、「海上強風警報（日本海、黄海）」の形を「、」で連結
// する。種別が無ければフォールバックをそのまま返す
export function marineWarningHeadline(entries: MarineWarningEntry[], fallback: string): string {
  if (entries.length === 0) return fallback;
  const byName = new Map<string, string[]>();
  for (const e of entries) {
    const arr = byName.get(e.name) ?? [];
    for (const a of e.areas) if (!arr.includes(a)) arr.push(a);
    byName.set(e.name, arr);
  }
  return [...byName.entries()]
    .map(([name, areas]) => (areas.length > 0 ? `${name}（${areas.join("、")}）` : name))
    .join("、");
}

// 🚢 海上警報の電文を下書きへ変換する。必須部 (発表日時・
// 編集官署) が読めなければ null。警報種別が1件も無い電文
// (全海域で警報なし) も、見出しを標題にして下書き化する
// (変換失敗にして再試行を繰り返さないため)
export function parseMarineWarningTelegram(xml: string, code: string): MarineWarningDraft | null {
  const category = marineWarningCategoryOf(code);
  if (!category) return null;
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime) return null;
  // 🏢 実発表官署は編集官署 (地方海上警報の PublishingOffice は
  // 管区気象台で粒度が落ちる。竜巻と同じ作法)
  const office = t.editorialOffice || t.publishingOffice;
  if (!office) return null;
  const warnings: MarineWarningEntry[] = [];
  for (const info of t.headlineInfos) {
    for (const item of info.items) {
      if (!item.kindName) continue;
      warnings.push({
        name: item.kindName,
        code: item.kindCode,
        areas: item.areas.map((a) => a.name),
      });
    }
  }
  const areas: string[] = [];
  for (const w of warnings) {
    for (const a of w.areas) if (!areas.includes(a)) areas.push(a);
  }
  return {
    kind: "marine-warning",
    // 📌 識別子は Head 標題 + 警報対象海域 (判断記録 3.12)
    key: appendDiscriminator(
      `marine-warning:${code}:${office}:${t.reportDateTime}`,
      t.headTitle,
      areas,
    ),
    category,
    office,
    title: t.headTitle,
    areas,
    warnings,
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
    validUntil: t.validDateTime,
    headline: marineWarningHeadline(warnings, t.headlineText || t.headTitle),
    text: bodyTextOf(t.body),
  };
}

// ------------------------------------------
// 📍 予報系電文の対象区域 (Body の Area 名の和集合・文書順)
// ------------------------------------------
// 📌 府県天気予報・海上予報・長期見通しはいずれも Item/Area
// (または Areas/Area) で対象区域を列挙する。文書順に重複を
// 除いて集めるのが共通の作法になる
export function bodyAreaNames(body: XmlNode | null): string[] {
  if (!body) return [];
  const out: string[] = [];
  for (const area of descendants(body, "Area")) {
    const name = childText(area, "Name");
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

// ------------------------------------------
// 🚢 海上予報 (VPCY51) の変換
// ------------------------------------------
// 📌 予報海域は Body の Area 名の和集合。Body/Warning (地方
// 海上警報発表状況) があれば現在有効な警報も併せて運ぶ。
// 種別名を持たない Kind は「海上警報なし」の表明のため落とす
export function parseMarineForecastTelegram(xml: string, code: string): MarineForecastDraft | null {
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime) return null;
  const office = t.editorialOffice || t.publishingOffice;
  if (!office) return null;
  const warnings: MarineWarningEntry[] = [];
  const warningBlock = t.body?.children.find((c) => c.name === "Warning");
  if (warningBlock) {
    for (const item of warningBlock.children.filter((c) => c.name === "Item")) {
      const areaNode = childOf(item, "Area");
      const areaName = areaNode ? childText(areaNode, "Name") : "";
      for (const kindNode of item.children.filter((c) => c.name === "Kind")) {
        const name = childText(kindNode, "Name");
        if (!name) continue;
        warnings.push({
          name,
          code: childText(kindNode, "Code"),
          areas: areaName ? [areaName] : [],
        });
      }
    }
  }
  const areas = bodyAreaNames(t.body);
  return {
    kind: "marine-forecast",
    // 📌 識別子は Head 標題 + 予報海域 (判断記録 3.12)
    key: appendDiscriminator(
      `marine-forecast:${code}:${office}:${t.reportDateTime}`,
      t.headTitle,
      areas,
    ),
    office,
    title: t.headTitle,
    areas,
    warnings,
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
    targetDateTime: t.targetDateTime,
    validUntil: t.validDateTime,
    headline: t.headlineText || t.headTitle,
    text: bodyTextOf(t.body),
  };
}

// ------------------------------------------
// 🌤️ 天気予報 (VPFD51 / VPFG50 / VPFW50) の変換
// ------------------------------------------
export function forecastCategoryOf(code: string): ForecastCategory | null {
  switch (code) {
    case "VPFD51": return "daily";
    case "VPFG50": return "overview";
    case "VPFW50": return "weekly";
    default: return null;
  }
}

// 🌤️ 天気予報の電文を下書きへ変換する。必須部 (発表日時・
// 編集官署) が読めなければ null
export function parseForecastTelegram(xml: string, code: string): ForecastDraft | null {
  const category = forecastCategoryOf(code);
  if (!category) return null;
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime) return null;
  const office = t.editorialOffice || t.publishingOffice;
  if (!office) return null;
  const areas = bodyAreaNames(t.body);
  return {
    kind: "forecast",
    // 📌 識別子は Head 標題 + 対象区域 (判断記録 3.12)。VPFG50
    // の標題は「天気概況」と汎用名のため区域側が効く
    key: appendDiscriminator(`forecast:${code}:${office}:${t.reportDateTime}`, t.headTitle, areas),
    category,
    office,
    title: t.headTitle,
    areas,
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
    targetDateTime: t.targetDateTime,
    validUntil: t.validDateTime,
    headline: t.headlineText || t.headTitle,
    text: bodyTextOf(t.body),
  };
}

// ------------------------------------------
// 🔭 長期見通し (VPFD60 / VPFD61 / VPFW60 / VPAW51 / VPZK50 /
// VPCK50 / VPZK70 / VPCK70) の変換
// ------------------------------------------
export function outlookCategoryOf(code: string): OutlookCategory | null {
  switch (code) {
    case "VPFD60": case "VPFD61": case "VPFW60": return "possibility";
    case "VPAW51": return "early-weather";
    case "VPZK50": case "VPCK50": return "seasonal";
    case "VPZK70": case "VPCK70": return "two-week";
    default: return null;
  }
}

// 🔭 長期見通しの電文を下書きへ変換する。必須部 (発表日時・
// 編集官署) が読めなければ null
export function parseOutlookTelegram(xml: string, code: string): OutlookDraft | null {
  const category = outlookCategoryOf(code);
  if (!category) return null;
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime) return null;
  const office = t.editorialOffice || t.publishingOffice;
  if (!office) return null;
  const areas = bodyAreaNames(t.body);
  return {
    kind: "outlook",
    // 📌 識別子は Head 標題 + 対象区域 (判断記録 3.12)。季節予報
    // の標題は「全般１か月予報」と汎用名のため区域側が効く
    key: appendDiscriminator(`outlook:${code}:${office}:${t.reportDateTime}`, t.headTitle, areas),
    category,
    office,
    title: t.headTitle,
    areas,
    reportDatetime: t.reportDateTime,
    time: t.reportDateTime,
    targetDateTime: t.targetDateTime,
    validUntil: t.validDateTime,
    headline: t.headlineText || t.headTitle,
    text: bodyTextOf(t.body),
  };
}

// ------------------------------------------
// 🌍 遠地地震に関する情報 (VXSE53) の変換 → quake
// ------------------------------------------
// 📌 判別はコードではなく Head 標題で行う: VXSE53 は国内の
// 震源・震度に関する情報と共通コードであり、遠地電文だけが
// Head/Title = 「遠地地震に関する情報」を持つ (技術情報
// (地震火山編) 第323号 §2(1))。出力は地震の共通形
// (aegis-lib-foreign の QuakeDraft) で、フィールド規則は
// DMDSS 経路の電文変換 (aegis-lib-dmdss) にそろえる: 同一視
// キーは "551:<発生時刻>|@<緯度1桁>,<経度1桁>"、time は国外
// 慣例で発表時刻 (判断記録 25)、telegramId は Head の EventID。
// 震度観測を持たないため maxScale は -1、points / prefScales
// は空 (判断記録 3.13)

// 🕐 ISO 8601 → P2P 表記 ("yyyy/MM/dd HH:mm:ss"、JST)。
// 解釈できなければ "" (aegis-lib-dmdss の isoToP2p と同じ規則)
function isoToP2pTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : formatP2pTime(d);
}

// 🆔 JMA イベント ID (14桁) → P2P 表記の時刻。EventID は発生
// 時刻そのものとは限らない (遠地電文の実例では検知側の時刻が
// 入る) ため、OriginTime が読めない場合の予備にだけ使う
function eventIdToP2pTime(eventId: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(eventId.trim());
  if (!m) return "";
  return `${m[1]}/${m[2]}/${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
}

// 📍 遠地電文の震央座標を読む。表記は国内電文の ISO 6709
// (度分連結) と違い、符号つき10進数度のペア ("+51.6+177.0/")。
// 第3要素があれば深さ (m) として km へ直す (実電文では深さは
// 値に含まれず description の「深さ不明」等で示されるため、
// 通常は null)。範囲外・解釈不能は null に倒す
export function parseDecimalCoordinate(
  text: string,
): { lat: number; lon: number; depthKm: number | null } | null {
  const nums = [...(text ?? "").matchAll(/([+-]\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  if (nums.length < 2) return null;
  const lat = nums[0];
  const lon = nums[1];
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const depthKm = nums.length >= 3 ? depthOrNull(Math.abs(nums[2]) / 1000) : null;
  return { lat, lon, depthKm };
}

// 💬 Comments 内のコメント文を取り出す (Text 子要素がある形と、
// 要素自体が本文の形の両方に対応。aegis-lib-dmdss と同じ規則)
function commentTextOf(comments: XmlNode | undefined, name: string): string {
  if (!comments) return "";
  const el = childOf(comments, name);
  if (!el) return "";
  return childText(el, "Text") || el.text.trim();
}

// 🌊 津波の有無・程度を ForecastComment の定型文から判定する。
// 規則は aegis-lib-dmdss の tsunamiKindFromComment と一字一句
// そろえる (同じ電文が両経路から届いたとき、津波の見通しが
// 経路で食い違うと同一イベントの内容が分裂するため)。
// 「若干の海面変動があるかもしれませんが、被害の心配はありま
// せん」は気象庁の津波予報 (若干の海面変動) に当たる定型文で、
// 津波情報の grade 語彙の NonEffective ではなく、地震の
// tsunamiKind としては "Forecast" に写す (DMDSS の判断に一致。
// 判断記録 3.13)
export function tsunamiKindFromComment(text: string): string {
  if (!text) return "Unknown";
  // 📌 「若干の海面変動」の定型文にも「被害の心配はありません」が
  // 含まれるため、こちらを先に判定する
  if (text.includes("若干の海面変動")) return "Forecast";
  if (text.includes("心配はありません")) return "None";
  if (text.includes("調査中")) return "Checking";
  if (text.includes("大津波警報") || text.includes("津波警報")) return "Warning";
  if (text.includes("津波注意報")) return "Advisory";
  return "Unknown";
}

// 🌍 遠地地震に関する情報の電文を quake の下書きへ変換する。
// Head 標題が「遠地地震に関する情報」でない電文 (国内の
// VXSE53) と、必須部 (発表日時・震源要素・震央地名) が読めない
// 電文は null
export function parseDistantQuakeTelegram(xml: string): QuakeDraft | null {
  const t = parseTelegramParts(xml);
  if (!t || !t.reportDateTime || !t.body) return null;
  // 🌍 判別の正は Head 標題 (Control 標題は遠地・国内とも
  // 「震源・震度に関する情報」で区別できない)
  if (t.headTitle !== "遠地地震に関する情報") return null;
  const eq = childOf(t.body, "Earthquake");
  if (!eq) return null;
  const hypo = childOf(eq, "Hypocenter");
  const area = hypo ? childOf(hypo, "Area") : undefined;
  if (!area) return null;
  // 📍 震央地名は詳細震央地名 (DetailedName) を正とする: 気象庁の
  // 遠地地震に関する情報の表示名は詳細側 (例「アリューシャン
  // 列島ラット諸島」) で、震央地名 (Name) は広域の地方名になる。
  // 無ければ Name へフォールバックする
  const hypocenter = childText(area, "DetailedName") || childText(area, "Name");
  if (!hypocenter) return null;
  const coord = parseDecimalCoordinate(childText(area, "Coordinate"));
  const lat = coord?.lat ?? null;
  const lon = coord?.lon ?? null;
  // 📌 負のマグニチュードは欠測として null にする (他経路と同じ)
  const magEl = childOf(eq, "Magnitude");
  const magRaw = magEl ? numOrNull(magEl.text.trim()) : null;
  const magnitude = magRaw !== null && magRaw >= 0 ? magRaw : null;
  const announcedTime = isoToP2pTime(t.reportDateTime);
  if (!announcedTime) return null;
  const head = childOf(t.root, "Head");
  const eventId = head ? childText(head, "EventID") : "";
  const originTime =
    isoToP2pTime(childText(eq, "OriginTime")) || eventIdToP2pTime(eventId) || announcedTime;
  // 🌊 津波の評価文は Comments (複数形) の ForecastComment が正本。
  // 津波コメント (tsunamiText) は評価文と付加文 (FreeFormComment)
  // をこの順に連結して原文のまま運ぶ
  const comments = childOf(t.body, "Comments");
  const forecastText = commentTextOf(comments, "ForecastComment");
  const freeFormText = commentTextOf(comments, "FreeFormComment");
  const tsunamiText = [forecastText, freeFormText].filter(Boolean).join("\n") || null;
  const coordKey = roundedCoordKey(lat, lon);
  return {
    kind: "quake",
    // 📌 同一視キーは全経路共通の規則 (座標が無い場合のみ震源名)
    key: coordKey ? `551:${originTime}|${coordKey}` : `551:${originTime}|${hypocenter}`,
    telegramId: eventId,
    // 🕐 国外地震の time は発表側の時刻 (判断記録 25 の慣例)。
    // 単電文の変換では発表時刻そのものが入る
    time: announcedTime,
    announcedTime,
    originTime,
    hypocenter,
    magnitude,
    depthKm: coord?.depthKm ?? null,
    // 📳 国外地震は震度観測を持たない (電文に Intensity 要素が無い)
    maxScale: -1,
    tsunamiKind: normalizeTsunamiKind(tsunamiKindFromComment(forecastText)),
    tsunamiText,
    foreign: true,
    issueType: "Foreign",
    issueCorrect: t.infoType,
    lat,
    lon,
    topPoint: null,
    topPointIsArea: false,
    prefScales: [],
    points: [],
  };
}
