// ==========================================
// 🧪 テスト: 気象庁防災情報XML の変換 (フィード分類・電文)
// ==========================================
// 📌 ハブの tests/convert-jma-xml.test.ts から変換器の単体テストを
// 分離したもの。ストア統合 (スナップショット適用・取り込み・
// 種別登録) の検証はハブ側に残る (SPLIT-PLAN §5)。
// 📌 フィクスチャの出典: 土砂 (VXWW50) / 竜巻 (VPHW50・51) / 火山
// (VFVO51・52・53) / 府県気象情報 (VPFJ50) と Atom フィードの entry は
// 2026-11-26 に実際のフィードから取得した実物。洪水 (VXKO) / 記録的
// 短時間大雨 (VPOA50) / 顕著な大雨 (VPFJ50) は調査時点でフィード内に
// 実物が無かったため、気象庁の公開フォーマット仕様 (洪水予報 XML の
// 解説 / 技術情報第501号 別紙) と同系統の実電文に基づく代替
// フィクスチャ (各ファイル冒頭のコメント参照)。
// 📌 変換は純粋関数のため時計固定は不要。ストアへ流す検証では、
// 竜巻フィクスチャの発表日時 (2026-11-24) が保持期間ガード (72時間)
// に掛からないよう、モックタイマーで時計を電文直後に固定する
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  classifyDataCode,
  extractOfficeCode,
  keyDiscriminator,
  keySegment,
  floodSeverity,
  forecastCategoryOf,
  marineWarningCategoryOf,
  marineWarningHeadline,
  outlookCategoryOf,
  parseDecimalCoordinate,
  parseDistantQuakeTelegram,
  parseFeedEntries,
  parseFloodTelegram,
  parseForecastTelegram,
  parseMarineForecastTelegram,
  parseMarineWarningTelegram,
  parseOutlookTelegram,
  parseAshfallPolygon,
  parseIso6709Coordinate,
  parseLinearRainTelegram,
  parseQuakeAdvisoryTelegram,
  parseTideInfoTelegram,
  tideInfoCategory,
  tideInfoScopeOf,
  dedupeTideInfoDrafts,
  parseWeatherInfoTelegram,
  quakeAdvisoryCategoryOf,
  weatherInfoCategory,
  parseRecordRainTelegram,
  parseSedimentTelegram,
  tsunamiKindFromComment,
  parseTornadoTelegram,
  parseVolcanoTelegram,
  parseWarningTelegram,
  volcanoCategory,
} from "../src/convert.js";

function fixture(name: string): string {
  return readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), "utf-8");
}

describe("feed parsing and classification", () => {
  test("extracts ids, urls and data codes from real entries", () => {
    const entries = parseFeedEntries(fixture("jma-xml-feed.xml"));
    assert.equal(entries.length, 6);
    assert.deepEqual(
      entries.map((e) => e.code),
      ["VXWW50", "VPHW50", "VPHW51", "VFVO53", "VPFJ50", "VPWW53"],
    );
    assert.ok(entries.every((e) => e.id === e.url)); // 気象庁フィードでは id = 電文 URL
  });

  test("a non-feed response throws instead of yielding zero entries (判断記録 37)", () => {
    // 🛡️ 解釈できないフィードが「新規0件の正常」に化けるのを防ぐ
    assert.throws(() => parseFeedEntries("<html><body>error</body></html>"), /Atom フィード/);
    assert.throws(() => parseFeedEntries(""), /Atom フィード/);
    assert.throws(() => parseFeedEntries("<Report/>"), /Atom フィード/);
  });

  test("only target codes are classified into domains", () => {
    assert.equal(classifyDataCode("VXKO50"), "flood");
    assert.equal(classifyDataCode("VXKO89"), "flood");
    assert.equal(classifyDataCode("VXKO90"), null); // ii=50-89 の範囲外
    assert.equal(classifyDataCode("VXKO49"), null);
    assert.equal(classifyDataCode("VXWW50"), "sediment");
    assert.equal(classifyDataCode("VPHW50"), "tornado");
    assert.equal(classifyDataCode("VPHW51"), "tornado");
    assert.equal(classifyDataCode("VPOA50"), "record-rain");
    assert.equal(classifyDataCode("VPZJ50"), "linear-rain-candidate");
    assert.equal(classifyDataCode("VPCJ50"), "linear-rain-candidate");
    assert.equal(classifyDataCode("VPFJ50"), "linear-rain-candidate");
    assert.equal(classifyDataCode("VFVO50"), "volcano");
    assert.equal(classifyDataCode("VFVO56"), "volcano");
    assert.equal(classifyDataCode("VFVO60"), "volcano");
    // ⚠️ 警報は VPWW53 のみ。VPWW54 (旧書式の並行配信) と現象別分割
    // (VPWW55〜61) は対象外 (判断記録 18)
    assert.equal(classifyDataCode("VPWW53"), "warning");
    assert.equal(classifyDataCode("VPWW54"), null);
    assert.equal(classifyDataCode("VPWW55"), null);
    assert.equal(classifyDataCode("VPWW61"), null);
    // 🌍 VXSE53 は遠地地震に関する情報の候補として分類する
    // (国内と共通コードのため、変換は Head 標題で遠地だけに絞る)
    assert.equal(classifyDataCode("VXSE53"), "distant-quake");
    // 🌏 地震関連の臨時・解説情報は quake-advisory へ分類する
    assert.equal(classifyDataCode("VYSE50"), "quake-advisory");
    assert.equal(classifyDataCode("VYSE51"), "quake-advisory");
    assert.equal(classifyDataCode("VYSE52"), "quake-advisory");
    assert.equal(classifyDataCode("VYSE60"), "quake-advisory");
    assert.equal(classifyDataCode("VYSE53"), null);
    // 🌦️ 早期天候情報も気象情報の候補として分類する
    assert.equal(classifyDataCode("VPZI50"), "linear-rain-candidate");
    assert.equal(classifyDataCode("VPCI50"), "linear-rain-candidate");
    assert.equal(classifyDataCode("VPFI50"), "linear-rain-candidate");
    // 🚢 海上警報・海上予報 (v0.2.0)。全般海上警報の正は VPZU54 で、
    // 旧書式の並行配信 VPZU52 は対象外 (海上着氷警報を欠く)
    assert.equal(classifyDataCode("VPZU54"), "marine-warning");
    assert.equal(classifyDataCode("VPZU53"), "marine-warning");
    assert.equal(classifyDataCode("VPZU52"), null);
    assert.equal(classifyDataCode("VPCU51"), "marine-warning");
    assert.equal(classifyDataCode("VPCY51"), "marine-forecast");
    // 🌤️ 天気予報・長期見通し (v0.2.0)
    assert.equal(classifyDataCode("VPFD51"), "forecast");
    assert.equal(classifyDataCode("VPFG50"), "forecast");
    assert.equal(classifyDataCode("VPFW50"), "forecast");
    assert.equal(classifyDataCode("VPFD60"), "outlook");
    assert.equal(classifyDataCode("VPFD61"), "outlook");
    assert.equal(classifyDataCode("VPFW60"), "outlook");
    assert.equal(classifyDataCode("VPAW51"), "outlook");
    assert.equal(classifyDataCode("VPZK50"), "outlook");
    assert.equal(classifyDataCode("VPCK50"), "outlook");
    assert.equal(classifyDataCode("VPZK70"), "outlook");
    assert.equal(classifyDataCode("VPCK70"), "outlook");
    // 🌊 潮位情報 (v0.3.0): 全般・地方・府県の平文と、府県の
    // 構造化された並行配信 VMCJ55 も同じ tide-info へ分類する
    assert.equal(classifyDataCode("VMCJ50"), "tide-info");
    assert.equal(classifyDataCode("VMCJ51"), "tide-info");
    assert.equal(classifyDataCode("VMCJ52"), "tide-info");
    assert.equal(classifyDataCode("VMCJ55"), "tide-info");
    assert.equal(classifyDataCode(""), null);
  });
});

