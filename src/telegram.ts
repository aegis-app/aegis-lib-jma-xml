// ==========================================
// 📄 気象庁電文 (Report) の共通部
// ==========================================
// 📌 気象庁電文は Control (伝送情報) / Head (見出し) / Body (本文) の
// 3部構成で全ドメイン共通。Headline の Information は type 属性ごとに
// Item (Kind + Areas) を持ち、ドメインごとの対象・種別はここから取る
// 📌 本モジュールが電文共通部の正 (SPLIT-PLAN §6)。aegis-lib-dmdss は
// Stage 4 時点の複製を保持しているため、挙動を変える場合は両者の
// 一致を確認すること (汎用 XML パーサ自体は aegis-lib-core が正)
import {
  childOf,
  childText,
  descendants,
  joinTexts,
  parseXml,
  type XmlNode,
} from "aegis-lib-core";

// 📢 Headline の Information 1件分の Item
export interface HeadlineItem {
  kindName: string;
  kindCode: string;
  kindCondition: string;
  kindStatus: string;
  areas: { name: string; code: string }[];
}

// 📢 Headline の Information (type 属性つき)
export interface HeadlineInfo {
  type: string;
  items: HeadlineItem[];
}

// 📄 電文を共通部へ分解した結果
export interface TelegramParts {
  root: XmlNode;
  controlTitle: string;
  editorialOffice: string;
  publishingOffice: string;
  headTitle: string;
  reportDateTime: string;
  // 🕐 対象時刻 (Head/TargetDateTime)。予報系電文 (府県天気予報・
  // 海上予報・季節予報など) が持ち、警報系は発表日時と同値か
  // 欠落する。欠落・空は null
  targetDateTime: string | null;
  validDateTime: string | null;
  infoType: string;
  headlineText: string;
  headlineInfos: HeadlineInfo[];
  body: XmlNode | null;
}

// 📄 電文 XML を共通部へ分解する。Report でなければ null
export function parseTelegramParts(xml: string): TelegramParts | null {
  const root = parseXml(xml);
  if (!root || root.name !== "Report") return null;
  const control = childOf(root, "Control");
  const head = childOf(root, "Head");
  if (!control || !head) return null;
  const headline = childOf(head, "Headline");
  const headlineInfos: HeadlineInfo[] = [];
  if (headline) {
    for (const info of headline.children.filter((c) => c.name === "Information")) {
      const items: HeadlineItem[] = [];
      for (const item of info.children.filter((c) => c.name === "Item")) {
        const kind = childOf(item, "Kind");
        const areasNode = childOf(item, "Areas");
        const areas = areasNode
          ? areasNode.children
              .filter((c) => c.name === "Area")
              .map((a) => ({ name: childText(a, "Name"), code: childText(a, "Code") }))
              .filter((a) => a.name)
          : [];
        items.push({
          kindName: kind ? childText(kind, "Name") : "",
          kindCode: kind ? childText(kind, "Code") : "",
          kindCondition: kind ? childText(kind, "Condition") : "",
          kindStatus: kind ? childText(kind, "Status") : "",
          areas,
        });
      }
      headlineInfos.push({ type: info.attrs.type ?? "", items });
    }
  }
  const valid = childText(head, "ValidDateTime");
  const target = childText(head, "TargetDateTime");
  return {
    root,
    controlTitle: childText(control, "Title"),
    editorialOffice: childText(control, "EditorialOffice"),
    publishingOffice: childText(control, "PublishingOffice"),
    headTitle: childText(head, "Title"),
    reportDateTime: childText(head, "ReportDateTime"),
    targetDateTime: target || null,
    validDateTime: valid || null,
    infoType: childText(head, "InfoType"),
    headlineText: headline ? childText(headline, "Text") : "",
    headlineInfos,
    body: childOf(root, "Body") ?? null,
  };
}

// 📝 Body 内の Text 要素を本文として連結する (気象系 Body の共通形)
export function bodyTextOf(body: XmlNode | null): string {
  if (!body) return "";
  return joinTexts(descendants(body, "Text"));
}
