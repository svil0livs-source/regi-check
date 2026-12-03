"use client";
// 비용 청구 검증 화면 (2026-11-20 사용자 지시서): 법무사 비용 청구서(엑셀 또는 PDF) 1개 + 영수증 전체 스캔 PDF 1개를 올려
// 모든 페이지를 읽고, 청구 항목과 영수증 금액을 항목 종류별로 대조한다. 근이전 검증과 상태·코드를 함께 쓰지 않는다.
// 파일과 읽은 값은 이 브라우저 메모리에만 있고, 스캔 페이지 사진만 서버(/api/cost/read)에 보내 글자를 읽는다.
import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, X } from "lucide-react";
import ChamferButton from "@/components/ChamferButton";
import { isTextPage, openPdf, pageTextLines, renderForOcr, renderPreview, type PdfDoc } from "@/lib/cost/browserPdf";
import { assignCostFiles } from "@/lib/cost/assign";
import { compareCaseTable } from "@/lib/cost/caseCompare";
import { compareCosts } from "@/lib/cost/compare";
import { cellText, ExcelReadError, isExcelName, parseClaimSheets, readWorkbook, type Sheet } from "@/lib/cost/excel";
import { CATEGORY_LABELS, parseClaimLines, parseReceiptPage } from "@/lib/cost/parse";
import {
  COST_PROGRESS_VERSION,
  costRunSignature,
  estimateRemainingMs,
  failedPages,
  formatDuration,
  httpPageError,
  mergeRunProgress,
  NETWORK_ERROR,
  runStats,
  type CostPageOutcome,
  type CostSavedProgress,
} from "@/lib/cost/progress";
import { filters, selectPageImages } from "@/lib/readers/pdfPages";
import type { ParseLine } from "@/lib/readers/registryParse";
import { fromDataTransfer } from "@/lib/upload/collectFiles";
import { clearCostSession, loadCostSession, saveCostFiles, saveCostProgress, type StoredCostFile, type StoredCostFiles } from "@/lib/storage/costSessionStore";
import { COST_STATUS_LABELS, type ClaimRead, type CostResult, type CostStatus, type Receipt } from "@/lib/cost/types";

type Kind = "claim" | "receipt";
/** scans: 페이지(1부터)마다 스캔 원본 JPEG (사진 한 장짜리 페이지만). 있으면 다시 그리지 않고 원본을 보낸다(다시 그리면 글자가 흐려짐) */
type PdfLoaded = { type: "pdf"; file: File; doc: PdfDoc; pages: number; thumbs: string[]; scans: Map<number, Blob> };
/** 엑셀 청구서: 보이는 시트의 칸 값 (브라우저에서만 읽는다) */
type ExcelLoaded = { type: "excel"; file: File; sheets: Sheet[] };
type Loaded = PdfLoaded | ExcelLoaded;
const isPdfFile = (f: File) => /\.pdf$/i.test(f.name) || f.type === "application/pdf";

const isSameDoc = (f: Loaded | undefined, doc: PdfDoc) => f?.type === "pdf" && f.doc === doc;

function release(f: Loaded | undefined) {
  if (f?.type !== "pdf") return;
  f.thumbs.forEach((u) => URL.revokeObjectURL(u));
  void f.doc.destroy();
}

/** 페이지에 사진이 한 장뿐이고 JPEG 하나로만 압축됐으면 그 원본 (요청 한도 안일 때만) */
function scanJpegs(bytes: Uint8Array): Map<number, Blob> {
  const out = new Map<number, Blob>();
  let images;
  try {
    images = selectPageImages(bytes);
  } catch {
    return out;
  }
  const byPage = new Map<number, typeof images>();
  for (const im of images) byPage.set(im.page, [...(byPage.get(im.page) ?? []), im]);
  for (const [page, list] of byPage) {
    const f = filters(list[0].dict);
    if (list.length === 1 && f.length === 1 && f[0] === "DCTDecode" && list[0].data.byteLength <= 3_800_000) {
      out.set(page + 1, new Blob([list[0].data.slice()], { type: "image/jpeg" }));
    }
  }
  return out;
}

