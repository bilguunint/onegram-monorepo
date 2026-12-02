// Баталгаажсан (admin_status=success) алт/мөнгөний захиалгыг ЦУЦАЛНА: мөнгийг нь
// компани хэрэглэгчид гараар буцаасан тохиолдолд. Захиалга admin_status="refund"
// (апп "Цуцлагдсан" гэж харуулна; аналитик trigger автоматаар хасна), хэрэглэгчийн
// үлдэгдлээс тоо хэмжээг хасна, ledger болон audit бичлэг нэмнэ.
//   node scripts/order_refund.js <orderId> [--write] [--by "Админ"] [--note "тайлбар"]
const path = require("path");
const admin = require("firebase-admin");
admin.initializeApp({ credential: admin.credential.cert(require(path.join(__dirname, "..", "grammgold-firebase.json"))) });
const db = admin.firestore();
const ID = process.argv[2];
const WRITE = process.argv.includes("--write");
const arg = (k, d) => {
 const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d;
};
const BY = arg("--by", "admin-script");
const NOTE = arg("--note", "Захиалгыг цуцалж, мөнгийг хэрэглэгчид буцаан олгосон");
const r6 = (n) => parseFloat(Number(n).toFixed(6));

(async () => {
  const orderRef = db.collection("orders").doc(ID);
  const o = (await orderRef.get()).data();
  if (!o) throw new Error("захиалга олдсонгүй");
  if (o.admin_status !== "success") throw new Error(`admin_status=${o.admin_status} — зөвхөн баталгаажсан захиалга`);
  const metal = Number(o.metal_id) === 1 ? "gold" : Number(o.metal_id) === 3 ? "silver" : null;
  if (!metal || o.type !== "deposit") throw new Error("зөвхөн алт/мөнгөний deposit захиалга");
  const qty = r6(o.quantity);
  const userRef = db.collection("users").doc(String(o.user_id));
  const u = (await userRef.get()).data();
  const cur = r6((u.balance || {})[metal] || 0);
  console.log(`${u.last_name || ""} ${u.first_name || ""} ${u.phone || ""} | захиалга ${ID}: ${qty} ${metal}, ${o.amount}₮`);
  console.log(`үлдэгдэл ${cur} → ${r6(cur - qty)} | тайлбар: ${NOTE}`);
  if (cur < qty) throw new Error("үлдэгдэл хүрэлцэхгүй");
  if (!WRITE) {
 console.log("(dry-run; бичихийн тулд --write)"); process.exit(0);
}

  await db.runTransaction(async (tx) => {
    const os = (await tx.get(orderRef)).data();
    const us = (await tx.get(userRef)).data();
    const ledgerRef = db.collection("ledger_transactions").doc(String(o.user_id));
    const ls = await tx.get(ledgerRef);
    if (os.admin_status !== "success") throw new Error("захиалгын төлөв өөрчлөгдсөн");
    const bal = r6((us.balance || {})[metal] || 0);
    if (bal < qty) throw new Error("үлдэгдэл хүрэлцэхгүй");
    const newBal = r6(bal - qty);
    const ts = admin.firestore.FieldValue.serverTimestamp();
    tx.update(orderRef, { admin_status: "refund", refunded_at: ts, refunded_by_name: BY, refund_note: NOTE, refund_amount: Number(o.amount || 0), updated_at: ts });
    tx.update(userRef, { [`balance.${metal}`]: newBal, updated_at: ts });
    tx.set(db.collection("order_admin_logs").doc(), { order_id: ID, action: "refund", admin_name: BY, note: NOTE, quantity: qty, at: ts });
    if (metal === "gold" && ls.exists) {
      const t = ls.data().transactions || [];
      const last = t.length ? t[t.length - 1].running_balance : 0;
      const calc = r6(t.reduce((s, x) => s + (x.amount || 0), 0) - qty);
      tx.update(ledgerRef, {
        balance_gold: newBal, calculated_balance: calc, is_balanced: Math.abs(newBal - calc) < 0.000001,
        transactions: [...t, { amount: -qty, created_at: admin.firestore.Timestamp.now(), ref_id: ID, running_balance: r6(last - qty), type: "refund" }],
        updated_at: ts,
      });
    }
  });
  const a = (await orderRef.get()).data(); const ua = (await userRef.get()).data();
  console.log(`✅ захиалга admin_status=${a.admin_status} | үлдэгдэл ${metal}: ${ua.balance[metal]}`);
  process.exit(0);
})().catch((e) => {
 console.error("❌", e.message); process.exit(1);
});
