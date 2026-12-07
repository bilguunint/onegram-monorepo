import 'dart:convert';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:http/http.dart' as http;
import 'package:onegrgold/l10n/app_locale.dart';
import 'package:onegrgold/models/make_order_model.dart';
import 'package:onegrgold/models/product_model.dart';
import 'package:onegrgold/models/product_purchase_model.dart';

class ProductRepository {
  ProductRepository({FirebaseFirestore? db})
      : _db = db ?? FirebaseFirestore.instance;

  final FirebaseFirestore _db;

  CollectionReference<Map<String, dynamic>> get _products =>
      _db.collection('products');

  CollectionReference<Map<String, dynamic>> get _purchases =>
      _db.collection('product_purchases');

  /// Active products visible to users, newest first.
  Stream<List<Product>> watchActiveProducts() {
    return _products
        .where('status', isEqualTo: 'active')
        .orderBy('created_at', descending: true)
        .snapshots()
        .map(
          (snap) =>
              snap.docs.map((d) => Product.fromMap(d.id, d.data())).toList(),
        );
  }

  Future<Product?> fetchProduct(String id) async {
    final doc = await _products.doc(id).get();
    if (!doc.exists) return null;
    return Product.fromMap(doc.id, doc.data() ?? const {});
  }

  /// Caller's purchases ordered by start desc.
  Stream<List<ProductPurchase>> watchMyPurchases(String userId) {
    return _purchases
        .where('user_id', isEqualTo: userId)
        .orderBy('started_at', descending: true)
        .snapshots()
        .map(
          (snap) => snap.docs
              .map((d) => ProductPurchase.fromMap(d.id, d.data()))
              .toList(),
        );
  }

  /// Stream the caller's currently active installment plan, if any.
  /// Direct purchases (which immediately become "completed") are excluded.
  ///
  /// Returns null when the user has no in-progress installment.
  Stream<ProductPurchase?> watchMyActiveInstallment(String userId) {
    return _purchases
        .where('user_id', isEqualTo: userId)
        .where('status', isEqualTo: 'active')
        .snapshots()
        .map((snap) {
      final list = snap.docs
          .map((d) => ProductPurchase.fromMap(d.id, d.data()))
          .where((p) => p.isAnyInstallment)
          .toList()
        ..sort((a, b) {
          final ta = a.startedAt?.millisecondsSinceEpoch ?? 0;
          final tb = b.startedAt?.millisecondsSinceEpoch ?? 0;
          return tb.compareTo(ta);
        });
      return list.isEmpty ? null : list.first;
    });
  }

  /// Stream ALL of the caller's currently active installment plans, newest
  /// first. Direct purchases (which immediately become "completed") are
  /// excluded.
  ///
  /// The user may run up to [ProductPurchase.maxActiveInstallments] at once;
  /// the catalog uses the length of this list to decide whether a new plan
  /// can be started.
  Stream<List<ProductPurchase>> watchMyActiveInstallments(String userId) {
    return _purchases
        .where('user_id', isEqualTo: userId)
        .where('status', isEqualTo: 'active')
        .snapshots()
        .map(
          (snap) => snap.docs
              .map((d) => ProductPurchase.fromMap(d.id, d.data()))
              .where((p) => p.isAnyInstallment)
              .toList()
            ..sort((a, b) {
              final ta = a.startedAt?.millisecondsSinceEpoch ?? 0;
              final tb = b.startedAt?.millisecondsSinceEpoch ?? 0;
              return tb.compareTo(ta);
            }),
        );
  }

  /// Stream the caller's most-recent fully-paid-but-not-yet-delivered
  /// purchase. Used to show the "ready for pickup" screen with the 6-digit
  /// pickup code + store info.
  Stream<ProductPurchase?> watchMyPickupReadyPurchase(String userId) {
    return _purchases
        .where('user_id', isEqualTo: userId)
        .where('status', isEqualTo: 'completed')
        .snapshots()
        .map((snap) {
      final list =
          snap.docs.map((d) => ProductPurchase.fromMap(d.id, d.data())).toList()
            ..sort((a, b) {
              final ta = a.completedAt?.millisecondsSinceEpoch ?? 0;
              final tb = b.completedAt?.millisecondsSinceEpoch ?? 0;
              return tb.compareTo(ta);
            });
      return list.isEmpty ? null : list.first;
    });
  }

  static const String _createInstallmentPaymentUrl =
      'https://asia-northeast1-grammgold.cloudfunctions.net/createInstallmentPayment';

  static const String _createInstallmentInitUrl =
      'https://asia-northeast1-grammgold.cloudfunctions.net/createInstallmentInit';

