// 읽기 결과 되돌려 받기 검사 (2026-11-06)
import { describe, expect, it } from "vitest";
import { parseRegistryReadGroups, parseRegistryReads } from "./caseRequest";

const v = (text: string | null) => ({ text, uncertain: false });
const read = {
  properties: [{ location: v("서울"), lotNumber: v("1"), unitNumber: v("101호"), area: v("59.82㎡") }],
  owners: [v("홍길동")],
  mortgages: [
    {
      rank: "1", receiptNumber: v("제1호"), registrationDate: v("2020년1월1일"), maxClaimAmount: v("금1원"),
      debtors: [v("홍길동")], mortgagee: v("가은행"), mortgageeIdFront: v("110111"),
      transfers: [{ rank: "1-1", receiptNumber: v("제2호"), registrationDate: v("2021년1월1일"), assignee: v("나은행"), assigneeIdFront: v("110112") }],
    },
  ],
};

describe("parseRegistryReads", () => {
  it("올바른 모양은 받는다", () => {
    expect(parseRegistryReads(JSON.stringify([read, read]))).toEqual([read, read]);
  });
  it("빈 목록·틀린 모양은 받지 않는다", () => {
    expect(parseRegistryReads("[]")).toBeNull();
    expect(parseRegistryReads("x")).toBeNull();
    expect(parseRegistryReads(JSON.stringify([{ ...read, owners: [{ text: 1, uncertain: false }] }]))).toBeNull();
  });
  it("등록번호 뒷자리가 섞이면 받지 않는다", () => {
    const bad = structuredClone(read);
    bad.mortgages[0].mortgageeIdFront = v("110111-1234567");
    expect(parseRegistryReads(JSON.stringify([bad]))).toBeNull();
  });
});

describe("parseRegistryReadGroups (2026-11-09: 스캔본 읽기 묶음 + 글자 PDF)", () => {
  it("묶음 목록을 받고, 모양이 틀린 묶음이 하나라도 있으면 받지 않는다", () => {
    expect(parseRegistryReadGroups(JSON.stringify([[read, read], [read]]))).toEqual([[read, read], [read]]);
    expect(parseRegistryReadGroups(JSON.stringify([[read], []]))).toBeNull();
    expect(parseRegistryReadGroups(JSON.stringify([]))).toBeNull();
    expect(parseRegistryReadGroups(JSON.stringify([[read], [read], [read], [read], [read]]))).toBeNull();
  });
});

// 2026-12-03: 표제부의 도로명주소와 「확인 필요」 까닭도 서버로 넘어가야 한다 (글자 PDF는 브라우저가 읽어 보낸다)
describe("parseRegistryReads: 도로명주소·소재지 못 읽은 까닭 (2026-12-03)", () => {
  it("도로명주소 칸과 까닭을 그대로 받는다", () => {
    const withRoad = {
      ...read,
      properties: [
        {
          ...read.properties[0],
          roadAddress: v("서울특별시 강남구 테헤란로 123"),
          roadLocation: v("서울특별시 강남구 테헤란로"),
          roadNumber: v("123"),
        },
      ],
      addressIssue: "noAddressShape",
    };
    expect(parseRegistryReads(JSON.stringify([withRoad]))).toEqual([withRoad]);
  });

  it("도로명주소 칸이 없으면 예전 모양 그대로 받는다", () => {
    expect(parseRegistryReads(JSON.stringify([read]))).toEqual([read]);
  });

  it("모르는 까닭 값은 쓰지 않는다", () => {
    expect(parseRegistryReads(JSON.stringify([{ ...read, addressIssue: "기타" }]))).toEqual([read]);
  });
});
