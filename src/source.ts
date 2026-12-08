// ==========================================
// 🌐 気象庁防災情報XML (PULL型) の取り込み
// ==========================================
// 📌 ハブの sources/jma-xml.ts から分離 (SPLIT-PLAN Stage 5)
// 📌 気象庁が公開する Atom フィード (随時 / 地震火山 / 定時 /
// その他) をポーリングし、
// 未読 entry の本文を取得して Phase 3 の変換器 (convert/jma-xml.ts) で
// 共通フォーマットの下書きへ変換する。本ファイルはフィード取得と
// 既読管理 (状態持ち部品) を担う。
// ⚠️ 既読管理は必須: 気象庁の運用指針では同一 URL への 1日 10GB 超の
// ダウンロードで IP 遮断されるため、entry の <id> で既読を管理し、
// 取得済み電文の本文は二度と取得しない。本文取得に失敗した entry は
// 既読にせず、次回ポーリングで再試行する。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { USER_AGENT } from "aegis-lib-core";
import { parseTelegramParts } from "./telegram.js";
import {
  classifyDataCode,
  dedupeTideInfoDrafts,
  extractOfficeCode,
  parseDistantQuakeTelegram,
  parseFeedEntries,
  parseFloodTelegram,
  parseForecastTelegram,
  parseLinearRainTelegram,
  parseMarineForecastTelegram,
  parseMarineWarningTelegram,
  parseOutlookTelegram,
  parseQuakeAdvisoryTelegram,
  parseTideInfoTelegram,
  parseWeatherInfoTelegram,
  parseRecordRainTelegram,
  parseSedimentTelegram,
  parseTornadoTelegram,
  parseVolcanoTelegram,
  parseWarningTelegram,
  type FeedEntry,
} from "./convert.js";
import type { JmaXmlDraft, SedimentDraft, WarningDraft } from "./types.js";

// 🌐 フィード URL (高頻度版。長期版 *_l は初回取り込みの取りこぼし
// 防止に使えるが、火山の降灰予報だけで数百件あり一斉取得の負荷が
// 大きいため、定常ポーリングでは使わない。例外は警報の初期
// スナップショット: 全58官署の最新 VPWW53 を一括取得するために
// extra_l を起動時にだけ使う (pollLatestWarningSnapshot、判断記録 18)
export const JMA_XML_EXTRA_FEED_URL = "https://www.data.jma.go.jp/developer/xml/feed/extra.xml";
export const JMA_XML_EQVOL_FEED_URL = "https://www.data.jma.go.jp/developer/xml/feed/eqvol.xml";
export const JMA_XML_EXTRA_L_FEED_URL = "https://www.data.jma.go.jp/developer/xml/feed/extra_l.xml";
// 🌐 定時フィード (天気予報・長期見通しの発表官署別電文) と
// その他フィード (海上警報・海上予報)。v0.2.0 で追加した
// 4種別はこの2フィードにしか現れない (2026-12-03 に4フィード
// (随時 / 地震火山 / 定時 / その他) を実地確認)
export const JMA_XML_REGULAR_FEED_URL = "https://www.data.jma.go.jp/developer/xml/feed/regular.xml";
export const JMA_XML_OTHER_FEED_URL = "https://www.data.jma.go.jp/developer/xml/feed/other.xml";

// ------------------------------------------
// 📚 既読管理 (entry ID の永続化)
// ------------------------------------------
// 📌 既読集合はメモリ + ファイル (dataFile と同じディレクトリの
// jma-xml-seen.json) に保持する。上限を超えたら古いものから落とす
// (フィードは直近分しか保持しないため、古い ID が再び現れることは
// 実質ない)。保存は store.ts と同じく tmp + rename の原子的書き込み
export const SEEN_LIMIT_DEFAULT = 5000;

// 📚 既読集合 (順序つき。上限で古いものから落とす)
export class JmaXmlSeenStore {
  // 📚 既読 ID の列 (古い順)。上限管理に使う
  private ids: string[] = [];
  // 🔍 既読判定用の集合
  private readonly set = new Set<string>();
  private readonly filePath?: string;
  private readonly limit: number;

  constructor(filePath?: string, limit: number = SEEN_LIMIT_DEFAULT) {
    this.filePath = filePath;
    this.limit = Math.max(100, limit);
  }

