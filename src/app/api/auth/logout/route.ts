// 접속 잠그기: 로그인 쿠키를 지운다 (2026-12-03).
import { NextResponse } from "next/server";
import { authEnv } from "@/lib/auth/server";
import { AUTH_COOKIE } from "@/lib/auth/session";

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set({
    name: AUTH_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: authEnv().production,
    path: "/",
    maxAge: 0,
  });
  return res;
}
