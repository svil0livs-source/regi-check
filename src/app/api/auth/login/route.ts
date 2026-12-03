// 접속 비밀번호 확인: 맞으면 서명된 쿠키를 주고, 틀리면 401 (2026-12-03).
// 비밀번호는 환경변수 ACCESS_PASSWORD에만 있고 코드·응답에는 넣지 않는다.
import { NextResponse } from "next/server";
import { authEnv } from "@/lib/auth/server";
import { LOCKED_MESSAGE } from "@/lib/auth/gate";
import { AUTH_COOKIE, AUTH_MAX_AGE_SEC, passwordMatches, signSession } from "@/lib/auth/session";

/** 비밀번호를 넣어 보는 데 걸리는 시간을 늘려 무작위 대입을 느리게 한다 */
const FAIL_DELAY_MS = 400;

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function POST(request: Request) {
  const env = authEnv();
  // 비밀번호가 설정되지 않음: 프로덕션은 잠그고 안내, 개발은 그대로 연다
  if (!env.password || !env.secret) {
    if (env.production) return fail(LOCKED_MESSAGE, 503);
    return NextResponse.json({ ok: true, required: false });
  }

  let password = "";
  try {
    const body = (await request.json()) as { password?: unknown } | null;
    password = typeof body?.password === "string" ? body.password : "";
  } catch {
    return fail("비밀번호를 보내 주세요.", 400);
  }

  if (!(await passwordMatches(password, env.password))) {
    await new Promise((resolve) => setTimeout(resolve, FAIL_DELAY_MS));
    return fail("비밀번호가 맞지 않습니다.", 401);
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.set({
    name: AUTH_COOKIE,
    value: await signSession(env.secret),
    httpOnly: true,
    sameSite: "lax",
    secure: env.production,
    path: "/",
    maxAge: AUTH_MAX_AGE_SEC,
  });
  return res;
}
