// ==========================================
// 🧪 テスト: JMA XML ソース (既読管理・再試行・永続化)
// ==========================================
// 📌 ハブの tests/jma-xml-source.test.ts から分離したもの
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { JmaXmlSource } from "../src/source.js";

function fixtureText(name: string): string {
  return readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), "utf-8");
}

const FEED_URL = "https://www.data.jma.go.jp/developer/xml/feed/extra.xml";
const SEDIMENT_URL = "https://www.data.jma.go.jp/developer/xml/data/20261122142857_0_VXWW50_150000.xml";
const TORNADO50_URL = "https://www.data.jma.go.jp/developer/xml/data/20261124090308_0_VPHW50_130000.xml";
const TORNADO51_URL = "https://www.data.jma.go.jp/developer/xml/data/20261124090309_0_VPHW51_130000.xml";
const VOLCANO_URL = "https://www.data.jma.go.jp/developer/xml/data/20261126020045_0_VFVO53_010000.xml";
const LINEAR_URL = "https://www.data.jma.go.jp/developer/xml/data/20261126015821_0_VPFJ50_473000.xml";
const WARNING_URL = "https://www.data.jma.go.jp/developer/xml/data/20261126020235_0_VPWW53_015000.xml";

// 📚 フィクスチャのフィードが指す URL を、対応する電文フィクスチャへ割り当てる
const BODIES: Record<string, string> = {
  [SEDIMENT_URL]: "jma-xml-vxww50-sediment.xml",
  [TORNADO50_URL]: "jma-xml-vphw50-tornado.xml",
  [TORNADO51_URL]: "jma-xml-vphw51-tornado.xml",
  [VOLCANO_URL]: "jma-xml-vfvo53-volcano.xml",
  [LINEAR_URL]: "jma-xml-vpfj50-linear-rain.xml",
  [WARNING_URL]: "jma-xml-vpww53-warning-muroran.xml",
};

function stubFetchText(fetched: string[], failUrls: Set<string> = new Set()): (url: string) => Promise<string> {
  return async (url: string) => {
    if (url === FEED_URL) return fixtureText("jma-xml-feed.xml");
    const name = BODIES[url];
    if (!name) throw new Error(`unexpected fetch: ${url}`);
    fetched.push(url);
    if (failUrls.has(url)) throw new Error("body fetch failed");
    return fixtureText(name);
  };
}

test("JMA XML: フィードの未読 entry が変換され、対象外コードは本文を取得しない", async () => {
  const fetched: string[] = [];
  const source = new JmaXmlSource({ fetchText: stubFetchText(fetched) });
  const result = await source.pollFeed(FEED_URL);
  // 📌 対象は6件 (フィードフィクスチャの全 entry が対象コード)
  assert.equal(result.fetchedEntries, 6);
  assert.equal(fetched.length, 6);
  assert.equal(result.failures.length, 0);
  // 🏔️ 土砂は完全集合型として分かれて返る
  assert.deepEqual(result.sedimentPrefs, ["新潟県"]);
  assert.ok(result.sedimentDrafts.length > 0);
  // ⚠️ 警報も完全集合型として分かれて返る (室蘭の電文: 胆振・日高の2区域)
  assert.deepEqual(result.warningOfficeCodes, ["015000"]);
  assert.equal(result.warningDrafts.length, 2);
  assert.ok(result.warningDrafts.every((d) => d.kind === "warning" && d.officeCode === "015000"));
  assert.equal(result.warningNewestReportDatetime, "2026-11-26T11:02:00+09:00");
  // 🌪️ 竜巻 (50/51) と火山と線状降水帯が下書きになる
  const kinds = result.drafts.map((d) => d.kind);
  assert.equal(kinds.filter((k) => k === "tornado").length, 2);
  assert.ok(kinds.includes("volcano"));
  assert.ok(kinds.includes("linear-rain"));
  assert.equal(source.seenCount, 6);
});

