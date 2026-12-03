// 2026-12-03 — 소재지 주소 추출기. 등기부등본(스캔·글자 PDF)과 한글 서류가 함께 쓴다.
//
// 왜 새로 만들었나: 예전 정규식(registryParse.ts의 ADDRESS_LOT_RE)은
//   「도/특별시/광역시…」 + **반드시 공백** + **동/리/가로 끝나는 낱말** + **공백** + 지번
// 모양만 받았다. 그래서 다음 표기에서 통째로 실패해 소재지·지번이 빈 값(→ 「읽지 못함」)이 됐다.
//   - 읍·면 주소: 「경기도 이천시 부발읍 123-4」
//   - 산 지번: 「서울특별시 강남구 역삼동 산 12-4」
//   - 도로명만 있는 주소: 「서울특별시 강남구 테헤란로 123」
//   - OCR이 띄어쓰기를 놓친 줄: 「경기도성남시분당구정자동7」
//   - 도(道)를 뺀 주소: 「성남시 분당구 정자동 7」
//   - 지번 뒤 꼬리 표기: 「825-2번지」·「825-2.」·「825-2외 1필지」
//   - 전각 숫자: 「정자동 ７」
//
// 방법:
//   1) NFKC로 전각 숫자·문자를 편다.
//   2) 행정구역 접미(특별시·광역시·특별자치시·특별자치도·도·시·군·구·읍·면·동·리·가)와
//      도로명 접미(로·길)로 끝나는 낱말(토큰)이 이어진 사슬을 찾는다. 토큰 사이 공백은 있어도 없어도 된다.
//   3) 사슬 바로 뒤(공백 무시)에 지번 모양 숫자가 오면 그 사슬을 소재지로 본다.
//      지번은 「(산)? 123-4」 모양이고, 뒤에 번지·마침표·쉼표·「외」·공백·끝이 와야 한다
//      (「102동 15층」의 15를 지번으로 잘못 잡지 않기 위해서다).
//   4) 사슬의 마지막 토큰이 로·길로 끝나면 도로명주소, 아니면 지번주소다.
//      등기부에는 「[도로명주소] …」가 함께 적혀 있으므로 둘을 따로 뽑아 (지번주소, 도로명주소) 쌍으로 돌려준다.
//   5) 여러 줄에 걸쳐 감긴 주소는 이웃 2~3줄을 이어 붙여(window) 찾는다.
// 외부 서비스를 부르지 않는 순수 함수다. 글자는 고치지 않고, 찾은 것만 그대로 돌려준다.

/** 소재지 주소 한 벌. 못 찾은 부분은 null */
export interface SiteAddress {
  /** 소재지: 지번주소에서 지번을 뺀 부분. 예: "경기도 성남시 분당구 정자동" */
  location: string | null;
  /** 지번. 예: "123-4", "산 12-4" */
  lotNumber: string | null;
  /** 지번주소 전체. 예: "경기도 성남시 분당구 정자동 7" */
  lotAddress: string | null;
  /** 도로명주소 전체. 예: "서울특별시 강남구 테헤란로 123" */
  roadAddress: string | null;
  /** 도로명주소에서 번호를 뺀 부분. 예: "서울특별시 강남구 테헤란로" */
  roadLocation: string | null;
  /** 도로명주소의 번호. 예: "123" */
  roadNumber: string | null;
}

/** 주소 후보 하나 */
export interface AddressCandidate {
  kind: "lot" | "road";
  /** 소재지 사슬 (띄어쓰기는 보이는 대로) */
  chain: string;
  /** 지번 또는 도로명 번호 */
  number: string;
  /** 글자에서 사슬이 시작하는 자리 */
  start: number;
  /** 번호가 끝나는 자리 */
  end: number;
  /** 사슬이 몇 토큰인지 */
  tokens: number;
  /** 클수록 주소다운 모양 */
  score: number;
}

