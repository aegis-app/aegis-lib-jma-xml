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
  floodSeverity,
  parseFeedEntries,
  parseFloodTelegram,
  parseAshfallPolygon,
  parseIso6709Coordinate,
  parseLinearRainTelegram,
  parseQuakeAdvisoryTelegram,
  parseWeatherInfoTelegram,
  quakeAdvisoryCategoryOf,
  weatherInfoCategory,
  parseRecordRainTelegram,
  parseSedimentTelegram,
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
    assert.equal(classifyDataCode("VXSE53"), null);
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
    assert.equal(d50.key, "tornado:気象庁本庁:2026-11-24T18:03:00+09:00");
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
    assert.equal(d.key, "record-rain:金沢地方気象台:2018-10-19T10:00:00+09:00");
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
    assert.equal(d.key, "linear-rain:福岡管区気象台:2026-07-10T11:35:00+09:00");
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
    assert.equal(rain.key, "weather-info:福岡管区気象台:2026-07-10T11:35:00+09:00");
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
    assert.equal(d.key, "quake-advisory:気象庁:2026-11-26T16:30:00+09:00");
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