describe("flood telegram (VXKO)", () => {
  test("converts category, river, area and station water levels", () => {
    const d = parseFloodTelegram(fixture("jma-xml-vxko-flood.xml"));
    assert.ok(d);
    assert.equal(d.key, "flood:下館河川事務所 水戸地方気象台:小貝川:小貝川");
    assert.equal(d.river, "小貝川");
    assert.equal(d.area, "小貝川");
    assert.equal(d.category, "氾濫警戒情報");
    assert.equal(d.categoryCode, "30");
    assert.equal(d.severity, 3);
    assert.equal(d.cancelled, false);
    assert.equal(d.time, "2026-08-29T09:10:00+09:00"); // ISO 8601 原表記を保持
    assert.equal(d.title, "小貝川氾濫警戒情報");
    assert.ok(d.headline.includes("氾濫危険水位"));
    assert.ok(d.text.includes("警戒レベル３相当"));
    assert.deepEqual(d.stations, [{ name: "三谷", waterLevel: "4.20", condition: "上昇" }]);
  });

  test("a release telegram is cancelled and severity comes from the code table", () => {
    const releasedXml = fixture("jma-xml-vxko-flood.xml")
      .replaceAll("氾濫警戒情報", "氾濫注意情報解除")
      .replaceAll("<Code>30</Code>", "<Code>10</Code>");
    const d = parseFloodTelegram(releasedXml);
    assert.ok(d);
    assert.equal(d.cancelled, true);
    assert.equal(d.severity, 0);
    assert.equal(floodSeverity("51", "氾濫発生情報"), 5);
    assert.equal(floodSeverity("40", "氾濫危険情報"), 4);
    assert.equal(floodSeverity("21", "氾濫注意情報"), 2);
    assert.equal(floodSeverity("10", "氾濫注意情報解除"), 0);
  });
});

describe("sediment telegram (VXWW50)", () => {
  test("extracts only the alerting cities as the complete active set", () => {
    const s = parseSedimentTelegram(fixture("jma-xml-vxww50-sediment.xml"));
    assert.ok(s);
    assert.equal(s.prefName, "新潟県");
    // 📌 実電文 Body は県内全30市町村を列挙し、警戒は3市町村のみ
    assert.deepEqual(
      s.drafts.map((d) => d.cityName).sort(),
      ["上越市", "刈羽村", "柏崎市"],
    );
    assert.equal(s.drafts[0].key, "sediment:新潟県:柏崎市");
    assert.equal(s.drafts[0].released, false);
    assert.equal(s.drafts[0].time, "2026-11-21T19:42:00+09:00");
    // 📍 市町村コードは電文の Area/Code 原文 (7桁、先頭5桁が JIS
    // 市区町村コード)。実電文: 柏崎市=1520500、上越市=1522200、
    // 刈羽村=1550400
    const codes = new Map(s.drafts.map((d) => [d.cityName, d.cityCode]));
    assert.equal(codes.get("柏崎市"), "1520500");
    assert.equal(codes.get("上越市"), "1522200");
    assert.equal(codes.get("刈羽村"), "1550400");
  });

  test("a full-release telegram returns the scope with zero drafts", () => {
    const s = parseSedimentTelegram(fixture("jma-xml-vxww50-sediment-release.xml"));
    assert.ok(s);
    assert.equal(s.prefName, "新潟県");
    assert.deepEqual(s.drafts, []);
  });

  });

describe("tornado telegram (VPHW50 / VPHW51)", () => {
  test("both codes merge into one key and witnessed is distinguished", () => {
    const d50 = parseTornadoTelegram(fixture("jma-xml-vphw50-tornado.xml"), "VPHW50");
    const d51 = parseTornadoTelegram(fixture("jma-xml-vphw51-tornado.xml"), "VPHW51");
    assert.ok(d50 && d51);
    assert.equal(
      d50.key,
      "tornado:気象庁本庁:2026-11-24T18:03:00+09:00:東京都気象防災速報（竜巻注意）:伊豆諸島南部",
    );
    assert.equal(d51.key, d50.key);
    assert.equal(d50.witnessed, false);
    assert.equal(d51.witnessed, true);
    assert.deepEqual(d50.areas, ["伊豆諸島南部"]);
    assert.equal(d50.validUntil, "2026-11-24T19:10:00+09:00");
  });

  });

describe("record-rain telegram (VPOA50)", () => {
  test("extracts station, amount and analysis type from the headline", () => {
    const d = parseRecordRainTelegram(fixture("jma-xml-vpoa50-record-rain.xml"));
    assert.ok(d);
    assert.equal(
      d.key,
      "record-rain:金沢地方気象台:2018-10-19T10:00:00+09:00:石川県記録的短時間大雨情報:能登",
    );
    assert.deepEqual(d.areas, ["能登"]);
    assert.equal(d.station, "珠洲市付近");
    assert.equal(d.rainfallMm, 100); // 全角数字を半角化して数値にする
    assert.equal(d.rainfallLabel, "約１００ミリ");
    assert.equal(d.rainfallType, "analysis"); // 「付近で約」は解析雨量
  });
});

describe("linear-rain (significant heavy rain)", () => {
  test("only the significant-heavy-rain bulletins convert; ordinary ones do not", () => {
    const d = parseLinearRainTelegram(fixture("jma-xml-vpfj50-linear-rain.xml"));
    assert.ok(d);
    assert.equal(
      d.key,
      "linear-rain:福岡管区気象台:2026-07-10T11:35:00+09:00:顕著な大雨に関する福岡県気象情報",
    );
    assert.equal(d.title, "顕著な大雨に関する福岡県気象情報");
    assert.ok(d.text.includes("線状降水帯"));
    // 📌 実物の通常の府県気象情報 (顕著な大雨ではない) は null
    assert.equal(parseLinearRainTelegram(fixture("jma-xml-vpfj50-weather.xml")), null);
  });
});

// 🧪 大雨・大雪・台風のフィクスチャは合成電文 (実電文ではない):
// VPFJ50 の実フィクスチャの構成を土台に標題等を差し替えて作成した
describe("weather-info (other weather bulletins)", () => {
  test("topical bulletins convert with categories derived from the title", () => {
    const rain = parseWeatherInfoTelegram(fixture("jma-xml-vpfj50-weather-heavy-rain.xml"));
    assert.ok(rain);
    assert.equal(rain.kind, "weather-info");
    assert.equal(
      rain.key,
      "weather-info:福岡管区気象台:2026-07-10T11:35:00+09:00:大雨に関する福岡県気象情報",
    );
    assert.equal(rain.category, "大雨");
    assert.equal(rain.title, "大雨に関する福岡県気象情報");
    assert.ok(rain.text.includes("土砂災害"));

    const snow = parseWeatherInfoTelegram(fixture("jma-xml-vpfj50-weather-heavy-snow.xml"));
    assert.ok(snow);
    assert.equal(snow.category, "大雪・暴風雪");

    const typhoon = parseWeatherInfoTelegram(fixture("jma-xml-vpfj50-weather-typhoon.xml"));
    assert.ok(typhoon);
    // 📌 標題に「大雨」が無く「台風第」があれば台風 (見出しの大雨では決めない)
    assert.equal(typhoon.category, "台風");
  });

  test("category derivation covers the keyword table", () => {
    assert.equal(weatherInfoCategory("大雪に関する気象情報"), "大雪・暴風雪");
    assert.equal(weatherInfoCategory("暴風雪に関する気象情報"), "大雪・暴風雪");
    assert.equal(weatherInfoCategory("台風第３号に関する気象情報"), "台風");
    assert.equal(weatherInfoCategory("大雨に関する気象情報"), "大雨");
    assert.equal(weatherInfoCategory("高温に関する気象情報"), "高温");
    assert.equal(weatherInfoCategory("低温に関する気象情報"), "低温");
    assert.equal(weatherInfoCategory("少雨に関する気象情報"), "少雨");
    assert.equal(weatherInfoCategory("早期天候情報"), "早期天候");
    assert.equal(weatherInfoCategory("黄砂に関する気象情報"), "その他");
  });

  test("routine commentary (気象解説情報) is excluded by the commentary rule", () => {
    // 📌 実物の府県気象解説情報は、定常解説を意図的に除く規則
    // (気象解説情報を含む標題は対象外) により null になる
    assert.equal(parseWeatherInfoTelegram(fixture("jma-xml-vpfj50-weather.xml")), null);
  });

  });