test("JMA XML: 気象情報は線状降水帯が優先し、残りは weather-info、定常解説は下書きにならない", async () => {
  const linearUrl = "https://www.data.jma.go.jp/developer/xml/data/20260710023500_0_VPFJ50_400000.xml";
  const rainUrl = "https://www.data.jma.go.jp/developer/xml/data/20260710023600_0_VPFJ50_400000.xml";
  const commentaryUrl = "https://www.data.jma.go.jp/developer/xml/data/20261126015820_0_VPFJ50_473000.xml";
  const bodies: Record<string, string> = {
    [linearUrl]: fixtureText("jma-xml-vpfj50-linear-rain.xml"),
    [rainUrl]: fixtureText("jma-xml-vpfj50-weather-heavy-rain.xml"),
    [commentaryUrl]: fixtureText("jma-xml-vpfj50-weather.xml"),
  };
  const feed = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${[linearUrl, rainUrl, commentaryUrl]
    .map((u) => `<entry><title>府県気象情報</title><id>${u}</id><updated>2026-07-10T02:35:00Z</updated><link href="${u}"/></entry>`)
    .join("")}</feed>`;
  const source = new JmaXmlSource({
    fetchText: async (url) => {
      if (url === FEED_URL) return feed;
      const body = bodies[url];
      if (!body) throw new Error(`unexpected fetch: ${url}`);
      return body;
    },
  });
  const result = await source.pollFeed(FEED_URL);
  const kinds = result.drafts.map((d) => d.kind).sort();
  // 📌 顕著な大雨は linear-rain、大雨情報は weather-info、気象解説
  // 情報 (定常解説) はどちらにもならず下書き自体が無い
  assert.deepEqual(kinds, ["linear-rain", "weather-info"]);
  assert.equal(source.seenCount, 3); // 解説も既読にはなる (再取得しない)
});

test("JMA XML: 既読の entry は2回目のポーリングで再取得しない", async () => {
  const fetched: string[] = [];
  const source = new JmaXmlSource({ fetchText: stubFetchText(fetched) });
  await source.pollFeed(FEED_URL);
  const second = await source.pollFeed(FEED_URL);
  assert.equal(second.fetchedEntries, 0);
  assert.equal(second.drafts.length, 0);
  assert.equal(fetched.length, 6);
});

test("JMA XML: 本文取得に失敗した entry は既読にせず、次回再試行する", async () => {
  const fetched: string[] = [];
  const failUrls = new Set([TORNADO50_URL]);
  const source = new JmaXmlSource({ fetchText: stubFetchText(fetched, failUrls) });
  const first = await source.pollFeed(FEED_URL);
  assert.equal(first.failures.length, 1);
  assert.equal(first.failures[0].entryId, TORNADO50_URL);
  assert.equal(source.seenCount, 5); // 失敗分は既読にならない
  failUrls.clear();
  const second = await source.pollFeed(FEED_URL);
  assert.equal(second.fetchedEntries, 1); // 失敗した1件だけ再試行される
  assert.equal(second.failures.length, 0);
  assert.equal(source.seenCount, 6);
});

test("JMA XML: 既読はファイルへ永続化され、再生成したソースでも効く", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "a2s-jma-xml-seen-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seenFile = join(dir, "jma-xml-seen.json");
  const fetched: string[] = [];
  const first = new JmaXmlSource({ seenFilePath: seenFile, fetchText: stubFetchText(fetched) });
  await first.pollFeed(FEED_URL);
  assert.equal(first.seenCount, 6);
  const restored = new JmaXmlSource({ seenFilePath: seenFile, fetchText: stubFetchText(fetched) });
  assert.equal(restored.seenCount, 6);
  const result = await restored.pollFeed(FEED_URL);
  assert.equal(result.fetchedEntries, 0);
});

test("JMA XML: フィード自体の取得失敗は例外になり、既読は変わらない", async () => {
  const source = new JmaXmlSource({
    fetchText: async () => {
      throw new Error("feed down");
    },
  });
  await assert.rejects(() => source.pollFeed(FEED_URL), /feed down/);
  assert.equal(source.seenCount, 0);
});

// ------------------------------------------
// ⚠️ 警報の初期スナップショット (長期フィード)
// ------------------------------------------
const LONG_FEED_URL = "https://www.data.jma.go.jp/developer/xml/feed/extra_l.xml";
const IBARAKI_NEW_URL = "https://www.data.jma.go.jp/developer/xml/data/20261130030321_0_VPWW53_080000.xml";
const IBARAKI_OLD_URL = "https://www.data.jma.go.jp/developer/xml/data/20261130010000_0_VPWW53_080000.xml";
const AKITA_URL = "https://www.data.jma.go.jp/developer/xml/data/20261130003725_0_VPWW53_050000.xml";
const ISHIKAWA_URL = "https://www.data.jma.go.jp/developer/xml/data/20261124001230_0_VPWW53_170000.xml";

function longFeedXml(urls: string[]): string {
  const entries = urls
    .map(
      (u) =>
        `<entry><title>気象特別警報・警報・注意報</title><id>${u}</id><updated>2026-11-30T03:03:21Z</updated><link href="${u}"/></entry>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${entries}</feed>`;
}

test("警報ブートストラップ: 官署ごとに最新の VPWW53 だけを集め、失敗した官署はスコープから外す", async () => {
  const bodies: Record<string, string> = {
    // 📌 新しい方 (茨城・発表形) と古い方 (全解除形) を並べ、順序に
    // よらず新しい方が勝つことを固定する。古い方は取得自体されない
    [IBARAKI_NEW_URL]: fixtureText("jma-xml-vpww53-warning-ibaraki.xml"),
    [IBARAKI_OLD_URL]: fixtureText("jma-xml-vpww53-warning-allclear.xml"),
    [AKITA_URL]: fixtureText("jma-xml-vpww53-warning-akita.xml"),
  };
  const fetched: string[] = [];
  const source = new JmaXmlSource({
    fetchText: async (url) => {
      if (url === LONG_FEED_URL) {
        // 📌 新しい entry を先に置く (フィード順に依存しないことの確認)
        return longFeedXml([IBARAKI_NEW_URL, AKITA_URL, IBARAKI_OLD_URL, ISHIKAWA_URL]);
      }
      fetched.push(url);
      const body = bodies[url];
      if (!body) throw new Error("body down");
      return body;
    },
  });
  const snapshot = await source.pollLatestWarningSnapshot(LONG_FEED_URL);
  assert.deepEqual(snapshot.officeCodes.sort(), ["050000", "080000"]);
  assert.equal(snapshot.failures.length, 1);
  assert.equal(snapshot.failures[0].officeCode, "170000");
  // 📌 茨城は新しい方 (下書き1件) が勝ち、秋田は2件。全解除形が勝って
  // いれば茨城の下書きは0件になる
  assert.equal(snapshot.drafts.filter((d) => d.officeCode === "080000").length, 1);
  assert.equal(snapshot.drafts.filter((d) => d.officeCode === "050000").length, 2);
  assert.ok(!fetched.includes(IBARAKI_OLD_URL));
  assert.equal(snapshot.newestReportDatetime, "2026-11-30T12:03:00+09:00");
  // 📌 取得に成功した本文だけが既読になる (失敗した石川はならない)
  assert.equal(source.seenCount, 2);
});

test("警報ブートストラップ: フィード自体の取得失敗は例外になる", async () => {
  const source = new JmaXmlSource({
    fetchText: async () => {
      throw new Error("feed down");
    },
  });
  await assert.rejects(() => source.pollLatestWarningSnapshot(LONG_FEED_URL), /feed down/);
});

// ------------------------------------------
// 🛡️ 構造の番人 (判断記録 37): 変換できない電文は既読にしない
// ------------------------------------------
test("JMA XML: 変換できない電文は既読にせず failures に残り、次回ポーリングで再試行する", async () => {
  // 📌 土砂電文の URL に、電文として解釈できない本文 (形式変更を
  // 模したもの) を返す。変換器が null を返すケース
  let body = "<html><body>format changed</body></html>";
  let fetches = 0;
  const feed = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>大雨警報・洪水警報</title><id>${SEDIMENT_URL}</id><updated>2026-11-22T14:28:57Z</updated><link href="${SEDIMENT_URL}"/></entry></feed>`;
  const source = new JmaXmlSource({
    fetchText: async (url) => {
      if (url === FEED_URL) return feed;
      if (url === SEDIMENT_URL) {
        fetches += 1;
        return body;
      }
      throw new Error(`unexpected fetch: ${url}`);
    },
  });
  const first = await source.pollFeed(FEED_URL);
  assert.equal(first.fetchedEntries, 1);
  assert.equal(first.failures.length, 1);
  assert.deepEqual(first.sedimentPrefs, []); // スナップショット対象に混ぜない
  assert.equal(source.seenCount, 0); // ❌ 既読にしない (永久欠落の防止)
  const second = await source.pollFeed(FEED_URL);
  assert.equal(fetches, 2); // 🔁 次回ポーリングで再取得される
  assert.equal(second.failures.length, 1);
  assert.equal(source.seenCount, 0);
  // 📌 本文が正しい形式に戻れば通常どおり取り込まれて既読になる
  body = fixtureText("jma-xml-vxww50-sediment.xml");
  const third = await source.pollFeed(FEED_URL);
  assert.equal(third.failures.length, 0);
  assert.deepEqual(third.sedimentPrefs, ["新潟県"]);
  assert.equal(source.seenCount, 1);
});

