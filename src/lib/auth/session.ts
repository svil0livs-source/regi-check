// 접속 비밀번호 보호: 비밀번호를 코드에 두지 않고 환경변수(ACCESS_PASSWORD)로만 받는다 (2026-12-03).
// 로그인하면 서명된 쿠키 하나를 주고, 서버는 그 서명과 만료 시각만 확인한다. 서버에 세션을 저장하지 않는다.
// 여기 있는 함수는 Next.js에 기대지 않는 순수 함수라 시험(vitest)이 그대로 부른다.

/** 로그인 쿠키 이름 */
export const AUTH_COOKIE = "lv-access";
/** 로그인을 기억하는 기간 (7일) */
export const AUTH_MAX_AGE_SEC = 60 * 60 * 24 * 7;

const TOKEN_VERSION = "v1";
/** 비밀번호 비교용 HMAC 키 (비밀 값이 아니다. 두 값을 같은 조건으로 해시해 비교 시간만 같게 만든다) */
const COMPARE_KEY = "legal-verify-password-compare";
const encoder = new TextEncoder();

function base64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
  return new Uint8Array(sig);
}

/** 두 글자를 같은 시간 동안 비교한다 (길이가 달라도 끝까지 본다) */
export function safeEqual(a: string, b: string): boolean {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * 비밀번호 비교: 두 값을 같은 키로 HMAC(길이가 늘 같은 32바이트)한 뒤 비교한다.
 * 글자 수나 앞부분이 맞는지에 따라 걸리는 시간이 달라지지 않는다 (타이밍 안전 비교).
 */
export async function passwordMatches(input: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([hmac(COMPARE_KEY, input), hmac(COMPARE_KEY, expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** 로그인 쿠키 값: v1.<만료 시각(ms)>.<서명> */
export async function signSession(secret: string, now = Date.now(), maxAgeSec = AUTH_MAX_AGE_SEC): Promise<string> {
  const payload = `${TOKEN_VERSION}.${now + maxAgeSec * 1000}`;
  return `${payload}.${base64Url(await hmac(secret, payload))}`;
}

/** 쿠키 값이 이 서버가 발급한 것이고 아직 유효한지 */
export async function verifySession(secret: string, token: string | undefined, now = Date.now()): Promise<boolean> {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_VERSION) return false;
  const expiry = Number(parts[1]);
  if (!Number.isFinite(expiry) || expiry <= now) return false;
  const expected = base64Url(await hmac(secret, `${parts[0]}.${parts[1]}`));
  return safeEqual(expected, parts[2]);
}