// 🧪 VYSE50 フィクスチャは合成電文 (実電文ではない): VPFJ50
// フィクスチャの構成を土台に南海トラフ地震臨時情報の定型で作成した
describe("quake-advisory telegrams (VYSE)", () => {
  test("VYSE50 converts as nankai-temporary with the keyword from the title", () => {
    const d = parseQuakeAdvisoryTelegram(fixture("jma-xml-vyse50-quake-advisory.xml"), "VYSE50");
    assert.ok(d);
    assert.equal(d.kind, "quake-advisory");
    assert.equal(d.key, "quake-advisory:気象庁:2026-11-26T16:30:00+09:00:VYSE50");
    assert.equal(d.category, "nankai-temporary");
    assert.equal(d.keyword, "巨大地震注意");
    assert.equal(d.office, "気象庁");
    assert.equal(d.title, "南海トラフ地震臨時情報（巨大地震注意）");
    assert.ok(d.headline.includes("防災対応"));
    assert.ok(d.text.includes("モーメントマグニチュード"));
    assert.equal(d.reportDatetime, "2026-11-26T16:30:00+09:00");
    assert.equal(d.time, d.reportDatetime);
  });

  test("categories follow the code and keywords are VYSE50-only", () => {
    assert.equal(quakeAdvisoryCategoryOf("VYSE50"), "nankai-temporary");
    assert.equal(quakeAdvisoryCategoryOf("VYSE51"), "nankai-commentary");
    assert.equal(quakeAdvisoryCategoryOf("VYSE52"), "nankai-commentary");
    assert.equal(quakeAdvisoryCategoryOf("VYSE60"), "hokkaido-sanriku");
    assert.equal(quakeAdvisoryCategoryOf("VYSE53"), null);
    // 📌 同じ本文でも解説情報 (VYSE51) ではキーワードを付けない
    const commentary = parseQuakeAdvisoryTelegram(fixture("jma-xml-vyse50-quake-advisory.xml"), "VYSE51");
    assert.ok(commentary);
    assert.equal(commentary.category, "nankai-commentary");
    assert.equal(commentary.keyword, null);
    const sanriku = parseQuakeAdvisoryTelegram(fixture("jma-xml-vyse50-quake-advisory.xml"), "VYSE60");
    assert.ok(sanriku);
    assert.equal(sanriku.category, "hokkaido-sanriku");
    // 📌 キーワードの無い標題 (調査開始の定型) では null、調査中は拾う
    const investigating = parseQuakeAdvisoryTelegram(
      fixture("jma-xml-vyse50-quake-advisory.xml").replace("南海トラフ地震臨時情報（巨大地震注意）", "南海トラフ地震臨時情報（調査中）"),
      "VYSE50",
    );
    assert.ok(investigating);
    assert.equal(investigating.keyword, "調査中");
    assert.equal(parseQuakeAdvisoryTelegram(fixture("jma-xml-vyse50-quake-advisory.xml"), "VYSE53"), null);
  });

  });

// 🧪 VMCJ フィクスチャはすべて実電文: 2026-12-09 に長期フィード
// (other_l) の保持分から取得した。対象は3現象 (和歌山の副振動は
// Serial 1・2 の続報関係つき) で、いずれも VMCJ52 (平文) と
// VMCJ55 (構造化) のペアが実在する
describe("tide-info telegrams (VMCJ)", () => {
  test("VMCJ52 (plain text) converts with an EventID key", () => {
    const d = parseTideInfoTelegram(fixture("jma-xml-vmcj52-tide-info-wakayama.xml"), "VMCJ52");
    assert.ok(d);
    assert.equal(d.kind, "tide-info");
    // 📌 同一視キーは EventID 主体 (続報は Serial をまたいで統合される)
    assert.equal(d.key, "tide-info:JPOE260064");
    assert.equal(d.scope, "prefectural");
    assert.equal(d.category, "副振動");
    assert.equal(d.code, "VMCJ52");
    assert.equal(d.eventId, "JPOE260064");
    assert.equal(d.serial, 2);
    assert.equal(d.office, "和歌山地方気象台");
    assert.equal(d.title, "和歌山県気象解説情報（副振動）");
    assert.equal(d.headline, "和歌山県の沿岸で発生していた顕著な海面の昇降は、おさまってきています。");
    // 📝 平文版の本文は Comment/Text の原文 (見出し区切りつき)
    assert.ok(d.text.includes("［気象概況］"));
    assert.ok(d.text.includes("今後副振動による被害が生じるおそれは少ない見込みです"));
    assert.ok(d.text.includes("［防災事項］"));
    // 📍 平文版は対象区域を持たない
    assert.deepEqual(d.areas, []);
    assert.equal(d.reportDatetime, "2026-12-08T16:45:00+09:00");
    assert.equal(d.time, d.reportDatetime);
  });

  test("VMCJ55 (structured) shares the key and rebuilds the body text", () => {
    const d = parseTideInfoTelegram(fixture("jma-xml-vmcj55-tide-info-wakayama.xml"), "VMCJ55");
    assert.ok(d);
    assert.equal(d.kind, "tide-info");
    // 📌 平文版と同じ EventID・Serial・キー (並行配信の同一現象)
    assert.equal(d.key, "tide-info:JPOE260064");
    assert.equal(d.eventId, "JPOE260064");
    assert.equal(d.serial, 2);
    assert.equal(d.scope, "prefectural");
    // 📌 現象名は情報タグ (Kind/Condition) からも同じ値になる
    assert.equal(d.category, "副振動");
    // 📍 構造化版だけが対象区域 (府県予報区) を持つ
    assert.deepEqual(d.areas, ["北部", "南部"]);
    // 📝 本文はセクション見出しつきで再構成され、平文版と同じ
    // 散文を含む
    assert.ok(d.text.includes("［気象概況］"));
    assert.ok(d.text.includes("今後副振動による被害が生じるおそれは少ない見込みです"));
    assert.ok(d.text.includes("［防災事項］"));
    assert.ok(d.text.includes("これで気象解説情報は終了します"));
    assert.ok(d.text.includes("［補足事項］"));
  });

  test("serial progression keeps the same key (Serial 1 and 2)", () => {
    const first = parseTideInfoTelegram(fixture("jma-xml-vmcj52-tide-info-wakayama-serial1.xml"), "VMCJ52");
    const second = parseTideInfoTelegram(fixture("jma-xml-vmcj52-tide-info-wakayama.xml"), "VMCJ52");
    assert.ok(first);
    assert.ok(second);
    assert.equal(first.serial, 1);
    assert.equal(second.serial, 2);
    assert.equal(first.key, second.key);
    assert.equal(first.reportDatetime, "2026-12-06T23:27:00+09:00");
  });

  test("the tide forecast table is rebuilt from TidalLevelPart (VMCJ55 Ishikawa)", () => {
    const d = parseTideInfoTelegram(fixture("jma-xml-vmcj55-tide-info-ishikawa.xml"), "VMCJ55");
    assert.ok(d);
    assert.equal(d.category, "大潮");
    assert.equal(d.eventId, "FJPNB260012");
    assert.deepEqual(d.areas, ["加賀", "能登"]);
    // 📝 潮位表は TimeDefine の日付 + Sentence の連結で、平文版
    // (VMCJ52) の表と同じ行になる
    assert.ok(d.text.includes("［潮位の予想］"));
    assert.ok(d.text.includes("予想される満潮時刻"));
    assert.ok(d.text.includes("七尾（石川県）"));
    assert.ok(d.text.includes("１２月　６日　１４時４７分、　２３時５９分"));
    assert.ok(d.text.includes("輪島（石川県）"));
    assert.ok(d.text.includes("金沢（石川県）"));
    // 📌 平文版も同じ表を原文として持つ (内容の一致の対照)
    const plain = parseTideInfoTelegram(fixture("jma-xml-vmcj52-tide-info-ishikawa.xml"), "VMCJ52");
    assert.ok(plain);
    assert.equal(plain.category, "大潮");
    assert.ok(plain.text.includes("１２月　６日　１４時４７分、　２３時５９分"));
    assert.equal(plain.key, d.key);
  });

  test("the seiche observation row is rebuilt (VMCJ55 Fukui)", () => {
    const d = parseTideInfoTelegram(fixture("jma-xml-vmcj55-tide-info-fukui.xml"), "VMCJ55");
    assert.ok(d);
    assert.equal(d.category, "副振動");
    assert.equal(d.eventId, "JPNC260032");
    assert.deepEqual(d.areas, ["嶺北", "嶺南"]);
    // 📝 Sequence を持たない直接の Sentence (観測実況の1行) と、
    // 満潮・干潮の時系列の両方が本文に残る
    assert.ok(d.text.includes("［副振動の実況］"));
    assert.ok(d.text.includes("敦賀（港湾局）"));
    assert.ok(d.text.includes("６日０８時３５分ごろ　約８０センチ　約２０分"));
    assert.ok(d.text.includes("１２月６日　満潮時刻　　６日１４時４０分、　干潮時刻　　６日１８時２３分"));
  });

  test("scope follows the code; VMCJ50/51 reuse the plain-text path", () => {
    assert.equal(tideInfoScopeOf("VMCJ50"), "general");
    assert.equal(tideInfoScopeOf("VMCJ51"), "regional");
    assert.equal(tideInfoScopeOf("VMCJ52"), "prefectural");
    assert.equal(tideInfoScopeOf("VMCJ55"), "prefectural");
    assert.equal(tideInfoScopeOf("VMCJ99"), null);
    assert.equal(parseTideInfoTelegram(fixture("jma-xml-vmcj52-tide-info-wakayama.xml"), "VMCJ99"), null);
    // 📌 全般・地方は実電文が未捕捉のため、府県の平文フィクス
    // チャをコードだけ差し替えて範囲の写像を確認する (VYSE の
    // カテゴリ検証と同じ手法)。50/51 の形式検証は初回捕捉時の
    // 残件 (DESIGN.md §3.14)
    const general = parseTideInfoTelegram(fixture("jma-xml-vmcj52-tide-info-wakayama.xml"), "VMCJ50");
    assert.ok(general);
    assert.equal(general.scope, "general");
    const regional = parseTideInfoTelegram(fixture("jma-xml-vmcj52-tide-info-wakayama.xml"), "VMCJ51");
    assert.ok(regional);
    assert.equal(regional.scope, "regional");
  });

  test("category falls back to the title suffix, then to その他", () => {
    assert.equal(tideInfoCategory("和歌山県気象解説情報（副振動）", ""), "副振動");
    assert.equal(tideInfoCategory("石川県気象解説情報（大潮）", ""), "大潮");
    assert.equal(tideInfoCategory("任意の標題", "副振動"), "副振動"); // 情報タグが正
    assert.equal(tideInfoCategory("括弧のない標題", ""), "その他");
  });

  test("dedupe keeps VMCJ55 over VMCJ52 for the same EventID and Serial", () => {
    const plain = parseTideInfoTelegram(fixture("jma-xml-vmcj52-tide-info-wakayama.xml"), "VMCJ52");
    const structured = parseTideInfoTelegram(fixture("jma-xml-vmcj55-tide-info-wakayama.xml"), "VMCJ55");
    assert.ok(plain);
    assert.ok(structured);
    // 📌 ペアがそろえば構造化版だけが残る (順序に依存しない)
    assert.deepEqual(dedupeTideInfoDrafts([plain, structured]), [structured]);
    assert.deepEqual(dedupeTideInfoDrafts([structured, plain]), [structured]);
    // 📌 片方だけなら落とさない
    assert.deepEqual(dedupeTideInfoDrafts([plain]), [plain]);
    assert.deepEqual(dedupeTideInfoDrafts([structured]), [structured]);
    // 📌 Serial が違う (続報と初報) なら別報として両方残す
    const first = parseTideInfoTelegram(fixture("jma-xml-vmcj52-tide-info-wakayama-serial1.xml"), "VMCJ52");
    assert.ok(first);
    assert.deepEqual(dedupeTideInfoDrafts([first, structured]), [first, structured]);
    // 📌 別現象 (別 EventID) の平文は落とさない
    const ishikawa = parseTideInfoTelegram(fixture("jma-xml-vmcj52-tide-info-ishikawa.xml"), "VMCJ52");
    assert.ok(ishikawa);
    assert.deepEqual(dedupeTideInfoDrafts([ishikawa, structured]), [ishikawa, structured]);
  });

  });

