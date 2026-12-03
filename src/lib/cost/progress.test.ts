// 비용 검증 이어하기 시험: 쪽별 진행·남은 시간·실패 이유·합치기 (2026-12-03)
import { describe, expect, it } from "vitest";
import {
  costRunSignature,
  COST_PROGRESS_VERSION,
  estimateRemainingMs,
  failedPages,
  fileSignature,
  formatDuration,
  httpPageError,
  mergeRunProgress,
  NETWORK_ERROR,
  pageStats,
  runStats,
  type CostPageOutcome,
  type CostSavedProgress,
} from "@/lib/cost/progress";
import type { ClaimRead, Receipt } from "@/lib/cost/types";

const claimRead = (page: number, value: number): ClaimRead => ({
  items: [{ label: "등록면허세", category: "registration_tax", amount: { value, uncertain: false }, page }],
  total: null,
});

const receipt = (page: number, value: number): Receipt => ({
  id: `${page}-1`,
  page,
  index: 1,
  title: "지방세 납부확인서",
  issuer: "구청",
  ref: null,
  date: "2026-11-20",
  items: [{ label: "등록면허세", category: "registration_tax", amount: { value, uncertain: false } }],
  total: null,
  uncertain: false,
  notes: [],
});

const base = (over: Partial<CostSavedProgress> = {}): CostSavedProgress => ({
  version: COST_PROGRESS_VERSION,
  build: "b1",
  signature: "청구서.pdf:100:1|영수증.pdf:200:2|vb1",
  createdAt: 1,
  updatedAt: 2,
  claimPages: 1,
  receiptPages: 3,
  claim: [],
  receipt: [],
  excelClaim: null,
  excelPages: [],
  ...over,
});

describe("파일 서명", () => {
  it("이름·크기·수정 시각이 같아야 같은 파일로 본다", () => {
    expect(fileSignature({ name: "a.pdf", size: 10, lastModified: 5 })).toBe("a.pdf:10:5");
    const a = { name: "영수증.pdf", size: 200, lastModified: 2 };
    const b = { name: "청구서.pdf", size: 100, lastModified: 1 };
    expect(costRunSignature(b, a, "b1")).toBe("청구서.pdf:100:1|영수증.pdf:200:2|vb1");
    expect(costRunSignature(b, a, "b1")).not.toBe(costRunSignature(b, a, "b2"));
  });
});

describe("진행 상황", () => {
  it("처리한 쪽·실패한 쪽·남은 쪽을 센다", () => {
    const outcomes: CostPageOutcome[] = [
      { page: 1, source: "text", found: 2 },
      { page: 2, source: "ocr", found: 0, error: "HTTP 500 · 서버 오류" },
    ];
    expect(pageStats(outcomes, 4)).toEqual({ total: 4, done: 2, failed: 1, pending: 2 });
    expect(pageStats([], 3)).toEqual({ total: 3, done: 0, failed: 0, pending: 3 });
  });

  it("청구서와 영수증을 합쳐 전체 진행을 낸다", () => {
    const state = base({
      claimPages: 1,
      receiptPages: 3,
      claim: [{ page: 1, source: "text", found: 1, claim: claimRead(1, 1000) }],
      receipt: [{ page: 1, source: "ocr", found: 1, receipts: [receipt(1, 1000)] }],
    });
    expect(runStats(state)).toEqual({ total: 4, done: 2, failed: 0, pending: 2 });
  });

  it("읽지 못한 쪽만 따로 모아 쪽 번호 순으로 준다", () => {
    const state = base({
      claim: [{ page: 2, source: "ocr", found: 0, error: "HTTP 413 · 페이지 사진이 너무 큽니다" }],
      receipt: [
        { page: 5, source: "ocr", found: 0, error: "HTTP 500 · 서버 오류" },
        { page: 3, source: "ocr", found: 0, error: NETWORK_ERROR },
      ],
    });
    expect(failedPages(state)).toEqual([
      { kind: "claim", page: 2, error: "HTTP 413 · 페이지 사진이 너무 큽니다" },
      { kind: "receipt", page: 3, error: NETWORK_ERROR },
      { kind: "receipt", page: 5, error: "HTTP 500 · 서버 오류" },
    ]);
    expect(failedPages(base({ receipt: [{ page: 1, source: "text", found: 1 }] }))).toEqual([]);
  });
});

