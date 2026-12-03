// 접속 상태: 화면이 잠금 화면을 보일지, 설정 안내를 보일지 정하는 데 쓴다 (2026-12-03).
// 비밀번호 값·서명 열쇠는 내보내지 않고 「설정됨/잠김/로그인됨」만 알려 준다.
import { NextResponse } from "next/server";
import { authEnv, sessionCookie } from "@/lib/auth/server";
import { decideAccess } from "@/lib/auth/gate";

export async function GET(request: Request) {
  const env = authEnv();
  const decision = await decideAccess(sessionCookie(request), env);
  return NextResponse.json({
    configured: !!env.password,
    locked: decision.state === "locked",
    authenticated: decision.allowed,
  });
}
