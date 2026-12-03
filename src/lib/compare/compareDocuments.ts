// Design Ref: DESIGN.md §4.7 — 여러 명·여러 개를 짝지어 대조한다. 등기부등본이 정답이다.
// Plan SC: 짝을 확신할 수 없으면 「일치」나 「불일치」로 단정하지 않고 「확인 필요」로 둔다.

import {
  FIELD_DEFINITIONS,
  PARTY_ROLES,
  PROPERTY_FIELD_KEYS,
  type DocumentFields,
  type ExtractedValue,
  type FieldResult,
  type PartyRole,
  type PropertyEntry,
} from "@/types/verification";
import { compareField, toComparable } from "./compareField";

const REASON_NOT_IN_HWP = "한글 서류에 없음";
const REASON_NOT_IN_REGISTRY = "등기부등본에 없음";

/** 짝짓기에 쓸 수 있는 값인지: 읽었고, 확신이 높고, 비교용 값을 만들 수 있어야 한다. */
function usableComparable(
  kind: Parameters<typeof toComparable>[0],
  v: ExtractedValue,
): string | null {
  if (v.value === null || v.lowConfidence) return null;
  return toComparable(kind, v.value);
}

/** 한쪽 목록에 같은 비교용 값이 2번 이상 있는지 */
function hasDuplicates(values: string[]): boolean {
  return new Set(values).size !== values.length;
}

// ── 당사자 ─────────────────────────────────────────────────────────

/**
 * 역할 하나(예: 소유자)의 여러 명을 대조한다.
 * 1) 같은 이름끼리 먼저 짝 → 「일치」 (순서 무관)
 * 2) 남은 이름이 양쪽에 있으면 원래 순서대로 짝 → 「불일치」
 * 3) 짝이 없는 이름 → 「불일치」 + "…에 없음" (인원 수가 다름)
 * 4) 읽지 못했거나 확신 낮은 이름이 있으면 짝을 확신할 수 없음 → 역할 전체를 확인 필요/읽지 못함
 * 5) 한쪽에 같은 이름이 2번 이상 → 역할 전체 「확인 필요」
 */
export function compareParties(
  role: PartyRole,
  hwpList: ExtractedValue[],
  registryList: ExtractedValue[],
): FieldResult[] {
  const { group, kind } = FIELD_DEFINITIONS[role];
  const hwpNorm = hwpList.map((v) => usableComparable(kind, v));
  const regNorm = registryList.map((v) => usableComparable(kind, v));

  const allUsable = [...hwpNorm, ...regNorm].every((n) => n !== null);
  const duplicated =
    allUsable && (hasDuplicates(hwpNorm as string[]) || hasDuplicates(regNorm as string[]));

  // 4)·5) 짝을 확신할 수 없는 경우: 순서대로 나란히 보여 주되 「일치」/「불일치」로 단정하지 않는다.
  if (!allUsable || duplicated) {
    const reason = duplicated
      ? "같은 이름이 2번 이상 있어 짝을 확신할 수 없습니다."
      : "읽지 못했거나 확신이 낮은 이름이 있어 짝을 확신할 수 없습니다.";
    const count = Math.max(hwpList.length, registryList.length);
    return Array.from({ length: count }, (_, i) => {
      const hwp = hwpList[i];
      const reg = registryList[i];
      const base = {
        key: role,
        group,
        hwpValue: hwp?.value ?? null,
        registryValue: reg?.value ?? null,
        index: i + 1,
      };
      // 이 칸 자체를 읽지 못했으면 「읽지 못함」을 그대로 보여 준다.
      if ((hwp && hwp.value === null) || (reg && reg.value === null)) {
        const single = compareField(role, hwp ?? { value: null }, reg ?? { value: null });
        return { ...single, index: i + 1 };
      }
      return { ...base, status: "needs_review" as const, reason };
    });
  }

  const results: FieldResult[] = [];
  const usedReg = new Set<number>();
  const leftoverHwp: number[] = [];

  // 1) 같은 이름끼리 짝
  hwpNorm.forEach((h, i) => {
    const j = regNorm.findIndex((r, idx) => !usedReg.has(idx) && r === h);
    if (j === -1) {
      leftoverHwp.push(i);
      return;
    }
    usedReg.add(j);
    results.push({
      key: role,
      group,
      hwpValue: hwpList[i].value,
      registryValue: registryList[j].value,
      status: "match",
    });
  });
  const leftoverReg = regNorm.map((_, j) => j).filter((j) => !usedReg.has(j));

  // 2) 남은 것끼리 순서대로 짝 → 불일치
  const paired = Math.min(leftoverHwp.length, leftoverReg.length);
  for (let k = 0; k < paired; k++) {
    results.push({
      key: role,
      group,
      hwpValue: hwpList[leftoverHwp[k]].value,
      registryValue: registryList[leftoverReg[k]].value,
      status: "mismatch",
    });
  }

  // 3) 짝이 없는 이름 → 불일치 (상대 문서에 없음)
  for (const i of leftoverHwp.slice(paired)) {
    results.push({
      key: role,
      group,
      hwpValue: hwpList[i].value,
      registryValue: null,
      status: "mismatch",
      reason: REASON_NOT_IN_REGISTRY,
    });
  }
  for (const j of leftoverReg.slice(paired)) {
    results.push({
      key: role,
      group,
      hwpValue: null,
      registryValue: registryList[j].value,
      status: "mismatch",
      reason: REASON_NOT_IN_HWP,
    });
  }

  return results.map((r, i) => ({ ...r, index: i + 1 }));
}