describe("남은 시간 어림", () => {
  it("남은 쪽이 없으면 0, 아직 잰 시간이 없으면 모른다", () => {
    expect(estimateRemainingMs([], 0, 2)).toBe(0);
    expect(estimateRemainingMs([], 5, 2)).toBeNull();
  });

  it("쪽당 평균 시간 × 남은 쪽 ÷ 동시에 읽는 수", () => {
    expect(estimateRemainingMs([6000], 4, 2)).toBe(12000);
    expect(estimateRemainingMs([2000, 4000], 3, 2)).toBe(4500);
    // 0ms가 섞여도 최소 1ms로 본다
    expect(estimateRemainingMs([0], 2, 2)).toBe(1);
  });

  it("걸린 시간을 사람이 읽는 말로 바꾼다", () => {
    expect(formatDuration(20_000)).toBe("약 20초");
    expect(formatDuration(150_000)).toBe("약 3분");
    expect(formatDuration(3_600_000)).toBe("약 1시간 0분");
  });
});

describe("쪽 실패 이유 문구", () => {
  it("상태코드와 서버 메시지를 함께 보여 준다", () => {
    expect(httpPageError(413, "페이지 사진이 너무 큽니다.")).toBe("HTTP 413 · 페이지 사진이 너무 큽니다");
    expect(httpPageError(500)).toBe("HTTP 500 · 서버 오류");
    expect(httpPageError(401)).toBe("HTTP 401 · 접속 비밀번호 확인이 필요합니다");
    expect(httpPageError(504, "  ")).toBe("HTTP 504 · 서버 오류");
    expect(httpPageError(418)).toBe("HTTP 418 · 요청 실패");
  });
});

describe("읽은 결과 합치기", () => {
  it("쪽 순서대로 청구서 값과 영수증을 합친다", () => {
    const state = base({
      claimPages: 2,
      receiptPages: 2,
      claim: [
        { page: 2, source: "text", found: 1, claim: claimRead(2, 2000) },
        { page: 1, source: "text", found: 1, claim: claimRead(1, 1000) },
      ],
      receipt: [
        { page: 2, source: "ocr", found: 1, receipts: [receipt(2, 2000)] },
        { page: 1, source: "ocr", found: 1, receipts: [receipt(1, 1000)] },
      ],
    });
    const merged = mergeRunProgress(state);
    expect(merged.claim?.items.map((i) => [i.page, i.amount.value])).toEqual([
      [1, 1000],
      [2, 2000],
    ]);
    expect(merged.receipts.map((r) => r.page)).toEqual([1, 2]);
    expect(merged.pages).toEqual({
      claim: [
        { page: 1, source: "text", found: 1 },
        { page: 2, source: "text", found: 1 },
      ],
      receipts: [
        { page: 1, source: "ocr", found: 1 },
        { page: 2, source: "ocr", found: 1 },
      ],
    });
  });

  it("엑셀 청구서와 실패한 쪽(이유)을 함께 넘긴다", () => {
    const excel = claimRead(1, 5000);
    const state = base({
      claimPages: 0,
      receiptPages: 2,
      excelClaim: excel,
      excelPages: [{ page: 1, source: "text", found: 1 }],
      receipt: [
        { page: 1, source: "ocr", found: 1, receipts: [receipt(1, 5000)] },
        { page: 2, source: "ocr", found: 0, error: "HTTP 500 · 서버 오류" },
      ],
    });
    const merged = mergeRunProgress(state);
    expect(merged.claim).toEqual(excel);
    expect(merged.pages.claim).toEqual([{ page: 1, source: "text", found: 1 }]);
    expect(merged.pages.receipts[1]).toEqual({ page: 2, source: "ocr", found: 0, error: "HTTP 500 · 서버 오류" });
  });

  it("아직 아무것도 읽지 않았으면 청구서 값이 없다", () => {
    expect(mergeRunProgress(base()).claim).toBeNull();
  });
});