const KIND_LABEL: Record<Kind, string> = { claim: "비용 청구서", receipt: "영수증" };
const won = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${n.toLocaleString("ko-KR")}원`);
const signed = (n: number | null) => (n === null ? "—" : n === 0 ? "0원" : `${n > 0 ? "+" : "−"}${Math.abs(n).toLocaleString("ko-KR")}원`);

const STATUS_STYLE: Record<CostStatus, string> = {
  match: "text-emerald-800",
  mismatch: "text-red-700 font-semibold",
  missing: "text-red-700 font-semibold",
  needs_review: "text-amber-800 font-semibold",
};
const SUMMARY_STYLE: Record<CostResult["summary"], string> = {
  "전부 일치": "bg-emerald-600/10 text-emerald-800 ring-emerald-700/30",
  "불일치 있음": "bg-red-600/10 text-red-800 ring-red-700/30",
  "확인 필요": "bg-amber-500/15 text-amber-900 ring-amber-700/35",
};

/** 미리보기 작은 그림은 앞에서 이만큼만 그린다 (나머지는 「N쪽 더」) */
const THUMB_MAX = 24;

/**
 * 영수증·청구서 쪽 읽기 (2026-12-03: 동시에 두 쪽까지 + 쪽마다 결과·실패 이유를 따로 남김).
 * 쪽 하나가 실패해도 전체가 무너지지 않게 실패를 값으로 돌려줍니다.
 */
class PageReadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function postPage(kind: Kind, page: number, image: Blob, signal: AbortSignal): Promise<{ claim?: ClaimRead; receipts?: Receipt[] }> {
  const form = new FormData();
  form.set("kind", kind);
  form.set("page", String(page));
  form.set("image", image, `page-${page}.jpg`);
  let res: Response;
  try {
    res = await fetch("/api/cost/read", { method: "POST", body: form, signal });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new PageReadError(NETWORK_ERROR, 0);
  }
  const body = (await res.json().catch(() => null)) as { error?: string; claim?: ClaimRead; receipts?: Receipt[] } | null;
  if (!res.ok || !body) throw new PageReadError(httpPageError(res.status, body?.error), res.status);
  return body;
}

/** 다시 보내 볼 만한 실패인가 (연결 실패·서버가 잠시 못 받음). 413·401은 다시 보내도 결과가 같다 */
const retryable = (err: unknown) => !(err instanceof PageReadError) || err.status === 0 || err.status === 408 || err.status >= 500;

/** 영수증·청구서 쪽 읽기를 동시에 몇 쪽까지 할지 (2026-12-03: 1쪽 → 2쪽) */
const CONCURRENCY = 2;

/** 배포본 표시: 새로 배포하면 예전 배포본에서 읽던 진행을 이어 쓰지 않는다 (next.config.ts) */
const BUILD = process.env.NEXT_PUBLIC_BUILD_STAMP ?? "";

/** 쪽 하나를 읽어 결과를 돌려준다. 실패하면 error에 상태코드·이유를 담는다 */
async function readPage(kind: Kind, page: number, loaded: PdfLoaded, signal: AbortSignal): Promise<CostPageOutcome> {
  let lines: ParseLine[] = [];
  try {
    lines = await pageTextLines(loaded.doc, page);
  } catch {
    lines = [];
  }
  if (signal.aborted) throw new DOMException("취소", "AbortError");
  if (isTextPage(lines)) {
    if (kind === "claim") {
      const read = parseClaimLines(lines, page);
      return { page, source: "text", found: read.items.length, claim: read };
    }
    const got = parseReceiptPage(lines, page).filter((x) => x.items.length > 0 || x.notes.length > 0);
    return { page, source: "text", found: got.filter((x) => x.items.length > 0).length, receipts: got };
  }
  // 스캔 페이지: 서버에서 글자 읽기 (연결이 끊기거나 서버가 잠시 못 받으면 한 번 더)
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const image = loaded.scans.get(page) ?? (await renderForOcr(loaded.doc, page));
      const body = await postPage(kind, page, image, signal);
      if (kind === "claim") return { page, source: "ocr", found: body.claim?.items.length ?? 0, claim: body.claim };
      return { page, source: "ocr", found: (body.receipts ?? []).filter((x) => x.items.length > 0).length, receipts: body.receipts };
    } catch (err) {
      if (signal.aborted) throw err;
      lastError = err instanceof Error ? err.message : "읽기 실패";
      if (!retryable(err)) break;
    }
  }
  return { page, source: "ocr", found: 0, error: lastError || "읽기 실패" };
}

const toStoredFile = (f: File): StoredCostFile => ({ name: f.name, type: f.type, lastModified: f.lastModified, blob: f });
const fromStoredFile = (f: StoredCostFile) => new File([f.blob], f.name, { type: f.type, lastModified: f.lastModified });

/** 진행 표시: 처리한 쪽/전체, 읽지 못한 쪽, 지금 읽는 쪽, 남은 시간 */
type RunProgress = { done: number; total: number; failed: number; active: { kind: Kind; page: number }[]; startedAt: number; remainingMs: number | null };
/** 「이어서 하기」로 열 수 있게 보관된 것 (파일 + 진행 상태) */
type SavedSession = { files: StoredCostFiles; progress: CostSavedProgress };

export default function CostVerifier() {
  const [filesState, setFilesState] = useState<Partial<Record<Kind, Loaded>>>({});
  /** 비동기 처리 중에도 최신 파일을 바로 보기 위한 값 */
  const filesRef = useRef<Partial<Record<Kind, Loaded>>>({});
  const setFiles = useCallback((next: Partial<Record<Kind, Loaded>>) => {
    filesRef.current = next;
    setFilesState(next);
  }, []);
  const files = filesState;
  const [fileError, setFileError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [claim, setClaim] = useState<ClaimRead | null>(null);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [result, setResult] = useState<CostResult | null>(null);
  const [viewer, setViewer] = useState<{ kind: Kind; page: number; row?: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** 지금 읽고 있는 진행 상태. 쪽 하나가 끝날 때마다 브라우저에 저장한다 (2026-12-03) */
  const runRef = useRef<CostSavedProgress | null>(null);
  const [runState, setRunState] = useState<CostSavedProgress | null>(null);
  /** 브라우저에 보관된, 읽다 만 검증 */
  const [saved, setSaved] = useState<SavedSession | null>(null);
  /** 이 브라우저가 저장을 막고 있을 때(시크릿 창 등) 안내 */
  const [storageBlocked, setStorageBlocked] = useState(false);
  /** 진행 저장은 하나씩 차례로 (늦게 끝난 예전 저장이 최신 것을 덮지 않게) */
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());

  // 화면을 떠나면 그려 둔 그림을 버린다 (보관한 진행은 남긴다: 돌아오면 이어서 읽는다)
  useEffect(
    () => () => {
      abortRef.current?.abort();
      for (const f of Object.values(filesRef.current)) if (f?.type === "pdf") f.thumbs.forEach((u) => URL.revokeObjectURL(u));
    },
    [],
  );

  // 이 브라우저에 읽다 만 검증이 있으면 「이어서 하기 / 처음부터」를 물을 수 있게 불러온다
  useEffect(() => {
    let alive = true;
    void loadCostSession().then((found) => {
      if (!alive || !found) return;
      const p = found.progress;
      // 다른 배포본·다른 파일의 진행은 이어 쓰지 않는다
      if (p.version !== COST_PROGRESS_VERSION || p.build !== BUILD || p.signature !== found.files.signature) {
        void clearCostSession();
        return;
      }
      setSaved(found);
    });
    return () => {
      alive = false;
    };
  }, []);

  /** 진행 상태를 브라우저에 남긴다 (저장하지 못해도 읽기는 계속한다) */
  const persist = useCallback((next: CostSavedProgress) => {
    saveQueue.current = saveQueue.current.then(() => saveCostProgress(next)).catch(() => false);
    return saveQueue.current;
  }, []);

  /** 이번 검증의 진행 기록을 버린다 (새 파일을 골랐거나 「처음부터」를 고를 때) */
  const resetRun = useCallback(async () => {
    runRef.current = null;
    setRunState(null);
    setProgress(null);
    // 예전에 줄 서 있던 저장이 지운 뒤에 되살리지 않게 마저 기다린 뒤 지운다
    await saveQueue.current.catch(() => false);
    await clearCostSession();
  }, []);

  /** 여러 파일을 한꺼번에 올림: 청구서·영수증으로 나눠 각 칸에 넣는다 */
  async function pickMany(list: File[]) {
    if (running || list.length === 0) return;
    if (list.length === 1) {
      const one = list[0];
      // 파일 하나: 엑셀이거나 이름에 「청구」 등이 있으면 청구서, 아니면 영수증
      const a = assignCostFiles([one]);
      return pick(a.claim ? "claim" : "receipt", one);
    }
    const a = assignCostFiles(list);
    if (a.claim) await pick("claim", a.claim, true);
    if (a.receipt) await pick("receipt", a.receipt, true);
    setFileError(a.error ?? null);
  }

  /** 파일 하나를 그 칸에 연다. 열지 못했으면 false */
  async function loadFile(kind: Kind, file: File): Promise<boolean> {
    if (kind === "claim" && isExcelName(file.name)) {
      let sheets: Sheet[];
      try {
        sheets = readWorkbook(new Uint8Array(await file.arrayBuffer()));
      } catch (e) {
        setFileError(`${file.name}: ${e instanceof ExcelReadError ? e.message : "엑셀 파일을 열지 못했습니다."} 암호가 걸렸거나 손상된 파일인지 확인해 주세요.`);
        return false;
      }
      release(filesRef.current.claim);
      setResult(null);
      setFiles({ ...filesRef.current, claim: { type: "excel", file, sheets } });
      return true;
    }
    if (!isPdfFile(file)) {
      setFileError(kind === "claim" ? `청구서는 엑셀(.xlsx, .xls)이나 PDF 파일만 올릴 수 있습니다. (${file.name})` : `영수증은 PDF 파일만 올릴 수 있습니다. (${file.name})`);
      return false;
    }
    let doc: PdfDoc;
    try {
      doc = await openPdf(file);
    } catch {
      setFileError(`${file.name}을(를) PDF로 열지 못했습니다. 암호가 걸렸거나 손상된 파일인지 확인해 주세요.`);
      return false;
    }
    release(filesRef.current[kind]);
    setResult(null);
    const loaded: PdfLoaded = { type: "pdf", file, doc, pages: doc.numPages, thumbs: [], scans: scanJpegs(new Uint8Array(await file.arrayBuffer())) };
    setFiles({ ...filesRef.current, [kind]: loaded });
    // 미리보기 그림은 하나씩 그려 붙인다
    for (let n = 1; n <= Math.min(doc.numPages, THUMB_MAX); n++) {
      try {
        const url = await renderPreview(doc, n, 180);
        loaded.thumbs.push(url);
        // 그 사이 다른 파일로 바꿨으면 붙이지 않는다 (같은 PDF인지는 doc으로 본다)
        if (isSameDoc(filesRef.current[kind], doc)) setFiles({ ...filesRef.current, [kind]: { ...loaded, thumbs: [...loaded.thumbs] } });
      } catch {
        break;
      }
      // 다른 파일로 바뀌었으면 그만 그린다
      if (filesRef.current[kind] && !isSameDoc(filesRef.current[kind], doc)) break;
    }
    return true;
  }

  /** 파일 하나를 골랐을 때: 새 파일이면 읽던 진행(이어하기)을 버리고 그 칸에 연다 */
  async function pick(kind: Kind, file: File | undefined, keepError = false) {
    if (!file || running) return;
    if (!keepError) setFileError(null);
    if (!(await loadFile(kind, file))) return;
    setSaved(null);
    setClaim(null);
    setReceipts([]);
    await resetRun();
  }

  /** 보관된 파일과 진행으로 이어서 읽는다 (2026-12-03) */
  async function resumeSaved() {
    const s = saved;
    if (!s || running) return;
    setSaved(null);
    setFileError(null);
    const okClaim = await loadFile("claim", fromStoredFile(s.files.claim));
    const okReceipt = await loadFile("receipt", fromStoredFile(s.files.receipt));
    if (!okClaim || !okReceipt) {
      setFileError("이어서 하던 파일을 열지 못했습니다. 두 파일을 다시 골라 주세요.");
      await resetRun();
      return;
    }
    runRef.current = s.progress;
    setRunState(s.progress);
    await startRun();
  }

  /** 읽다 만 검증을 버리고 처음부터 */
  async function discardSaved() {
    setSaved(null);
    await resetRun();
  }

  /**
   * 남은 쪽을 읽고(동시에 두 쪽까지) 다 읽으면 대조한다. 쪽 하나가 끝날 때마다 진행을 브라우저에 저장한다 (2026-12-03).
   * onlyFailed=true면 읽지 못한 쪽만 다시 읽는다.
   */
  async function startRun(onlyFailed = false) {
    const c = filesRef.current.claim;
    const r = filesRef.current.receipt;
    // 이미 읽고 있으면 겹치지 않는다 (버튼을 빠르게 두 번 눌렀을 때)
    if (!c || !r || abortRef.current) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    setFileError(null);
    if (!onlyFailed) {
      setResult(null);
      setClaim(null);
      setReceipts([]);
    }

    const signature = costRunSignature(c.file, r.file, BUILD);
    let run = runRef.current;
    if (!run || run.signature !== signature) {
      run = {
        version: COST_PROGRESS_VERSION,
        build: BUILD,
        signature,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        claimPages: c.type === "pdf" ? c.pages : 0,
        receiptPages: r.type === "pdf" ? r.pages : 0,
        claim: [],
        receipt: [],
        excelClaim: null,
        excelPages: [],
      };
    }
    // 엑셀 청구서는 칸 값을 바로 읽는다 (이어할 때 이미 읽었으면 다시 읽지 않는다)
    if (c.type === "excel" && !run.excelClaim) {
      const read = parseClaimSheets(c.sheets);
      run = { ...run, excelClaim: read.claim, excelPages: read.pages };
    }
    runRef.current = run;
    setRunState(run);
    // 원본 파일은 「이어서 하기」를 누를 때 바로 쓸 수 있게 이 브라우저에만 둔다
    const filesSaved = await saveCostFiles({ signature, claim: toStoredFile(c.file), receipt: toStoredFile(r.file), savedAt: Date.now() });
    setStorageBlocked(!filesSaved);
    await persist(run);

    // 아직 읽지 않은 쪽(실패한 쪽만 다시 읽을 때는 실패한 쪽만)을 모은다
    const tasks: { kind: Kind; page: number }[] = [];
    for (const [kind, loaded, outcomes] of [
      ["claim", c, run.claim],
      ["receipt", r, run.receipt],
    ] as const) {
      if (loaded.type !== "pdf") continue;
      for (let n = 1; n <= loaded.pages; n++) {
        const known = outcomes.find((o) => o.page === n);
        if (onlyFailed ? !!known?.error : !known) tasks.push({ kind, page: n });
      }
    }

    const total = run.claimPages + run.receiptPages;
    const startedAt = Date.now();
    /** 이번 실행에서 쪽마다 걸린 시간 (남은 시간을 어림하는 데 쓴다) */
    const durations: number[] = [];
    const active: { kind: Kind; page: number }[] = [];
    const report = () => {
      const state = runRef.current;
      if (!state) return;
      const stats = runStats(state);
      setProgress({
        done: stats.done,
        total,
        failed: stats.failed,
        active: [...active],
        startedAt,
        remainingMs: estimateRemainingMs(durations, stats.pending, CONCURRENCY),
      });
    };
    report();

    // 대기 중인 쪽을 CONCURRENCY개씩 나눠 읽는다
    const queue = [...tasks];
    const worker = async () => {
      for (;;) {
        if (ctrl.signal.aborted) return;
        const task = queue.shift();
        if (!task) return;
        active.push(task);
        report();
        const startedPageAt = Date.now();
        let outcome: CostPageOutcome;
        try {
          const loaded = (task.kind === "claim" ? c : r) as PdfLoaded;
          outcome = await readPage(task.kind, task.page, loaded, ctrl.signal);
        } catch (err) {
          active.splice(active.indexOf(task), 1);
          if (ctrl.signal.aborted) return;
          outcome = { page: task.page, source: "ocr", found: 0, error: err instanceof Error ? err.message : "읽기 실패" };
        }
        active.splice(active.indexOf(task), 1);
        // 멈췄거나 진행 기록이 지워졌으면 이 쪽 결과는 버린다
        if (ctrl.signal.aborted) return;
        const state = runRef.current;
        if (!state) return;
        durations.push(Date.now() - startedPageAt);
        // 읽은 결과를 바로 진행 상태에 넣고 브라우저에 남긴다
        const list = [...(task.kind === "claim" ? state.claim : state.receipt)];
        const at = list.findIndex((o) => o.page === task.page);
        if (at >= 0) list[at] = outcome;
        else list.push(outcome);
        list.sort((a, b) => a.page - b.page);
        const updatedAt = Date.now();
        const next: CostSavedProgress = task.kind === "claim" ? { ...state, claim: list, updatedAt } : { ...state, receipt: list, updatedAt };
        runRef.current = next;
        setRunState(next);
        report();
        // 저장은 기다리지 않는다 (다음 쪽을 바로 읽는다). 저장 순서는 saveQueue가 지킨다
        void persist(next);
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, tasks.length)) }, worker));
    } finally {
      setRunning(false);
      setProgress(null);
      abortRef.current = null;
    }
    if (ctrl.signal.aborted) return;

    // 읽은 쪽들을 합쳐 대조한다
    const state = runRef.current;
    if (!state) return;
    const merged = mergeRunProgress(state);
    const table = state.excelClaim?.table;
    const claimForCompare = merged.claim ? (table ? { ...merged.claim, table } : merged.claim) : null;
    setClaim(merged.claim);
    setReceipts(merged.receipts);
    if (claimForCompare) {
      setResult(table ? compareCaseTable({ ...claimForCompare, table }, merged.receipts, merged.pages) : compareCosts(claimForCompare, merged.receipts, merged.pages));
    }
    // 다 읽었고 실패한 쪽이 없으면 원본 파일까지 함께 지운다 (남은 쪽이 있으면 이어서 할 수 있게 남긴다)
    const stats = runStats(state);
    if (stats.pending === 0 && failedPages(state).length === 0) {
      await saveQueue.current.catch(() => false);
      await clearCostSession();
    }
  }

  function resetAll() {
    abortRef.current?.abort();
    for (const f of Object.values(filesRef.current)) release(f);
    setFiles({});
    setResult(null);
    setClaim(null);
    setReceipts([]);
    setFileError(null);
    setSaved(null);
    void resetRun();
  }

  function openOriginal(kind: Kind) {
    const f = files[kind];
    if (!f) return;
    // 엑셀은 브라우저 새 창에서 열리지 않으므로 시트 보기로 연다
    if (f.type === "excel") return setViewer({ kind, page: 1 });
    const url = URL.createObjectURL(f.file);
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  const ready = !!files.claim && !!files.receipt;
  const stats = runState ? runStats(runState) : null;
  const failed = runState ? failedPages(runState) : [];
  const savedStats = saved ? runStats(saved.progress) : null;
  const savedPages = saved ? saved.progress.claimPages + saved.progress.receiptPages : 0;

  return (
    <div className="relative z-10 mx-auto w-full max-w-5xl flex-1 px-4 pb-16 pt-2 sm:px-6 md:px-12">
      <section aria-label="비용 청구 검증" className="panel p-5 sm:p-8">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow">비용 검증시스템</p>
            <h1 className="display mt-2 text-3xl sm:text-4xl">비용 청구 검증</h1>
            <p className="mt-2 max-w-xl break-keep text-sm text-black/60">
              법무사 비용 청구서(엑셀 또는 PDF)와 영수증 전체 스캔 PDF를 올리면 모든 칸과 페이지를 읽어 항목별 청구금액과 영수증 금액을 대조합니다. 법무사 보수는 영수증과 대조하지 않고 따로 보여 줍니다.
            </p>
          </div>
          {(ready || result) && !running && (
            <ChamferButton small onClick={resetAll}>
              새로 올리기
            </ChamferButton>
          )}
        </div>

        <BothDrop disabled={running} onFiles={(list) => void pickMany(list)} />

        {/* 읽다 만 검증이 있으면 이어서 하거나 처음부터를 고른다 (2026-12-03) */}
        {saved && savedStats && !running && !ready && (
          <section aria-label="이어서 할 검증" className="mt-4 border border-black/20 bg-white/60 p-4">
            <p className="eyebrow">이어서 하기</p>
            <h2 className="mt-1 text-base font-semibold">읽다 만 검증이 있습니다</h2>
            <p className="mt-1 break-keep text-sm text-black/65">
              {savedPages}쪽 중 {savedStats.done}쪽을 읽었습니다{savedStats.failed > 0 && ` (읽지 못한 쪽 ${savedStats.failed})`}. 새로고침해도 읽은 쪽은 다시 읽지 않습니다.
            </p>
            <p className="mt-1 break-keep text-xs text-black/50">
              청구서 {saved.files.claim.name} · 영수증 {saved.files.receipt.name}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <ChamferButton small onClick={() => void resumeSaved()}>
                이어서 하기
              </ChamferButton>
              <button onClick={() => void discardSaved()} className="border border-black/30 px-3 py-1.5 text-sm transition-colors hover:border-black">
                처음부터
              </button>
            </div>
          </section>
        )}

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {(["claim", "receipt"] as const).map((kind, i) => (
            <FileSlot
              key={kind}
              step={i + 1}
              title={kind === "claim" ? "법무사 비용 청구서 (엑셀 또는 PDF)" : "영수증 전체 스캔 PDF"}
              hint={kind === "claim" ? "청구서 1개 (.xlsx, .xls 또는 PDF)" : "여러 장의 영수증을 한 PDF로 스캔한 파일 1개"}
              accept={kind === "claim" ? CLAIM_ACCEPT : "application/pdf,.pdf"}
              loaded={files[kind]}
              disabled={running}
              onPick={(f) => pick(kind, f)}
              onPickMany={(list) => void pickMany(list)}
              onView={(page) => setViewer({ kind, page })}
            />
          ))}
        </div>

        {fileError && (
          <p role="alert" className="mt-4 break-keep border-l-2 border-red-700 bg-white/70 px-4 py-3 text-sm text-red-800">
            {fileError}
          </p>
        )}
        {storageBlocked && (
          <p role="status" className="mt-4 break-keep border-l-2 border-amber-700 bg-white/60 px-4 py-3 text-sm text-amber-900">
            이 브라우저가 저장을 막고 있어(시크릿 창 등) 읽은 내용을 이어서 할 수 없습니다. 창을 닫으면 처음부터 다시 읽어야 합니다.
          </p>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-4">
          {running ? (
            <ChamferButton small onClick={() => abortRef.current?.abort()}>
              멈추기
            </ChamferButton>
          ) : (
            <ChamferButton onClick={() => void startRun()} disabled={!ready}>
              {result ? "다시 검증" : stats && stats.pending > 0 ? `이어서 읽기 (${stats.done}/${stats.total}쪽)` : "검증 시작"}
            </ChamferButton>
          )}
          {progress && (
            <div role="status" className="min-w-56 flex-1">
              <p className="break-keep text-sm text-black/70">
                {progress.done} / {progress.total}쪽 처리
                {progress.failed > 0 && ` · 읽지 못한 쪽 ${progress.failed}`}
                {progress.remainingMs !== null && progress.done < progress.total && ` · 남은 시간 ${formatDuration(progress.remainingMs)}`}
              </p>
              <p className="mt-0.5 break-keep text-xs text-black/55">
                {progress.active.length > 0
                  ? `지금 읽는 쪽: ${progress.active.map((a) => `${KIND_LABEL[a.kind]} ${a.page}쪽`).join(" · ")}`
                  : "다음 쪽을 준비하는 중…"}
              </p>
              <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-black/10" aria-hidden="true">
                <div className="h-full rounded-full bg-black transition-[width] duration-500" style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
              </div>
            </div>
          )}
          {!ready && !running && <p className="text-sm text-black/50">두 파일을 모두 올리면 시작할 수 있습니다.</p>}
        </div>
      </section>

      {/* 읽지 못한 쪽은 이유와 함께 따로 보여 주고, 그 쪽만 다시 읽을 수 있게 한다 (2026-12-03) */}
      {failed.length > 0 && !running && (
        <section aria-label="읽지 못한 쪽" className="panel mt-6 p-5 sm:p-8">
          <h2 className="text-base font-semibold text-red-800">읽지 못한 쪽 {failed.length}쪽</h2>
          <ul className="mt-2 divide-y divide-black/10 border-y border-black/10 text-sm">
            {failed.map((f) => (
              <li key={`${f.kind}-${f.page}`} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2">
                <span className="font-medium">
                  {KIND_LABEL[f.kind]} {f.page}쪽
                </span>
                <span className="text-xs text-red-800">{f.error}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 break-keep text-sm text-black/65">
            이 쪽의 금액은 대조에 들어가지 않았습니다. 원본을 직접 확인하시고, 같은 쪽을 다시 읽으려면 아래 버튼을 누르세요.
          </p>
          <div className="mt-3">
            <ChamferButton small onClick={() => void startRun(true)}>
              실패한 쪽만 다시 읽기
            </ChamferButton>
          </div>
        </section>
      )}

      {result && claim && (
        <Results
          result={result}
          claim={claim}
          receipts={receipts}
          onView={(kind, page, row) => setViewer({ kind, page, row })}
          onOriginal={openOriginal}
        />
      )}

      {viewer && files[viewer.kind]?.type === "excel" && (
        <SheetViewer
          loaded={files[viewer.kind] as ExcelLoaded}
          sheetIndex={viewer.page - 1}
          row={viewer.row}
          claim={claim?.items ?? []}
          onSheet={(page) => setViewer({ kind: viewer.kind, page })}
          onClose={() => setViewer(null)}
        />
      )}

      {viewer && files[viewer.kind]?.type === "pdf" && (
        <PageViewer
          kind={viewer.kind}
          loaded={files[viewer.kind] as PdfLoaded}
          page={viewer.page}
          receipts={viewer.kind === "receipt" ? receipts.filter((r) => r.page === viewer.page) : []}
          claim={viewer.kind === "claim" && claim ? claim.items.filter((i) => i.page === viewer.page) : []}
          onPage={(page) => setViewer({ ...viewer, page })}
          onClose={() => setViewer(null)}
        />
      )}
    </div>
  );
}

const CLAIM_ACCEPT = ".xlsx,.xls,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/pdf,.pdf";

/** 두 파일(또는 폴더)을 한꺼번에 올리는 곳: 청구서·영수증을 알아서 나눈다 */
function BothDrop({ disabled, onFiles }: { disabled: boolean; onFiles: (list: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className={`flex flex-col items-start gap-3 border border-dashed px-4 py-4 sm:flex-row sm:items-center transition-colors ${over ? "border-black bg-white/80" : "border-black/30 bg-white/40"}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={async (e) => {
        e.preventDefault();
        setOver(false);
        if (disabled) return;
        // 폴더를 끌어다 놓아도 안의 파일을 모은다
        const picked = await fromDataTransfer(e.dataTransfer).catch(() => []);
        onFiles(picked.length ? picked.map((p) => p.file) : Array.from(e.dataTransfer.files));
      }}
    >
      <input
        ref={input}
        type="file"
        multiple
        accept={CLAIM_ACCEPT}
        hidden
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <button
        disabled={disabled}
        onClick={() => input.current?.click()}
        className="shrink-0 border border-black bg-black px-4 py-2 text-sm text-white transition-opacity duration-300 hover:opacity-70 disabled:opacity-40"
      >
        두 파일 한꺼번에 올리기
      </button>
      <p className="min-w-0 break-keep text-sm text-black/60 sm:flex-1">
        청구서와 영수증 PDF를 함께 고르거나, 두 파일(또는 두 파일이 든 폴더)을 여기에 끌어다 놓으세요. 엑셀은 청구서 칸, PDF는 영수증 칸에 들어갑니다. 청구서도 PDF면 파일 이름(청구·영수)으로 나눕니다.
      </p>
    </div>
  );
}