// 긴 접미를 먼저 둔다 (특별자치도 vs 도).
const SUFFIX = "특별자치시|특별자치도|특별시|광역시|도|시|군|구|읍|면|동|리|가|로|길";
// 시·도 이름은 짧게 적히기도 한다 (「경기 이천시 부발읍」). 이런 낱말은 접미 없이도 한 낱말로 본다
const SIDO_SHORT = "서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주";
/** 행정구역·도로명 접미로 끝나는 낱말 하나 (접미는 낱말 끝에서 가장 길게 잡는다: 「예시로」를 「예시」로 끊지 않게) */
const TOKEN_SRC = `(?:[가-힣\\d]{1,20}(?:${SUFFIX})|(?:${SIDO_SHORT}))`;
/** 낱말이 이어진 소재지 사슬 (낱말 사이 공백은 있어도 없어도 된다) */
const CHAIN_RE = new RegExp(`${TOKEN_SRC}(?:\\s*${TOKEN_SRC})*`, "gu");
const TOKEN_STICKY = new RegExp(TOKEN_SRC, "uy");
/** 지번(또는 도로명 번호): (산)? 123-4 + 꼬리(번지·마침표·쉼표·외·공백·끝) */
const LOT_AT_START = /^\s*((?:산\s*)?(\d{1,5})(?:-(\d{1,5}))?)(?:\s*(?:번지))?(?=$|[\s,.·)\]}>\]]|외|필지)/u;
/** 도로명주소 표시 */
const ROAD_MARK = /[\[(（]\s*도\s*로\s*명\s*주\s*소\s*[\])）]/u;

/** NFKC로 전각을 펴고 공백을 하나로 줄인다 (글자는 고치지 않는다) */
function prep(text: string): string {
  return text.normalize("NFKC").replace(/[\u00a0\u3000]/gu, " ").replace(/\s+/gu, " ").trim();
}

const collapse = (s: string) => s.replace(/\s+/gu, " ").trim();
const squash = (s: string) => s.replace(/\s+/gu, "");

/** 사슬을 낱말(토큰)로 나눈다. 사슬은 같은 낱말 규칙으로 만들어졌으므로 그대로 나뉜다. */
export function segmentChain(chain: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < chain.length) {
    if (/\s/u.test(chain[i])) {
      i++;
      continue;
    }
    TOKEN_STICKY.lastIndex = i;
    const m = TOKEN_STICKY.exec(chain);
    if (!m) return [chain];
    out.push(m[0]);
    i += m[0].length;
  }
  return out;
}

/**
 * 낱말 하나가 소재지의 끝(법정동·리·가·읍·면)인지.
 * 표 칸이 붙어 읽혀 사슬에 섞인 다른 칸 글자를 걸러 내는 규칙이다:
 *   - 「102동」·「제110동」·「3호」 같은 동·호 표시는 소재지가 아니다.
 *   - 「리」는 읍·면 아래에만 있다: 「철근콘크리」(리)처럼 구조 이름이 리로 끝나 붙은 것은 버린다.
 *   - 「가」는 「3가」나 읍·면 아래의 「○○가」만 받는다.
 */
function dongLike(tokens: string[], i: number): boolean {
  const t = tokens[i];
  if (!t) return false;
  if (/^제?\d+[동호]$/u.test(t)) return false;
  if (/(?:읍|면)$/u.test(t)) return true;
  if (/동$/u.test(t)) return true;
  if (/리$/u.test(t)) return /(?:읍|면).*리$/u.test(t) || /(?:읍|면)$/u.test(tokens[i - 1] ?? "");
  if (/가$/u.test(t)) return /^\d+가$/u.test(t) || /(?:읍|면).*가$/u.test(t) || /(?:읍|면)$/u.test(tokens[i - 1] ?? "");
  return false;
}

/** 사슬이 주소로 볼 만한지 (지번주소는 마지막 낱말이 법정동·리·가여야 한다) */
function plausible(chain: string, tokens: string[], kind: "lot" | "road"): boolean {
  if (tokens.length === 0) return false;
  if (/(?:로|길)$/u.test(squash(chain))) return kind === "road";
  if (kind === "road") return false;
  return dongLike(tokens, tokens.length - 1);
}

/**
 * 사슬을 마지막 법정동·리·가 낱말까지 자른다.
 * 표 칸이 붙어 읽혀 뒤 칸 글자(「철근콘크리트구」·「철근콘크리」)가 사슬에 섞였을 때 그것을 뗀다.
 * 자를 것이 없으면 원래 사슬을 그대로 둔다 (띄어쓰기 그대로).
 */
