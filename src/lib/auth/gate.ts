// 접속 비밀번호 보호: 쿠키 하나를 보고 「들여보낼지」를 정하는 순수 판단 (2026-12-03).
// 프로덕션에 ACCESS_PASSWORD가 없으면 사이트를 열어 두지 않고 설정 안내를 보여 준다.
// 로컬 개발(NODE_ENV !== "production")에서는 비밀번호 없이도 쓸 수 있게 한다(기존 시험·개발 흐름 유지).
import { verifySession } from "./session";

export interface AuthEnv {
  /** ACCESS_PASSWORD (없으면 null) */
  password: string | null;
  /** 쿠키 서명 열쇠: AUTH_SECRET || ACCESS_PASSWORD */
  secret: string | null;
  production: boolean;
}

export type AccessDecision =
  /** open: 비밀번호가 설정되지 않은 개발 환경, authenticated: 로그인한 상태 */
  | { allowed: true; state: "open" | "authenticated" }
  /** locked: 프로덕션인데 ACCESS_PASSWORD가 없음 */
  | { allowed: false; state: "locked" | "needs_login" };

export const LOCKED_MESSAGE = "서버에 접속 비밀번호가 설정되지 않았습니다. 배포 환경(Vercel)의 환경변수 ACCESS_PASSWORD를 설정한 뒤 다시 시도해 주세요.";
export const UNAUTHORIZED_MESSAGE = "접속 비밀번호 확인이 필요합니다. 화면에서 비밀번호를 입력해 주세요.";

/** Cookie 요청 헤더에서 값 하나를 꺼낸다 */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    if (part.slice(0, at).trim() !== name) continue;
    const value = part.slice(at + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

export async function decideAccess(cookieValue: string | undefined, env: AuthEnv, now = Date.now()): Promise<AccessDecision> {
  if (!env.password || !env.secret) return env.production ? { allowed: false, state: "locked" } : { allowed: true, state: "open" };
  return (await verifySession(env.secret, cookieValue, now)) ? { allowed: true, state: "authenticated" } : { allowed: false, state: "needs_login" };
}