function FileSlot({
  step,
  title,
  hint,
  accept,
  loaded,
  disabled,
  onPick,
  onPickMany,
  onView,
}: {
  step: number;
  title: string;
  hint: string;
  accept: string;
  loaded?: Loaded;
  disabled: boolean;
  onPick: (f: File | undefined) => void;
  onPickMany: (list: File[]) => void;
  onView: (page: number) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className={`border bg-white/50 p-4 transition-colors ${over ? "border-black" : "border-black/15"}`}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        if (disabled) return;
        // 파일 여러 개를 이 칸에 놓으면 한꺼번에 올리기로 나눈다
        if (e.dataTransfer.files.length > 1) onPickMany(Array.from(e.dataTransfer.files));
        else onPick(e.dataTransfer.files[0]);
      }}
    >
      <p className="text-xs text-black/50">{`STEP ${step}`}</p>
      <h2 className="mt-1 text-base font-semibold">{title}</h2>
      <p className="mt-1 break-keep text-xs text-black/60">{hint}</p>
      <input ref={input} type="file" accept={accept} hidden onChange={(e) => (onPick(e.target.files?.[0]), (e.target.value = ""))} />
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          disabled={disabled}
          onClick={() => input.current?.click()}
          className="border border-black px-3 py-1.5 text-sm transition-opacity duration-300 hover:opacity-60 disabled:opacity-40"
        >
          {loaded ? "다른 파일" : "파일 선택"}
        </button>
        {loaded ? (
          <span className="flex min-w-0 items-center gap-1.5 text-sm">
            <FileText size={16} strokeWidth={1.5} aria-hidden className="shrink-0" />
            <span className="truncate font-medium" title={loaded.file.name}>
              {loaded.file.name}
            </span>
            <span className="shrink-0 text-black/50">· {loaded.type === "pdf" ? `${loaded.pages}쪽` : `엑셀 시트 ${loaded.sheets.length}개`}</span>
          </span>
        ) : (
          <span className="text-sm text-black/40">또는 여기에 끌어다 놓기</span>
        )}
      </div>
      {loaded?.type === "excel" && (
        <div className="mt-3 flex flex-wrap gap-2">
          {loaded.sheets.map((sh, i) => (
            <button key={i} onClick={() => onView(i + 1)} className="border border-black/20 bg-white px-3 py-1.5 text-sm transition-opacity hover:opacity-70" title={`${sh.name} 시트 보기`}>
              {sh.name} <span className="text-black/50">· {sh.rows.length}행</span>
            </button>
          ))}
          {loaded.sheets.length === 0 && <span className="text-sm text-red-700">보이는 시트가 없습니다.</span>}
        </div>
      )}
      {loaded?.type === "pdf" && (
        <div className="mt-3 flex gap-2 overflow-x-auto pb-1" aria-label={`${title} 미리보기`}>
          {loaded.thumbs.map((url, i) => (
            <button key={url} onClick={() => onView(i + 1)} className="shrink-0 border border-black/15 bg-white transition-opacity hover:opacity-70" title={`${i + 1}쪽 크게 보기`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- 브라우저에서 그린 그림(object URL) */}
              <img src={url} alt={`${i + 1}쪽`} className="h-24 w-auto" />
              <span className="block py-0.5 text-center text-[11px] text-black/60">{i + 1}쪽</span>
            </button>
          ))}
          {loaded.pages > loaded.thumbs.length && loaded.thumbs.length >= THUMB_MAX && (
            <span className="self-center whitespace-nowrap px-2 text-xs text-black/50">외 {loaded.pages - loaded.thumbs.length}쪽</span>
          )}
        </div>
      )}
    </div>
  );
}

