// 정규화 규칙 시험: 같다고 볼 것(공백·쉼표·한자)과 같다고 보면 안 되는 것을 함께 확인한다.
import { describe, expect, it } from "vitest";
import {
  normalizeAddress,
  normalizeAmount,
  normalizeArea,
  normalizeLotNumber,
  normalizeUnitNumber,
  normalizeReceiptNumber,
  normalizeText,
  parseDate,
} from "./normalize";

describe("normalizeText", () => {
  it("공백·줄바꿈·전각 공백을 없앤다", () => {
    expect(normalizeText(" 서울특별시  강남구\n역삼동　")).toBe("서울특별시강남구역삼동");
  });

  it("쉼표(전각 포함)를 없앤다", () => {
    expect(normalizeText("1,234，567")).toBe("1234567");
  });

  it("金 같은 한자도 지운다", () => {
    expect(normalizeText("金120,000,000원")).toBe("120000000원");
  });

  it("대응표에 없는 한자는 지운다 (한자는 검사하지 않음)", () => {
    expect(normalizeText("홍길동(洪吉童)")).toBe("홍길동");
    expect(normalizeText("홍길동（洪吉童）")).toBe("홍길동"); // 전각 괄호
    expect(normalizeText("서울特別市 강남구")).toBe("서울강남구");
  });

  it("한자로만 적힌 값은 빈 값이 된다", () => {
    expect(normalizeText("洪吉童")).toBe("");
  });

  it("한자가 아닌 괄호 내용은 그대로 남긴다", () => {
    expect(normalizeText("역삼동(123-4)")).toBe("역삼동(123-4)");
  });

  it("전각 숫자를 일반 숫자로 바꾼다", () => {
    expect(normalizeText("１２３")).toBe("123");
  });

  it("㎡와 m²를 같게 본다", () => {
    expect(normalizeText("84.97㎡")).toBe(normalizeText("84.97m²"));
  });

  it("글자가 다르면 그대로 다르게 남긴다", () => {
    expect(normalizeText("홍길동")).not.toBe(normalizeText("홍길돈"));
  });
});

describe("normalizeAmount", () => {
  it("금·원·원정·쉼표·공백·한자를 떼고 숫자만 남긴다", () => {
    expect(normalizeAmount("金 120,000,000원정")).toBe("120000000");
    expect(normalizeAmount("金120,000,000圓")).toBe("120000000");
    expect(normalizeAmount("금120000000원")).toBe("120000000");
    expect(normalizeAmount("120,000,000")).toBe("120000000");
  });

  it("숫자를 한글로 쓴 금액은 자동 변환하지 않는다 (확인 필요)", () => {
    expect(normalizeAmount("금일억이천만원")).toBeNull();
  });

  it("숫자 외 글자가 섞이면 null", () => {
    expect(normalizeAmount("금 12O,000,000원")).toBeNull(); // 영문 O
  });
});

describe("normalizeReceiptNumber", () => {
  it("제·호를 떼고 숫자만 남긴다", () => {
    expect(normalizeReceiptNumber("제12345호")).toBe("12345");
    expect(normalizeReceiptNumber("제 12345 호")).toBe("12345");
  });

  it("숫자가 아닌 글자가 섞이면 null", () => {
    expect(normalizeReceiptNumber("제1234S호")).toBeNull();
  });
});

describe("parseDate", () => {
  it("여러 형식을 같은 연·월·일로 읽는다", () => {
    const expected = { year: 2026, month: 11, day: 4 };
    expect(parseDate("2026년 11월 4일")).toEqual(expected);
    expect(parseDate("2026.11.04")).toEqual(expected);
    expect(parseDate("2026. 11. 4.")).toEqual(expected);
    expect(parseDate("2026-11-04")).toEqual(expected);
    expect(parseDate("2026/11/4")).toEqual(expected);
  });

  it("달력에 없는 날짜는 null", () => {
    expect(parseDate("2026년 2월 30일")).toBeNull();
  });

  it("형식이 다르면 null", () => {
    expect(parseDate("11월 4일")).toBeNull();
  });
});

