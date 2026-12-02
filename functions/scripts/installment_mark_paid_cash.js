// Хуваан төлөлтийн үлдсэн бүх хоногийг компани дээр бэлнээр төлсөн гэж бүртгэж,
// purchase-ийг completed (100%) болгоно. Төлөгдөөгүй pending invoice-уудыг
// cancelled болгоно (QPay-аар давхар төлөгдөхөөс сэргийлнэ).
//   node scripts/installment_mark_paid_cash.js <purchaseId> [--write] [--by "Админы нэр"]
//     [--note "тайлбар"] [--method cash|bank_transfer]
//   --note: payments[] бичлэг ба completed_note-д орох тайлбар (анхдагч: бэлнээр төлсөн)
//   --method: төлбөрийн хэлбэр (анхдагч cash)
const path = require("path");
const admin = require("firebase-admin");
admin.initializeApp({ credential: admin.credential.cert(require(path.join(__dirname, "..", "grammgold-firebase.json"))) });
const { generatePickupCode } = require("../src/payment/installmentShared");
const db = admin.firestore();
const ID = process.argv[2];
const WRITE = process.argv.includes("--write");
const byIdx = process.argv.indexOf("--by");
const BY = byIdx >= 0 ? process.argv[byIdx + 1] : "office";
const noteIdx = process.argv.indexOf("--note");
const NOTE = noteIdx >= 0 ? process.argv[noteIdx + 1] : "Компани дээр бэлнээр төлсөн";
const methodIdx = process.argv.indexOf("--method");
const METHOD = methodIdx >= 0 ? process.argv[methodIdx + 1] : "cash";

// Лангаар тооцдог (мөнгөн эдлэл) хуваан төлөлт: үлдсэн ланг одоогийн 1 лангийн
// үнээр нэг бичлэгээр бүртгэж completed болгоно.
async function markLanPaid(ref, p) {
  const G = require("../src/payment/goldInstallmentShared");
  if (p.status !== "active") throw new Error(`status=${p.status} — зөвхөн active`);
  const totalCg = G.toCg(p.total_grams); const paidCg = G.toCg(p.paid_grams);
  const remCg = totalCg - paidCg;
  if (remCg <= 0) throw new Error("аль хэдийн бүрэн төлөгдсөн");
  const prod = (await db.collection("products").doc(String(p.product_id)).get()).data();
  const cfg = await G.readSilverConfig(db);
  const perLan = G.silverFullPriceExact(cfg, G.silverItem(prod || p.product_snapshot, p.total_grams)) / G.toG(totalCg);
  const amount = Math.round(perLan * G.toG(remCg));
  const paidAmount = Number(p.paid_amount || 0);
  const inv = await db.collection("pending_invoices").where("purchase_id", "==", ref.id).where("status", "==", "pending").get();
  console.log(`${p.user_snapshot?.last_name || ""} ${p.user_snapshot?.first_name || ""} ${p.user_snapshot?.phone || ""} | ${p.product_snapshot?.name}`);
  console.log(`paid_lan ${G.toG(paidCg)}→${G.toG(totalCg)} | нэмэх: ${G.toG(remCg)} лан × ${Math.round(perLan)}₮ = ${amount}₮ | paid_amount ${paidAmount}→${paidAmount + amount}`);
  console.log(`cancelled болгох pending invoice: ${inv.size} | хэлбэр: ${METHOD} | тайлбар: ${NOTE}`);
  if (!WRITE) {
    console.log("(dry-run; бичихийн тулд --write)"); process.exit(0);
  }
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data();
    if (G.toCg(cur.paid_grams) !== paidCg || cur.status !== "active") throw new Error("хуваан төлөлт өөрчлөгдсөн, дахин ажиллуул");
    const payments = Array.isArray(cur.payments) ? cur.payments : [];
    tx.update(ref, {
      paid_grams: G.toG(totalCg), paid_amount: paidAmount + amount,
      payments: [...payments, { day_no: payments.length + 1, grams: G.toG(remCg), rate: perLan, price_per_gram: Math.round(perLan),
        labor_per_gram: 0, tax_percent: 0, amount, paid_at: admin.firestore.Timestamp.now(), payment_method: METHOD, note: NOTE, recorded_by: BY }],
      status: "completed", completed_at: admin.firestore.FieldValue.serverTimestamp(),
      pickup_code: generatePickupCode(),
      completed_note: `Үлдсэн ${G.toG(remCg)} лан (${amount}₮): ${NOTE}`,
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    });
    for (const d of inv.docs) tx.update(d.ref, { status: "cancelled", cancel_reason: "paid_in_cash_at_office", updated_at: admin.firestore.FieldValue.serverTimestamp() });
  });
  const after = (await ref.get()).data();
  console.log(`✅ бичигдлээ: ${after.paid_grams}/${after.total_grams} лан, paid_amount ${after.paid_amount}, status ${after.status}, pickup_code ${after.pickup_code}`);
  process.exit(0);
}