describe("volcano telegrams (VFVO)", () => {
  test("an ashfall forecast (real telegram) yields name, level and target cities", () => {
    const d = parseVolcanoTelegram(fixture("jma-xml-vfvo53-volcano.xml"), "VFVO53");
    assert.ok(d);
    assert.equal(d.key, "volcano:霧島山（新燃岳）:降灰予報:2026-11-26T11:00:00+09:00");
    assert.equal(d.category, "降灰予報");
    assert.equal(d.level, 2);
    assert.equal(d.levelName, "火口周辺規制");
    assert.ok(d.areas.includes("宮崎県都城市"));
    assert.ok(d.areas.length >= 20);
  });

  test("a commentary telegram is level 3 and an observation report has no level", () => {
    const d51 = parseVolcanoTelegram(fixture("jma-xml-vfvo51-volcano.xml"), "VFVO51");
    assert.ok(d51);
    assert.equal(d51.volcanoName, "桜島");
    assert.equal(d51.category, "解説情報");
    assert.equal(d51.level, 3);
    assert.equal(d51.levelName, "入山規制");
    const d52 = parseVolcanoTelegram(fixture("jma-xml-vfvo52-volcano.xml"), "VFVO52");
    assert.ok(d52);
    assert.equal(d52.category, "観測報");
    assert.equal(d52.level, null);
    assert.ok(d52.headline.includes("噴火"));
  });

  test("the volcano code and coordinates are carried from the telegram", () => {
    // 📍 桜島 (VFVO51): Code 506、Coordinate "+3135.55+13039.40+1117/"
    const d51 = parseVolcanoTelegram(fixture("jma-xml-vfvo51-volcano.xml"), "VFVO51");
    assert.ok(d51);
    assert.equal(d51.volcanoCode, "506");
    assert.equal(d51.lat, 31.5925);
    assert.equal(d51.lon, 130.6567);
    // 📍 霧島山（新燃岳） (VFVO53): Code 551、"+3154.57+13053.18+1421/"
    const d53 = parseVolcanoTelegram(fixture("jma-xml-vfvo53-volcano.xml"), "VFVO53");
    assert.ok(d53);
    assert.equal(d53.volcanoCode, "551");
    assert.equal(d53.lat, 31.9095);
    assert.equal(d53.lon, 130.8863);
  });

  test("a crater coordinate wins over the representative coordinate", () => {
    // 📍 VFVO52 (観測報) は Coordinate (山頂代表点) と CraterCoordinate
    // (南岳山頂火口 "+3134.63+13039.53+1060/") の両方を持ち、実際の
    // 火口である CraterCoordinate が優先される
    const d52 = parseVolcanoTelegram(fixture("jma-xml-vfvo52-volcano.xml"), "VFVO52");
    assert.ok(d52);
    assert.equal(d52.volcanoCode, "506");
    assert.equal(d52.lat, 31.5772);
    assert.equal(d52.lon, 130.6588);
  });

  test("a plume direction report (VFVO60, real telegram) is categorised and its structured content becomes the text", () => {
    // 📌 2026-11-30 14:39 桜島の実電文。同日 14:26 の噴火に対する
    // 気象庁本庁発表で、観測報 (VFVO52) と EventID が同一。
    // 移行前は「その他」分類・見出し/本文ともに空で取り込まれた
    const d = parseVolcanoTelegram(fixture("jma-xml-vfvo60-volcano.xml"), "VFVO60");
    assert.ok(d);
    assert.equal(d.category, "推定噴煙流向報");
    assert.equal(d.key, "volcano:桜島:推定噴煙流向報:2026-11-30T14:39:00+09:00");
    assert.equal(d.volcanoName, "桜島");
    assert.equal(d.volcanoCode, "506");
    // 📍 火口座標 (CraterCoordinate) が代表座標より優先される
    assert.equal(d.lat, 31.5772);
    assert.equal(d.lon, 130.6588);
    assert.equal(d.level, null);
    assert.deepEqual(d.areas, []);
    // 📝 見出しは電文自体が空 (散文を持たない設計) なので空のまま。
    // 本文は構造化要素 (噴火時刻・火口名・噴煙の流向・噴煙高度)
    // から組み立てる
    assert.equal(d.headline, "");
    assert.ok(d.text.includes("噴火日時：2026年11月30日14時26分"), d.text);
    assert.ok(d.text.includes("火口：南岳山頂火口"), d.text);
    assert.ok(d.text.includes("噴煙の流向：東"), d.text);
    assert.ok(d.text.includes("噴煙高度：火口上1100m"), d.text);
  });

  test("a plume direction report carries typed plume and eruption details", () => {
    // 🌋 地図の図化用に、本文へ組み立てた値と同じものを型付きでも
    // 運ぶ (判断記録 21)
    const d = parseVolcanoTelegram(fixture("jma-xml-vfvo60-volcano.xml"), "VFVO60");
    assert.ok(d);
    assert.deepEqual(d.plume, { direction: "東", heightAboveCraterM: 1100 });
    assert.deepEqual(d.eruption, {
      time: "2026-11-30T14:26:00+09:00",
      craterName: "南岳山頂火口",
    });
    assert.equal(d.ashfall, null);
  });

  test("an observation report carries the eruption time and crater name", () => {
    const d = parseVolcanoTelegram(fixture("jma-xml-vfvo52-volcano.xml"), "VFVO52");
    assert.ok(d);
    assert.deepEqual(d.eruption, {
      time: "2026-11-23T09:54:00+09:00",
      craterName: "南岳山頂火口",
    });
    assert.equal(d.plume, null);
    assert.equal(d.ashfall, null);
  });

  test("an ashfall forecast carries per-window footprint polygons and ejecta reach", () => {
    // 🌋 霧島山 (新燃岳) の定時降灰予報 (実電文)。時間帯ごとに
    // 電文自身が持つ降灰範囲ポリゴン (10進数度) がそのまま運ばれ、
    // 市町村ごとの降灰量は電文に無い (範囲・方向・距離のみ)
    const d = parseVolcanoTelegram(fixture("jma-xml-vfvo53-volcano.xml"), "VFVO53");
    assert.ok(d);
    assert.equal(d.plume, null);
    assert.ok(d.ashfall);
    assert.equal(d.ashfall.windows.length, 6);
    const w0 = d.ashfall.windows[0];
    assert.equal(w0.startTime, "2026-11-26T12:00:00+09:00");
    assert.equal(w0.endTime, "2026-11-26T15:00:00+09:00");
    assert.equal(w0.direction, "北東");
    assert.equal(w0.distanceKm, 70);
    assert.equal(w0.polygon.length, 112);
    assert.deepEqual(w0.polygon[0], { lat: 32.3201, lon: 131.44 });
    assert.ok(w0.areas.includes("宮崎県都城市"));
    // 📌 小さな噴石は全時間帯の最大到達距離と大きさ
    assert.equal(d.ashfall.ejectaDistanceKm, 4);
    assert.equal(d.ashfall.ejectaSizeCm, 1);
  });

  test("ashfall polygons parse decimal-degree pairs and reject malformed text", () => {
    assert.deepEqual(parseAshfallPolygon("+32.3201+131.4400/+32.3233+131.4600/+32.3200+131.4800/"), [
      { lat: 32.3201, lon: 131.44 },
      { lat: 32.3233, lon: 131.46 },
      { lat: 32.32, lon: 131.48 },
    ]);
    // 📌 読めない頂点は捨て、3点未満は範囲として成立しない
    assert.deepEqual(parseAshfallPolygon("+32.3201+131.4400/garbage/+32.3200+131.4800/"), []);
    assert.deepEqual(parseAshfallPolygon(""), []);
    assert.deepEqual(parseAshfallPolygon("+95.0000+131.4400/+32.3201+131.4400/+32.3200+131.4800/"), []);
  });

  test("volcanoCategory maps VFVO60 by code as well as by title", () => {
    assert.equal(volcanoCategory("推定噴煙流向報", "VFVO60"), "推定噴煙流向報");
    assert.equal(volcanoCategory("", "VFVO60"), "推定噴煙流向報");
    assert.equal(volcanoCategory("", "VFVO99"), "その他");
  });

  test("ISO 6709 coordinates parse strictly and reject malformed values", () => {
    assert.deepEqual(parseIso6709Coordinate("+3135.55+13039.40+1117/"), {
      lat: 31.5925,
      lon: 130.6567,
    });
    // 📍 標高なし・南緯西経も読める
    assert.deepEqual(parseIso6709Coordinate("-3345.00-07030.00/"), { lat: -33.75, lon: -70.5 });
    // 📍 読めない値は NaN にせず null (座標なし) に倒す
    assert.equal(parseIso6709Coordinate(""), null);
    assert.equal(parseIso6709Coordinate("北緯31度"), null);
    assert.equal(parseIso6709Coordinate("+3160.00+13039.40/"), null); // 分が60以上
    assert.equal(parseIso6709Coordinate("+9135.55+13039.40/"), null); // 緯度が範囲外
    assert.equal(parseIso6709Coordinate("+3135.55/"), null); // 経度が無い
  });
});

