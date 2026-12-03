// ==========================================
// 🧪 テスト: 警報の共通表 (官署コード表・警報コード表・重要度)
// ==========================================
// 📌 ハブの tests/convert-jma.test.ts のうち、台風変換 (aegis-lib-
// jma-typhoon へ分離済み) を除く共通表の検証を分離したもの。
// 警報・注意報の電文変換は convert.test.ts 側で扱う
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  JMA_WARNING_CODES,
  OFFICE_PREF_NAMES,
  warningSeverity,
} from "../src/tables.js";

describe("office codes", () => {
  test("all 58 codes reverse-map to prefecture names", () => {
    assert.equal(OFFICE_PREF_NAMES.size, 58);
    assert.equal(OFFICE_PREF_NAMES.get("130000"), "東京都");
    assert.equal(OFFICE_PREF_NAMES.get("011000"), "北海道");
    assert.equal(OFFICE_PREF_NAMES.get("460040"), "鹿児島県");
    assert.equal(OFFICE_PREF_NAMES.get("474000"), "沖縄県");
  });
});

describe("warning severity", () => {
  test("special warning = 4 / warning = 3 / advisory = 2", () => {
    assert.equal(warningSeverity("33", "大雨特別警報"), 4);
    assert.equal(warningSeverity("03", "大雨警報"), 3);
    assert.equal(warningSeverity("14", "雷注意報"), 2);
    // 📌 コード表に無いコードは名称の末尾で判定する (「その他の警報・注意報」は注意報側)
    assert.equal(warningSeverity("99", "その他の警報・注意報（コード99）"), 2);
  });

  test("the code table covers the classic warning kinds used by VPWW53", () => {
    // 📌 VPWW53 の種別コードは旧 bosai 警報 JSON と同じ空間 (判断記録 18)
    assert.equal(JMA_WARNING_CODES["10"], "大雨注意報");
    assert.equal(JMA_WARNING_CODES["07"], "波浪警報");
    assert.equal(JMA_WARNING_CODES["33"], "大雨特別警報");
  });
});