// ── 부동산 ─────────────────────────────────────────────────────────

/**
 * 부동산 종류: 호수가 있으면 집합건물, 호수가 없고 면적이 층별이면 일반건물, 아니면 토지 (2026-11-09).
 * 토지와 그 위 건물은 소재지·지번이 같아 종류로 가른다. 면적을 읽지 못했으면 정할 수 없다(null).
 */
function propertyKind(p: PropertyEntry): string | null {
  if (p.unitNumber.value === null) return null;
  if (p.unitNumber.value.trim() !== "") return "unit";
  if (p.area.value === null) return null;
  return /층/.test(p.area.value) ? "building" : "land";
}

/** 짝 기준: 소재지+지번+건물 호수+종류. 하나라도 쓸 수 없으면 null (1단계 짝짓기에서 뺀다). */
function propertyKey(p: PropertyEntry): string | null {
  const parts = (["location", "lotNumber", "unitNumber"] as const).map((k) =>
    usableComparable(FIELD_DEFINITIONS[k].kind, p[k]),
  );
  const kind = propertyKind(p);
  return parts.every((x) => x !== null) && kind !== null ? [...parts, kind].join("\u0000") : null;
}

/** 짝지은 부동산 두 개의 4개 칸을 각각 비교한다. */
function comparePropertyPair(
  hwp: PropertyEntry,
  reg: PropertyEntry,
  index: number,
): FieldResult[] {
  // 소재지: 등기부 표제부에 「[도로명주소] …」가 있으면 그 주소와 같아도 일치로 본다 (2026-12-03)
  const location = compareField("location", hwp.location, reg.location, { registryAlt: [reg.roadLocation, reg.roadAddress] });
  // 신청서를 도로명으로 적어 소재지가 도로명과 맞은 건은, 지번도 도로명의 번호와 맞춰 본다
  const viaRoad = location.status === "match" && !sameAddress(hwp.location, reg.location);
  const lotNumber = compareField("lotNumber", hwp.lotNumber, reg.lotNumber, viaRoad ? { registryAlt: [reg.roadNumber] } : {});
  return [
    { ...location, index },
    { ...lotNumber, index },
    ...(["unitNumber", "area"] as const).map((k) => ({ ...compareField(k, hwp[k], reg[k]), index })),
  ];
}

/** 두 값이 같은 주소인지 (주소 정규화 후 비교) */
function sameAddress(a: ExtractedValue | undefined, b: ExtractedValue | undefined): boolean {
  if (!a?.value || !b?.value) return false;
  return toComparable("address", a.value) === toComparable("address", b.value);
}

/** 한쪽에만 있는 부동산의 4개 칸을 같은 상태로 만든다. */
function propertyOneSide(
  p: PropertyEntry,
  side: "hwp" | "registry",
  status: "mismatch" | "needs_review",
  reason: string,
  index: number,
): FieldResult[] {
  return PROPERTY_FIELD_KEYS.map((k) => ({
    key: k,
    group: "property" as const,
    hwpValue: side === "hwp" ? p[k].value : null,
    registryValue: side === "registry" ? p[k].value : null,
    status,
    reason,
    index,
  }));
}

/**
 * 부동산 여러 개를 대조한다.
 * 1) 소재지+지번+건물 호수가 같은 것끼리 짝 → 4개 칸 각각 비교
 * 2) 짝 없는 부동산이 양쪽에 1개씩 → 그 둘을 짝지어 4개 칸 각각 비교
 * 3) 짝 없는 부동산이 한쪽에만 있음 → 4개 칸 모두 「불일치」 + "…에 없음"
 * 4) 그 밖(양쪽에 남았지만 1:1이 아님) → 짝을 확신할 수 없으므로 4개 칸 모두 「확인 필요」
 * 짝 기준 칸을 읽지 못했거나 확신이 낮은 부동산은 1)에서 빠지고 2)~4)로 간다.
 */