describe("warning telegram (VPWW53)", () => {
  test("extracts the office code from the telegram file name", () => {
    assert.equal(
      extractOfficeCode("https://www.data.jma.go.jp/developer/xml/data/20261130030321_0_VPWW53_080000.xml"),
      "080000",
    );
    assert.equal(extractOfficeCode("https://example.jp/no-office.xml"), "");
  });

  test("issuance: only areas with active kinds become drafts (Ibaraki)", () => {
    const w = parseWarningTelegram(fixture("jma-xml-vpww53-warning-ibaraki.xml"), "080000");
    assert.ok(w);
    assert.equal(w.officeCode, "080000");
    assert.equal(w.reportDatetime, "2026-11-30T12:03:00+09:00");
    // 📌 北部は「発表警報・注意報はなし」のため下書きにならない
    assert.equal(w.drafts.length, 1);
    const d = w.drafts[0];
    assert.equal(d.kind, "warning");
    assert.equal(d.key, "warning:080000:080020");
    assert.equal(d.officeCode, "080000");
    assert.equal(d.prefName, "茨城県");
    assert.equal(d.areaCode, "080020");
    assert.equal(d.areaName, "南部"); // 電文の Area/Name をそのまま使う
    assert.equal(d.reportDatetime, "2026-11-30T12:03:00+09:00");
    assert.equal(d.time, d.reportDatetime);
    assert.equal(d.headline, "南部では、強風や高波に注意してください。");
    assert.equal(d.released, false);
    // 📌 整列は重要度降順 → 名称順 (どちらも注意報級のため名称順)
    assert.deepEqual(
      d.warnings.map((x) => [x.code, x.name, x.status, x.severity]),
      [
        ["15", "強風注意報", "発表", 2],
        ["16", "波浪注意報", "発表", 2],
      ],
    );
    assert.equal(d.maxSeverity, 2);
  });

  test("continuation: multi-area, multi-kind current state (Akita)", () => {
    const w = parseWarningTelegram(fixture("jma-xml-vpww53-warning-akita.xml"), "050000");
    assert.ok(w);
    assert.equal(w.drafts.length, 2);
    const coast = w.drafts.find((d) => d.areaCode === "050010")!;
    assert.equal(coast.areaName, "沿岸");
    assert.equal(coast.prefName, "秋田県");
    assert.deepEqual(
      coast.warnings.map((x) => x.name),
      ["大雨注意報", "強風注意報", "波浪注意報", "雷注意報"],
    );
    assert.ok(coast.warnings.every((x) => x.status === "継続"));
    const inland = w.drafts.find((d) => d.areaCode === "050020")!;
    assert.deepEqual(inland.warnings.map((x) => x.name), ["雷注意報"]);
  });

  test("partial release: released kinds drop out, emptied areas vanish (Abashiri)", () => {
    const w = parseWarningTelegram(fixture("jma-xml-vpww53-warning-release.xml"), "013000");
    assert.ok(w);
    assert.equal(w.reportDatetime, "2026-11-30T03:31:00+09:00");
    // 📌 網走地方は強風注意報が解除され波浪注意報だけが残る。紋別地方は
    // 解除のみで有効な種別が残らず、北見地方は発表なし → 下書きは1件
    assert.equal(w.drafts.length, 1);
    const d = w.drafts[0];
    assert.equal(d.areaCode, "013010");
    assert.equal(d.areaName, "網走地方");
    assert.deepEqual(
      d.warnings.map((x) => [x.name, x.status]),
      [["波浪注意報", "継続"]],
    );
  });

  test("warning-level kinds carry severity 3 (Ishikawa)", () => {
    const w = parseWarningTelegram(fixture("jma-xml-vpww53-warning-ishikawa.xml"), "170000");
    assert.ok(w);
    assert.equal(w.drafts.length, 2);
    const noto = w.drafts.find((d) => d.areaCode === "170020")!;
    assert.equal(noto.maxSeverity, 3);
    // 📌 警報級が先頭 (重要度降順)
    assert.deepEqual(
      noto.warnings.map((x) => [x.code, x.name, x.severity]),
      [
        ["07", "波浪警報", 3],
        ["10", "大雨注意報", 2],
        ["15", "強風注意報", 2],
        ["14", "雷注意報", 2],
      ],
    );
    const kaga = w.drafts.find((d) => d.areaCode === "170010")!;
    assert.equal(kaga.maxSeverity, 2);
  });

  test("all-clear: no drafts, but office and report datetime are returned", () => {
    const w = parseWarningTelegram(fixture("jma-xml-vpww53-warning-allclear.xml"), "013000");
    assert.ok(w);
    assert.equal(w.officeCode, "013000");
    assert.equal(w.reportDatetime, "2026-11-30T03:31:00+09:00");
    assert.deepEqual(w.drafts, []);
  });

  test("non-warning telegrams and junk yield null", () => {
    // 📌 土砂電文には一次細分区域の Warning ブロックが無い
    assert.equal(parseWarningTelegram(fixture("jma-xml-vxww50-sediment.xml"), "150000"), null);
    assert.equal(parseWarningTelegram("not xml", "130000"), null);
    assert.equal(parseWarningTelegram("", "130000"), null);
  });
});