  // 💾 ファイルから復元する。壊れたファイルは空として扱い、起動を止めない
  load(): void {
    if (!this.filePath) return;
    try {
      const arr = JSON.parse(readFileSync(this.filePath, "utf8")) as unknown;
      if (!Array.isArray(arr)) return;
      for (const v of arr) {
        if (typeof v === "string" && v) this.addInternal(v);
      }
    } catch {
      // ⚠️ ファイルが無いのは初回起動として正常。壊れている場合も
      // 空から始める (再取得は上限つきフィードの範囲に限られる)
    }
  }

  // 🔍 既読かどうか
  has(id: string): boolean {
    return this.set.has(id);
  }

  // 🔢 現在の既読件数
  get size(): number {
    return this.set.size;
  }

  // 📌 既読として記録し、上限を超えた分は古いものから落とす
  markSeen(id: string): void {
    this.addInternal(id);
  }

  // 📌 既読へ追加する (重複は無視し、上限を超えたら古い順に落とす)
  private addInternal(id: string): void {
    if (this.set.has(id)) return;
    this.set.add(id);
    this.ids.push(id);
    while (this.ids.length > this.limit) {
      const old = this.ids.shift()!;
      this.set.delete(old);
    }
  }

  // 💾 現在の既読集合をファイルへ書く。失敗しても取り込みは止めない
  save(): void {
    if (!this.filePath) return;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.ids), "utf8");
      renameSync(tmp, this.filePath);
    } catch {
      // ⚠️ 永続化に失敗してもメモリ上の既読は効くため、次回保存で回復する
    }
  }
}

// ------------------------------------------
// 🔄 取得ヘルパー (jma.ts と同じ作法: User-Agent + 15秒タイムアウト)
// ------------------------------------------
async function fetchTextDefault(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`気象庁が ${res.status} を返しました (${url})`);
  return res.text();
}

// ------------------------------------------
// 📡 JMA XML ソース (状態を持つサービスクラス)
// ------------------------------------------
// 📌 既読集合を保持し、フィード1回分のポーリングで「新規 entry の本文を
// 取得 → 分類 → 変換」までを行う。イベント型のドメインは drafts に、
// 土砂災害警戒情報は完全集合型のため sedimentDrafts + 取得に成功した
// 都道府県 (スコープ) を分けて返し、ハブが store.applySedimentSnapshot
// へ渡す。警報・注意報も完全集合型 (1電文 = 1官署の全区域) のため
// warningDrafts + 取得に成功した官署を分けて返し、ハブが
// store.applyWarningSnapshot へ渡す。既読化は変換の後で行う
// (判断記録 37): 変換できた電文と、共通部が読める意図的な対象外
// 電文 (定常の気象解説情報など) だけを既読にし、変換できない電文は
// 既読にせず次回ポーリングで再試行する
export interface JmaXmlPollResult {
  // 📥 イベント型ドメインの下書き (flood / tornado / record-rain /
  // linear-rain / volcano / quake-advisory / weather-info /
  // tide-info / marine-warning / marine-forecast / forecast /
  // outlook / quake (遠地地震に関する情報))
  drafts: JmaXmlDraft[];
  // 🏔️ 土砂災害警戒情報の有効集合の下書き
  sedimentDrafts: SedimentDraft[];
  // 🏔️ 土砂: 取得・変換に成功した電文があった都道府県 (差分のスコープ)
  sedimentPrefs: string[];
  // ⚠️ 警報・注意報の有効集合の下書き
  warningDrafts: WarningDraft[];
  // ⚠️ 警報: 取得・変換に成功した電文があった官署 (差分のスコープ)
  warningOfficeCodes: string[];
  // ⚠️ 警報: この回に変換できた警報電文のうち最新の発表日時。
  // 全解除の電文 (下書き0件) も含む、鮮度判定の軸。無ければ null
  warningNewestReportDatetime: string | null;
  // 🔢 本文取得を試みた新規 entry 数
  fetchedEntries: number;
  // ❌ 本文取得・変換に失敗した entry (既読にしていないため再試行される)
  failures: { entryId: string; message: string }[];
}

// 📦 警報の初期スナップショット (長期フィードから全官署の最新電文を
// 集めたもの。ハブが起動時に store.applyWarningSnapshot へ渡す)
export interface LatestWarningSnapshot {
  // 📥 有効な区域の下書き一覧 (全官署分)
  drafts: WarningDraft[];
  // ✅ 本文の取得・変換に成功した官署コード (差分計算の範囲になる)
  officeCodes: string[];
  // 🕐 集めた電文のうち最新の発表日時 (全解除のみの官署も含む)
  newestReportDatetime: string | null;
  // ❌ 取得・変換に失敗した官署と理由 (その官署は前回状態を保持する)
  failures: { officeCode: string; message: string }[];
}

