// Design Ref: DESIGN.md §4.2 — 한글 서류 글자에서 대조 항목을 뽑는다. (PLAN 7번)
// 양식 (2026-11-06 사용자가 준 실제 양식): 「위임장」 + 「확정채권 및 근저당권 양도증서」 (한국자산관리공사 양수 건)
//   부동산의 표시: "1. 1동의 건물의 표시" 아래 "소재 지번" 줄, 전유부분 "건물의 번호 : …", "구조 및 면적 : … 80㎡"
//   이전할 근저당권: "2020년03월13일 접수 제14475호 순위 제3번으로 등기한 근저당권설정등기, …" (1~2건)
//                    "(채권최고액 : 금 504,000,000원)" — 여러 건이면 합계 (2026-11-06 사용자 확인)
//   채권 양도인: "삼성화재해상보험주식회사 (110111-0005078)" — 등기부의 근저당권자. 번호는 앞 6자리만 읽는다.
//   채무자: 「채 무 자」 칸 다음 줄
// 한글 서류에 없는 소유자·양수인·이전등기 접수번호·날짜는 읽지 않는다 (2026-11-06 사용자 결정).
// 찾지 못한 항목은 추측하지 않고 null(읽지 못함).

import type { DocumentFields, ExtractedValue, MortgageEntry, PropertyEntry } from "@/types/verification";
import { extractSiteAddress, extractSiteAddressFromLines, findAddresses, findLocationChains, type SiteAddress } from "./siteAddress";

const read = (value: string | undefined | null): ExtractedValue => ({ value: value ?? null });

/** 칸 이름 비교용: 번호·괄호·띄어쓰기를 뗀다 ("【부동산의 표시】" → "부동산의표시", "채    무     자" → "채무자") */
const labelOf = (p: string) => p.replace(/^[①-⑳]\s*/u, "").replace(/[【】\s]/g, "");

/** 이름 칸: 쉼표로 여러 명. 찾지 못했으면 「읽지 못함」 1개 (빈 목록이면 "한글 서류에 없음"으로 단정되기 때문) */
const splitNames = (s: string | undefined | null): ExtractedValue[] => {
  const names = (s ?? "").split(/\s*,\s*/).map((n) => n.trim()).filter(Boolean).map((n) => read(n));
  return names.length ? names : [read(null)];
};

const UNREAD_PROPERTY = (): PropertyEntry => ({ location: read(null), lotNumber: read(null), unitNumber: read(null), area: read(null) });
const UNREAD_MORTGAGE = (): MortgageEntry => ({ receiptNumber: read(null), registrationDate: read(null), rank: read(null) });

/**
 * 한글 서류의 주소 칸 값. 소재지 주소는 등기부와 같은 추출기(siteAddress.ts)로 읽으므로
 * 「1.」·「소재지 :」 같은 앞 접두어가 값에 섞이지 않는다 (2026-12-03).
 * 도로명으로만 적힌 신청서는 도로명 부분을 소재지로, 번호를 지번으로 본다 (등기부의 같은 도로명과 맞춘다).
 */
const addressOf = (site: SiteAddress): { location: string | null; lotNumber: string | null } => ({
  location: site.location ?? site.roadLocation,
  lotNumber: site.lotNumber ?? site.roadNumber,
});

/** 주소가 들어 있을 수 있는 줄인지 (도로명주소 표시줄·건물 번호줄은 주소가 아니다) */
const isAddressLine = (l: string) => !/^\s*\[?\s*도로명\s*주소\s*\]/u.test(l) && !/건물의\s*번호\s*:/u.test(l);

/**
 * 여러 줄에서 소재지·지번. 지번이 다음 줄로 넘어가 번호 없이 소재지만 읽힌 줄도 살린다
 * (한글 서류는 칸이 좁아 주소가 두 줄로 감기는 일이 있다).
 */
function siteOfLines(lines: string[], maxWindow = 2): { location: string | null; lotNumber: string | null } {
  const numbered = addressOf(extractSiteAddressFromLines(lines, maxWindow));
  if (numbered.location) return numbered;
  const chain = findLocationChains(lines.join("  ")).find((c) => !/(?:로|길)$/u.test(c.chain.replace(/\s+/gu, "")));
  return { location: chain?.chain ?? null, lotNumber: null };
}

