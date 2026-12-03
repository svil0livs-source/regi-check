"use client";
// 접속 비밀번호 보호 화면 (2026-12-03): 서버에 ACCESS_PASSWORD가 설정돼 있으면 비밀번호를 넣어야 사이트를 쓸 수 있다.
// - 비밀번호는 환경변수에만 있고, 이 화면은 서버(/api/auth/*)에 확인만 맡긴다.
// - 설정이 없으면(로컬 개발) 그대로 통과하고, 프로덕션 설정 누락이면 안내 화면을 보여 준다.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Lock } from "lucide-react";
import BackgroundVideo from "@/components/BackgroundVideo";

type Status = { configured: boolean; locked: boolean; authenticated: boolean };

type AuthState = {
  /** 접속 비밀번호가 걸려 있는가 (상단바에 「잠그기」를 보일지) */
  required: boolean;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthState>({ required: false, logout: async () => undefined });
export const useAuth = () => useContext(AuthContext);

export default function AuthGate({ children }: { children: ReactNode }) {
  /** null이면 아직 서버에 물어보는 중 (내용을 먼저 보여 주지 않는다) */
  const [status, setStatus] = useState<Status | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const fetchStatus = useCallback(async (): Promise<{ status: Status | null; problem: string | null }> => {
    try {
      const res = await fetch("/api/auth/status", { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as Status | null;
      if (!res.ok || !body) throw new Error("status");
      return { status: body, problem: null };
    } catch {
      return { status: null, problem: "접속 상태를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요." };
    }
  }, []);

  /** 서버에 접속 상태를 물어 화면 상태를 바꾼다 (응답을 받은 뒤에만 상태를 바꾼다) */
  const applyStatus = useCallback((r: { status: Status | null; problem: string | null }) => {
    setStatus(r.status);
    setProblem(r.problem);
  }, []);

  useEffect(() => {
    let alive = true;
    void fetchStatus().then((r) => {
      if (alive) applyStatus(r);
    });
    return () => {
      alive = false;
    };
  }, [fetchStatus, applyStatus]);

  const logout = useCallback(async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    setPassword("");
    setError(null);
    setStatus((s) => (s ? { ...s, authenticated: false, configured: true } : s));
    // 로그아웃 직후 서버 상태를 다시 확인한다 (설정이 바뀌었을 수 있다)
    applyStatus(await fetchStatus());
  }, [fetchStatus, applyStatus]);

  const login = useCallback(async () => {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (res.ok) {
        setPassword("");
        setStatus({ configured: true, locked: false, authenticated: true });
        return;
      }
      if (res.status === 503) setStatus({ configured: false, locked: true, authenticated: false });
      setError(body?.error ?? "비밀번호를 확인하지 못했습니다. 다시 시도해 주세요.");
      inputRef.current?.focus();
    } catch {
      setError("서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
    } finally {
      setSending(false);
    }
  }, [password, sending]);

  useEffect(() => {
    if (status && status.configured && !status.authenticated) inputRef.current?.focus();
  }, [status]);

  const value = useMemo<AuthState>(() => ({ required: !!status?.configured, logout }), [status?.configured, logout]);

  // 아직 확인 중
  if (!status) {
    return (
      <main className="relative flex min-h-dvh flex-col items-center justify-center px-4">
        <BackgroundVideo />
        <div className="relative z-10 w-full max-w-md">
          {problem ? (
            <section className="panel p-6 sm:p-8" aria-live="polite">
              <p className="eyebrow">LEGAL VERIFY</p>
              <h1 className="display mt-2 text-2xl">잠시 문제가 있습니다</h1>
              <p className="mt-3 break-keep text-sm text-black/65">{problem}</p>
              <button onClick={() => void fetchStatus().then(applyStatus)} className="mt-5 border border-black px-4 py-2 text-sm text-black transition-opacity hover:opacity-60">
                다시 확인
              </button>
            </section>
          ) : (
            <p role="status" className="text-center text-sm text-black/50">
              접속 상태를 확인하는 중…
            </p>
          )}
        </div>
      </main>
    );
  }

  // 프로덕션인데 접속 비밀번호가 설정되지 않음: 사이트를 열지 않고 설정 안내만 보여 준다
  if (status.locked) {
    return (
      <main className="relative flex min-h-dvh flex-col items-center justify-center px-4">
        <BackgroundVideo />
        <section className="panel relative z-10 w-full max-w-lg p-6 sm:p-8" aria-label="접속 비밀번호 설정 안내">
          <p className="eyebrow">LEGAL VERIFY</p>
          <h1 className="display mt-2 text-2xl sm:text-3xl">접속 비밀번호가 설정되지 않았습니다</h1>
          <div className="mt-4 space-y-2 break-keep text-sm text-black/70">
            <p>이 사이트는 비밀번호를 아는 사람만 쓸 수 있습니다. 지금은 서버에 비밀번호가 없어 열지 않습니다.</p>
            <p>
              배포 환경(Vercel)의 프로젝트 설정 → Environment Variables에서 <b className="font-semibold text-black">ACCESS_PASSWORD</b>를 추가하고 다시 배포해 주세요. 쿠키 서명 열쇠를 따로 두려면{" "}
              <b className="font-semibold text-black">AUTH_SECRET</b>도 함께 넣으면 됩니다.
            </p>
          </div>
        </section>
      </main>
    );
  }

  // 비밀번호가 걸려 있고 아직 로그인하지 않음
  if (status.configured && !status.authenticated) {
    return (
      <main className="relative flex min-h-dvh flex-col items-center justify-center px-4">
        <BackgroundVideo />
        <section className="panel relative z-10 w-full max-w-md p-6 sm:p-8" aria-label="접속 비밀번호 입력">
          <p className="eyebrow">LEGAL VERIFY · 법무정합성 검증시스템</p>
          <h1 className="display mt-2 flex items-center gap-2 text-3xl">
            <Lock size={22} strokeWidth={1.5} aria-hidden /> 접속 비밀번호
          </h1>
          <p className="mt-2 break-keep text-sm text-black/60">비밀번호를 아는 사람만 이 사이트를 쓸 수 있습니다.</p>
          <form
            className="mt-6 flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void login();
            }}
          >
            <label htmlFor="access-password" className="text-sm text-black/70">
              비밀번호
            </label>
            <input
              ref={inputRef}
              id="access-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="border border-black/30 bg-white/80 px-3 py-2 text-base outline-none transition-colors focus:border-black"
              aria-invalid={!!error}
              aria-describedby={error ? "access-password-error" : undefined}
            />
            {error && (
              <p id="access-password-error" role="alert" className="break-keep border-l-2 border-red-700 bg-white/70 px-3 py-2 text-sm text-red-800">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={sending || password.length === 0}
              className="mt-1 border border-black bg-black px-4 py-2 text-sm text-white transition-opacity hover:opacity-70 disabled:opacity-40"
            >
              {sending ? "확인하는 중…" : "들어가기"}
            </button>
          </form>
        </section>
      </main>
    );
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