  /// Start a brand-new installment plan via QPay. The backend does NOT
  /// create the `product_purchases` doc up front — only after the user pays
  /// the first month's invoice does the corresponding callback materialise
  /// the purchase. This stops abandoned "test" plans from polluting the
  /// dataset.
  ///
  /// Returns the QPay invoice for the first month's amount plus the
  /// `pendingId` (the doc the app should subscribe to until the purchase is
  /// created).
  Future<({MakeOrder invoice, String pendingId, int amount, int months})>
      requestInstallmentInit({
    required String productId,
    required int months,
  }) async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) {
      throw StateError(tr('common.not_signed_in'));
    }
    final idToken = await user.getIdToken();

    final res = await http.post(
      Uri.parse(_createInstallmentInitUrl),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $idToken',
      },
      body: jsonEncode({'product_id': productId, 'months': months}),
    );

    Map<String, dynamic> body;
    try {
      body = jsonDecode(res.body) as Map<String, dynamic>;
    } catch (_) {
      throw StateError(
        tr('common.unexpected_response', {'code': res.statusCode}),
      );
    }

    if (res.statusCode != 200) {
      final rawError = body['error'] as String?;
      final msg = rawError != null
          ? trServer(rawError)
          : tr('purchase.err_installment_init', {'code': res.statusCode});
      throw StateError(msg);
    }

    final invoice = body['qpay_invoice'];
    if (invoice is! Map<String, dynamic>) {
      throw StateError(tr('purchase.err_no_qpay_invoice'));
    }
    final pendingId = body['pending_id'] as String?;
    if (pendingId == null || pendingId.isEmpty) {
      throw StateError(tr('purchase.err_no_pending_id'));
    }
    final amount = (body['amount'] as num?)?.toInt() ??
        (body['daily_payment'] as num?)?.toInt() ??
        0;
    final monthsResp = (body['months'] as num?)?.toInt() ?? months;
    return (
      invoice: MakeOrder.fromJson(invoice),
      pendingId: pendingId,
      amount: amount,
      months: monthsResp,
    );
  }

  /// Ask the backend to create a QPay invoice covering [days] upcoming
  /// installment days (default 1) of the given purchase, starting from the
  /// next unpaid day. Returns the QPay invoice plus the day range
  /// (`dayFrom`…`dayTo`) and total `amount` the backend actually charged.
  ///
  /// The backend determines the starting day from `paid_days + 1`, so callers
  /// only pass [purchaseId] and how many days to bundle.
  Future<({MakeOrder invoice, int dayFrom, int dayTo, int amount})>
      requestInstallmentPayment(
          {required String purchaseId, int days = 1}) async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) {
      throw StateError(tr('common.not_signed_in'));
    }
    final idToken = await user.getIdToken();

    final res = await http.post(
      Uri.parse(_createInstallmentPaymentUrl),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $idToken',
      },
      body: jsonEncode({'purchase_id': purchaseId, 'days': days}),
    );

    Map<String, dynamic> body;
    try {
      body = jsonDecode(res.body) as Map<String, dynamic>;
    } catch (_) {
      throw StateError(
        tr('common.unexpected_response', {'code': res.statusCode}),
      );
    }

    if (res.statusCode != 200) {
      final rawError = body['error'] as String?;
      final msg = rawError != null
          ? trServer(rawError)
          : tr('purchase.err_create_invoice', {'code': res.statusCode});
      throw StateError(msg);
    }

    final invoice = body['qpay_invoice'];
    if (invoice is! Map<String, dynamic>) {
      throw StateError(tr('purchase.err_no_qpay_invoice'));
    }
    final dayFrom = (body['day_from'] as num?)?.toInt() ??
        (body['day_no'] as num?)?.toInt() ??
        0;
    final dayTo = (body['day_to'] as num?)?.toInt() ??
        (body['day_no'] as num?)?.toInt() ??
        dayFrom;
    final amount = (body['amount'] as num?)?.toInt() ?? 0;
    return (
      invoice: MakeOrder.fromJson(invoice),
      dayFrom: dayFrom,
      dayTo: dayTo,
      amount: amount,
    );
  }

  // ---------------- Алтан эдлэл (грамм дээр суурилсан) ----------------

  static const String _quoteGoldInstallmentUrl =
      'https://asia-northeast1-grammgold.cloudfunctions.net/quoteGoldInstallment';
  static const String _createGoldInstallmentInitUrl =
      'https://asia-northeast1-grammgold.cloudfunctions.net/createGoldInstallmentInit';
  static const String _createGoldInstallmentPaymentUrl =
      'https://asia-northeast1-grammgold.cloudfunctions.net/createGoldInstallmentPayment';

  /// Өнөөдрийн ханш ба эдлэлийн 1 гр-ын эцсийн үнэ (ханш × (1+татвар) +
  /// ажлын хөлс) — тооцоолуурт. Серверийн томьёотой яг ижил байхын тулд
  /// аппд тооцоолохгүй, серверээс асууна.
  ///
  /// [kind] 'silver_jewelry' бол мөнгөн эдлэл: rate = pricePerGram = админы
  /// баталгаажуулсан 1 ЛАНГИЙН үнэ (татвар, ажлын хөлс тусдаа байхгүй).
  ///
  /// [productId] — мөнгөн эдлэлд 1 лангийн төлбөр бараа бүрт өөр (ажлын
  /// хөлс, тагш, хайрцаг орсон бүтэн үнэ ÷ нийт лан) тул сервер барааг уншина;
  /// өгсөн үед pricePerGram нь тухайн барааны 1 лангийн төлбөр болно.
  Future<GoldQuote> fetchGoldQuote({
    String kind = 'gold_jewelry',
    String? productId,
  }) async {
    final res = await http.get(
      Uri.parse(
        '$_quoteGoldInstallmentUrl?kind=$kind${productId != null ? '&product_id=$productId' : ''}',
      ),
    );
    Map<String, dynamic> body;
    try {
      body = jsonDecode(res.body) as Map<String, dynamic>;
    } catch (_) {
      throw StateError(
        tr('common.unexpected_response', {'code': res.statusCode}),
      );
    }
    if (res.statusCode != 200) {
      final rawError = body['error'] as String?;
      throw StateError(
        rawError != null
            ? trServer(rawError)
            : tr('common.unexpected_response', {'code': res.statusCode}),
      );
    }
    return GoldQuote(
      rate: (body['rate'] as num?)?.toDouble() ?? 0,
      pricePerGram: (body['price_per_gram'] as num?)?.toInt() ?? 0,
      laborPerGram: (body['labor_per_gram'] as num?)?.toInt() ?? 0,
      taxPercent: (body['tax_percent'] as num?)?.toDouble() ?? 0,
      minStepGrams: (body['min_step_grams'] as num?)?.toDouble() ?? 0.1,
      payStepGrams: (body['pay_step_grams'] as num?)?.toDouble(),
      stepOptions: (body['step_options'] as List?)
              ?.whereType<num>()
              .map((e) => e.toDouble())
              .where((e) => e > 0)
              .toList() ??
          const [],
      unit: body['unit'] == 'lan' ? 'lan' : 'gr',
    );
  }

  /// Алтан эдлэлийн хуваан төлөлт эхлүүлнэ: эхний төлбөр = [dailyGrams]
  /// (хэрэглэгчийн сонгосон өдрийн грамм) тухайн өдрийн ханшаар.
  Future<
      ({
        MakeOrder invoice,
        String pendingId,
        int amount,
        double grams,
        int estimatedDays,
      })> requestGoldInstallmentInit({
    required String productId,
    required double dailyGrams,
  }) async {
    final body = await _postJson(
        _createGoldInstallmentInitUrl,
        {
          'product_id': productId,
          'daily_grams': dailyGrams,
        },
        errorKey: 'purchase.err_installment_init');
    final invoice = body['qpay_invoice'];
    if (invoice is! Map<String, dynamic>) {
      throw StateError(tr('purchase.err_no_qpay_invoice'));
    }
    final pendingId = body['pending_id'] as String?;
    if (pendingId == null || pendingId.isEmpty) {
      throw StateError(tr('purchase.err_no_pending_id'));
    }
    return (
      invoice: MakeOrder.fromJson(invoice),
      pendingId: pendingId,
      amount: (body['amount'] as num?)?.toInt() ?? 0,
      grams: (body['grams'] as num?)?.toDouble() ?? dailyGrams,
      estimatedDays: (body['estimated_days'] as num?)?.toInt() ?? 0,
    );
  }

  /// Дараагийн төлбөр: [grams] граммыг өнөөдрийн ханшаар. Сервер үлдсэнээс
  /// хэтэрвэл үлдсэнийг, 0.1-ийн үржвэр биш бол алдаа буцаана.
  Future<
      ({
        MakeOrder invoice,
        int amount,
        double grams,
        double targetPaidGrams
      })> requestGoldInstallmentPayment({
    required String purchaseId,
    required double grams,
    required double paidGramsNow,
  }) async {
    final body = await _postJson(
        _createGoldInstallmentPaymentUrl,
        {
          'purchase_id': purchaseId,
          'grams': grams,
        },
        errorKey: 'purchase.err_create_invoice');
    final invoice = body['qpay_invoice'];
    if (invoice is! Map<String, dynamic>) {
      throw StateError(tr('purchase.err_no_qpay_invoice'));
    }
    final g = (body['grams'] as num?)?.toDouble() ?? grams;
    return (
      invoice: MakeOrder.fromJson(invoice),
      amount: (body['amount'] as num?)?.toInt() ?? 0,
      grams: g,
      targetPaidGrams: ((paidGramsNow + g) * 100).round() / 100,
    );
  }

  static const String _convertInstallmentToLanUrl =
      'https://asia-northeast1-grammgold.cloudfunctions.net/convertInstallmentToLan';

  /// Төгрөгийн хуваан төлөлтийг ЛАН руу шилжүүлэх урьдчилсан тооцоо
  /// ([accept] false) эсвэл хэрэглэгчийн зөвшөөрлөөр шилжүүлэх ([accept] true).
  /// Шилжих боломжгүй бол `eligible == false`.
  Future<LanConversion> lanConversion({
    required String purchaseId,
    bool accept = false,
    String platform = '',
  }) async {
    final body = await _postJson(
        _convertInstallmentToLanUrl,
        {
          'purchase_id': purchaseId,
          'accept': accept,
          'platform': platform,
        },
        errorKey: 'purchase.err_create_invoice');
    return LanConversion.fromJson(body);
  }

  Future<Map<String, dynamic>> _postJson(
    String url,
    Map<String, Object?> payload, {
    required String errorKey,
  }) async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) {
      throw StateError(tr('common.not_signed_in'));
    }
    final idToken = await user.getIdToken();
    final res = await http.post(
      Uri.parse(url),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $idToken',
      },
      body: jsonEncode(payload),
    );
    Map<String, dynamic> body;
    try {
      body = jsonDecode(res.body) as Map<String, dynamic>;
    } catch (_) {
      throw StateError(
        tr('common.unexpected_response', {'code': res.statusCode}),
      );
    }
    if (res.statusCode != 200) {
      final rawError = body['error'] as String?;
      throw StateError(
        rawError != null
            ? trServer(rawError)
            : tr(errorKey, {'code': res.statusCode}),
      );
    }
    return body;
  }

  static const String _requestInstallmentCancelUrl =
      'https://asia-northeast1-grammgold.cloudfunctions.net/requestInstallmentCancel';

  /// Submit a cancel request for the user's ACTIVE installment plan. The
  /// backend computes the refund (paid − cancel fee) server-side, creates an
  /// `installment_cancel_requests` doc for admin review and stamps the
  /// purchase with `cancel_request_status: "pending"`. Returns the computed
  /// refund breakdown.
  Future<({int paidAmount, int feePercent, int feeAmount, int refundAmount})>
      requestInstallmentCancel({
    required String purchaseId,
    required String bankName,
    required String accountNumber,
    required String accountHolder,
  }) async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) {
      throw StateError(tr('common.not_signed_in'));
    }
    final idToken = await user.getIdToken();

    final res = await http.post(
      Uri.parse(_requestInstallmentCancelUrl),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $idToken',
      },
      body: jsonEncode({
        'purchase_id': purchaseId,
        'bank_name': bankName,
        'account_number': accountNumber,
        'account_holder': accountHolder,
      }),
    );

    Map<String, dynamic> body;
    try {
      body = jsonDecode(res.body) as Map<String, dynamic>;
    } catch (_) {
      throw StateError(
        tr('common.unexpected_response', {'code': res.statusCode}),
      );
    }

    if (res.statusCode != 200) {
      final rawError = body['error'] as String?;
      final msg = rawError != null
          ? trServer(rawError)
          : tr('purchase.err_cancel_request', {'code': res.statusCode});
      throw StateError(msg);
    }

    return (
      paidAmount: (body['paid_amount'] as num?)?.toInt() ?? 0,
      feePercent: (body['fee_percent'] as num?)?.toInt() ?? 0,
      feeAmount: (body['fee_amount'] as num?)?.toInt() ?? 0,
      refundAmount: (body['refund_amount'] as num?)?.toInt() ?? 0,
    );
  }

  static const String _createDirectPurchaseUrl =
      'https://asia-northeast1-grammgold.cloudfunctions.net/createDirectPurchase';

  /// Ask the backend to create a QPay invoice for a direct (full-price)
  /// purchase. Returns both the QPay invoice details and the `pendingId`
  /// the caller should subscribe to (in `pending_invoices/{pendingId}`) to
  /// know when the payment has been processed and the `product_purchases`
  /// doc has been created.
  Future<({MakeOrder invoice, String pendingId})> requestDirectPurchasePayment({
    required String productId,
  }) async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) {
      throw StateError(tr('common.not_signed_in'));
    }
    final idToken = await user.getIdToken();

    final res = await http.post(
      Uri.parse(_createDirectPurchaseUrl),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $idToken',
      },
      body: jsonEncode({'product_id': productId}),
    );

    Map<String, dynamic> body;
    try {
      body = jsonDecode(res.body) as Map<String, dynamic>;
    } catch (_) {
      throw StateError(
        tr('common.unexpected_response', {'code': res.statusCode}),
      );
    }

    if (res.statusCode != 200) {
      final rawError = body['error'] as String?;
      final msg = rawError != null
          ? trServer(rawError)
          : tr('purchase.err_create_invoice', {'code': res.statusCode});
      throw StateError(msg);
    }

    final invoice = body['qpay_invoice'];
    if (invoice is! Map<String, dynamic>) {
      throw StateError(tr('purchase.err_no_qpay_invoice'));
    }
    final pendingId = body['pending_id'] as String?;
    if (pendingId == null || pendingId.isEmpty) {
      throw StateError(tr('purchase.err_no_pending_id'));
    }
    return (invoice: MakeOrder.fromJson(invoice), pendingId: pendingId);
  }
}

