import "server-only";
import { AggregateField, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase/admin";
import {
  HOLD_BUCKETS,
  type BucketGrams,
  type CohortRow,
  type DormancyReport,
  type GoldReserveReport,
  type HoldBucket,
  type MonthRow,
  type YearRow,
} from "@/lib/report/goldReserve";

/**
 * Алтны нөөцийн судалгааг бүх цаг үеийн orders / withdraws / users өгөгдлөөс
 * тооцно. Зөвхөн бодит гүйлгээ:
 *   - зарсан: orders — type deposit, metal_id 1, payment_status success,
 *     admin_status success
 *   - авсан:  withdraws — metal_id 1, status verified
 * Pending төлөвтэй юуг ч тооцохгүй.
 *
 * Үр дүнг analytics/gold_reserve_report баримтад кэшлэнэ (computeAndCache).
 */

const CACHE_DOC = adminDb.collection("analytics").doc("gold_reserve_report");
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 цаг
// Тайлангийн бүтэц өөрчлөгдөх бүрд нэмэгдүүлнэ: хуучин бүтэцтэй кэшийг
// хэрэглэхгүй, дахин тооцно (хуучин payload-д шинэ талбар байхгүйгээс
// клиент дээр алдаа гарахаас сэргийлнэ).
const SCHEMA_VERSION = 3;

// Улаанбаатар UTC+8 (зуны цаг байхгүй). Огноог +8 цаг шилжүүлээд UTC
// getter-ээр уншвал УБ-ын календарийн огноо гарна.
const UB_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function ub(d: Date): Date {
  return new Date(d.getTime() + UB_OFFSET_MS);
}
function ubYear(d: Date): number {
  return ub(d).getUTCFullYear();
}
function ubMonthKey(d: Date): string {
  const u = ub(d);
  return `${u.getUTCFullYear()}-${String(u.getUTCMonth() + 1).padStart(2, "0")}`;
}
function ubDateKey(d: Date): string {
  return ub(d).toISOString().slice(0, 10);
}
function ubDayIndex(d: Date): number {
  return Math.floor((d.getTime() + UB_OFFSET_MS) / DAY_MS);
}

function toDate(v: unknown): Date | null {
  if (!v) return null;
  if (v instanceof Timestamp) return v.toDate();
  if (v instanceof Date) return v;
  if (typeof v === "object" && v !== null && "toDate" in v) {
    const fn = (v as { toDate?: () => Date }).toDate;
    if (typeof fn === "function") return fn.call(v);
  }
  return null;
}

function bucketOf(days: number): HoldBucket {
  if (days <= 0) return "0 өдөр";
  if (days <= 7) return "1–7 өдөр";
  if (days <= 30) return "8–30 өдөр";
  if (days <= 90) return "31–90 өдөр";
  if (days <= 180) return "91–180 өдөр";
  if (days <= 365) return "181–365 өдөр";
  return "1 жилээс дээш";
}

function emptyBuckets(): BucketGrams {
  const b = {} as BucketGrams;
  for (const k of HOLD_BUCKETS) b[k] = 0;
  return b;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

type Lot = { d: Date; qty: number; uid: string; gift: boolean };
type Out = {
  d: Date;
  qty: number;
  uid: string;
  type: "taken_physically" | "sold_to_us" | "unspecified" | "gift";
  /** Бидэнд буцааж зарсан үеийн төлсөн дүн, ₮ */
  price: number;
};

async function loadSoldLots(): Promise<{ lots: Lot[]; revenueByYear: Map<number, number>; orderCount: number }> {
  const snap = await adminDb
    .collection("orders")
    .where("payment_status", "==", "success")
    .select("user_id", "type", "metal_id", "quantity", "admin_status", "created_at", "amount")
    .get();
  const lots: Lot[] = [];
  const revenueByYear = new Map<number, number>();
  for (const doc of snap.docs) {
    const o = doc.data();
    if (o.type !== "deposit") continue;
    if (Number(o.metal_id) !== 1) continue;
    if (o.admin_status !== "success") continue;
    const d = toDate(o.created_at);
    const qty = Number(o.quantity) || 0;
    if (!d || qty <= 0) continue;
    lots.push({ d, qty, uid: String(o.user_id || ""), gift: false });
    const y = ubYear(d);
    revenueByYear.set(y, (revenueByYear.get(y) || 0) + (Number(o.amount) || 0));
  }
  return { lots, revenueByYear, orderCount: lots.length };
}

async function loadWithdraws(): Promise<Out[]> {
  const snap = await adminDb
    .collection("withdraws")
    .where("status", "==", "verified")
    .select("user_id", "metal_id", "quantity", "withdraw_type", "verified_at", "created_at", "price")
    .get();
  const outs: Out[] = [];
  for (const doc of snap.docs) {
    const w = doc.data();
    if (Number(w.metal_id) !== 1) continue;
    const d = toDate(w.verified_at) || toDate(w.created_at);
    const qty = Number(w.quantity) || 0;
    if (!d || qty <= 0) continue;
    const t =
      w.withdraw_type === "taken_physically" || w.withdraw_type === "sold_to_us"
        ? w.withdraw_type
        : "unspecified";
    outs.push({ d, qty, uid: String(w.user_id || ""), type: t, price: Number(w.price) || 0 });
  }
  return outs;
}

async function loadGifts(): Promise<{
  received: { d: Date; qty: number; from: string; to: string }[];
  pendingGrams: number;
  /** Бэлэг илгээсэн (бүх төлөв) / хүлээн авсан хэрэглэгчийн хөдөлгөөн */
  activity: { uid: string; d: Date }[];
}> {
  const snap = await adminDb
    .collection("gift_orders")
    .select("status", "quantity", "metal_id", "created_at", "sender", "receiver")
    .get();
  const received: { d: Date; qty: number; from: string; to: string }[] = [];
  const activity: { uid: string; d: Date }[] = [];
  let pendingGrams = 0;
  for (const doc of snap.docs) {
    const g = doc.data();
    if (Number(g.metal_id) !== 1) continue;
    const qty = Number(g.quantity) || 0;
    if (g.status === "pending") pendingGrams += qty;
    const d = toDate(g.created_at);
    if (d && g.sender?.uid) activity.push({ uid: String(g.sender.uid), d });
    if (g.status !== "received") continue;
    if (!d || qty <= 0) continue;
    if (g.receiver?.uid) activity.push({ uid: String(g.receiver.uid), d });
    received.push({
      d,
      qty,
      from: String(g.sender?.uid || ""),
      to: String(g.receiver?.uid || ""),
    });
  }
  return { received, pendingGrams, activity };
}

/** Шийдвэрлэгдээгүй алтны авалт/зарах хүсэлт — хэрэглэгчийн хөдөлгөөн гэж тооцно. */
async function loadPendingWithdrawActivity(): Promise<{ uid: string; d: Date }[]> {
  const snap = await adminDb
    .collection("withdraws")
    .where("status", "==", "pending")
    .select("user_id", "metal_id", "created_at")
    .get();
  const out: { uid: string; d: Date }[] = [];
  for (const doc of snap.docs) {
    const w = doc.data();
    if (Number(w.metal_id) !== 1) continue;
    const d = toDate(w.created_at);
    if (d && w.user_id) out.push({ uid: String(w.user_id), d });
  }
  return out;
}

type Holder = { uid: string; gold: number; lastOpened: Date | null };

async function loadGoldHolders(): Promise<Holder[]> {
  const snap = await adminDb
    .collection("users")
    .where("balance.gold", ">", 0)
    .select("balance", "last_opened_at")
    .get();
  return snap.docs.map((doc) => {
    const u = doc.data();
    return {
      uid: doc.id,
      gold: Number(u.balance?.gold) || 0,
      lastOpened: toDate(u.last_opened_at),
    };
  });
}

const DORMANT_THRESHOLDS = [
  { label: "3+ сар", minDays: 90 },
  { label: "6+ сар", minDays: 180 },
  { label: "1+ жил", minDays: 365 },
  { label: "2+ жил", minDays: 730 },
];

function dormantBucket(days: number): string {
  if (days < 90) return "3 сараас бага";
  if (days < 180) return "3–6 сар";
  if (days < 365) return "6–12 сар";
  if (days < 730) return "1–2 жил";
  return "2 жилээс дээш";
}
const DORMANT_BUCKETS = ["3 сараас бага", "3–6 сар", "6–12 сар", "1–2 жил", "2 жилээс дээш"];

const OPENED_NONE = "Бүртгэлгүй";
function openedBucket(days: number | null): string {
  if (days == null) return OPENED_NONE;
  if (days <= 7) return "7 хоногт";
  if (days <= 30) return "8–30 хоног";
  if (days <= 90) return "1–3 сар";
  if (days <= 180) return "3–6 сар";
  return "6 сараас дээш";
}
const OPENED_BUCKETS = ["7 хоногт", "8–30 хоног", "1–3 сар", "3–6 сар", "6 сараас дээш", OPENED_NONE];

function computeDormancy(
  holders: Holder[],
  activity: Iterable<{ uid: string; d: Date }>,
  nowIdx: number
): DormancyReport {
  const last = new Map<string, number>();
  for (const a of activity) {
    const i = ubDayIndex(a.d);
    const cur = last.get(a.uid);
    if (cur === undefined || i > cur) last.set(a.uid, i);
  }
  let trackedSince: Date | null = null;
  for (const h of holders) {
    if (h.lastOpened && (!trackedSince || h.lastOpened < trackedSince)) trackedSince = h.lastOpened;
  }

  const row = () => ({ users: 0, grams: 0 });
  const thr = DORMANT_THRESHOLDS.map(() => row());
  const bk = new Map(DORMANT_BUCKETS.map((k) => [k, row()]));
  const op = new Map(OPENED_BUCKETS.map((k) => [k, { ...row(), dormant6m: 0 }]));
  const noRecord = row();
  const away = row();
  let grams = 0;

  for (const h of holders) {
    grams += h.gold;
    const li = last.get(h.uid);
    const idle = li === undefined ? null : Math.max(0, nowIdx - li);
    if (idle == null) {
      noRecord.users++;
      noRecord.grams += h.gold;
    } else {
      const b = bk.get(dormantBucket(idle))!;
      b.users++;
      b.grams += h.gold;
      DORMANT_THRESHOLDS.forEach((t, i) => {
        if (idle >= t.minDays) {
          thr[i].users++;
          thr[i].grams += h.gold;
        }
      });
    }
    const openedDays = h.lastOpened ? Math.max(0, nowIdx - ubDayIndex(h.lastOpened)) : null;
    const o = op.get(openedBucket(openedDays))!;
    o.users++;
    o.grams += h.gold;
    // Гүйлгээ олдоогүй хэрэглэгчийг хөдөлгөөнгүй гэж үзнэ.
    const dormant6m = idle == null || idle >= 180;
    if (dormant6m) o.dormant6m++;
    if (dormant6m && (openedDays == null || openedDays > 90)) {
      away.users++;
      away.grams += h.gold;
    }
  }

  return {
    holders: holders.length,
    grams: r3(grams),
    thresholds: DORMANT_THRESHOLDS.map((t, i) => ({
      label: t.label,
      minDays: t.minDays,
      users: thr[i].users,
      grams: r3(thr[i].grams),
    })),
    buckets: DORMANT_BUCKETS.map((k) => ({ label: k, users: bk.get(k)!.users, grams: r3(bk.get(k)!.grams) })),
    noRecord: { users: noRecord.users, grams: r3(noRecord.grams) },
    lastOpened: {
      trackedSince: trackedSince ? ubDateKey(trackedSince) : null,
      rows: OPENED_BUCKETS.map((k) => {
        const v = op.get(k)!;
        return { label: k, users: v.users, grams: r3(v.grams), dormant6m: v.dormant6m };
      }),
    },
    dormantAndAway: { users: away.users, grams: r3(away.grams) },
  };
}

async function loadGoldRate(): Promise<{ rate: number; updatedAt: string | null }> {
  const snap = await adminDb.collection("latest_rates").doc("latest_gold_rate").get();
  const d = snap.exists ? snap.data() || {} : {};
  const at = toDate(d.updated_at);
  return { rate: Number(d.rate) || 0, updatedAt: at ? at.toISOString() : null };
}

async function loadInvestmentsOpen(): Promise<number> {
  const snap = await adminDb.collection("investments").select("balance").get();
  let sum = 0;
  for (const doc of snap.docs) sum += Math.max(0, Number(doc.data().balance) || 0);
  return sum;
}

async function loadUserStats(): Promise<{
  gold: number;
  silver: number;
  usersWithGold: number;
  distribution: { label: string; count: number }[];
  top10Sum: number;
  top100Sum: number;
}> {
  const users = adminDb.collection("users");
  const [goldAgg, silverAgg, withGold] = await Promise.all([
    users.aggregate({ gold: AggregateField.sum("balance.gold") }).get(),
    users.aggregate({ silver: AggregateField.sum("balance.silver") }).get(),
    users.where("balance.gold", ">", 0).count().get(),
  ]);

  const ranges: { label: string; lo: number; hi: number | null }[] = [
    { label: "1 г-аас бага", lo: 0, hi: 1 },
    { label: "1–4.99 г", lo: 1, hi: 5 },
    { label: "5–9.99 г", lo: 5, hi: 10 },
    { label: "10–49.99 г", lo: 10, hi: 50 },
    { label: "50–99.99 г", lo: 50, hi: 100 },
    { label: "100 г-аас дээш", lo: 100, hi: null },
  ];
  const distribution = await Promise.all(
    ranges.map(async (rg) => {
      let q =
        rg.lo === 0
          ? users.where("balance.gold", ">", 0)
          : users.where("balance.gold", ">=", rg.lo);
      if (rg.hi != null) q = q.where("balance.gold", "<", rg.hi);
      const c = await q.count().get();
      return { label: rg.label, count: c.data().count };
    })
  );

  const topSnap = await users
    .orderBy("balance.gold", "desc")
    .limit(100)
    .select("balance")
    .get();
  let top10Sum = 0;
  let top100Sum = 0;
  topSnap.docs.forEach((doc, i) => {
    const g = Number(doc.data().balance?.gold) || 0;
    if (i < 10) top10Sum += g;
    top100Sum += g;
  });

  return {
    gold: Number(goldAgg.data().gold) || 0,
    silver: Number(silverAgg.data().silver) || 0,
    usersWithGold: withGold.data().count,
    distribution,
    top10Sum,
    top100Sum,
  };
}

export async function computeGoldReserveReport(): Promise<GoldReserveReport> {
  const now = new Date();
  const [
    { lots, revenueByYear, orderCount },
    outs,
    gifts,
    investments,
    userStats,
    goldRate,
    holders,
    pendingWd,
  ] = await Promise.all([
    loadSoldLots(),
    loadWithdraws(),
    loadGifts(),
    loadInvestmentsOpen(),
    loadUserStats(),
    loadGoldRate(),
    loadGoldHolders(),
    loadPendingWithdrawActivity(),
  ]);

  // ---- Жил / сар
  type Agg = {
    bought: number;
    orders: number;
    buyers: Set<string>;
    /** Хэрэглэгч бүрийн тухайн үеийн захиалгын тоо (давтан худалдан авагч тоолоход) */
    ordersByBuyer: Map<string, number>;
    phys: number;
    sold: number;
    soldMnt: number;
    unspec: number;
    wd: number;
    wdCount: number;
  };
  const mk = (): Agg => ({
    bought: 0, orders: 0, buyers: new Set(), ordersByBuyer: new Map(),
    phys: 0, sold: 0, soldMnt: 0, unspec: 0, wd: 0, wdCount: 0,
  });
  const byYear = new Map<number, Agg>();
  const byMonth = new Map<string, Agg>();
  const get = <K,>(m: Map<K, Agg>, k: K) => {
    let v = m.get(k);
    if (!v) { v = mk(); m.set(k, v); }
    return v;
  };
  let firstDate: Date | null = null;
  for (const l of lots) {
    if (!firstDate || l.d < firstDate) firstDate = l.d;
    for (const a of [get(byYear, ubYear(l.d)), get(byMonth, ubMonthKey(l.d))]) {
      a.bought += l.qty;
      a.orders += 1;
      a.buyers.add(l.uid);
      a.ordersByBuyer.set(l.uid, (a.ordersByBuyer.get(l.uid) || 0) + 1);
    }
  }
  // Хэрэглэгч бүрийн анхны худалдан авалтын жил (шинэ худалдан авагч тоолоход)
  const firstYearByUser = new Map<string, number>();
  for (const l of lots) {
    const y = ubYear(l.d);
    const cur = firstYearByUser.get(l.uid);
    if (cur === undefined || y < cur) firstYearByUser.set(l.uid, y);
  }
  const newBuyersByYear = new Map<number, number>();
  for (const y of firstYearByUser.values()) newBuyersByYear.set(y, (newBuyersByYear.get(y) || 0) + 1);
  for (const o of outs) {
    for (const a of [get(byYear, ubYear(o.d)), get(byMonth, ubMonthKey(o.d))]) {
      a.wd += o.qty;
      a.wdCount += 1;
      if (o.type === "taken_physically") a.phys += o.qty;
      else if (o.type === "sold_to_us") {
        a.sold += o.qty;
        a.soldMnt += o.price;
      } else a.unspec += o.qty;
    }
  }

  let cum = 0;
  const yearKeys = [...byYear.keys()].sort();
  const yearly: YearRow[] = yearKeys.map((y, i) => {
    const a = byYear.get(y)!;
    const net = a.bought - a.wd;
    cum += net;
    const revenue = revenueByYear.get(y) || 0;
    let repeat = 0;
    for (const n of a.ordersByBuyer.values()) if (n >= 2) repeat++;
    // Өмнөх жилийн худалдан авагчдаас энэ жил дахин авсан хувь
    let retention: number | null = null;
    if (i > 0) {
      const prev = byYear.get(yearKeys[i - 1])!;
      let kept = 0;
      for (const u of prev.buyers) if (a.buyers.has(u)) kept++;
      retention = prev.buyers.size ? r3((100 * kept) / prev.buyers.size) : null;
    }
    return {
      year: y,
      bought: r3(a.bought),
      orders: a.orders,
      buyers: a.buyers.size,
      newBuyers: newBuyersByYear.get(y) || 0,
      repeatBuyers: repeat,
      retentionPct: retention,
      avgOrderGrams: a.orders ? r3(a.bought / a.orders) : 0,
      phys: r3(a.phys),
      sold: r3(a.sold),
      soldMnt: Math.round(a.soldMnt),
      unspec: r3(a.unspec),
      wd: r3(a.wd),
      wdCount: a.wdCount,
      net: r3(net),
      cum: r3(cum),
      revenue: Math.round(revenue),
      avgPricePerGram: a.bought ? Math.round(revenue / a.bought) : 0,
    };
  });
  cum = 0;
  const monthly: MonthRow[] = [...byMonth.keys()].sort().map((m) => {
    const a = byMonth.get(m)!;
    const net = a.bought - a.wd;
    cum += net;
    return {
      month: m,
      bought: r3(a.bought),
      orders: a.orders,
      phys: r3(a.phys),
      sold: r3(a.sold),
      unspec: r3(a.unspec),
      wd: r3(a.wd),
      net: r3(net),
      cum: r3(cum),
    };
  });

  // ---- FIFO: хадгалсан хугацаа
  type UserFlow = { lots: Lot[]; outs: Out[] };
  const byUser = new Map<string, UserFlow>();
  const flow = (uid: string) => {
    let f = byUser.get(uid);
    if (!f) { f = { lots: [], outs: [] }; byUser.set(uid, f); }
    return f;
  };
  for (const l of lots) flow(l.uid).lots.push(l);
  for (const o of outs) flow(o.uid).outs.push(o);
  for (const g of gifts.received) {
    // Хүлээн авсан бэлэг: хүлээн авагчийн худалдан авалт, илгээгчийн гарц.
    flow(g.to).lots.push({ d: g.d, qty: g.qty, uid: g.to, gift: true });
    flow(g.from).outs.push({ d: g.d, qty: g.qty, uid: g.from, type: "gift", price: 0 });
  }

  const holdAll = emptyBuckets();
  const holdByYearType: Record<string, BucketGrams> = {};
  const ageNow = emptyBuckets();
  const cohortBought = new Map<number, number>();
  const cohortWithdrawn = new Map<number, number>();
  const cohortHeld = new Map<number, number>();
  let unallocated = 0;
  let fullOut = 0;
  let holdDaysWeighted = 0; // Σ(грамм × өдөр) авагдсан алт
  let ageDaysWeighted = 0; // Σ(грамм × өдөр) одоо байгаа алт
  const buyers = new Set<string>();
  const withdrawers = new Set<string>();
  const nowIdx = ubDayIndex(now);

  for (const l of lots) {
    buyers.add(l.uid);
    const y = ubYear(l.d);
    cohortBought.set(y, (cohortBought.get(y) || 0) + l.qty);
  }
  for (const o of outs) withdrawers.add(o.uid);

  for (const [uid, f] of byUser) {
    const sorted = [...f.lots].sort((a, b) => a.d.getTime() - b.d.getTime());
    const left = sorted.map((l) => l.qty);
    let li = 0;
    let boughtReal = 0;
    let outReal = 0;
    for (const l of sorted) if (!l.gift) boughtReal += l.qty;
    for (const o of [...f.outs].sort((a, b) => a.d.getTime() - b.d.getTime())) {
      let need = o.qty;
      if (o.type !== "gift") outReal += o.qty;
      while (need > 1e-9 && li < sorted.length) {
        const lot = sorted[li];
        if (lot.d > o.d) break; // авалтаас хойш худалдаж авсан
        const take = Math.min(need, left[li]);
        if (take > 1e-9) {
          if (o.type !== "gift") {
            const days = ubDayIndex(o.d) - ubDayIndex(lot.d);
            const b = bucketOf(days);
            holdAll[b] += take;
            holdDaysWeighted += take * Math.max(0, days);
            const key = `${ubYear(o.d)}|${o.type}`;
            if (!holdByYearType[key]) holdByYearType[key] = emptyBuckets();
            holdByYearType[key][b] += take;
            if (!lot.gift) {
              const py = ubYear(lot.d);
              cohortWithdrawn.set(py, (cohortWithdrawn.get(py) || 0) + take);
            }
          }
          need -= take;
          left[li] -= take;
        }
        if (left[li] <= 1e-9) li++;
      }
      if (need > 1e-9 && o.type !== "gift") unallocated += need;
    }
    sorted.forEach((lot, i) => {
      if (left[i] > 1e-9 && !lot.gift) {
        const py = ubYear(lot.d);
        cohortHeld.set(py, (cohortHeld.get(py) || 0) + left[i]);
        const age = nowIdx - ubDayIndex(lot.d);
        ageNow[bucketOf(age)] += left[i];
        ageDaysWeighted += left[i] * Math.max(0, age);
      }
    });
    if (buyers.has(uid) && withdrawers.has(uid) && outReal >= boughtReal - 1e-6) fullOut++;
  }

  const roundBuckets = (b: BucketGrams): BucketGrams => {
    const o = emptyBuckets();
    for (const k of HOLD_BUCKETS) o[k] = r3(b[k]);
    return o;
  };
  for (const k of Object.keys(holdByYearType)) {
    holdByYearType[k] = roundBuckets(holdByYearType[k]);
  }

  const cohort: CohortRow[] = [...cohortBought.keys()].sort().map((y) => ({
    year: y,
    bought: r3(cohortBought.get(y) || 0),
    withdrawn: r3(cohortWithdrawn.get(y) || 0),
    held: r3(cohortHeld.get(y) || 0),
  }));

  // ---- Нийт дүн
  const bought = lots.reduce((s, l) => s + l.qty, 0);
  const withdrawn = outs.reduce((s, o) => s + o.qty, 0);
  const phys = outs.filter((o) => o.type === "taken_physically").reduce((s, o) => s + o.qty, 0);
  const sold = outs.filter((o) => o.type === "sold_to_us").reduce((s, o) => s + o.qty, 0);
  const unspec = outs.filter((o) => o.type === "unspecified").reduce((s, o) => s + o.qty, 0);

  const reserveTotal = userStats.gold + investments + gifts.pendingGrams;

  const everWithdrew = [...buyers].filter((u) => withdrawers.has(u)).length;

  let peakMonth: GoldReserveReport["peakMonth"] = null;
  for (const m of monthly) {
    if (!peakMonth || m.wd > peakMonth.wd) peakMonth = { month: m.month, wd: m.wd, phys: m.phys };
  }

  // ---- Хөрөнгө оруулагчийн үзүүлэлт
  const holdGramsTotal = HOLD_BUCKETS.reduce((s, k) => s + holdAll[k], 0);
  const ageGramsTotal = HOLD_BUCKETS.reduce((s, k) => s + ageNow[k], 0);
  const last6 = monthly.slice(-6);
  const last6AvgWd = last6.length ? last6.reduce((s, m) => s + m.wd, 0) / last6.length : 0;
  const last6AvgBought = last6.length ? last6.reduce((s, m) => s + m.bought, 0) / last6.length : 0;
  const ordersPerBuyerMap = new Map<string, number>();
  for (const l of lots) ordersPerBuyerMap.set(l.uid, (ordersPerBuyerMap.get(l.uid) || 0) + 1);
  let repeatLifetime = 0;
  for (const n of ordersPerBuyerMap.values()) if (n >= 2) repeatLifetime++;
  const totalRevenue = [...revenueByYear.values()].reduce((s, v) => s + v, 0);
  const totalSoldMnt = outs.filter((o) => o.type === "sold_to_us").reduce((s, o) => s + o.price, 0);

  return {
    computedAt: now.toISOString(),
    dataFrom: firstDate ? ubDateKey(firstDate) : "",
    dataTo: ubDateKey(now),
    goldRate: {
      rate: goldRate.rate,
      updatedAt: goldRate.updatedAt,
    },
    investor: {
      reserveValueMnt: Math.round(reserveTotal * goldRate.rate),
      totalRevenueMnt: Math.round(totalRevenue),
      totalBuybackMnt: Math.round(totalSoldMnt),
      avgHoldDays: holdGramsTotal ? Math.round(holdDaysWeighted / holdGramsTotal) : 0,
      avgAgeDays: ageGramsTotal ? Math.round(ageDaysWeighted / ageGramsTotal) : 0,
      last6AvgWithdrawn: r3(last6AvgWd),
      last6AvgBought: r3(last6AvgBought),
      coverMonths: last6AvgWd > 0 ? r3(reserveTotal / last6AvgWd) : null,
      ordersPerBuyer: buyers.size ? r3(orderCount / buyers.size) : 0,
      avgOrderGrams: orderCount ? r3(bought / orderCount) : 0,
      repeatBuyerPct: buyers.size ? r3((100 * repeatLifetime) / buyers.size) : 0,
      redemptionPct: bought ? r3((100 * withdrawn) / bought) : 0,
    },
    reserve: {
      total: r3(reserveTotal),
      userBalance: r3(userStats.gold),
      usersWithGold: userStats.usersWithGold,
      investments: r3(investments),
      giftPending: r3(gifts.pendingGrams),
      silverBalance: r3(userStats.silver),
    },
    totals: {
      bought: r3(bought),
      orders: orderCount,
      withdrawn: r3(withdrawn),
      withdrawCount: outs.length,
      phys: r3(phys),
      sold: r3(sold),
      unspec: r3(unspec),
      physicalOut: r3(phys + unspec),
      netFlow: r3(bought - withdrawn),
    },
    yearly,
    monthly,
    holdAll: roundBuckets(holdAll),
    holdByYearType,
    ageNow: roundBuckets(ageNow),
    unallocated: r3(unallocated),
    cohort,
    buyers: {
      total: buyers.size,
      everWithdrew,
      neverWithdrew: buyers.size - everWithdrew,
      fullOut,
    },
    distribution: userStats.distribution,
    top10Sum: r3(userStats.top10Sum),
    top100Share: userStats.gold > 0 ? r3((100 * userStats.top100Sum) / userStats.gold) : 0,
    peakMonth,
    dormancy: computeDormancy(
      holders,
      [
        ...lots.map((l) => ({ uid: l.uid, d: l.d })),
        ...outs.map((o) => ({ uid: o.uid, d: o.d })),
        ...gifts.activity,
        ...pendingWd,
      ],
      nowIdx
    ),
  };
}

export async function getCachedGoldReserveReport(): Promise<GoldReserveReport | null> {
  const snap = await CACHE_DOC.get();
  if (!snap.exists) return null;
  const d = snap.data() as { computed_at?: Timestamp; payload?: string; schema?: number };
  if (d.schema !== SCHEMA_VERSION) return null;
  const at = toDate(d.computed_at);
  if (!at || !d.payload) return null;
  if (Date.now() - at.getTime() > CACHE_TTL_MS) return null;
  try {
    return JSON.parse(d.payload) as GoldReserveReport;
  } catch {
    return null;
  }
}

export async function computeAndCacheGoldReserveReport(): Promise<GoldReserveReport> {
  const report = await computeGoldReserveReport();
  await CACHE_DOC.set({
    schema: SCHEMA_VERSION,
    computed_at: Timestamp.fromDate(new Date(report.computedAt)),
    payload: JSON.stringify(report),
  });
  return report;
}