// ------------------------------------------
// 🚢 海上警報 (VPZU54 / VPCU51) — v0.2.0 で追加。フィクスチャは
// 2026-12-03 に実フィード (その他) から取得した実電文
// ------------------------------------------
describe("marine warning telegram (VPZU54 / VPCU51)", () => {
  test("general (VPZU54): headline items become warnings, headline is generated", () => {
    const d = parseMarineWarningTelegram(fixture("jma-xml-vpzu54-marine-warning.xml"), "VPZU54");
    assert.ok(d);
    assert.equal(d.kind, "marine-warning");
    assert.equal(d.category, "general");
    // 🏢 編集官署 (気象庁本庁) がキーと office の正
    assert.equal(
      d.key,
      "marine-warning:VPZU54:気象庁本庁:2026-12-03T05:25:00+09:00:全般海上警報:低気圧、日本海、黄海、東シナ海、緯度経度領域、オホーツク海、カムチャツカの東",
    );
    assert.equal(d.office, "気象庁本庁");
    assert.equal(d.title, "全般海上警報");
    assert.equal(d.warnings.length, 6);
    assert.deepEqual(
      d.warnings.map((w) => [w.name, w.code]),
      [
        ["海上強風警報", "21"],
        ["海上強風警報", "21"],
        ["海上濃霧警報", "11"],
        ["海上濃霧警報", "11"],
        ["海上着氷警報", "10"],
        ["海上着氷警報", "10"],
      ],
    );
    // 📌 海上着氷警報は VPZU54 (R08) にだけある項目。旧書式
    // VPZU52 を正にすると欠落する (VPZU54 採用の根拠)
    assert.ok(d.warnings.some((w) => w.name === "海上着氷警報"));
    // 📢 見出しは種別ごとに海域をまとめて決定的に生成する
    assert.equal(
      d.headline,
      "海上強風警報（低気圧）、海上濃霧警報（日本海、黄海、東シナ海、緯度経度領域）、海上着氷警報（オホーツク海、日本海、カムチャツカの東）",
    );
    assert.equal(d.validUntil, "2026-12-04T03:00:00+09:00");
    assert.equal(d.time, "2026-12-03T05:25:00+09:00");
  });

  test("local (VPCU51): editorial office wins over the regional bureau", () => {
    const d = parseMarineWarningTelegram(
      fixture("jma-xml-vpcu51-marine-warning-nagasaki.xml"),
      "VPCU51",
    );
    assert.ok(d);
    assert.equal(d.category, "local");
    // 🏢 PublishingOffice は福岡管区気象台だが、実発表官署である
    // 編集官署 (長崎地方気象台) を正とする
    assert.equal(d.office, "長崎地方気象台");
    assert.equal(
      d.key,
      "marine-warning:VPCU51:長崎地方気象台:2026-12-03T05:35:00+09:00:長崎海上気象:長崎西海上、済州島西海上",
    );
    assert.deepEqual(
      d.warnings.map((w) => [w.name, w.areas]),
      [
        ["海上風警報", ["長崎西海上"]],
        ["海上濃霧警報", ["済州島西海上"]],
        ["海上濃霧警報", ["長崎西海上"]],
      ],
    );
    assert.deepEqual(d.areas, ["長崎西海上", "済州島西海上"]);
    assert.equal(d.headline, "海上風警報（長崎西海上）、海上濃霧警報（済州島西海上、長崎西海上）");
  });

  test("local (VPCU51 okinawa): a single fog warning", () => {
    const d = parseMarineWarningTelegram(
      fixture("jma-xml-vpcu51-marine-warning-okinawa.xml"),
      "VPCU51",
    );
    assert.ok(d);
    assert.equal(d.office, "沖縄気象台");
    assert.deepEqual(d.warnings, [{ name: "海上濃霧警報", code: "11", areas: ["東シナ海南部"] }]);
    assert.equal(d.headline, "海上濃霧警報（東シナ海南部）");
  });

  test("category mapping, headline helper and junk handling", () => {
    assert.equal(marineWarningCategoryOf("VPZU54"), "general");
    assert.equal(marineWarningCategoryOf("VPZU53"), "general");
    assert.equal(marineWarningCategoryOf("VPCU51"), "local");
    assert.equal(marineWarningCategoryOf("VPZU52"), null);
    assert.equal(marineWarningCategoryOf("VPWW53"), null);
    // 📢 生成見出し: 同種別は海域を統合し、種別が無ければ
    // フォールバックをそのまま返す
    assert.equal(
      marineWarningHeadline(
        [
          { name: "海上風警報", code: "20", areas: ["A"] },
          { name: "海上風警報", code: "20", areas: ["B", "A"] },
        ],
        "fb",
      ),
      "海上風警報（A、B）",
    );
    assert.equal(marineWarningHeadline([], "fb"), "fb");
    // 📌 対象外コード・解釈できない入力は null
    assert.equal(
      parseMarineWarningTelegram(fixture("jma-xml-vpzu54-marine-warning.xml"), "VPZU52"),
      null,
    );
    assert.equal(parseMarineWarningTelegram("not xml", "VPZU54"), null);
    assert.equal(parseMarineWarningTelegram("", "VPCU51"), null);
  });
});

// ------------------------------------------
// 🚢 海上予報 (VPCY51) — v0.2.0 で追加
// ------------------------------------------
describe("marine forecast telegram (VPCY51)", () => {
  test("areas come from the body and active warnings ride along", () => {
    const d = parseMarineForecastTelegram(fixture("jma-xml-vpcy51-marine-forecast.xml"), "VPCY51");
    assert.ok(d);
    assert.equal(d.kind, "marine-forecast");
    assert.equal(
      d.key,
      "marine-forecast:VPCY51:長崎地方気象台:2026-12-03T07:00:00+09:00:長崎海上気象:済州島西海上、長崎西海上、女島南西海上、九州西方海上",
    );
    assert.equal(d.office, "長崎地方気象台");
    assert.deepEqual(d.areas, ["済州島西海上", "長崎西海上", "女島南西海上", "九州西方海上"]);
    // ⚠️ Body/Warning の有効な警報だけが入る (「海上警報なし」の
    // 海域 女島南西海上 は Kind を持たないため warnings には無い)
    assert.deepEqual(d.warnings, [
      { name: "海上濃霧警報", code: "11", areas: ["済州島西海上"] },
      { name: "海上風警報", code: "20", areas: ["長崎西海上"] },
      { name: "海上濃霧警報", code: "11", areas: ["長崎西海上"] },
    ]);
    assert.equal(d.targetDateTime, "2026-12-03T07:00:00+09:00");
    assert.equal(d.headline, "長崎海上気象"); // Headline/Text が空のため標題
    assert.equal(parseMarineForecastTelegram("not xml", "VPCY51"), null);
  });
});

// ------------------------------------------
// 🌤️ 天気予報 (VPFD51 / VPFG50 / VPFW50) — v0.2.0 で追加。
// フィクスチャは 2026-12-03 に実フィード (定時) から取得
// ------------------------------------------
describe("forecast telegrams (VPFD51 / VPFG50 / VPFW50)", () => {
  test("daily (VPFD51): areas from the time-series items", () => {
    const d = parseForecastTelegram(fixture("jma-xml-vpfd51-forecast.xml"), "VPFD51");
    assert.ok(d);
    assert.equal(d.kind, "forecast");
    assert.equal(d.category, "daily");
    assert.equal(
      d.key,
      "forecast:VPFD51:室蘭地方気象台:2026-12-03T11:00:00+09:00:胆振・日高地方府県天気予報:胆振地方、日高地方",
    );
    assert.deepEqual(d.areas, ["胆振地方", "日高地方"]);
    assert.equal(d.targetDateTime, "2026-12-03T11:00:00+09:00");
    assert.equal(d.headline, "胆振・日高地方府県天気予報");
  });

  test("overview (VPFG50): prose body, no areas", () => {
    const d = parseForecastTelegram(fixture("jma-xml-vpfg50-forecast-overview.xml"), "VPFG50");
    assert.ok(d);
    assert.equal(d.category, "overview");
    assert.deepEqual(d.areas, []);
    assert.ok(d.text.startsWith("北海道付近は、３日は日本海から前線を伴った低気圧が近づき"));
    assert.equal(d.headline, "天気概況");
  });

  test("weekly (VPFW50): category and target date, category mapping and junk", () => {
    const d = parseForecastTelegram(fixture("jma-xml-vpfw50-forecast-weekly.xml"), "VPFW50");
    assert.ok(d);
    assert.equal(d.category, "weekly");
    assert.equal(
      d.key,
      "forecast:VPFW50:名古屋地方気象台:2026-12-03T11:00:00+09:00:愛知県府県週間天気予報:愛知県",
    );
    assert.deepEqual(d.areas, ["愛知県"]);
    assert.equal(d.targetDateTime, "2026-12-04T00:00:00+09:00");
    assert.equal(forecastCategoryOf("VPFD51"), "daily");
    assert.equal(forecastCategoryOf("VPFG50"), "overview");
    assert.equal(forecastCategoryOf("VPFW50"), "weekly");
    assert.equal(forecastCategoryOf("VPFD60"), null);
    assert.equal(parseForecastTelegram(fixture("jma-xml-vpfd51-forecast.xml"), "VPFD60"), null);
    assert.equal(parseForecastTelegram("not xml", "VPFD51"), null);
  });
});

