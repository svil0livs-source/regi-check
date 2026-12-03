// 접속 비밀번호 보호: 서버 쪽 환경변수 읽기와 막는 응답 만들기 (2026-12-03).
// API 라우트와 인증 API가 함께 쓴다. 비밀번호 값은 어디에도 출력하지 않는다.
import { AUTH_COOKIE } from "./session";
import { decideAccess, readCookie, LOCKED_MESSAGE, UNAUTHORIZED_MESSAGE, type AuthEnv } from "./gate";

/** 환경변수에서 접속 비밀번호 설정을 읽는다. ACCESS_PASSWORD가 없으면 AUTH_SECRET만으로는 열리지 않는다 */
export function authEnv(env: NodeJS.ProcessEnv = process.env): AuthEnv {
  const password = env.ACCESS_PASSWORD?.trim() || null;
  const secret = env.AUTH_SECRET?.trim() || password;
  return { password, secret, production: env.NODE_ENV === "production" };
}

/** 요청 쿠키에서 로그인 값을 꺼낸다 */
export function sessionCookie(request: Request): string | undefined {
  return readCookie(request.headers.get("cookie"), AUTH_COOKIE);
}

/**
 * 보호가 필요한 API의 앞문: 들여보내면 null, 막으면 그 자리에서 돌려줄 응답.
 * ACCESS_PASSWORD가 없는 개발 환경에서는 그대로 통과한다.
 */
export async function guardRequest(request: Request): Promise<Response | null> {
  const decision = await decideAccess(sessionCookie(request), authEnv());
  if (decision.allowed) return null;
  if (decision.state === "locked") return Response.json({ error: LOCKED_MESSAGE }, { status: 503 });
  return Response.json({ error: UNAUTHORIZED_MESSAGE }, { status: 401 });
}
