// 소재지 주소 추출기 시험 (2026-12-03). 예전 정규식이 실패하던 9가지 표기를 모두 다룬다.
import { describe, expect, it } from "vitest";
import { extractSiteAddress, extractSiteAddressFromLines, findAddresses, findLocationChains, segmentChain } from "./siteAddress";

const site = (t: string) => {
  const a = extractSiteAddress(t);
  return [a.location, a.lotNumber];
};

describe("extractSiteAddress: 예전에 실패하던 표기", () => {
  it("동 주소", () => {
    expect(site("경기도 성남시 분당구 정자동 7")).toEqual(["경기도 성남시 분당구 정자동", "7"]);
  });

  it("읍·면 주소 (2026-12-03)", () => {
    expect(site("경기도 이천시 부발읍 123-4")).toEqual(["경기도 이천시 부발읍", "123-4"]);
    expect(site("경기도 화성시 정남면 55")).toEqual(["경기도 화성시 정남면", "55"]);
    expect(site("경기도 이천시 부발읍 신둔리 123-4")).toEqual(["경기도 이천시 부발읍 신둔리", "123-4"]);
  });

  it("산 지번", () => {
    expect(site("서울특별시 강남구 역삼동 산 12-4")).toEqual(["서울특별시 강남구 역삼동", "산 12-4"]);
    expect(site("서울특별시 강남구 역삼동 산12-4")).toEqual(["서울특별시 강남구 역삼동", "산 12-4"]);
  });

  it("OCR이 띄어쓰기를 놓친 줄", () => {
    expect(site("경기도성남시분당구정자동7")).toEqual(["경기도성남시분당구정자동", "7"]);
    expect(site("서울특별시강남구역삼동산12-4")).toEqual(["서울특별시강남구역삼동", "산 12-4"]);
  });

  it("도(道)를 뺀 주소", () => {
    expect(site("성남시 분당구 정자동 7")).toEqual(["성남시 분당구 정자동", "7"]);
    expect(site("경기 이천시 부발읍 신둔리 123-4")).toEqual(["경기 이천시 부발읍 신둔리", "123-4"]);
  });

  it("지번 뒤 꼬리 표기 (번지·마침표·쉼표·외)", () => {
    expect(site("서울특별시 가나구 다라동 825-2번지")).toEqual(["서울특별시 가나구 다라동", "825-2"]);
    expect(site("서울특별시 가나구 다라동 825-2.")).toEqual(["서울특별시 가나구 다라동", "825-2"]);
    expect(site("서울특별시 가나구 다라동 639, 640 마바아파트")).toEqual(["서울특별시 가나구 다라동", "639"]);
    expect(site("서울특별시 가나구 다라동 639외 1필지 마바아파트")).toEqual(["서울특별시 가나구 다라동", "639"]);
  });

  it("전각 숫자", () => {
    expect(site("경기도 성남시 분당구 정자동 ７")).toEqual(["경기도 성남시 분당구 정자동", "7"]);
  });

  it("앞에 붙은 번호·칸 이름은 값에 넣지 않는다", () => {
    expect(site("1. 경기도 성남시 분당구 정자동 7")).toEqual(["경기도 성남시 분당구 정자동", "7"]);
    expect(site("소재지 : 경기도 성남시 분당구 정자동 7")).toEqual(["경기도 성남시 분당구 정자동", "7"]);
    expect(site("1     2005년3월2일      경기도 성남시 분당구 정자동 7    철근콘크리트구조")).toEqual([
      "경기도 성남시 분당구 정자동",
      "7",
    ]);
  });

  it("도로명만 있는 주소", () => {
    const a = extractSiteAddress("서울특별시 강남구 테헤란로 123");
    expect(a.location).toBeNull();
    expect(a.lotNumber).toBeNull();
    expect([a.roadLocation, a.roadNumber, a.roadAddress]).toEqual(["서울특별시 강남구 테헤란로", "123", "서울특별시 강남구 테헤란로 123"]);
  });

  it("「[도로명주소] …」가 함께 있으면 지번주소와 도로명주소를 모두 돌려준다", () => {
    const a = extractSiteAddress(
      "1  2020년1월20일  서울특별시 가상구 나라동 123-4 [도로명주소] 서울특별시 가상구 나라로1길 2  철근콘크리트구조",
    );
    expect([a.location, a.lotNumber]).toEqual(["서울특별시 가상구 나라동", "123-4"]);
    expect([a.roadLocation, a.roadNumber]).toEqual(["서울특별시 가상구 나라로1길", "2"]);
  });
});

describe("extractSiteAddress: 주소가 아닌 것을 주소로 잡지 않는다", () => {
  it("건물 동 표시·호수·층은 주소가 아니다", () => {
    expect(site("예시마을아파트 102동            15층 아파트             제30장")).toEqual([null, null]);
    expect(site("1  2010년4월8일  제8층 제809호  철근콘크리트구조 80㎡  전산도면번호")).toEqual([null, null]);
  });

  it("뒤 칸 글자가 붙어 읽혀도 마지막 법정동까지만 소재지로 본다", () => {
    // 「철근콘크리트구」는 구로, 「철근콘크리」는 리로 끝나 사슬에 섞인다
    expect(site("1  2020년1월20일  서울특별시 가상구 나라동  철근콘크리트구조 슬래브지붕")).toEqual([null, null]);
    expect(findLocationChains("서울특별시 가상구 나라동  철근콘크리트구조")[0].chain).toBe("서울특별시 가상구 나라동");
  });
});

describe("extractSiteAddressFromLines: 두 줄로 감긴 주소", () => {
  it("칸이 좁아 소재지와 지번이 두 줄로 갈라져도 읽는다 (2026-12-03)", () => {
    const a = extractSiteAddressFromLines(["1  2005년3월2일  경기도 성남시 분당구", "정자동 7 예시마을아파트 102동"]);
    expect([a.location, a.lotNumber]).toEqual(["경기도 성남시 분당구 정자동", "7"]);
  });

  it("한 줄만 볼 때보다 여러 줄로 볼 때 더 온전한 주소를 고른다", () => {
    const a = extractSiteAddressFromLines(["경기도 이천시 부발읍", "신둔리 123-4"]);
    expect([a.location, a.lotNumber]).toEqual(["경기도 이천시 부발읍 신둔리", "123-4"]);
  });

  it("「[도로명주소]」 표시만 있고 주소가 다음 줄에 있어도 읽는다", () => {
    const a = extractSiteAddressFromLines([
      "1  2020년1월20일  서울특별시 가상구 나라동 123-4 [도로명주소]  1층 51.36㎡",
      "서울특별시 가상구 나라로1길 2  2층 50.1㎡",
    ]);
    expect(a.roadAddress).toBe("서울특별시 가상구 나라로1길 2");
  });
});

describe("segmentChain·findAddresses", () => {
  it("행정구역 낱말로 나눈다", () => {
    expect(segmentChain("경기도 성남시 분당구 정자동")).toEqual(["경기도", "성남시", "분당구", "정자동"]);
  });

  it("낱말 끝의 접미는 가장 길게 잡는다 (예시로를 예시로 끊지 않는다)", () => {
    expect(segmentChain("예시로")).toEqual(["예시로"]);
    expect(findAddresses("경기도 이천시 부발읍 예시로 12")[0]).toMatchObject({ kind: "road", number: "12" });
  });
});