// 2026-11-05 사용자 결정: 지번·면적·호수는 표기만 다르면 같은 값
describe("표기만 다른 지번·면적·호수", () => {
  it("지번: 123-4 = 123번지4 = 123번지의4 = 123의4, 123번지 = 123", () => {
    for (const s of ["123번지4", "123번지의4", "123의4", "123 번지 4"]) expect(normalizeLotNumber(s), s).toBe("123-4");
    expect(normalizeLotNumber("123번지")).toBe("123");
  });
  it("지번: 숫자나 '산'이 다르면 다른 값", () => {
    expect(normalizeLotNumber("123-5")).not.toBe(normalizeLotNumber("123번지4"));
    expect(normalizeLotNumber("산12")).not.toBe(normalizeLotNumber("12"));
  });
  it("면적: ㎡·m²·m2·제곱미터·평방미터, 소수 끝 0은 같은 값", () => {
    for (const s of ["59.82㎡", "59.82 m²", "59.82m2", "59.82제곱미터", "59.82 평방미터", "59.820㎡", "59.82"]) expect(normalizeArea(s), s).toBe("59.82");
    expect(normalizeArea("84.00㎡")).toBe("84");
  });
  it("면적: 숫자 한 자리라도 다르면 다른 값", () => {
    expect(normalizeArea("59.83㎡")).not.toBe(normalizeArea("59.82㎡"));
    expect(normalizeArea("5.982㎡")).not.toBe(normalizeArea("59.82㎡"));
  });
  it("호수: 제2층 제201호 = 2층 201호", () => {
    expect(normalizeUnitNumber("제2층 제201호")).toBe(normalizeUnitNumber("2층 201호"));
    expect(normalizeUnitNumber("제2층 제202호")).not.toBe(normalizeUnitNumber("2층 201호"));
  });
});

describe("normalizeArea: 소수 둘째 자리까지만 비교 (2026-11-16 사용자 결정)", () => {
  it("셋째 자리부터는 버리고 비교한다 (반올림 아님)", () => {
    expect(normalizeArea("68.991㎡")).toBe(normalizeArea("68.99㎡"));
    expect(normalizeArea("99.642911㎡")).toBe(normalizeArea("99.6429㎡"));
    expect(normalizeArea("59.829㎡")).toBe("59.82");
    expect(normalizeArea("84.004㎡")).toBe("84");
    expect(normalizeArea("1층 51.369㎡, 2층 50.1㎡")).toBe(normalizeArea("1층 51.36㎡, 2층 50.10㎡"));
  });
  it("둘째 자리까지가 다르면 다른 값이다", () => {
    expect(normalizeArea("68.98㎡")).not.toBe(normalizeArea("68.991㎡"));
    expect(normalizeArea("68.9㎡")).not.toBe(normalizeArea("68.99㎡"));
  });
});

describe("normalizeArea: 일반건물 층별 면적 (2026-11-09)", () => {
  it("층마다 숫자를 정리해 비교한다 (끝 0·단위 표기 무시)", () => {
    expect(normalizeArea("1층 51.36㎡, 2층 50.10㎡")).toBe(normalizeArea("1층 51.36m2, 2층 50.1㎡"));
    expect(normalizeArea("1층 51.36㎡, 2층 50.1㎡")).not.toBe(normalizeArea("1층 51.36㎡, 2층 50.2㎡"));
    expect(normalizeArea("1층 51.36㎡")).not.toBe(normalizeArea("1층 51.36㎡, 2층 50.1㎡"));
  });
});

// 2026-12-03 사용자 요청: 시·도 축약 표기를 같은 값으로 본다
describe("normalizeAddress", () => {
  it("시·도를 정식 표기로 모은다 (17개)", () => {
    const same = [
      ["서울", "서울특별시"],
      ["부산", "부산광역시"],
      ["대구", "대구광역시"],
      ["인천", "인천광역시"],
      ["광주", "광주광역시"],
      ["대전", "대전광역시"],
      ["울산", "울산광역시"],
      ["세종", "세종특별자치시"],
      ["경기", "경기도"],
      ["강원", "강원특별자치도"],
      ["충북", "충청북도"],
      ["충남", "충청남도"],
      ["전북", "전북특별자치도"],
      ["전남", "전라남도"],
      ["경북", "경상북도"],
      ["경남", "경상남도"],
      ["제주", "제주특별자치도"],
    ] as const;
    for (const [short, full] of same) {
      expect(normalizeAddress(`${short} 가상시 나라동`), short).toBe(normalizeAddress(`${full} 가상시 나라동`));
    }
  });

  it("옛 이름·시 표기도 정식 표기와 같게 본다", () => {
    expect(normalizeAddress("강원도 가상시 나라동")).toBe(normalizeAddress("강원특별자치도 가상시 나라동"));
    expect(normalizeAddress("전라북도 가상시 나라동")).toBe(normalizeAddress("전북특별자치도 가상시 나라동"));
    expect(normalizeAddress("서울시 강남구 역삼동")).toBe(normalizeAddress("서울특별시 강남구 역삼동"));
  });

  it("공백·구두점 차이는 같은 값, 다른 동은 다른 값", () => {
    expect(normalizeAddress("서울특별시 강남구 역삼동.")).toBe(normalizeAddress("서울특별시  강남구 역삼동"));
    expect(normalizeAddress("경기도 성남시 분당구 정자동")).not.toBe(normalizeAddress("경기도 성남시 분당구 정자1동"));
  });

  it("맨 앞의 시·도만 바꾼다 (「경기도 광주시」의 광주시는 그대로)", () => {
    expect(normalizeAddress("경기도 광주시 초월읍")).toBe(normalizeAddress("경기도 광주시 초월읍"));
    expect(normalizeAddress("경기도 광주시 초월읍")).not.toBe(normalizeAddress("광주광역시 초월읍"));
  });
});