test("JMA XML: フィード自体が Atom フィードとして解釈できない場合は例外になる", async () => {
  const source = new JmaXmlSource({
    fetchText: async () => "<html><body>maintenance</body></html>",
  });
  await assert.rejects(() => source.pollFeed(FEED_URL), /Atom フィード/);
  assert.equal(source.seenCount, 0);
});

test("警報ブートストラップ: 変換できない電文は既読にせず、官署を failures に残す", async () => {
  const source = new JmaXmlSource({
    fetchText: async (url) => {
      if (url === LONG_FEED_URL) return longFeedXml([AKITA_URL]);
      if (url === AKITA_URL) return "<html><body>format changed</body></html>";
      throw new Error(`unexpected fetch: ${url}`);
    },
  });
  const snapshot = await source.pollLatestWarningSnapshot(LONG_FEED_URL);
  assert.deepEqual(snapshot.officeCodes, []);
  assert.equal(snapshot.failures.length, 1);
  assert.equal(snapshot.failures[0].officeCode, "050000");
  // ❌ 共有の既読集合を汚さない (定常ポーリングで再試行できる)
  assert.equal(source.seenCount, 0);
});

// ------------------------------------------
// 🚢🌤️ その他・定時フィードの新種別 (v0.2.0): 海上警報・
// 海上予報はその他フィード、天気予報・長期見通しは定時
// フィードに現れる。VPZU52 は対象外コードとして本文を
// 取得しないことも併せて固定する
// ------------------------------------------
test("JMA XML: その他・定時フィードの新種別が変換され、VPZU52 は取得しない", async () => {
  const OTHER_URL = "https://www.data.jma.go.jp/developer/xml/feed/other.xml";
  const REGULAR_URL = "https://www.data.jma.go.jp/developer/xml/feed/regular.xml";
  const zu54 = "https://www.data.jma.go.jp/developer/xml/data/20261202202501_0_VPZU54_010000.xml";
  const zu52 = "https://www.data.jma.go.jp/developer/xml/data/20261202202501_0_VPZU52_010000.xml";
  const cy51 = "https://www.data.jma.go.jp/developer/xml/data/20261202211006_0_VPCY51_420000.xml";
  const fd51 = "https://www.data.jma.go.jp/developer/xml/data/20261203014005_0_VPFD51_013000.xml";
  const fd60 = "https://www.data.jma.go.jp/developer/xml/data/20261203014115_0_VPFD60_015000.xml";
  const fd61 = "https://www.data.jma.go.jp/developer/xml/data/20261203014115_0_VPFD61_015000.xml";
  const bodies: Record<string, string> = {
    [zu54]: fixtureText("jma-xml-vpzu54-marine-warning.xml"),
    [cy51]: fixtureText("jma-xml-vpcy51-marine-forecast.xml"),
    [fd51]: fixtureText("jma-xml-vpfd51-forecast.xml"),
    [fd60]: fixtureText("jma-xml-vpfd60-outlook-possibility.xml"),
    [fd61]: fixtureText("jma-xml-vpfd61-outlook-possibility.xml"),
  };
  const feedOf = (urls: string[]): string =>
    `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${urls
      .map(
        (u) =>
          `<entry><title>電文</title><id>${u}</id><updated>2026-12-03T02:00:00Z</updated><link href="${u}"/></entry>`,
      )
      .join("")}</feed>`;
  const fetched: string[] = [];
  const source = new JmaXmlSource({
    fetchText: async (url) => {
      if (url === OTHER_URL) return feedOf([zu54, zu52, cy51]);
      if (url === REGULAR_URL) return feedOf([fd51, fd60, fd61]);
      fetched.push(url);
      const body = bodies[url];
      if (!body) throw new Error(`unexpected fetch: ${url}`);
      return body;
    },
  });
  const other = await source.pollFeed(OTHER_URL);
  assert.deepEqual(
    other.drafts.map((d) => d.kind),
    ["marine-warning", "marine-forecast"],
  );
  assert.equal(other.failures.length, 0);
  // 📌 VPZU52 (旧書式の並行配信) は分類で対象外のため本文を
  // 取得しない (fetchedEntries は対象コードの2件だけ)
  assert.equal(other.fetchedEntries, 2);
  assert.ok(!fetched.includes(zu52));
  const regular = await source.pollFeed(REGULAR_URL);
  assert.deepEqual(
    regular.drafts.map((d) => d.kind),
    ["forecast", "outlook", "outlook"],
  );
  // 📌 VPFD60 / VPFD61 は同官署・同時刻でも別イベントになる
  const outlookKeys = regular.drafts.filter((d) => d.kind === "outlook").map((d) => d.key);
  assert.equal(new Set(outlookKeys).size, 2);
  assert.equal(source.seenCount, 5);
});

