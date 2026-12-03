// 🧪 契約テスト用 expected JSON の生成 (Python 版の契約テストが
// 参照する)。Node 版の変換器を実フィクスチャへ通し、出力を
// そのまま JSON 化して Python 版リポジトリへ置く
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import {
  parseForecastTelegram,
  parseMarineForecastTelegram,
  parseMarineWarningTelegram,
  parseOutlookTelegram,
} from "./dist/src/convert.js";

const fx = (n) => readFileSync(new URL(`./tests/fixtures/${n}`, import.meta.url), "utf-8");
const outDir = new URL("../aegis-lib-jma-xml-py/tests/fixtures/expected/", import.meta.url);
mkdirSync(outDir, { recursive: true });
const cases = [
  ["jma-xml-vpzu54-marine-warning.xml", "VPZU54", parseMarineWarningTelegram, "marine-warning-vpzu54.json"],
  ["jma-xml-vpcu51-marine-warning-nagasaki.xml", "VPCU51", parseMarineWarningTelegram, "marine-warning-vpcu51-nagasaki.json"],
  ["jma-xml-vpcu51-marine-warning-okinawa.xml", "VPCU51", parseMarineWarningTelegram, "marine-warning-vpcu51-okinawa.json"],
  ["jma-xml-vpcy51-marine-forecast.xml", "VPCY51", parseMarineForecastTelegram, "marine-forecast.json"],
  ["jma-xml-vpfd51-forecast.xml", "VPFD51", parseForecastTelegram, "forecast-daily.json"],
  ["jma-xml-vpfg50-forecast-overview.xml", "VPFG50", parseForecastTelegram, "forecast-overview.json"],
  ["jma-xml-vpfw50-forecast-weekly.xml", "VPFW50", parseForecastTelegram, "forecast-weekly.json"],
  ["jma-xml-vpfd60-outlook-possibility.xml", "VPFD60", parseOutlookTelegram, "outlook-possibility-fd60.json"],
  ["jma-xml-vpfd61-outlook-possibility.xml", "VPFD61", parseOutlookTelegram, "outlook-possibility-fd61.json"],
  ["jma-xml-vpfw60-outlook-possibility.xml", "VPFW60", parseOutlookTelegram, "outlook-possibility-fw60.json"],
  ["jma-xml-vpaw51-outlook-early-weather.xml", "VPAW51", parseOutlookTelegram, "outlook-early-weather.json"],
  ["jma-xml-vpzk50-outlook-seasonal.xml", "VPZK50", parseOutlookTelegram, "outlook-seasonal-zk50.json"],
  ["jma-xml-vpck50-outlook-seasonal.xml", "VPCK50", parseOutlookTelegram, "outlook-seasonal-ck50.json"],
  ["jma-xml-vpzk70-outlook-2week.xml", "VPZK70", parseOutlookTelegram, "outlook-2week-zk70.json"],
  ["jma-xml-vpck70-outlook-2week.xml", "VPCK70", parseOutlookTelegram, "outlook-2week-ck70.json"],
];
for (const [fixtureName, code, fn, outName] of cases) {
  const d = fn(fx(fixtureName), code);
  if (!d) throw new Error(`conversion returned null: ${fixtureName}`);
  writeFileSync(new URL(outName, outDir), JSON.stringify(d, null, 2) + "\n", "utf-8");
  console.log("wrote", outName);
}