/** 이 양식의 칸 이름들 (빈 양식에서 다음 칸 이름을 값으로 잘못 읽지 않도록) */
const LABELS = new Set(["채권양도인", "채권양수인", "채무자", "이전할근저당권", "부동산의표시", "등기원인과그연월일", "등기의목적"]);

/** 칸 이름 줄 다음의 첫 글자 줄. 그 줄이 다른 칸 이름이면 값이 비어 있는 것 */
function nextFilled(paras: string[], from: number): string | undefined {
  for (let i = from + 1; i < paras.length; i++) {
    if (!paras[i]) continue;
    return LABELS.has(labelOf(paras[i])) ? undefined : paras[i];
  }
  return undefined;
}

/**
 * 부동산의 표시: "1. 1동의 건물의 표시"마다 부동산 하나.
 * 위임장과 양도증서에 같은 내용이 두 번 나오므로, 위임장(앞쪽) 것을 쓰고 양도증서 쪽은 건너뛴다.
 */
function parseProperties(paras: string[]): PropertyEntry[] {
  const end = paras.findIndex((p) => /^등기원인과/.test(labelOf(p)));
  const area = end === -1 ? paras : paras.slice(0, end);
  // 집합건물은 "1. 1동의 건물의 표시", 일반건물·토지는 "1. 건물" / "2. 토지" (2026-11-09 실제 서류)
  const starts = area.map((p, i) => (/^(\d+\.\s*)?(1동의\s*건물의\s*표시|건\s*물|토\s*지)$/.test(p) ? i : -1)).filter((i) => i >= 0);
  return starts.map((s, n) => {
    const block = area.slice(s + 1, starts[n + 1] ?? area.length).filter(Boolean);
    const plain = /(건\s*물|토\s*지)$/.exec(area[s]);
    if (plain) return parsePlainProperty(/토/.test(plain[1]) ? "land" : "building", block);
    // 첫 줄: "경기도 성남시 분당구 서현동 255-1" → 소재지 / 지번 (도로명·읍·면·산 지번·무띄어쓰기도 읽는다)
    const site = siteOfLines(block.filter(isAddressLine).slice(0, 4));
    // "1. 건물의 번호 : 제8층 제씨-809호[고유번호:…]" → "제8층 제씨-809호"
    const unitLine = block.find((l) => /건물의\s*번호\s*:/.test(l));
    const unit = unitLine?.replace(/^.*건물의\s*번호\s*:\s*/, "").replace(/\[.*$/, "").trim();
    // "구조 및 면적 : 철근콘크리트구조 80㎡" → "80㎡" (대지권 토지 면적은 쓰지 않는다)
    // 면적이 구조 다음 줄로 넘어가 있기도 하다 (2026-11-09 실제 서류: "구조 및 면적 : 철근콘크리트구조" / "114.62㎡")
    const AREA_RE = /([\d.,]+\s*(?:㎡|m²|m2|제곱미터))\s*$/;
    const ai = block.findIndex((l) => /구조\s*및\s*면적\s*:/.test(l));
    const areaValue = ai === -1 ? undefined : (AREA_RE.exec(block[ai]) ?? (/^[\d.,]+\s*(?:㎡|m²|m2|제곱미터)$/.test(block[ai + 1] ?? "") ? AREA_RE.exec(block[ai + 1]) : null))?.[1];
    return {
      location: read(site.location),
      lotNumber: read(site.lotNumber),
      unitNumber: read(unit || null),
      area: read(areaValue),
    };
  });
}

const PLAIN_AREA = "[\\d.,]+\\s*(?:㎡|m²|m2|제곱미터)";

/**
 * 일반건물·토지 (2026-11-09 실제 서류 모양):
 *   건물: "고유번호[…]" / "서울특별시 ○구 ○동 123-4" / 건물 이름 / [도로명주소]… / 구조 줄 / "1층 51.36㎡" … (층마다 한 줄)
 *   토지: "고유번호[…]" / "서울특별시 ○구 ○동 123-4 대 210.5㎡" (지목·면적이 다음 줄에 있기도 함)
 * 호수는 없으므로 빈 값으로 둔다(등기부도 빈 값). 건물 면적은 층별 면적 전부를 "1층 51.36㎡, 2층 50.1㎡"로 잇는다.
 * 소재지 주소는 siteAddress.ts 추출기가 읽는다 (읍·면·산 지번·도로명·무띄어쓰기 포함, 2026-12-03).
 */
function parsePlainProperty(kind: "land" | "building", block: string[]): PropertyEntry {
  const lines = block.filter((l) => !/^고유번호/.test(l) && !/^\[도로명주소\]/.test(l));
  const site = siteOfLines(lines, 3);
  // 소재지 줄에서 주소 뒤에 붙은 나머지(「대 210.5㎡」 등)
  const at = lines.findIndex((l) => !!addressOf(extractSiteAddress(l)).location);
  const hit = at === -1 ? undefined : findAddresses(lines[at])[0];
  const rest = hit ? lines[at].slice(hit.end) : "";
  let area: string | undefined;
  if (kind === "land") {
    area = new RegExp(`(${PLAIN_AREA})$`).exec(rest)?.[1];
    // 지목·면적이 소재지 다음 줄에 따로 있기도 하다 (2026-11-09 실제 서류: "경기도 ○시 ○동 208-28" / "대 210㎡")
    const next = at === -1 ? undefined : lines[at + 1];
    if (!area && next) area = new RegExp(`^[가-힣]{1,4}\\s*(${PLAIN_AREA})$`).exec(next)?.[1];
  } else {
    const floors = lines.flatMap((l) => {
      const f = new RegExp(`^((?:지하|지|옥탑)?\\s*\\d*\\s*층)\\s*(${PLAIN_AREA})$`).exec(l);
      return f ? [`${f[1].replace(/\s+/g, "")} ${f[2].replace(/\s+/g, "")}`] : [];
    });
    area = floors.length ? floors.join(", ") : undefined;
  }
  return { location: read(site.location), lotNumber: read(site.lotNumber), unitNumber: read(at === -1 ? null : ""), area: read(area) };
}

/** "2020년03월13일 접수 제14475호 순위 제3번으로 등기한 …" → 근저당권마다 접수일·접수번호·순위 */
function parseMortgages(line: string | undefined): MortgageEntry[] {
  if (!line) return [];
  const re = /(\d{4}\s*년\s*\d{1,2}\s*월\s*\d{1,2}\s*일)\s*접수\s*(제\s*[\d-]+\s*호)\s*(?:순위\s*제\s*(\d+)\s*번)?/g;
  return [...line.matchAll(re)].map((m) => ({
    registrationDate: read(m[1].replace(/\s+/g, "")),
    receiptNumber: read(m[2].replace(/\s+/g, "")),
    rank: read(m[3] ?? null),
  }));
}

/**
 * 등기명의인표시변경 서류 (2026-11-09 실제 서류, 사용자 결정: 대조할 수 있는 항목은 모두 대조):
 *   "변 경 할 사 항" / "을구1번 … 로 변경, 을구3번 … 로 변경, …" / … / "신청인 회사명 (110111-…)"
 * 순위번호들과 신청인 이름·등록번호 앞 6자리만 뽑는다 (뒷자리는 버린다). 이 모양이 아니면 null.
 */
function parseNameChange(paras: string[]): { ranks: string[]; name: string | undefined; idFront: string | undefined } | null {
  const ci = paras.findIndex((p) => /^변경할/.test(labelOf(p)));
  if (ci === -1) return null;
  const line = nextFilled(paras, ci);
  const ranks = [...(line ?? "").matchAll(/을\s*구\s*(\d+)\s*번/g)].map((m) => m[1]);
  if (!ranks.length) return null;
  const app = paras.find((p) => /^신\s*청\s*인\s+\S/.test(p));
  const body = app?.replace(/^신\s*청\s*인\s+/, "");
  return {
    ranks,
    name: body?.replace(/\(.*$/, "").trim() || undefined,
    idFront: body ? /\(\s*(\d{6})\s*-\s*[\d*]{7}\s*\)/.exec(body)?.[1] : undefined,
  };
}

/** 한글 서류 문단들 → 대조 항목 */
export function extractHwpFields(paragraphs: string[]): DocumentFields {
  const paras = paragraphs.map((p) => p.replace(/\s+/g, " ").trim());
  const at = (label: string) => paras.findIndex((p) => labelOf(p) === label);

  // 이전할 근저당권: 칸 이름 다음 줄, 채권최고액은 그다음 "(채권최고액 : 금 …원)" 줄
  const mi = at("이전할근저당권");
  const mortgageLine = mi === -1 ? undefined : nextFilled(paras, mi);
  // 근저당권이 여러 건이면 한 줄에 이어 적기도, 한 건씩 줄을 나눠 적기도 한다 (2026-11-09 실제 서류). 이어지는 "… 접수 제…호" 줄을 모두 읽는다
  const mortgageLines = mortgageLine === undefined ? [] : [mortgageLine];
  if (mortgageLine !== undefined) {
    for (let i = paras.indexOf(mortgageLine, mi + 1) + 1; i < paras.length && /접수\s*제\s*[\d-]+\s*호/.test(paras[i]); i++) mortgageLines.push(paras[i]);
  }
  const mortgages = parseMortgages(mortgageLines.length ? mortgageLines.join(" ") : undefined);
  const amountLine = mi === -1 ? undefined : paras.slice(mi + 1, mi + 3 + mortgageLines.length).find((p) => /채권최고액/.test(p));
  const amount = amountLine ? /채권최고액\s*:?\s*(금\s*[\d,]+\s*원)/.exec(amountLine)?.[1] : undefined;

  // 채권 양도인: 칸 이름 다음 줄 "회사명 (110111-0005078)". 번호는 앞 6자리만 남기고 뒷자리는 여기서 버린다.
  const ai = at("채권양도인");
  const assignorLine = ai === -1 ? undefined : nextFilled(paras, ai);
  const assignorName = assignorLine?.replace(/\(.*$/, "").trim();
  // 번호는 이름 뒤 괄호 안에 있거나, 괄호 없이 다음 줄에 따로 있다 (2026-11-09 실제 서류)
  const nextLine = ai === -1 || assignorLine === undefined ? undefined : paras.slice(paras.indexOf(assignorLine, ai + 1) + 1).find(Boolean);
  const idFront = assignorLine
    ? (/\(\s*(\d{6})\s*-\s*[\d*]{7}\s*\)/.exec(assignorLine) ?? /^\(?\s*(\d{6})\s*-\s*[\d*]{7}\s*\)?$/.exec(nextLine ?? ""))?.[1]
    : undefined;

  // 채무자: 칸 이름 다음 줄 (주소 줄은 읽지 않는다)
  const di = at("채무자");
  const debtorLine = di === -1 ? undefined : nextFilled(paras, di);

  const properties = parseProperties(paras);
  const change = mi === -1 ? parseNameChange(paras) : null;
  if (change) {
    return {
      parties: { mortgagee: splitNames(change.name), debtor: [] },
      properties: properties.length ? properties : [UNREAD_PROPERTY()],
      mortgages: change.ranks.map((r) => ({ receiptNumber: { value: null }, registrationDate: { value: null }, rank: read(r) })),
      maxClaimAmount: { value: null },
      mortgageeIdFront: read(change.idFront),
      kind: "nameChange",
    };
  }
  return {
    parties: {
      mortgagee: splitNames(assignorName),
      debtor: splitNames(debtorLine && !/^\d{4}\s*년/.test(debtorLine) ? debtorLine : null),
    },
    properties: properties.length ? properties : [UNREAD_PROPERTY()],
    mortgages: mortgages.length ? mortgages : [UNREAD_MORTGAGE()],
    maxClaimAmount: read(amount?.replace(/\s+/g, " ")),
    mortgageeIdFront: read(idFront),
  };
}

/**
 * 대조 항목이 하나도 적혀 있지 않은 빈 양식인지 (2026-11-07 사용자 결정: 빈 양식은 등기부를 읽지 않고 「처리 실패」로 알린다).
 * 한 칸이라도 값이 있으면 빈 양식이 아니다 (그런 건은 평소대로 대조해 빈 칸을 「읽지 못함」으로 보여 준다).
 * 단, 양도인 등록번호는 보지 않는다: 양식에 미리 인쇄된 경우가 있었고(2026-11-07 실제 빈 양식), 이름 없이 번호만으로는 대조할 것이 없다.
 */
export function isBlankForm(f: DocumentFields): boolean {
  const values = [
    ...f.parties.mortgagee,
    ...f.parties.debtor,
    ...f.properties.flatMap((p) => [p.location, p.lotNumber, p.unitNumber, p.area]),
    ...f.mortgages.flatMap((m) => [m.receiptNumber, m.registrationDate, m.rank]),
    f.maxClaimAmount,
  ];
  return values.every((v) => v.value === null);
}