export function compareProperties(
  hwpList: PropertyEntry[],
  registryList: PropertyEntry[],
): FieldResult[] {
  const hwpKeys = hwpList.map(propertyKey);
  const regKeys = registryList.map(propertyKey);

  const results: FieldResult[] = [];
  const usedReg = new Set<number>();
  const leftoverHwp: number[] = [];
  let index = 0;

  // 1) 같은 부동산끼리 짝
  hwpKeys.forEach((h, i) => {
    let j = h === null ? -1 : regKeys.findIndex((r, idx) => !usedReg.has(idx) && r === h);
    // 신청서를 도로명으로 적어 소재지가 등기부의 도로명주소와 같은 부동산과도 짝짓는다 (2026-12-03)
    if (j === -1) j = registryList.findIndex((r, idx) => !usedReg.has(idx) && sameAddress(hwpList[i].location, r.roadLocation) && propertyKind(hwpList[i]) !== null && propertyKind(hwpList[i]) === propertyKind(r));
    if (j === -1) {
      leftoverHwp.push(i);
      return;
    }
    usedReg.add(j);
    results.push(...comparePropertyPair(hwpList[i], registryList[j], ++index));
  });
  const leftoverReg = regKeys.map((_, j) => j).filter((j) => !usedReg.has(j));

  if (leftoverHwp.length === 1 && leftoverReg.length === 1) {
    // 2) 1:1로 남음 → 짝지어 틀린 칸을 보여 준다
    results.push(...comparePropertyPair(hwpList[leftoverHwp[0]], registryList[leftoverReg[0]], ++index));
  } else if (leftoverHwp.length === 0 || leftoverReg.length === 0) {
    // 3) 한쪽에만 남음 → 상대 문서에 없는 부동산
    for (const i of leftoverHwp) {
      results.push(...propertyOneSide(hwpList[i], "hwp", "mismatch", REASON_NOT_IN_REGISTRY, ++index));
    }
    for (const j of leftoverReg) {
      results.push(...propertyOneSide(registryList[j], "registry", "mismatch", REASON_NOT_IN_HWP, ++index));
    }
  } else {
    // 4) 양쪽에 남았지만 1:1이 아님 → 어느 것끼리 짝인지 확신할 수 없다
    const reason = "부동산 짝을 확신할 수 없어 직접 확인이 필요합니다.";
    for (const i of leftoverHwp) {
      results.push(...propertyOneSide(hwpList[i], "hwp", "needs_review", reason, ++index));
    }
    for (const j of leftoverReg) {
      results.push(...propertyOneSide(registryList[j], "registry", "needs_review", reason, ++index));
    }
  }

  return results;
}

// ── 건 전체 ────────────────────────────────────────────────────────

/**
 * 한글 서류와 등기부등본에서 읽은 값을 받아, 건 하나의 모든 항목 대조 결과를 만든다.
 * 이전할 근저당권은 같은 순서끼리 비교한다 (등기부 쪽은 verifyCase가 접수번호로 찾아 순서를 맞춘다).
 */
export function compareDocuments(hwp: DocumentFields, registry: DocumentFields): FieldResult[] {
  const none = { value: null };
  return [
    ...PARTY_ROLES.flatMap((role) => compareParties(role, hwp.parties[role], registry.parties[role])),
    ...compareProperties(hwp.properties, registry.properties),
    compareField("maxClaimAmount", hwp.maxClaimAmount, registry.maxClaimAmount),
    ...hwp.mortgages.flatMap((m, i) => {
      const r = registry.mortgages[i];
      return (["receiptNumber", "registrationDate", "rank"] as const).map((k) => ({
        ...compareField(k, m[k], r?.[k] ?? none),
        index: i + 1,
      }));
    }),
    ...compareIdFront(hwp.mortgageeIdFront, registry.mortgageeIdFront),
  ];
}

/**
 * 등록번호 앞 6자리는 두 문서 모두에서 번호를 읽은 경우에만 대조한다 (PRD §5 must2, 2026-11-05 사용자 결정).
 * 한쪽에 번호가 없거나 읽지 못하면 이 항목은 대조하지 않는다(결과에 넣지 않음). 읽었지만 확신이 낮으면 compareField가 「확인 필요」로 둔다.
 */
function compareIdFront(hwp: DocumentFields["mortgageeIdFront"], registry: DocumentFields["mortgageeIdFront"]): FieldResult[] {
  const has = (v: DocumentFields["mortgageeIdFront"]) => !!v.value && v.value.trim() !== "";
  return has(hwp) && has(registry) ? [compareField("mortgageeIdFront", hwp, registry)] : [];
}