(async () => {
  const ref = db.collection("product_purchases").doc(ID);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("purchase олдсонгүй");
  const p = snap.data();
  const paidDays = Number(p.paid_days || 0); const totalDays = Number(p.total_days || 0);
  const daily = Number(p.daily_payment || 0); const totalPrice = Number(p.total_price || 0);
  const paidAmount = Number(p.paid_amount || 0);
  if (p.purchase_type === "silver_installment") return markLanPaid(ref, p);
  if (p.purchase_type !== "installment" || p.status !== "active") throw new Error(`type=${p.purchase_type} status=${p.status} — зөвхөн active installment`);
  if (paidDays >= totalDays) throw new Error("аль хэдийн бүрэн төлөгдсөн");

  const entries = []; let credit = 0;
  for (let d = paidDays + 1; d <= totalDays; d++) {
    const amt = d >= totalDays ? Math.max(totalPrice - paidAmount - credit, 0) : daily;
    credit += amt;
    entries.push({ day_no: d, amount: amt, paid_at: admin.firestore.Timestamp.now(), payment_method: METHOD, note: NOTE, recorded_by: BY });
  }
  const inv = await db.collection("pending_invoices").where("purchase_id", "==", ID).where("status", "==", "pending").get();
  console.log(`${p.user_snapshot?.last_name || ""} ${p.user_snapshot?.first_name || ""} ${p.user_snapshot?.phone || ""} | ${p.product_snapshot?.name}`);
  console.log(`paid_days ${paidDays}→${totalDays} | paid_amount ${paidAmount}→${paidAmount + credit} (total_price ${totalPrice}) | нэмэх хоног: ${entries.length}, дүн: ${credit}`);
  console.log(`cancelled болгох pending invoice: ${inv.size} | хэлбэр: ${METHOD} | тайлбар: ${NOTE}`);
  if (!WRITE) {
 console.log("(dry-run; бичихийн тулд --write)"); process.exit(0);
}

  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data();
    if (Number(cur.paid_days || 0) !== paidDays) throw new Error("paid_days өөрчлөгдсөн, дахин ажиллуул");
    tx.update(ref, {
      paid_days: totalDays, paid_amount: paidAmount + credit,
      payments: [...(Array.isArray(cur.payments) ? cur.payments : []), ...entries],
      status: "completed", completed_at: admin.firestore.FieldValue.serverTimestamp(),
      pickup_code: generatePickupCode(),
      completed_note: `Үлдсэн ${entries.length} хоног (${credit}₮): ${NOTE}`,
      updated_at: admin.firestore.FieldValue.serverTimestamp(),
    });
    for (const d of inv.docs) tx.update(d.ref, { status: "cancelled", cancel_reason: "paid_in_cash_at_office", updated_at: admin.firestore.FieldValue.serverTimestamp() });
  });
  const after = (await ref.get()).data();
  console.log(`✅ бичигдлээ: paid_days ${after.paid_days}/${after.total_days}, paid_amount ${after.paid_amount}, status ${after.status}, pickup_code ${after.pickup_code}`);
  process.exit(0);
})().catch((e) => {
 console.error("❌", e.message); process.exit(1);
});
