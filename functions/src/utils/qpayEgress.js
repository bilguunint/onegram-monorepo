// QPay руу хандах функцүүдийг тогтмол IP-ээр (Cloud NAT) гаргах тохиргоо.
// 2026-12-22-нд QPay Google Cloud-ийн зарим хуваалцсан IP-ээс ирэх хүсэлтийг
// хаяж эхэлсэн тул qpay-vpc сүлжээ, бүс бүрт "qpay-egress" connector болон
// Cloud NAT үүсгэсэн. Тогтмол IP:
//   asia-northeast1: 34.85.38.29 (qpay-nat-ip-asia-northeast1)
//   us-central1:     35.226.170.39 (qpay-nat-ip-us-central1)
// Connector нэр бүс бүрт ижил тул функцийн бүсэд таарах connector-ыг авна.
module.exports = {
  QPAY_EGRESS: {
    vpcConnector: "qpay-egress",
    vpcConnectorEgressSettings: "ALL_TRAFFIC",
  },
};