// ------------------------------------------
// 🔭 長期見通し (早期注意情報 / 早期天候情報 / 季節予報 /
// 2週間気温予報) — v0.2.0 で追加
// ------------------------------------------
describe("outlook telegrams (possibility / early-weather / seasonal / two-week)", () => {
  test("possibility: VPFD60 and VPFD61 from one office at one time get distinct keys", () => {
    const d60 = parseOutlookTelegram(fixture("jma-xml-vpfd60-outlook-possibility.xml"), "VPFD60");
    const d61 = parseOutlookTelegram(fixture("jma-xml-vpfd61-outlook-possibility.xml"), "VPFD61");
    assert.ok(d60);
    assert.ok(d61);
    assert.equal(d60.category, "possibility");
    assert.equal(d61.category, "possibility");
    // 📌 同官署・同時刻の並行発表でもキーが衝突しない (キーに
    // 電文コードを含む理由。コード無しでは両方とも
    // outlook:室蘭地方気象台:2026-12-03T11:00 になる)
    assert.equal(
      d60.key,
      "outlook:VPFD60:室蘭地方気象台:2026-12-03T11:00:00+09:00:胆振・日高地方警報級の可能性（明日まで）:胆振地方、日高地方",
    );
    assert.equal(
      d61.key,
      "outlook:VPFD61:室蘭地方気象台:2026-12-03T11:00:00+09:00:胆振・日高地方早期注意情報（明後日まで）:胆振地方、日高地方",
    );
    assert.notEqual(d60.key, d61.key);
    assert.deepEqual(d60.areas, ["胆振地方", "日高地方"]);
    assert.ok(d60.text.includes("胆振地方では、４日までの期間内に"));
    assert.ok(d61.text.includes("胆振地方では、５日までの期間内に"));
  });

  test("possibility (VPFW60): probability-table only telegram still converts", () => {
    const d = parseOutlookTelegram(fixture("jma-xml-vpfw60-outlook-possibility.xml"), "VPFW60");
    assert.ok(d);
    assert.equal(d.category, "possibility");
    assert.deepEqual(d.areas, ["鳥取県"]);
    assert.equal(d.text, ""); // 確率表のみで散文 Text を持たない
    assert.equal(d.headline, "鳥取県早期注意情報（明々後日以降）");
    assert.equal(d.targetDateTime, "2026-12-05T00:00:00+09:00");
  });

  test("early-weather (VPAW51): valid-until is carried", () => {
    const d = parseOutlookTelegram(fixture("jma-xml-vpaw51-outlook-early-weather.xml"), "VPAW51");
    assert.ok(d);
    assert.equal(d.category, "early-weather");
    assert.equal(
      d.key,
      "outlook:VPAW51:鹿児島地方気象台:2026-11-30T14:30:00+09:00:高温に関する早期天候情報（九州南部・奄美地方）:九州南部・奄美地方",
    );
    assert.deepEqual(d.areas, ["九州南部・奄美地方"]);
    assert.equal(d.validUntil, "2026-12-05T14:30:00+09:00");
    assert.ok(d.text.includes("５日平均地域気温平年差"));
  });

  test("seasonal (VPZK50 / VPCK50): original headline text is kept", () => {
    const z = parseOutlookTelegram(fixture("jma-xml-vpzk50-outlook-seasonal.xml"), "VPZK50");
    assert.ok(z);
    assert.equal(z.category, "seasonal");
    // 📢 季節予報は Headline/Text を持つ数少ない予報系電文。
    // 原文をそのまま見出しにする
    assert.equal(
      z.headline,
      "北日本では期間のはじめに、東・西日本と沖縄・奄美では期間の前半は気温がかなり高くなる見込みです。",
    );
    assert.ok(z.areas.includes("全国"));
    assert.ok(z.areas.includes("北日本"));
    assert.equal(z.targetDateTime, "2026-11-28T00:00:00+09:00");
    const c = parseOutlookTelegram(fixture("jma-xml-vpck50-outlook-seasonal.xml"), "VPCK50");
    assert.ok(c);
    assert.equal(c.category, "seasonal");
    assert.equal(c.office, "沖縄気象台");
    assert.deepEqual(c.areas, ["沖縄地方"]);
    assert.equal(c.headline, "期間の前半は、気温がかなり高くなる見込みです。");
  });

  test("two-week (VPZK70 / VPCK70) and category mapping", () => {
    const z = parseOutlookTelegram(fixture("jma-xml-vpzk70-outlook-2week.xml"), "VPZK70");
    assert.ok(z);
    assert.equal(z.category, "two-week");
    assert.deepEqual(z.areas, []); // 概況は散文のみで区域を持たない
    assert.ok(z.text.includes("北海道地方の気温は"));
    const c = parseOutlookTelegram(fixture("jma-xml-vpck70-outlook-2week.xml"), "VPCK70");
    assert.ok(c);
    assert.equal(c.category, "two-week");
    assert.equal(c.areas.length, 16);
    assert.ok(c.areas.includes("関東甲信地方"));
    assert.equal(outlookCategoryOf("VPFD60"), "possibility");
    assert.equal(outlookCategoryOf("VPFD61"), "possibility");
    assert.equal(outlookCategoryOf("VPFW60"), "possibility");
    assert.equal(outlookCategoryOf("VPAW51"), "early-weather");
    assert.equal(outlookCategoryOf("VPZK50"), "seasonal");
    assert.equal(outlookCategoryOf("VPCK50"), "seasonal");
    assert.equal(outlookCategoryOf("VPZK70"), "two-week");
    assert.equal(outlookCategoryOf("VPCK70"), "two-week");
    assert.equal(outlookCategoryOf("VPFD51"), null);
    assert.equal(parseOutlookTelegram(fixture("jma-xml-vpzk50-outlook-seasonal.xml"), "VPFD51"), null);
    assert.equal(parseOutlookTelegram("not xml", "VPZK50"), null);
  });
});