function trimToDong(chain: string): string {
  const tokens = segmentChain(chain);
  if (dongLike(tokens, tokens.length - 1)) return chain;
  for (let i = tokens.length - 2; i >= 0; i--) if (dongLike(tokens, i)) return tokens.slice(0, i + 1).join(" ");
  return chain;
}

/** 주소다운 정도. 시·도가 있고 읍·면·동·리·가(또는 로·길)로 끝나며 지번이 있으면 높다 */
function scoreOf(chain: string, tokens: string[], hasNumber: boolean): number {
  const c = squash(chain);
  let s = 0;
  if (/(?:특별시|광역시|특별자치시|특별자치도|도)$|^(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)/u.test(c)) s += 4;
  if (/(?:시|군|구)/u.test(c)) s += 2;
  if (/(?:읍|면)/u.test(c)) s += 2;
  if (/(?:동|리|가)$/u.test(c)) s += 3;
  if (/(?:로|길)$/u.test(c)) s += 3;
  if (hasNumber) s += 1;
  s += Math.min(c.length, 60) / 1000; // 같은 점수면 긴 쪽(더 온전한 주소)
  return s;
}

/** 사슬 바로 뒤의 지번. 없으면 null */
function lotAt(text: string, from: number): { number: string; end: number } | null {
  const m = LOT_AT_START.exec(text.slice(from));
  if (!m) return null;
  const number = collapse(m[1]).replace(/^산\s*/u, "산 ");
  return { number, end: from + m[0].length };
}

function candidateOf(kind: "lot" | "road", chain: string, number: string, start: number, end: number): AddressCandidate {
  const tokens = segmentChain(chain);
  return {
    kind,
    chain: collapse(chain),
    number,
    start,
    end,
    tokens: tokens.length,
    score: scoreOf(chain, tokens, number !== ""),
  };
}

/**
 * 글자에서 주소 후보를 모두 찾는다 (사슬 + 바로 뒤 번호). 점수 높은 순.
 * 도로명주소도 여기서 나온다 (마지막 낱말이 로·길).
 */
export function findAddresses(text: string): AddressCandidate[] {
  const t = prep(text);
  const out: AddressCandidate[] = [];
  for (const m of t.matchAll(CHAIN_RE)) {
    const chain = m[0];
    const after = (m.index ?? 0) + chain.length;
    const lot = lotAt(t, after);
    if (!lot) continue;
    const tokens = segmentChain(chain);
    const kind = /(?:로|길)$/u.test(squash(chain)) ? "road" : "lot";
    if (!plausible(chain, tokens, kind)) continue;
    if (tokens.length === 1 && /^\d/u.test(squash(chain))) continue;
    out.push(candidateOf(kind, chain, lot.number, m.index ?? 0, lot.end));
  }
  return out.sort((a, b) => b.score - a.score || b.start - a.start);
}

/**
 * 「[도로명주소] …」 표시 뒤의 도로명주소.
 * 표시 뒤부터 그 줄 끝(또는 표가 바뀌는 곳)까지만 본다.
 */
export function findMarkedRoadAddress(text: string): AddressCandidate | null {
  const t = prep(text);
  const m = ROAD_MARK.exec(t);
  if (!m) return null;
  const rest = t.slice(m.index + m[0].length);
  const road = findAddresses(rest).filter((c) => c.kind === "road");
  return road[0] ?? null;
}

/** 소재지 사슬만 찾는다 (지번이 다음 줄로 떨어져 있을 때 쓴다). 점수 높은 순. */
export function findLocationChains(text: string): { chain: string; start: number; end: number; tokens: number; score: number }[] {
  const t = prep(text);
  const out: { chain: string; start: number; end: number; tokens: number; score: number }[] = [];
  for (const m of t.matchAll(CHAIN_RE)) {
    const raw = m[0];
    const chain = collapse(trimToDong(raw));
    const tokens = segmentChain(chain);
    if (!plausible(chain, tokens, /(?:로|길)$/u.test(squash(chain)) ? "road" : "lot")) continue;
    out.push({ chain, start: m.index ?? 0, end: (m.index ?? 0) + raw.length, tokens: tokens.length, score: scoreOf(chain, tokens, false) - 1 });
  }
  return out.sort((a, b) => b.score - a.score || a.start - b.start);
}

