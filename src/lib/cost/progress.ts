// 비용 검증 이어하기: 쪽 하나를 읽을 때마다 결과를 모아 두고, 새로고침해도 남은 쪽만 이어서 읽는다 (2026-12-03).
// 이 파일은 화면(React)과 저장(IndexedDB)이 함께 쓰는 순수 함수만 둔다 → 단위 시험으로 확인한다.
import { mergeClaimPages } from "./parse";
import type { ClaimRead, PageRead, Receipt } from "./types";

/** 저장 형식이 바뀌면 예전 진행은 이어 쓰지 않는다 */
export const COST_PROGRESS_VERSION = 1;

/** 한 쪽을 읽은 결과. 읽은 값까지 담아 두어 이어할 때 다시 읽지 않는다 */
export interface CostPageOutcome {
  page: number;
  source: "text" | "ocr";
  /** 이 쪽에서 찾은 항목(영수증) 수 */
  found: number;
  /** 읽지 못했으면 이유 (HTTP 상태코드·메시지) */
  error?: string;
  /** 청구서 PDF 쪽에서 읽은 값 */
  claim?: ClaimRead;
  /** 영수증 PDF 쪽에서 읽은 영수증 */
  receipts?: Receipt[];
}

/** 브라우저에 저장하는 진행 상태 (원본 파일은 따로 보관한다) */
export interface CostSavedProgress {
  version: number;
  /** 배포본 표시: 새로 배포하면 예전 진행을 이어 쓰지 않는다 */
  build: string;
  /** 청구서·영수증 파일 서명 (이름·크기·수정 시각) */
  signature: string;
  createdAt: number;
  updatedAt: number;
  /** 청구서 PDF 쪽 수 (엑셀 청구서면 0) */
  claimPages: number;
  /** 영수증 PDF 쪽 수 */
  receiptPages: number;
  claim: CostPageOutcome[];
  receipt: CostPageOutcome[];
  /** 엑셀 청구서를 읽은 값 (한 번에 읽으므로 처음부터 들어 있다) */
  excelClaim: ClaimRead | null;
  /** 엑셀 청구서의 시트별 읽기 결과 */
  excelPages: PageRead[];
}

/** 파일이 같은 것인지 알아보는 값 */
export function fileSignature(f: { name: string; size: number; lastModified: number }): string {
  return `${f.name}:${f.size}:${f.lastModified}`;
}

/** 이번 검증의 서명: 파일 두 개 + 배포본 */
export function costRunSignature(
  claim: { name: string; size: number; lastModified: number },
  receipt: { name: string; size: number; lastModified: number },
  build: string,
): string {
  return `${fileSignature(claim)}|${fileSignature(receipt)}|v${build}`;
}

export type PageStats = { total: number; done: number; failed: number; pending: number };

/** 한쪽(청구서 또는 영수증)의 진행 상황 */
export function pageStats(outcomes: CostPageOutcome[], total: number): PageStats {
  const done = outcomes.length;
  const failed = outcomes.filter((o) => o.error).length;
  return { total, done, failed, pending: Math.max(0, total - done) };
}

/** 전체 진행 상황 (청구서 + 영수증) */
export function runStats(p: Pick<CostSavedProgress, "claim" | "receipt" | "claimPages" | "receiptPages">): PageStats {
  const claim = pageStats(p.claim, p.claimPages);
  const receipt = pageStats(p.receipt, p.receiptPages);
  return {
    total: claim.total + receipt.total,
    done: claim.done + receipt.done,
    failed: claim.failed + receipt.failed,
    pending: claim.pending + receipt.pending,
  };
}

/** 읽지 못한 쪽 목록 (쪽 번호 순) */
export function failedPages(p: Pick<CostSavedProgress, "claim" | "receipt">): { kind: "claim" | "receipt"; page: number; error: string }[] {
  return [
    ...p.claim.filter((o) => o.error).map((o) => ({ kind: "claim" as const, page: o.page, error: o.error! })),
    ...p.receipt.filter((o) => o.error).map((o) => ({ kind: "receipt" as const, page: o.page, error: o.error! })),
  ].sort((a, b) => a.page - b.page);
}

/**
 * 남은 시간 어림: 지금까지 쪽 하나에 걸린 시간의 평균 × 남은 쪽 수 ÷ 동시에 읽는 수.
 * 아직 한 쪽도 끝나지 않았으면 알 수 없어 null.
 */
export function estimateRemainingMs(durations: number[], remaining: number, concurrency: number): number | null {
  if (remaining <= 0) return 0;
  if (durations.length === 0) return null;
  const average = durations.reduce((a, b) => a + b, 0) / durations.length;
  return Math.round((remaining * Math.max(average, 1)) / Math.max(1, concurrency));
}

/** 걸린 시간을 사람이 읽는 말로 (약 3분 / 1분 20초) */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `약 ${seconds}초`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `약 ${minutes}분`;
  const hours = Math.floor(minutes / 60);
  return `약 ${hours}시간 ${minutes % 60}분`;
}

/**
 * 모아 둔 쪽별 결과로 대조에 넘길 값(청구서 값·영수증 목록·쪽별 읽기 결과)을 만든다.
 * 쪽 순서대로 합치고, 읽지 못한 쪽은 error가 남아 「전부 일치」 판정을 막는다.
 */
export function mergeRunProgress(p: Pick<CostSavedProgress, "excelClaim" | "excelPages" | "claim" | "receipt">): {
  claim: ClaimRead | null;
  receipts: Receipt[];
  pages: { claim: PageRead[]; receipts: PageRead[] };
} {
  const claimOutcomes = [...p.claim].sort((a, b) => a.page - b.page);
  const receiptOutcomes = [...p.receipt].sort((a, b) => a.page - b.page);

  const reads: ClaimRead[] = [];
  if (p.excelClaim) reads.push(p.excelClaim);
  for (const o of claimOutcomes) if (o.claim) reads.push(o.claim);

  const receipts: Receipt[] = [];
  for (const o of receiptOutcomes) if (o.receipts) receipts.push(...o.receipts);

  return {
    claim: reads.length ? mergeClaimPages(reads) : null,
    receipts,
    pages: {
      claim: [...(p.excelPages ?? []), ...claimOutcomes.map(toPageRead)],
      receipts: receiptOutcomes.map(toPageRead),
    },
  };
}

function toPageRead(o: CostPageOutcome): PageRead {
  return { page: o.page, source: o.source, found: o.found, ...(o.error ? { error: o.error } : {}) };
}

/** API가 돌려준 상태코드·메시지를 쪽 실패 이유 문구로 (예: HTTP 413 · 페이지 사진이 너무 큽니다) */
export function httpPageError(status: number, message?: string | null): string {
  const head = `HTTP ${status}`;
  const text = message?.trim().replace(/\.$/, "");
  if (text) return `${head} · ${text}`;
  const label = status === 401 ? "접속 비밀번호 확인이 필요합니다" : status === 413 ? "페이지 사진이 너무 큽니다" : status >= 500 ? "서버 오류" : "요청 실패";
  return `${head} · ${label}`;
}

/** 연결 자체가 안 됐을 때의 이유 */
export const NETWORK_ERROR = "서버와 연결하지 못했습니다";