// ------------------------------------------
// 🔑 キー衝突対策 (判断記録 3.12): 同官署・同時刻の別電文が
// 同一キーにならないこと。変種フィクスチャは実フィクスチャの
// 標題・区域だけを差し替えた複製 (書式は実物と同一)
// ------------------------------------------
describe("key collision countermeasure (record 3.12)", () => {
  test("weather-info: same office and datetime, different titles get distinct keys", () => {
    const base = fixture("jma-xml-vpfj50-weather-heavy-rain.xml");
    const a = parseWeatherInfoTelegram(base);
    // 📌 同じ福岡管区気象台が同時刻に佐賀県の気象情報を出す変種
    const b = parseWeatherInfoTelegram(
      base.replace("大雨に関する福岡県気象情報", "大雨に関する佐賀県気象情報"),
    );
    assert.ok(a && b);
    assert.equal(a.office, b.office);
    assert.equal(a.reportDatetime, b.reportDatetime);
    assert.notEqual(a.key, b.key);
    // 📌 同一電文の再変換では同じキー (再配信・訂正の同一視)
    assert.equal(parseWeatherInfoTelegram(base)?.key, a.key);
  });

  test("tornado: a different Head title at the same datetime gets a distinct key", () => {
    const base = fixture("jma-xml-vphw50-tornado.xml");
    const a = parseTornadoTelegram(base, "VPHW50");
    const b = parseTornadoTelegram(
      base.replace("東京都気象防災速報（竜巻注意）", "神奈川県気象防災速報（竜巻注意）"),
      "VPHW50",
    );
    assert.ok(a && b);
    assert.equal(a.reportDatetime, b.reportDatetime);
    assert.notEqual(a.key, b.key);
  });

  test("record-rain: a different prefecture title gets a distinct key", () => {
    const base = fixture("jma-xml-vpoa50-record-rain.xml");
    const a = parseRecordRainTelegram(base);
    const b = parseRecordRainTelegram(
      base.replace("石川県記録的短時間大雨情報", "福井県記録的短時間大雨情報"),
    );
    assert.ok(a && b);
    assert.notEqual(a.key, b.key);
  });

  test("linear-rain: a different prefecture title gets a distinct key", () => {
    const base = fixture("jma-xml-vpfj50-linear-rain.xml");
    const a = parseLinearRainTelegram(base);
    const b = parseLinearRainTelegram(
      base.replace("顕著な大雨に関する福岡県気象情報", "顕著な大雨に関する佐賀県気象情報"),
    );
    assert.ok(a && b);
    assert.notEqual(a.key, b.key);
  });

  test("quake-advisory: VYSE51 and VYSE52 at the same datetime get distinct keys", () => {
    const xml = fixture("jma-xml-vyse50-quake-advisory.xml");
    const d51 = parseQuakeAdvisoryTelegram(xml, "VYSE51");
    const d52 = parseQuakeAdvisoryTelegram(xml, "VYSE52");
    assert.ok(d51 && d52);
    // 📌 category は両方とも nankai-commentary で区別できない。
    // キーは電文コードで割る (判断記録 3.12)
    assert.equal(d51.category, "nankai-commentary");
    assert.equal(d52.category, "nankai-commentary");
    assert.equal(d51.reportDatetime, d52.reportDatetime);
    assert.notEqual(d51.key, d52.key);
  });

  test("marine-warning: a different sea area at the same datetime gets a distinct key", () => {
    const base = fixture("jma-xml-vpcu51-marine-warning-nagasaki.xml");
    const a = parseMarineWarningTelegram(base, "VPCU51");
    const b = parseMarineWarningTelegram(base.replaceAll("長崎西海上", "対馬海上"), "VPCU51");
    assert.ok(a && b);
    assert.equal(a.office, b.office);
    assert.equal(a.reportDatetime, b.reportDatetime);
    assert.notEqual(a.key, b.key);
    assert.equal(parseMarineWarningTelegram(base, "VPCU51")?.key, a.key);
  });

  test("forecast: a different region title at the same datetime gets a distinct key", () => {
    const base = fixture("jma-xml-vpfd51-forecast.xml");
    const a = parseForecastTelegram(base, "VPFD51");
    const b = parseForecastTelegram(
      base.replace("胆振・日高地方府県天気予報", "石狩・空知・後志地方府県天気予報"),
      "VPFD51",
    );
    assert.ok(a && b);
    assert.notEqual(a.key, b.key);
  });

  test("keySegment: ASCII colons in titles are folded to fullwidth", () => {
    assert.equal(keySegment("速報:12時"), "速報：12時");
    assert.equal(keySegment("大雨に関する気象情報"), "大雨に関する気象情報");
    assert.equal(keyDiscriminator("", []), "");
  });
});

// 🌍 遠地地震に関する情報 (VXSE53) のフィクスチャは 2026-11-30 の
// アリューシャン列島 M7.5 の実電文 (初報・更新報の2件、気象庁の
// 長期フィード eqvol_l から取得)。国内の対照フィクスチャ
// (jma-xml-vxse53-quake.xml) は aegis-lib-dmdss の実電文
// フィクスチャ (2026-11-19 の国内地震) の複製
describe("distant-quake telegrams (VXSE53)", () => {
  test("serial 1 converts to a foreign quake draft (tsunami under investigation)", () => {
    const d = parseDistantQuakeTelegram(fixture("jma-xml-vxse53-distant-quake-1.xml"));
    assert.ok(d);
    assert.equal(d.kind, "quake");
    // 📌 同一視キーは全経路共通の「発生時刻 + 座標1桁」
    assert.equal(d.key, "551:2026/11/30 12:08:00|@51.6,177.0");
    // 📌 telegramId は Head の EventID (発生時刻とは別の値が入る
    // 実例: EventID は 12:14:30 で発生時刻 12:08 とずれる)
    assert.equal(d.telegramId, "20261130121430");
    assert.equal(d.originTime, "2026/11/30 12:08:00");
    // 🕐 国外地震の time は発表時刻 (判断記録 25 の慣例)
    assert.equal(d.announcedTime, "2026/11/30 12:33:00");
    assert.equal(d.time, "2026/11/30 12:33:00");
    // 📍 震央地名は詳細震央地名が正 (Name は「アリューシャン列島」)
    assert.equal(d.hypocenter, "アリューシャン列島ラット諸島");
    assert.equal(d.magnitude, 7.5);
    // 📍 座標は10進数度。深さは値に含まれないため null
    assert.equal(d.lat, 51.6);
    assert.equal(d.lon, 177.0);
    assert.equal(d.depthKm, null);
    assert.equal(d.maxScale, -1);
    assert.equal(d.foreign, true);
    assert.equal(d.issueType, "Foreign");
    assert.equal(d.issueCorrect, "発表");
    // 🌊 初報は「日本への津波の有無については現在調査中」
    assert.equal(d.tsunamiKind, "Checking");
    assert.ok(d.tsunamiText?.includes("日本への津波の有無については現在調査中です。"));
    assert.ok(d.tsunamiText?.includes("ＰＴＷＣでは３０日１２時１５分に津波情報を発表しています。"));
    assert.deepEqual(d.points, []);
    assert.deepEqual(d.prefScales, []);
    assert.equal(d.topPoint, null);
  });

  test("serial 2 keeps the same key and event id, with the slight-sea-level forecast", () => {
    const d1 = parseDistantQuakeTelegram(fixture("jma-xml-vxse53-distant-quake-1.xml"));
    const d2 = parseDistantQuakeTelegram(fixture("jma-xml-vxse53-distant-quake-2.xml"));
    assert.ok(d1 && d2);
    // 📌 続報は同一イベント (キー・電文 ID が不変) として統合される
    assert.equal(d2.key, d1.key);
    assert.equal(d2.telegramId, d1.telegramId);
    assert.equal(d2.originTime, d1.originTime);
    assert.equal(d2.announcedTime, "2026/11/30 12:54:00");
    assert.equal(d2.time, "2026/11/30 12:54:00");
    // 🌊 更新報は「若干の海面変動・被害の心配なし」= Forecast
    // (「心配はありません」を含むが海面変動の判定が優先する)
    assert.equal(d2.tsunamiKind, "Forecast");
    assert.ok(d2.tsunamiText?.includes("若干の海面変動があるかもしれませんが、被害の心配はありません。"));
  });

  test("a domestic VXSE53 telegram is not converted (Head title discriminates)", () => {
    assert.equal(parseDistantQuakeTelegram(fixture("jma-xml-vxse53-quake.xml")), null);
  });

  test("tsunamiKindFromComment follows the fixed JMA phrasings", () => {
    assert.equal(tsunamiKindFromComment(""), "Unknown");
    assert.equal(
      tsunamiKindFromComment("この地震により、日本の沿岸では若干の海面変動があるかもしれませんが、被害の心配はありません。"),
      "Forecast",
    );
    assert.equal(tsunamiKindFromComment("この地震による津波の心配はありません。"), "None");
    assert.equal(tsunamiKindFromComment("日本への津波の有無については現在調査中です。"), "Checking");
    assert.equal(tsunamiKindFromComment("津波警報を発表しました。"), "Warning");
    assert.equal(tsunamiKindFromComment("大津波警報を発表しました。"), "Warning");
    assert.equal(tsunamiKindFromComment("津波注意報を発表しました。"), "Advisory");
    assert.equal(tsunamiKindFromComment("震源の近傍で津波発生の可能性があります。"), "Unknown");
  });

  test("parseDecimalCoordinate reads decimal degrees and an optional depth", () => {
    assert.deepEqual(parseDecimalCoordinate("+51.6+177.0/"), { lat: 51.6, lon: 177.0, depthKm: null });
    assert.deepEqual(parseDecimalCoordinate("-33.5-70.6/"), { lat: -33.5, lon: -70.6, depthKm: null });
    assert.deepEqual(parseDecimalCoordinate("+35.0+140.0-10000/"), { lat: 35.0, lon: 140.0, depthKm: 10 });
    assert.equal(parseDecimalCoordinate(""), null);
    assert.equal(parseDecimalCoordinate("+95.0+140.0/"), null); // 緯度が範囲外
  });
});