/// Алтан эдлэлийн өнөөдрийн үнийн мэдээлэл (серверээс).
class GoldQuote {
  final double rate;
  final int pricePerGram;
  final int laborPerGram;
  final double taxPercent;
  /// Хуучин алхам (0.1) — анхдагч сонголтод ашиглана.
  final double minStepGrams;

  /// Серверийн хүлээн авах хамгийн бага алхам (0.01). Сервер илгээгээгүй
  /// (хуучин сервер) бол null → [minStepGrams].
  final double? payStepGrams;

  /// Сонголтын товчнууд (0.01, 0.05, 0.1 …). Хоосон бол picker-ийн анхдагч.
  final List<double> stepOptions;

  /// 'gr' | 'lan'
  final String unit;

  const GoldQuote({
    required this.rate,
    required this.pricePerGram,
    required this.laborPerGram,
    required this.taxPercent,
    required this.minStepGrams,
    this.payStepGrams,
    this.stepOptions = const [],
    this.unit = 'gr',
  });

  /// Сонгож болох хамгийн бага алхам.
  double get step {
    final p = payStepGrams;
    return p != null && p > 0 && p <= minStepGrams ? p : minStepGrams;
  }

  /// Серверийн quoteGrams-тэй ижил: round(1 гр үнэ × грамм).
  int amountFor(double grams) => (pricePerGram * grams).round();
}