// 📦 JMA XML ソースの生成オプション
export interface JmaXmlSourceOptions {
  // 💾 既読ファイルのパス (省略時はメモリのみ)
  seenFilePath?: string;
  // 📚 既読集合の上限
  seenLimit?: number;
  // 🧪 テスト用に取得関数を差し替え可能にする
  fetchText?: (url: string) => Promise<string>;
}

// 🔀 電文変換の帰結 (既読化の判断に使う。判断記録 37)
type ConvertOutcome = "converted" | "ignored" | "failed";

// 🔍 電文の共通部 (発表日時・発表官署) が読めるかどうか。気象情報
// 電文の振り分けで「意図的な対象外」と「形式異常」を区別する軸
function telegramCommonReadable(xml: string): boolean {
  const t = parseTelegramParts(xml);
  return !!t && !!t.reportDateTime && (!!t.publishingOffice || !!t.editorialOffice);
}

// 📦 空のポーリング結果 (pollAll の統合の初期値)
const emptyPollResult = (): JmaXmlPollResult => ({
  drafts: [],
  sedimentDrafts: [],
  sedimentPrefs: [],
  warningDrafts: [],
  warningOfficeCodes: [],
  warningNewestReportDatetime: null,
  fetchedEntries: 0,
  failures: [],
});

// 📡 気象庁防災情報XML のソース (既読集合の状態を持つ)
export class JmaXmlSource {
  // 📚 既読管理 (永続化つき)
  private readonly seen: JmaXmlSeenStore;
  private readonly fetchText: (url: string) => Promise<string>;

  constructor(options: JmaXmlSourceOptions = {}) {
    this.seen = new JmaXmlSeenStore(options.seenFilePath, options.seenLimit);
    this.seen.load();
    this.fetchText = options.fetchText ?? fetchTextDefault;
  }

  // 📚 現在の既読件数 (テスト・状態確認用)
  get seenCount(): number {
    return this.seen.size;
  }

  // 🔄 フィード1つをポーリングする。フィード自体の取得に失敗した場合は
  // 例外を投げ、呼び出し側 (ハブ) が健康状態へ記録する。本文の取得に
  // 失敗した entry は既読にせず failures に記録する
  async pollFeed(feedUrl: string): Promise<JmaXmlPollResult> {
    const feedXml = await this.fetchText(feedUrl);
    const entries = parseFeedEntries(feedXml);
    const result = emptyPollResult();
    // 📌 対象コードの未読 entry だけを、古い順に処理する。同一発表の
    // 続報 (例: 竜巻の VPHW50 → VPHW51) は新しい方が後に勝つ必要が
    // あるため、フィードの新しい順ではなく発表順に取り込む
    const targets = entries
      .filter((e) => classifyDataCode(e.code) !== null && !this.seen.has(e.id))
      .sort((a, b) => (a.updated < b.updated ? -1 : a.updated > b.updated ? 1 : 0));
    let seenChanged = false;
    for (const entry of targets) {
      result.fetchedEntries += 1;
      let xml: string;
      try {
        xml = await this.fetchText(entry.url);
      } catch (err) {
        // ❌ 本文取得に失敗した entry は既読にしない (次回再試行する)
        result.failures.push({
          entryId: entry.id,
          message: err instanceof Error ? err.message : String(err),
        });
        continue;
      }
      // 🔀 変換に成功してから既読にする (判断記録 37)。以前は本文が
      // 取れた時点で既読にしていたため、形式変更で変換が null に
      // なった電文が再試行されず永久に欠落していた。変換できない
      // 電文は既読にせず failures に記録し、次回ポーリングで再試行
      // する。対象外と確定した電文 (定常の気象解説情報など、共通部
      // は読めるが下書きを作らないもの) だけは既読にする
      let outcome: ConvertOutcome;
      try {
        outcome = this.convertInto(entry, xml, result);
      } catch (err) {
        result.failures.push({
          entryId: entry.id,
          message: err instanceof Error ? err.message : String(err),
        });
        continue;
      }
      if (outcome === "failed") {
        result.failures.push({
          entryId: entry.id,
          message: "電文を変換できませんでした (形式変更の疑い)",
        });
        continue;
      }
      this.seen.markSeen(entry.id);
      seenChanged = true;
    }
    // 🌊 潮位情報の並行配信 (VMCJ52 平文 / VMCJ55 構造化) が
    // 両方そろった場合は VMCJ55 を正として VMCJ52 を落とす
    // (DESIGN.md §3.14)。落とした VMCJ52 も変換自体は成功して
    // いるため、上の既読化はそのまま (再取得はしない)
    result.drafts = dedupeTideInfoDrafts(result.drafts);
    if (seenChanged) this.seen.save();
    return result;
  }