/** 후보 하나 → SiteAddress */
function buildAddress(lot: AddressCandidate | null, road: AddressCandidate | null): SiteAddress {
  return {
    location: lot?.chain ?? null,
    lotNumber: lot?.number ?? null,
    lotAddress: lot ? `${lot.chain} ${lot.number}` : null,
    roadAddress: road ? `${road.chain} ${road.number}` : null,
    roadLocation: road?.chain ?? null,
    roadNumber: road?.number ?? null,
  };
}

/**
 * 글자 하나에서 소재지 주소를 찾는다. 지번주소를 먼저 보고, 없으면 도로명주소만 있는 것으로 본다.
 * 「[도로명주소] …」가 함께 있으면 지번주소와 함께 돌려준다.
 */
export function extractSiteAddress(text: string): SiteAddress {
  const found = findAddresses(text);
  const lot = found.find((c) => c.kind === "lot") ?? null;
  const road = findMarkedRoadAddress(text) ?? found.find((c) => c.kind === "road") ?? null;
  return buildAddress(lot, road);
}

/**
 * 여러 줄에서 소재지 주소를 찾는다.
 * 표 칸이 좁아 주소가 두 줄로 감기거나(예: 「경기도 성남시 분당구」 / 「정자동 7 …」) OCR이 줄을 나눠 읽은 경우를 위해
 * 이웃 1~3줄을 이어 붙인 글자에서도 찾아보고, 가장 주소다운 후보를 쓴다.
 * maxWindow: 한 번에 이어 붙여 볼 줄 수 (기본 3)
 * preferLot: 이 지번과 같은 후보를 먼저 쓴다. 표제부 전체에서 찾을 때 대지권 목적인 토지처럼 다른 부동산의
 *            주소를 1동 건물 소재지로 삼지 않게, 여러 쪽에 되풀이되는 머리줄 지번을 넘긴다 (2026-12-03)
 */
export function extractSiteAddressFromLines(lines: string[], maxWindow = 3, preferLot?: string | null): SiteAddress {
  const clean = lines.map((l) => prep(l)).filter(Boolean);
  const size_ = Math.max(1, maxWindow);
  const lotKey = (n: string) => squash(n).replace(/번지$/u, "");
  let best: AddressCandidate | null = null;
  let road: AddressCandidate | null = null;
  for (let size = 1; size <= size_; size++) {
    for (let i = 0; i + size <= clean.length; i++) {
      const text = clean.slice(i, i + size).join(" ");
      for (const c of findAddresses(text)) {
        if (c.kind === "road") {
          if (!road || c.score > road.score) road = c;
          continue;
        }
        // 점수가 같으면 뒤에 나온 것(지금 표시)을 쓴다
        if (!best || c.score > best.score + 1e-9 || (Math.abs(c.score - best.score) <= 1e-9 && c.start > best.start)) best = c;
      }
    }
  }
  // 머리줄 지번과 같은 후보가 있으면 그것을 쓴다 (표제부에 다른 부동산 주소가 섞여 있을 때)
  if (preferLot) {
    const want = lotKey(preferLot);
    find: for (let size = 1; size <= size_; size++) {
      for (let i = 0; i + size <= clean.length; i++) {
        const hit = findAddresses(clean.slice(i, i + size).join(" ")).find((c) => c.kind === "lot" && lotKey(c.number) === want);
        if (hit) {
          best = hit;
          break find;
        }
      }
    }
  }
  // 「[도로명주소] …」는 표제부 어느 줄에 있어도 함께 뽑는다. 표시만 있고 주소가 다음 줄로 넘어간 경우도 있다
  let marked: AddressCandidate | null = null;
  clean.forEach((l, i) => {
    if (!ROAD_MARK.test(l)) return;
    const c = findMarkedRoadAddress([l, clean[i + 1] ?? ""].join(" "));
    if (c && (!marked || c.score > marked.score)) marked = c;
  });
  return buildAddress(best, marked ?? road);
}