/// Төгрөгийн хуваан төлөлтийг лан руу шилжүүлэх тооцоо (серверээс).
class LanConversion {
  final bool eligible;
  final bool converted;
  final double progressPercent;
  final double totalLan;
  final double paidLan;
  final double remainingLan;
  final int pricePerLan;
  final int paidAmount;
  final int oldRemainingAmount;
  final int newRemainingAmount;
  final int savingAmount;
  final int cancelFeePercent;

  const LanConversion({
    required this.eligible,
    required this.converted,
    required this.progressPercent,
    required this.totalLan,
    required this.paidLan,
    required this.remainingLan,
    required this.pricePerLan,
    required this.paidAmount,
    required this.oldRemainingAmount,
    required this.newRemainingAmount,
    required this.savingAmount,
    required this.cancelFeePercent,
  });

  factory LanConversion.fromJson(Map<String, dynamic> j) {
    double d(String k) => (j[k] as num?)?.toDouble() ?? 0;
    int i(String k) => (j[k] as num?)?.toInt() ?? 0;
    return LanConversion(
      eligible: j['eligible'] == true,
      converted: j['converted'] == true,
      progressPercent: d('progress_percent'),
      totalLan: d('total_lan'),
      paidLan: d('paid_lan'),
      remainingLan: d('remaining_lan'),
      pricePerLan: i('price_per_lan'),
      paidAmount: i('paid_amount'),
      oldRemainingAmount: i('old_remaining_amount'),
      newRemainingAmount: i('new_remaining_amount'),
      savingAmount: i('saving_amount'),
      cancelFeePercent: i('cancel_fee_percent'),
    );
  }
}
