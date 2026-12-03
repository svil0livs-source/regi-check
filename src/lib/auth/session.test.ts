// 접속 비밀번호 보호 시험: 서명 쿠키·비밀번호 비교·통과 판단 (2026-12-03)
import { describe, expect, it } from "vitest";
import { decideAccess, readCookie, type AuthEnv } from "@/lib/auth/gate";
import { AUTH_MAX_AGE_SEC, passwordMatches, safeEqual, signSession, verifySession } from "@/lib/auth/session";

const SECRET = "test-secret";
const env = (over: Partial<AuthEnv> = {}): AuthEnv => ({ password: "1234", secret: SECRET, production: false, ...over });

describe("서명 쿠키", () => {
  it("이 서버가 만든 쿠키는 유효하다", async () => {
    const token = await signSession(SECRET);
    expect(await verifySession(SECRET, token)).toBe(true);
    expect(token.startsWith("v1.")).toBe(true);
  });

  it("만료된 쿠키는 통과하지 못한다", async () => {
    const now = Date.now();
    const token = await signSession(SECRET, now, AUTH_MAX_AGE_SEC);
    expect(await verifySession(SECRET, token, now)).toBe(true);
    expect(await verifySession(SECRET, token, now + (AUTH_MAX_AGE_SEC + 1) * 1000)).toBe(false);
  });

  it("쿠키가 없거나 서명이 다르면 통과하지 못한다", async () => {
    expect(await verifySession(SECRET, undefined)).toBe(false);
    expect(await verifySession(SECRET, "")).toBe(false);
    expect(await verifySession(SECRET, "v1.9999999999999.abcdef")).toBe(false);
    expect(await verifySession("다른 열쇠", await signSession(SECRET))).toBe(false);
    const token = await signSession(SECRET);
    expect(await verifySession(SECRET, `${token}x`)).toBe(false);
    expect(await verifySession(SECRET, token.replace("v1.", "v2."))).toBe(false);
  });

  it("만료 시각을 바꿔 붙여도 서명이 맞지 않는다", async () => {
    const token = await signSession(SECRET, Date.now(), 60);
    const [version, , signature] = token.split(".");
    const forged = `${version}.${Date.now() + 9999999}.${signature}`;
    expect(await verifySession(SECRET, forged)).toBe(false);
  });
});

describe("비밀번호 비교", () => {
  it("같은 비밀번호만 통과한다", async () => {
    expect(await passwordMatches("1234", "1234")).toBe(true);
    expect(await passwordMatches("12345", "1234")).toBe(false);
    expect(await passwordMatches("", "1234")).toBe(false);
    expect(await passwordMatches("１２３４", "1234")).toBe(false);
  });

  it("safeEqual은 길이가 달라도 다르다고 본다", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });
});

describe("들여보낼지 판단", () => {
  it("비밀번호가 없는 개발 환경은 그대로 통과한다", async () => {
    expect(await decideAccess(undefined, env({ password: null, secret: null }))).toEqual({ allowed: true, state: "open" });
  });

  it("비밀번호가 없는 프로덕션은 잠근다", async () => {
    expect(await decideAccess(undefined, env({ password: null, secret: null, production: true }))).toEqual({ allowed: false, state: "locked" });
  });

  it("비밀번호가 있으면 로그인 쿠키가 있어야 통과한다", async () => {
    expect(await decideAccess(undefined, env())).toEqual({ allowed: false, state: "needs_login" });
    expect(await decideAccess("아무값", env())).toEqual({ allowed: false, state: "needs_login" });
    const token = await signSession(SECRET);
    expect(await decideAccess(token, env())).toEqual({ allowed: true, state: "authenticated" });
  });

  it("AUTH_SECRET으로 서명한 쿠키를 쓴다", async () => {
    const token = await signSession("별도 열쇠", Date.now(), 60);
    expect(await decideAccess(token, env({ secret: "별도 열쇠" }))).toEqual({ allowed: true, state: "authenticated" });
    expect((await decideAccess(token, env())).allowed).toBe(false);
  });
});

describe("요청 쿠키 읽기", () => {
  it("이름이 맞는 값만 꺼낸다", () => {
    expect(readCookie("a=1; lv-access=abc; b=2", "lv-access")).toBe("abc");
    expect(readCookie("lv-access=abc", "lv-access")).toBe("abc");
    expect(readCookie("lva=1", "lv-access")).toBeUndefined();
    expect(readCookie(null, "lv-access")).toBeUndefined();
    expect(readCookie("", "lv-access")).toBeUndefined();
    expect(readCookie("lv-access=", "lv-access")).toBe("");
  });
});