  // 🔄 複数フィードをポーリングして結果を統合する。1フィードの取得
  // 失敗は全体を止めず、呼び出し側が健康状態をフィード別に持つため、
  // ハブは通常 pollFeed をフィードごとに呼ぶ。こちらはテスト等の
  // 一括用途
  async pollAll(feedUrls: string[]): Promise<JmaXmlPollResult> {
    const merged = emptyPollResult();
    for (const url of feedUrls) {
      const r = await this.pollFeed(url);
      merged.drafts.push(...r.drafts);
      merged.sedimentDrafts.push(...r.sedimentDrafts);
      for (const p of r.sedimentPrefs) {
        if (!merged.sedimentPrefs.includes(p)) merged.sedimentPrefs.push(p);
      }
      merged.warningDrafts.push(...r.warningDrafts);
      for (const o of r.warningOfficeCodes) {
        if (!merged.warningOfficeCodes.includes(o)) merged.warningOfficeCodes.push(o);
      }
      if (
        r.warningNewestReportDatetime &&
        (!merged.warningNewestReportDatetime ||
          r.warningNewestReportDatetime > merged.warningNewestReportDatetime)
      ) {
        merged.warningNewestReportDatetime = r.warningNewestReportDatetime;
      }
      merged.fetchedEntries += r.fetchedEntries;
      merged.failures.push(...r.failures);
    }
    return merged;
  }

  // 🔀 取得済み電文を分類に応じて変換し、結果へ振り分ける。戻り値は
  // 既読化の判断 (判断記録 37):
  // - "converted": 変換できた (下書き0件の全解除電文も含む)
  // - "ignored": 共通部は読めるが意図的に対象外の電文 (定常の気象
  //   解説情報など)。既読にしてよい
  // - "failed": 変換器が必須構造を読めなかった。形式変更の疑いが
  //   あるため既読にせず、次回ポーリングで再試行する
  private convertInto(entry: FeedEntry, xml: string, result: JmaXmlPollResult): ConvertOutcome {
    const cls = classifyDataCode(entry.code);
    switch (cls) {
      case "flood": {
        const d = parseFloodTelegram(xml);
        if (!d) return "failed";
        result.drafts.push(d);
        return "converted";
      }
      case "sediment": {
        const s = parseSedimentTelegram(xml);
        if (!s) return "failed";
        result.sedimentDrafts.push(...s.drafts);
        if (!result.sedimentPrefs.includes(s.prefName)) result.sedimentPrefs.push(s.prefName);
        return "converted";
      }
      case "tornado": {
        const d = parseTornadoTelegram(xml, entry.code);
        if (!d) return "failed";
        result.drafts.push(d);
        return "converted";
      }
      case "record-rain": {
        const d = parseRecordRainTelegram(xml);
        if (!d) return "failed";
        result.drafts.push(d);
        return "converted";
      }
      case "linear-rain-candidate": {
        // 📌 顕著な大雨に関する情報は linear-rain が優先する
        // (従来どおり)。残りの気象情報は weather-info として取り
        // 込む。どちらにもならないもの (定常の気象解説情報) は
        // 下書きを作らない意図的な対象外のため "ignored" とする。
        // ただし共通部 (発表日時・発表官署) すら読めない電文は
        // 形式異常として "failed" にし、再試行させる
        const linear = parseLinearRainTelegram(xml);
        if (linear) {
          result.drafts.push(linear);
          return "converted";
        }
        const weather = parseWeatherInfoTelegram(xml);
        if (weather) {
          result.drafts.push(weather);
          return "converted";
        }
        return telegramCommonReadable(xml) ? "ignored" : "failed";
      }
      case "volcano": {
        const d = parseVolcanoTelegram(xml, entry.code);
        if (!d) return "failed";
        result.drafts.push(d);
        return "converted";
      }
      case "quake-advisory": {
        const d = parseQuakeAdvisoryTelegram(xml, entry.code);
        if (!d) return "failed";
        result.drafts.push(d);
        return "converted";
      }
      case "tide-info": {
        const d = parseTideInfoTelegram(xml, entry.code);
        if (!d) return "failed";
        result.drafts.push(d);
        return "converted";
      }
      case "distant-quake": {
        const d = parseDistantQuakeTelegram(xml);
        if (d) {
          result.drafts.push(d);
          return "converted";
        }
        // 📌 VXSE53 は国内の震源・震度に関する情報と共通コード。
        // Head 標題が遠地でない電文は意図的な対象外 (国内地震は
        // P2P / DMDSS 経路が担う) のため既読にする。遠地電文
        // なのに変換できない場合と、共通部すら読めない電文は
        // 形式異常として既読にせず再試行させる (判断記録 3.13)
        const t = parseTelegramParts(xml);
        if (t && t.headTitle !== "遠地地震に関する情報" && telegramCommonReadable(xml)) {
          return "ignored";
        }
        return "failed";
      }
      case "marine-warning": {
        const d = parseMarineWarningTelegram(xml, entry.code);
        if (!d) return "failed";
        result.drafts.push(d);
        return "converted";
      }
      case "marine-forecast": {
        const d = parseMarineForecastTelegram(xml, entry.code);
        if (!d) return "failed";
        result.drafts.push(d);
        return "converted";
      }
      case "forecast": {
        const d = parseForecastTelegram(xml, entry.code);
        if (!d) return "failed";
        result.drafts.push(d);
        return "converted";
      }
      case "outlook": {
        const d = parseOutlookTelegram(xml, entry.code);
        if (!d) return "failed";
        result.drafts.push(d);
        return "converted";
      }
      case "warning": {
        // 🏢 官署コードは電文本文に無いため、ファイル名末尾から取る。
        // 取れない場合はファイル名形式の変更として失敗にする
        const officeCode = extractOfficeCode(entry.url);
        if (!officeCode) return "failed";
        const w = parseWarningTelegram(xml, officeCode);
        if (!w) return "failed";
        result.warningDrafts.push(...w.drafts);
        if (!result.warningOfficeCodes.includes(w.officeCode)) {
          result.warningOfficeCodes.push(w.officeCode);
        }
        if (
          !result.warningNewestReportDatetime ||
          w.reportDatetime > result.warningNewestReportDatetime
        ) {
          result.warningNewestReportDatetime = w.reportDatetime;
        }
        return "converted";
      }
      default:
        return "ignored";
    }
  }