function PageLink({ page, row, onClick }: { page: number; row?: number; onClick: () => void }) {
  return (
    <button onClick={onClick} className="whitespace-nowrap rounded text-sm text-black underline underline-offset-4 transition-opacity duration-300 hover:opacity-60">
      {row ? `엑셀 ${row}행` : `PDF ${page}쪽`}
    </button>
  );
}

function Results({
  result,
  claim,
  receipts,
  onView,
  onOriginal,
}: {
  result: CostResult;
  claim: ClaimRead;
  receipts: Receipt[];
  onView: (kind: Kind, page: number, row?: number) => void;
  onOriginal: (kind: Kind) => void;
}) {
  const t = result.totals;
  const stats: [string, string, boolean][] = [
    ["총 청구금액", won(t.claimedTotal), false],
    ["실비 청구액 (보수 제외)", won(t.claimedExpenses), false],
    ["총 증빙금액", won(t.evidencedTotal), false],
    ["금액 차이 (실비 − 증빙)", signed(t.diff), t.diff !== 0],
  ];
  return (
    <section aria-label="비용 검증 결과" className="panel mt-6 p-5 sm:p-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="display text-2xl sm:text-3xl">검증 결과</h2>
          <span className={`inline-flex rounded-full px-3 py-1 text-sm font-semibold ring-1 ${SUMMARY_STYLE[result.summary]}`}>{result.summary}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => onOriginal("claim")} className="border border-black/30 px-3 py-1.5 text-sm hover:border-black">
            청구서 원본 열기
          </button>
          <button onClick={() => onOriginal("receipt")} className="border border-black/30 px-3 py-1.5 text-sm hover:border-black">
            영수증 원본 열기
          </button>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-px border border-black/10 bg-black/10 sm:grid-cols-4">
        {stats.map(([k, v, alert]) => (
          <div key={k} className={`p-3 ${alert ? "bg-red-50" : "bg-white/70"}`}>
            <dt className="break-keep text-xs text-black/55">{k}</dt>
            <dd className={`mt-1 text-lg font-semibold tabular-nums ${alert ? "text-red-700" : ""}`}>{v}</dd>
          </div>
        ))}
      </dl>
      {!t.claimedTotalFromDoc && !result.cases && <p className="mt-2 text-xs text-black/50">청구서에서 합계 줄을 찾지 못해 총 청구금액은 항목 금액을 더한 값입니다.</p>}
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {(["match", "mismatch", "missing", "needs_review"] as const).map((s) => (
          <span key={s} className={STATUS_STYLE[s]}>
            {COST_STATUS_LABELS[s]} {result.counts[s]}
          </span>
        ))}
      </p>

      {result.warnings.length > 0 && (
        <ul role="status" className="mt-4 space-y-1 border-l-2 border-amber-700 bg-amber-50/70 px-4 py-3 text-sm text-amber-900">
          {result.warnings.map((w) => (
            <li key={w} className="break-keep">
              {w}
            </li>
          ))}
        </ul>
      )}

      {result.cases && <CaseTable cases={result.cases} onView={onView} />}

      <h3 className="mt-8 text-base font-semibold">{result.cases ? "비용 종류별 합계" : "항목별 대조 (실비)"}</h3>
      <div className="mt-2 overflow-x-auto border-y border-black/10">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="text-xs text-black/50">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">항목</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">청구금액</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">증빙금액</th>
              <th scope="col" className="px-3 py-2 text-right font-medium">차이</th>
              <th scope="col" className="px-3 py-2 font-medium">결과</th>
              <th scope="col" className="px-3 py-2 font-medium">영수증</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/10 border-t border-black/10">
            {result.rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-black/50">
                  대조할 실비 항목이 없습니다.
                </td>
              </tr>
            )}
            {result.rows.map((row) => (
              <tr key={row.category + row.label} className={row.status === "match" ? "" : "bg-black/[0.02]"}>
                <td className="px-3 py-2 align-top">
                  <span className="font-medium">{row.label}</span>
                  {row.category !== "other" && row.label !== CATEGORY_LABELS[row.category] && <span className="block text-xs text-black/50">{CATEGORY_LABELS[row.category]}</span>}
                  {row.reasons.length > 0 && <span className="mt-0.5 block break-keep text-xs text-black/60">{row.reasons.join(" · ")}</span>}
                </td>
                <td className="px-3 py-2 text-right align-top tabular-nums">{won(row.claimed)}</td>
                <td className="px-3 py-2 text-right align-top tabular-nums">{won(row.evidenced)}</td>
                <td className={`px-3 py-2 text-right align-top tabular-nums ${row.diff ? "font-semibold text-red-700" : ""}`}>{row.diff === null ? "—" : signed(row.diff)}</td>
                <td className={`px-3 py-2 align-top ${STATUS_STYLE[row.status]}`}>{COST_STATUS_LABELS[row.status]}</td>
                <td className="px-3 py-2 align-top">
                  <span className="flex flex-col items-start gap-1">
                    {row.receipts.length === 0 ? <span className="text-black/40">—</span> : row.receipts.map((x) => <PageLink key={x.id} page={x.page} onClick={() => onView("receipt", x.page)} />)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {result.extraReceipts.length > 0 && (
        <>
          <h3 className="mt-8 text-base font-semibold">청구서에 대응하지 않는 영수증</h3>
          <ul className="mt-2 divide-y divide-black/10 border-y border-black/10 text-sm">
            {result.extraReceipts.map((e, i) => (
              <li key={e.id + i} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span>
                  <span className="font-medium">{e.label || "(이름 없음)"}</span> <span className="tabular-nums">{won(e.amount)}</span>
                  <span className="block text-xs text-amber-800">{e.reason}</span>
                </span>
                <PageLink page={e.page} onClick={() => onView("receipt", e.page)} />
              </li>
            ))}
          </ul>
        </>
      )}

      {result.duplicates.length > 0 && (
        <>
          <h3 className="mt-8 text-base font-semibold">중복 의심 영수증</h3>
          <ul className="mt-2 divide-y divide-black/10 border-y border-black/10 text-sm">
            {result.duplicates.map((d) => (
              <li key={d.ids.join()} className="px-3 py-2 text-amber-900">
                {d.ids.join(", ")} — {d.reason}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3 className="mt-8 text-base font-semibold">법무사 보수 (영수증과 대조하지 않음)</h3>
      {result.feeItems.length === 0 ? (
        <p className="mt-2 text-sm text-black/50">청구서에서 보수 항목을 찾지 못했습니다.</p>
      ) : (
        <ul className="mt-2 divide-y divide-black/10 border-y border-black/10 text-sm">
          {result.feeItems.map((f, i) => (
            <li key={i} className="flex justify-between gap-2 px-3 py-2">
              <span>{f.label}</span>
              <span className={`tabular-nums ${f.amount.uncertain ? "text-amber-800" : ""}`}>
                {won(f.amount.value)}
                {f.amount.uncertain && " (확인 필요)"}
              </span>
            </li>
          ))}
        </ul>
      )}

      <details className="mt-8">
        <summary className="cursor-pointer text-base font-semibold">영수증별 읽은 결과 ({receipts.length}장)</summary>
        <div className="mt-2 overflow-x-auto border-y border-black/10">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-xs text-black/50">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">페이지</th>
                <th scope="col" className="px-3 py-2 font-medium">발급기관</th>
                <th scope="col" className="px-3 py-2 font-medium">항목</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">납부금액</th>
                <th scope="col" className="px-3 py-2 font-medium">납부일자</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/10 border-t border-black/10">
              {receipts.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-2 align-top">
                    <PageLink page={r.page} onClick={() => onView("receipt", r.page)} />
                    <span className="block text-xs text-black/50">{r.id}</span>
                  </td>
                  <td className="px-3 py-2 align-top">{r.issuer ?? <span className="text-black/40">읽지 못함</span>}</td>
                  <td className="px-3 py-2 align-top">
                    {r.items.map((it, i) => (
                      <span key={i} className="block">
                        {it.label}
                      </span>
                    ))}
                    {r.notes.length > 0 && <span className="block text-xs text-amber-800">{r.notes.join(" · ")}</span>}
                  </td>
                  <td className="px-3 py-2 text-right align-top tabular-nums">
                    {r.items.map((it, i) => (
                      <span key={i} className={`block ${it.amount.uncertain ? "font-semibold text-amber-800" : ""}`}>
                        {won(it.amount.value)}
                        {it.amount.uncertain && " ?"}
                      </span>
                    ))}
                  </td>
                  <td className="px-3 py-2 align-top">{r.date ?? <span className="text-black/40">읽지 못함</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <details className="mt-4">
        <summary className="cursor-pointer text-base font-semibold">청구서에서 읽은 항목 ({claim.items.length}개)</summary>
        <ul className="mt-2 divide-y divide-black/10 border-y border-black/10 text-sm">
          {claim.items.map((it, i) => (
            <li key={i} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span>
                {it.label} <span className="text-xs text-black/50">({CATEGORY_LABELS[it.category]})</span>
              </span>
              <span className="flex items-center gap-3">
                <span className={`whitespace-nowrap tabular-nums ${it.amount.uncertain ? "font-semibold text-amber-800" : ""}`}>
                  {won(it.amount.value)}
                  {it.amount.uncertain && " ?"}
                </span>
                <PageLink page={it.page} row={it.row} onClick={() => onView("claim", it.page, it.row)} />
              </span>
            </li>
          ))}
          {claim.total && (
            <li className="flex justify-between gap-2 px-3 py-2 font-semibold">
              <span>합계 (청구서)</span>
              <span className="tabular-nums">{won(claim.total.value)}</span>
            </li>
          )}
        </ul>
      </details>
      <p className="mt-6 break-keep text-xs text-black/50">금액 옆 「?」는 글자 읽기가 불확실해 원본 확인이 필요한 값입니다. 결과는 이 화면에만 있고 저장되지 않습니다.</p>
    </section>
  );
}

/** 사건별 비용표 결과: 사건 한 줄마다 결과와 문제 칸 */
function CaseTable({ cases, onView }: { cases: NonNullable<CostResult["cases"]>; onView: (kind: Kind, page: number, row?: number) => void }) {
  const bad = cases.filter((k) => k.summary !== "전부 일치").length;
  return (
    <>
      <h3 className="mt-8 text-base font-semibold">
        사건별 대조 <span className="text-sm font-normal text-black/55">({cases.length}건 중 {bad}건 확인할 것)</span>
      </h3>
      <ul className="mt-2 divide-y divide-black/10 border-y border-black/10 text-sm">
        {cases.map((k) => {
          const problems = k.cells.filter((c) => c.status !== "match");
          const fee = k.fees.reduce((s, f) => s + f.amount, 0);
          return (
            <li key={k.sheet + k.row} className={`px-3 py-3 ${problems.length ? "bg-black/[0.02]" : ""}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium">{k.no}번</span>
                  {k.debtor && <span>{k.debtor}</span>}
                  <span className="text-black/60">
                    {[k.court, k.caseNo && `타경 ${k.caseNo}`, k.date].filter(Boolean).join(" · ")}
                  </span>
                  <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${SUMMARY_STYLE[k.summary]}`}>{k.summary}</span>
                </span>
                <PageLink page={k.page} row={k.row} onClick={() => onView("claim", k.page, k.row)} />
              </div>
              {problems.length === 0 ? (
                <p className="mt-1 text-xs text-black/55">
                  실비 {k.cells.length}개 항목 모두 영수증과 일치{fee ? ` · 보수 등 ${won(fee)} (대조하지 않음)` : ""}
                </p>
              ) : (
                <ul className="mt-2 space-y-1">
                  {problems.map((c) => (
                    <li key={c.header} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <span className={`w-16 shrink-0 ${STATUS_STYLE[c.status]}`}>{COST_STATUS_LABELS[c.status]}</span>
                      <span className="font-medium">{c.header}</span>
                      <span className="tabular-nums">
                        청구 {won(c.claimed)} / 영수증 {won(c.evidenced)}
                      </span>
                      {c.reasons.length > 0 && <span className="break-keep text-xs text-black/60">{c.reasons.join(" · ")}</span>}
                      {c.receipts.map((x) => (
                        <PageLink key={x.id} page={x.page} onClick={() => onView("receipt", x.page)} />
                      ))}
                    </li>
                  ))}
                  {k.cells.length > problems.length && <li className="text-xs text-black/55">나머지 {k.cells.length - problems.length}개 항목은 일치</li>}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function PageViewer({
  kind,
  loaded,
  page,
  receipts,
  claim,
  onPage,
  onClose,
}: {
  kind: Kind;
  loaded: PdfLoaded;
  page: number;
  receipts: Receipt[];
  claim: ClaimRead["items"];
  onPage: (p: number) => void;
  onClose: () => void;
}) {
  const [shown, setShown] = useState<{ page: number; url: string } | null>(null);
  const url = shown?.page === page ? shown.url : null;
  const closeRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => onClose(), [onClose]);

  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    renderPreview(loaded.doc, page, 1100)
      .then((u) => {
        made = u;
        if (alive) setShown({ page, url: u });
        else URL.revokeObjectURL(u);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [loaded.doc, page]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key === "ArrowRight" && page < loaded.pages) onPage(page + 1);
      if (e.key === "ArrowLeft" && page > 1) onPage(page - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, onPage, page, loaded.pages]);

  return (
    <div role="dialog" aria-modal="true" aria-label={`${KIND_LABEL[kind]} ${page}쪽`} className="fixed inset-0 z-50 flex flex-col bg-black/60 backdrop-blur-sm">
      <div className="flex items-center justify-between gap-2 bg-[#f5f4f0] px-4 py-3 text-sm">
        <span className="min-w-0 truncate">
          <b className="font-semibold">{KIND_LABEL[kind]}</b> · {loaded.file.name} · {page} / {loaded.pages}쪽
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <button disabled={page <= 1} onClick={() => onPage(page - 1)} className="border border-black/30 px-2 py-1 disabled:opacity-30">
            이전
          </button>
          <button disabled={page >= loaded.pages} onClick={() => onPage(page + 1)} className="border border-black/30 px-2 py-1 disabled:opacity-30">
            다음
          </button>
          <button ref={closeRef} onClick={close} className="flex items-center gap-1 border border-black px-2 py-1">
            <X size={14} aria-hidden /> 닫기
          </button>
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="min-h-0 flex-1 overflow-auto p-4" onClick={(e) => e.target === e.currentTarget && close()}>
          {url ? (
            // eslint-disable-next-line @next/next/no-img-element -- 브라우저에서 그린 그림(object URL)
            <img src={url} alt={`${KIND_LABEL[kind]} ${page}쪽`} className="mx-auto w-full max-w-[1100px] bg-white shadow" />
          ) : (
            <p className="py-20 text-center text-white">페이지를 그리는 중…</p>
          )}
        </div>
        <aside className="max-h-[40vh] overflow-auto bg-[#f5f4f0] p-4 text-sm md:max-h-none md:w-72">
          <h2 className="font-semibold">이 페이지에서 읽은 값</h2>
          {kind === "receipt" ? (
            receipts.length === 0 ? (
              <p className="mt-2 text-black/50">읽은 영수증이 없거나 아직 검증하지 않았습니다.</p>
            ) : (
              receipts.map((r) => (
                <div key={r.id} className="mt-3 border-t border-black/10 pt-2">
                  <p className="text-xs text-black/50">{r.id}</p>
                  <p>{r.issuer ?? "발급기관 읽지 못함"}</p>
                  <p className="text-black/60">{r.date ?? "날짜 읽지 못함"}</p>
                  {r.items.map((it, i) => (
                    <p key={i} className="flex justify-between gap-2">
                      <span>{it.label}</span>
                      <span className={`whitespace-nowrap tabular-nums ${it.amount.uncertain ? "font-semibold text-amber-800" : ""}`}>
                        {won(it.amount.value)}
                        {it.amount.uncertain && " ?"}
                      </span>
                    </p>
                  ))}
                  {r.notes.map((n) => (
                    <p key={n} className="text-xs text-amber-800">
                      {n}
                    </p>
                  ))}
                </div>
              ))
            )
          ) : claim.length === 0 ? (
            <p className="mt-2 text-black/50">읽은 항목이 없거나 아직 검증하지 않았습니다.</p>
          ) : (
            claim.map((it, i) => (
              <p key={i} className="mt-1 flex justify-between gap-2">
                <span>{it.label}</span>
                <span className={`whitespace-nowrap tabular-nums ${it.amount.uncertain ? "font-semibold text-amber-800" : ""}`}>{won(it.amount.value)}</span>
              </p>
            ))
          )}
        </aside>
      </div>
    </div>
  );
}

/** 엑셀 청구서 시트 보기: 칸 값을 표로 보여 주고, 청구 항목으로 읽은 행을 표시한다 */
function SheetViewer({
  loaded,
  sheetIndex,
  row,
  claim,
  onSheet,
  onClose,
}: {
  loaded: ExcelLoaded;
  sheetIndex: number;
  row?: number;
  claim: ClaimRead["items"];
  onSheet: (page: number) => void;
  onClose: () => void;
}) {
  const sheet = loaded.sheets[sheetIndex];
  const closeRef = useRef<HTMLButtonElement>(null);
  const rowRef = useRef<HTMLTableRowElement>(null);
  const readRows = new Map(claim.filter((i) => i.page === sheetIndex + 1 && i.row).map((i) => [i.row!, i]));
  const width = Math.max(1, ...(sheet?.rows.map((r) => r.length) ?? [1]));

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    rowRef.current?.scrollIntoView({ block: "center" });
  }, [row, sheetIndex]);

  return (
    <div role="dialog" aria-modal="true" aria-label={`비용 청구서 ${sheet?.name ?? ""} 시트`} className="fixed inset-0 z-50 flex flex-col bg-black/60 backdrop-blur-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#f5f4f0] px-4 py-3 text-sm">
        <span className="min-w-0 truncate">
          <b className="font-semibold">비용 청구서</b> · {loaded.file.name}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {loaded.sheets.length > 1 &&
            loaded.sheets.map((sh, i) => (
              <button key={i} onClick={() => onSheet(i + 1)} className={`border px-2 py-1 ${i === sheetIndex ? "border-black bg-black text-white" : "border-black/30"}`}>
                {sh.name}
              </button>
            ))}
          <button ref={closeRef} onClick={onClose} className="flex items-center gap-1 border border-black px-2 py-1">
            <X size={14} aria-hidden /> 닫기
          </button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {!sheet || sheet.rows.length === 0 ? (
          <p className="py-20 text-center text-white">빈 시트입니다.</p>
        ) : (
          <table className="mx-auto border-collapse bg-white text-sm shadow">
            <tbody>
              {sheet.rows.map((cells, ri) => {
                const item = readRows.get(ri + 1);
                return (
                  <tr key={ri} ref={row === ri + 1 ? rowRef : undefined} className={row === ri + 1 ? "bg-amber-100" : item ? "bg-emerald-50" : ""}>
                    <th className="sticky left-0 border border-black/10 bg-[#f5f4f0] px-2 py-1 text-right text-xs font-normal text-black/50">{ri + 1}</th>
                    {Array.from({ length: width }, (_, ci) => {
                      const v = cells[ci] ?? null;
                      return (
                        <td key={ci} className={`whitespace-nowrap border border-black/10 px-2 py-1 ${typeof v === "number" ? "text-right tabular-nums" : ""}`}>
                          {cellText(v)}
                        </td>
                      );
                    })}
                    <td className="whitespace-nowrap px-2 py-1 text-xs text-emerald-800">{item ? `→ ${CATEGORY_LABELS[item.category]} ${won(item.amount.value)}` : ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
