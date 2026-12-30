// Алтны нөөцийн судалгааны төрлүүд + клиент талын fetch.
// Тооцоолол нь сервер дээр (src/lib/server/goldReserveReport.ts) хийгдэж,
// /api/reports/gold-reserve-ээр ирнэ.

import { getFirebaseAuth } from "@/lib/firebase/client";

export type YearRow = {
  year: number;
  bought: number;
  orders: number;
  buyers: number;
  /** Анх удаа тухайн жил худалдаж авсан хүн */
  newBuyers: number;
  /** Тухайн жил 2+ удаа авсан хүн */
  repeatBuyers: number;
  /** Өмнөх жилийн худалдан авагчдаас энэ жил дахин авсан хувь */
  retentionPct: number | null;
  avgOrderGrams: number;
  /** Биетээр авсан, г */
  phys: number;
  /** Бидэнд буцааж зарсан, г */
  sold: number;
  /** Буцааж зарсан алтад төлсөн дүн, ₮ */
  soldMnt: number;
  /** Төрөл бүртгэгдээгүй (2026-02-с өмнөх), г */
  unspec: number;
  wd: number;
  wdCount: number;
  net: number;
  cum: number;
  /** Борлуулалтын орлого, ₮ */
  revenue: number;
  /** Дундаж зарсан үнэ, ₮/г */
  avgPricePerGram: number;
};

export type MonthRow = {
  month: string; // YYYY-MM
  bought: number;
  orders: number;
  phys: number;
  sold: number;
  unspec: number;
  wd: number;
  net: number;
  cum: number;
};

export const HOLD_BUCKETS = [
  "0 өдөр",
  "1–7 өдөр",
  "8–30 өдөр",
  "31–90 өдөр",
  "91–180 өдөр",
  "181–365 өдөр",
  "1 жилээс дээш",
] as const;
export type HoldBucket = (typeof HOLD_BUCKETS)[number];

export type BucketGrams = Record<HoldBucket, number>;

export type CohortRow = {
  year: number;
  bought: number;
  withdrawn: number;
  held: number;
};

export type DistBucket = { label: string; count: number };

export type InvestorMetrics = {
  /** Нөөцийн үнэлгээ өнөөдрийн ханшаар, ₮ */
  reserveValueMnt: number;
  totalRevenueMnt: number;
  totalBuybackMnt: number;
  /** Авагдсан алтны жинлэсэн дундаж хадгалсан хугацаа, өдөр */
  avgHoldDays: number;
  /** Одоо байгаа алтны жинлэсэн дундаж нас, өдөр */
  avgAgeDays: number;
  last6AvgWithdrawn: number;
  last6AvgBought: number;
  /** Нөөц / сүүлийн 6 сарын дундаж авалт = хэдэн сарын хүрэлцээ */
  coverMonths: number | null;
  ordersPerBuyer: number;
  avgOrderGrams: number;
  /** Бүх цаг үед 2+ захиалга өгсөн худалдан авагчийн хувь */
  repeatBuyerPct: number;
  /** Бүх цаг үед авсан / зарсан, % */
  redemptionPct: number;
};

export type DormancyRow = {
  label: string;
  users: number;
  grams: number;
};

export type LastOpenedRow = DormancyRow & {
  /** Энэ бүлгийн дотроос алтандаа 6+ сар хөдөлгөөн хийгээгүй хэрэглэгч */
  dormant6m: number;
};

/**
 * Одоо алттай хэрэглэгчдийн алтандаа сүүлд хийсэн хөдөлгөөн (худалдан авалт,
 * авалт/зарах хүсэлт, бэлэг илгээх/хүлээн авах) ба аппаа сүүлд нээсэн огноо.
 */
export type DormancyReport = {
  holders: number;
  grams: number;
  /** "N+ сар хөдөлгөөнгүй" — хуримтлагдсан (3+ сар дотор 6+ сар орно) */
  thresholds: (DormancyRow & { minDays: number })[];
  /** Давхцалгүй бүлгүүд */
  buckets: DormancyRow[];
  /** Алтны гүйлгээ олдоогүй (хуучин системээс шилжсэн г.м.) үлдэгдэлтэй */
  noRecord: { users: number; grams: number };
  lastOpened: {
    /** last_opened_at бүртгэж эхэлсэн хамгийн эрт огноо (YYYY-MM-DD) */
    trackedSince: string | null;
    rows: LastOpenedRow[];
  };
  /** 6+ сар хөдөлгөөнгүй БӨГӨӨД 90+ хоног (эсвэл бүртгэл эхэлснээс хойш) апп нээгээгүй */
  dormantAndAway: { users: number; grams: number };
};

export type GoldReserveReport = {
  computedAt: string; // ISO
  dataFrom: string; // YYYY-MM-DD (эхний захиалга)
  dataTo: string; // YYYY-MM-DD (тооцсон өдөр)
  goldRate: { rate: number; updatedAt: string | null };
  investor: InvestorMetrics;
  reserve: {
    total: number;
    userBalance: number;
    usersWithGold: number;
    investments: number;
    giftPending: number;
    silverBalance: number;
  };
  totals: {
    bought: number;
    orders: number;
    withdrawn: number;
    withdrawCount: number;
    phys: number;
    sold: number;
    unspec: number;
    /** Биетээр гарсан = phys + unspec */
    physicalOut: number;
    /** Зарсан − авсан (нөөцтэй тулгах) */
    netFlow: number;
  };
  yearly: YearRow[];
  monthly: MonthRow[];
  /** Авагдсан алтны хадгалагдсан хугацаа (FIFO), г */
  holdAll: BucketGrams;
  /** Авалтын жил|төрөл → хугацааны бүлэг → г */
  holdByYearType: Record<string, BucketGrams>;
  /** Одоо хадгалагдаж буй алтны нас, г */
  ageNow: BucketGrams;
  /** FIFO-д холбогдоогүй авалт, г */
  unallocated: number;
  cohort: CohortRow[];
  buyers: {
    total: number;
    everWithdrew: number;
    neverWithdrew: number;
    fullOut: number;
  };
  distribution: DistBucket[];
  top10Sum: number;
  top100Share: number; // %
  peakMonth: { month: string; wd: number; phys: number } | null;
  dormancy: DormancyReport;
};

export type GoldReserveResponse = {
  status: string;
  data: GoldReserveReport;
  cached: boolean;
};

export async function fetchGoldReserveReport(
  refresh = false
): Promise<GoldReserveResponse> {
  const user = getFirebaseAuth().currentUser;
  if (!user) throw new Error("Нэвтрэх шаардлагатай.");
  const token = await user.getIdToken();
  const res = await fetch(
    `/api/reports/gold-reserve${refresh ? "?refresh=1" : ""}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    /* no body */
  }
  if (!res.ok) {
    const obj = (payload ?? {}) as Record<string, unknown>;
    const msg =
      (typeof obj.msg === "string" && obj.msg) ||
      `Тайлан ачааллахад алдаа гарлаа (${res.status}).`;
    throw new Error(msg);
  }
  return payload as GoldReserveResponse;
}

export function sumBuckets(b: BucketGrams): number {
  return HOLD_BUCKETS.reduce((s, k) => s + (b[k] || 0), 0);
}