// ------------------------------------------
// 🌊 潮位情報 (v0.3.0): その他フィードに VMCJ52 (平文) と
// VMCJ55 (構造化) が同一現象・同一 EventID・同一 Serial で
// 並行配信される。両方そろえば VMCJ55 を正として1件だけが
// 下書きになり、VMCJ52 しか無い場合は平文版が下書きになる
// ------------------------------------------
test("JMA XML: 潮位情報は VMCJ52/VMCJ55 のペアで VMCJ55 が正になり、単独の VMCJ52 は残る", async () => {
  const OTHER_URL = "https://www.data.jma.go.jp/developer/xml/feed/other.xml";
  const PAIR52_URL = "https://www.data.jma.go.jp/developer/xml/data/20261208074510_0_VMCJ52_300000.xml";
  const PAIR55_URL = "https://www.data.jma.go.jp/developer/xml/data/20261208074510_0_VMCJ55_300000.xml";
  const SOLO52_URL = "https://www.data.jma.go.jp/developer/xml/data/20261206142721_0_VMCJ52_300000.xml";
  const bodies: Record<string, string> = {
    [PAIR52_URL]: fixtureText("jma-xml-vmcj52-tide-info-wakayama.xml"),
    [PAIR55_URL]: fixtureText("jma-xml-vmcj55-tide-info-wakayama.xml"),
    // 📌 Serial 1 の平文版。同じ EventID の続報だが、同じ
    // Serial の構造化版が無いため落とされない
    [SOLO52_URL]: fixtureText("jma-xml-vmcj52-tide-info-wakayama-serial1.xml"),
  };
  const feed = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${[
    [PAIR52_URL, "2026-12-08T07:45:10Z"],
    [PAIR55_URL, "2026-12-08T07:45:10Z"],
    [SOLO52_URL, "2026-12-06T14:27:21Z"],
  ]
    .map(
      ([u, upd]) =>
        `<entry><title>府県潮位情報</title><id>${u}</id><updated>${upd}</updated><link href="${u}"/></entry>`,
    )
    .join("")}</feed>`;
  const source = new JmaXmlSource({
    fetchText: async (url) => {
      if (url === OTHER_URL) return feed;
      const body = bodies[url];
      if (!body) throw new Error(`unexpected fetch: ${url}`);
      return body;
    },
  });
  const result = await source.pollFeed(OTHER_URL);
  assert.equal(result.fetchedEntries, 3);
  assert.equal(result.failures.length, 0);
  // 📌 ペア分は VMCJ55 の1件に畳まれ、Serial 1 の平文版は
  // 別報として残る (どちらも同じ EventID のキー)
  const tide = result.drafts.filter((d) => d.kind === "tide-info");
  assert.equal(tide.length, 2);
  assert.deepEqual(
    tide.map((d) => (d.kind === "tide-info" ? `${d.code}:${d.serial}` : "")).sort(),
    ["VMCJ52:1", "VMCJ55:2"],
  );
  assert.ok(tide.every((d) => d.key === "tide-info:JPOE260064"));
  // 📌 落とされた VMCJ52 (Serial 2) も変換は成功しているため
  // 既読になる (再取得しない)
  assert.equal(source.seenCount, 3);
});

test("JMA XML: VXSE53 は遠地だけが quake になり、国内は対象外として既読になる", async () => {
  const EQVOL_URL = "https://www.data.jma.go.jp/developer/xml/feed/eqvol.xml";
  const DISTANT_URL = "https://www.data.jma.go.jp/developer/xml/data/20261130123300_0_VXSE53_010000.xml";
  const DOMESTIC_URL = "https://www.data.jma.go.jp/developer/xml/data/20261119064400_0_VXSE53_010000.xml";
  const bodies: Record<string, string> = {
    [DISTANT_URL]: "jma-xml-vxse53-distant-quake-1.xml",
    [DOMESTIC_URL]: "jma-xml-vxse53-quake.xml",
  };
  const source = new JmaXmlSource({
    fetchText: async (url) => {
      if (url === EQVOL_URL) return fixtureText("jma-xml-eqvol-feed.xml");
      const name = bodies[url];
      if (!name) throw new Error(`unexpected fetch: ${url}`);
      return fixtureText(name);
    },
  });
  const result = await source.pollFeed(EQVOL_URL);
  // 📌 VXSE53 は国内・遠地とも分類の対象 (本文を取得する)
  assert.equal(result.fetchedEntries, 2);
  assert.equal(result.failures.length, 0);
  // 🌍 下書きになるのは遠地の1件だけ (国内は P2P / DMDSS 経路の担当)
  assert.equal(result.drafts.length, 1);
  const d = result.drafts[0];
  assert.ok(d.kind === "quake");
  if (d.kind === "quake") {
    assert.equal(d.key, "551:2026/11/30 12:08:00|@51.6,177.0");
    assert.equal(d.telegramId, "20261130121430");
    assert.equal(d.foreign, true);
  }
  // 📌 国内電文は「意図的な対象外」として既読になる (再取得しない)
  assert.equal(source.seenCount, 2);
});