  // ⚠️ 警報の初期スナップショット: 長期フィード (extra_l) から全官署の
  // 最新 VPWW53 を1件ずつ集め、官署ごとの完全集合として返す。ハブは
  // 起動時にこれを store.applyWarningSnapshot へ渡し、保持状態を最新の
  // 電文集合へそろえる (判断記録 18)。フィード自体の取得に失敗した
  // 場合は例外を投げ、呼び出し側が再試行する。個別の本文取得・変換の
  // 失敗はその官署だけを failures に記録し、スコープから外す
  async pollLatestWarningSnapshot(
    feedUrl: string = JMA_XML_EXTRA_L_FEED_URL,
    concurrency = 8,
  ): Promise<LatestWarningSnapshot> {
    const feedXml = await this.fetchText(feedUrl);
    // 🏢 官署ごとに最新の1件だけを選ぶ (ファイル名先頭の発表日時で比較)
    const latest = new Map<string, FeedEntry>();
    for (const entry of parseFeedEntries(feedXml)) {
      if (entry.code !== "VPWW53") continue;
      const officeCode = extractOfficeCode(entry.url);
      if (!officeCode) continue;
      const prev = latest.get(officeCode);
      if (!prev || entry.url > prev.url) latest.set(officeCode, entry);
    }
    const targets = [...latest.entries()];
    const drafts: WarningDraft[] = [];
    const officeCodes: string[] = [];
    const failures: { officeCode: string; message: string }[] = [];
    let newestReportDatetime: string | null = null;
    let seenChanged = false;
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < targets.length) {
        const [officeCode, entry] = targets[next++];
        try {
          const xml = await this.fetchText(entry.url);
          const w = parseWarningTelegram(xml, officeCode);
          if (!w) {
            // ❌ 変換できない電文は既読にしない (判断記録 37)。定常
            // ポーリング側で再試行され、形式変更が欠落に化けない
            failures.push({ officeCode, message: "警報電文を変換できませんでした" });
            continue;
          }
          // ✅ 定常ポーリングと同じく、変換できてから既読にする
          this.seen.markSeen(entry.id);
          seenChanged = true;
          drafts.push(...w.drafts);
          officeCodes.push(officeCode);
          if (!newestReportDatetime || w.reportDatetime > newestReportDatetime) {
            newestReportDatetime = w.reportDatetime;
          }
        } catch (err) {
          failures.push({
            officeCode,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.max(1, Math.min(concurrency, targets.length)) }, () => worker()),
    );
    if (seenChanged) this.seen.save();
    return { drafts, officeCodes, newestReportDatetime, failures };
  }
}
