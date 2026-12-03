// 비용 검증 이어하기: 읽다 만 진행 상태와 원본 파일을 이 브라우저(IndexedDB)에만 보관한다 (2026-12-03).
// - 원본 파일은 「이어서 하기」를 누를 때 바로 이어 읽을 수 있게 함께 둔다(서버에는 보내지 않는다).
// - 검증이 끝나거나 「새로 올리기」·「처음부터」를 누르면 지운다.
// - 브라우저가 저장을 막으면(시크릿 창 등) false를 돌려주고, 검증 자체는 그대로 진행한다.
import type { CostSavedProgress } from "@/lib/cost/progress";

export interface StoredCostFile {
  name: string;
  type: string;
  lastModified: number;
  blob: Blob;
}

export interface StoredCostFiles {
  /** 같은 파일인지 알아보는 값 (진행 상태의 signature와 같아야 한다) */
  signature: string;
  claim: StoredCostFile;
  receipt: StoredCostFile;
  savedAt: number;
}

const DB = "cost-verifier-progress";
const STORE = "session";
const FILES_KEY = "files";
const PROGRESS_KEY = "progress";

function open(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<{ ok: true; value: T } | { ok: false }> {
  const db = await open();
  if (!db) return { ok: false };
  return new Promise((resolve) => {
    try {
      const req = action(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve({ ok: true, value: req.result });
      req.onerror = () => resolve({ ok: false });
    } catch {
      resolve({ ok: false });
    }
  });
}

/** 원본 파일 두 개를 보관. 저장하지 못했으면 false */
export async function saveCostFiles(files: StoredCostFiles): Promise<boolean> {
  return (await run("readwrite", (s) => s.put(files, FILES_KEY))).ok;
}

/** 진행 상태를 보관. 저장하지 못했으면 false */
export async function saveCostProgress(progress: CostSavedProgress): Promise<boolean> {
  return (await run("readwrite", (s) => s.put(progress, PROGRESS_KEY))).ok;
}

/** 보관된 파일과 진행 상태. 둘 중 하나라도 없으면 null */
export async function loadCostSession(): Promise<{ files: StoredCostFiles; progress: CostSavedProgress } | null> {
  const files = await run<StoredCostFiles | undefined>("readonly", (s) => s.get(FILES_KEY));
  const progress = await run<CostSavedProgress | undefined>("readonly", (s) => s.get(PROGRESS_KEY));
  if (!files.ok || !progress.ok || !files.value || !progress.value) return null;
  return { files: files.value, progress: progress.value };
}

/** 보관한 것을 모두 지운다 (검증이 끝났거나 사용자가 처음부터 하기를 골랐을 때) */
export async function clearCostSession(): Promise<boolean> {
  return (await run("readwrite", (s) => s.clear())).ok;
}
