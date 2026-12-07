// Хуваан төлөлтийн sheet-үүд: жижиг дэлгэц / томруулсан фонт дээр зөвшөөрлийн
// чагт ба товчнууд ҮРГЭЛЖ харагдаж, дарагдаж байх ёстой; 0.01 / 0.05 сонголт.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:onegrgold/elements/app_ui.dart';
import 'package:onegrgold/elements/installment_terms_parts.dart';
import 'package:onegrgold/l10n/app_locale.dart';
import 'package:onegrgold/repositories/product_repository.dart';
import 'package:onegrgold/screens/app_new_screen/products_screen/gold_grams_picker.dart';
import 'package:onegrgold/style/app_text.dart';

const _checkKey = Key('terms-check');
const _longLabel =
    'Би үйлчилгээний нөхцөлийг бүрэн уншиж танилцлаа, зөвшөөрч байна.';

/// Жинхэнэ sheet-тэй ижил бүтэц: урт агуулга (нөхцөлийн текст) + footer.
class _Host extends StatefulWidget {
  final double keyboard;
  const _Host({this.keyboard = 0});
  @override
  State<_Host> createState() => _HostState();
}

class _HostState extends State<_Host> {
  bool accepted = false;
  String? result;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: Column(
          children: [
            Text('result:${result ?? '-'}'),
            TextButton(
              onPressed: () async {
                final r = await showModalBottomSheet<String>(
                  context: context,
                  backgroundColor: Colors.transparent,
                  isScrollControlled: true,
                  builder: (_) => StatefulBuilder(
                    builder: (ctx, setSheet) => AppSheet(
                      title: 'Лангаар хуваан төлөх — маш урт гарчигтай бараа',
                      padding:
                          EdgeInsets.fromLTRB(20, 8, 20, widget.keyboard + 16),
                      footer: InstallmentTermsFooter(
                        accepted: accepted,
                        onAcceptedChanged: (_) {},
                        onCancel: () => Navigator.of(ctx).pop('cancel'),
                        onConfirm: accepted
                            ? () => Navigator.of(ctx).pop('confirm')
                            : null,
                        checkbox: InkWell(
                          key: _checkKey,
                          onTap: () => setSheet(() => accepted = !accepted),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Checkbox(value: accepted, onChanged: null),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    // Жинхэнэ чагтын шошго, төлөвийн мөртэй ижил хэв маяг.
                                    Text(_longLabel,
                                        style: AppText.body
                                            .copyWith(fontSize: 13)),
                                    Text(
                                        'Гарын үсэг зурсан: 2026.10.01 (хувилбар 2)',
                                        style: AppText.caption
                                            .copyWith(fontSize: 11)),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          GoldGramsPicker(
                            value: 0.1,
                            max: 15,
                            step: 0.01,
                            options: const [0.01, 0.05, 0.1, 0.2, 0.3, 0.5, 1],
                            showStepper: false,
                            unit: 'lan',
                            onChanged: (_) {},
                          ),
                          // Урт нөхцөлийн текст (≈ 2500px).
                          for (var i = 0; i < 60; i++)
                            Padding(
                              padding: const EdgeInsets.only(bottom: 6),
                              child: Text(
                                  '$i. Хуваан төлөлтийн нөхцөлийн заалт — урт мөр, олон мөрөнд хуваагдана.'),
                            ),
                        ],
                      ),
                    ),
                  ),
                );
                setState(() => result = r);
              },
              child: const Text('open'),
            ),
          ],
        ),
      ),
    );
  }
}

Future<void> _pump(
  WidgetTester tester, {
  required Size size,
  required double scale,
  double keyboard = 0,
  EdgeInsets padding = EdgeInsets.zero,
}) async {
  tester.view.devicePixelRatio = 1.0;
  tester.view.physicalSize = size;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(
          textScaler: TextScaler.linear(scale),
          padding: padding,
          viewPadding: padding,
        ),
        child: child!,
      ),
      home: _Host(keyboard: keyboard),
    ),
  );
}

/// Аппын жинхэнэ фонтыг ачаална — тестийн анхдагч фонт (Ahem) нь бодит
/// үсгээс ~2 дахин өргөн тул хэмжээсийн шалгалтыг гажуудуулдаг.
Future<void> _loadFonts() async {
  for (final e in const {
    'Rubik': 'assets/fonts/Rubik/Rubik-Regular.ttf',
    'RubikMedium': 'assets/fonts/Rubik/Rubik-Medium.ttf',
    'RubikBold': 'assets/fonts/Rubik/Rubik-Bold.ttf',
  }.entries) {
    final bytes = File(e.value).readAsBytesSync();
    final loader = FontLoader(e.key)
      ..addFont(Future.value(ByteData.view(bytes.buffer)));
    await loader.load();
  }
}

void main() {
  setUpAll(_loadFonts);

  // Хамгийн жижиг утаснууд (iPhone SE 1-р үе 320×568, жижиг Android 320×480),
  // түгээмэл 360×640, том 412×915; фонтын томруулалт апп дотор 1.0–1.2.
  const sizes = [
    Size(320, 480),
    Size(320, 568),
    Size(360, 640),
    Size(412, 915),
  ];
  const scales = [1.0, 1.2];

  for (final size in sizes) {
    for (final scale in scales) {
      testWidgets(
          'sheet ${size.width.toInt()}x${size.height.toInt()} @$scale: '
          'чагт ба товч харагдаж дарагдана, overflow байхгүй', (tester) async {
        await _pump(
          tester,
          size: size,
          scale: scale,
          padding: const EdgeInsets.only(top: 24, bottom: 34),
        );
        await tester.tap(find.text('open'));
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);

        final screen = Offset.zero & size;
        final check = tester.getRect(find.byKey(_checkKey));
        final confirm = tester.getRect(find.text(tr('common.confirm')));
        final cancel = tester.getRect(find.text(tr('common.cancel')));
        for (final r in [check, confirm, cancel]) {
          expect(screen.contains(r.topLeft) && screen.contains(r.bottomRight),
              isTrue,
              reason: '$r нь $screen-д бүтнээрээ багтах ёстой');
        }
        // Sheet дэлгэцийн дээд ирмэгээс гарахгүй.
        final sheet = tester.getRect(find.byType(AppSheet));
        expect(sheet.top, greaterThanOrEqualTo(0));

        // Чагтлаагүй үед "Батлах" идэвхгүй.
        await tester.tap(find.text(tr('common.confirm')));
        await tester.pumpAndSettle();
        expect(find.text('result:-'), findsOneWidget);

        // Чагт дарагдана (өөр widget-ээр халхлагдаагүй), дараа нь батална.
        await tester.tap(find.byKey(_checkKey));
        await tester.pumpAndSettle();
        await tester.tap(find.text(tr('common.confirm')));
        await tester.pumpAndSettle();
        expect(find.text('result:confirm'), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }
  }

  testWidgets('агуулга гүйлгэгдэж, footer байрандаа үлдэнэ', (tester) async {
    await _pump(tester, size: const Size(320, 568), scale: 1.2);
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    final before = tester.getRect(find.byKey(_checkKey));
    expect(find.textContaining('59. Хуваан'), findsOneWidget);
    await tester.scrollUntilVisible(find.textContaining('59. Хуваан'), 300,
        scrollable: find
            .descendant(
                of: find.byType(AppSheet), matching: find.byType(Scrollable))
            .first);
    await tester.pumpAndSettle();
    expect(tester.getRect(find.byKey(_checkKey)), before);
    expect(tester.takeException(), isNull);
  });

  group('GoldGramsPicker', () {
    Future<List<double>> pumpPicker(WidgetTester tester,
        {required double step,
        List<double> options = const [],
        double max = 15,
        String tap = ''}) async {
      final picked = <double>[];
      tester.view.devicePixelRatio = 1.0;
      tester.view.physicalSize = const Size(320, 568);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: GoldGramsPicker(
            value: 0.1,
            max: max,
            step: step,
            options: options,
            unit: 'lan',
            onChanged: picked.add,
          ),
        ),
      ));
      if (tap.isNotEmpty) {
        await tester.tap(find.textContaining(RegExp('^$tap ')));
        await tester.pump();
      }
      return picked;
    }

    testWidgets('шинэ сервер: 0.01 ба 0.05 сонголт гарч, сонгогдоно',
        (tester) async {
      final picked = await pumpPicker(tester,
          step: 0.01,
          options: const [0.01, 0.05, 0.1, 0.2, 0.3, 0.5, 1],
          tap: r'0\.01');
      expect(picked, [0.01]);
      expect(find.textContaining(RegExp(r'^0\.05 ')), findsOneWidget);
      await tester.tap(find.textContaining(RegExp(r'^0\.05 ')));
      expect(picked, [0.01, 0.05]);
      expect(tester.takeException(), isNull);
    });

    testWidgets(
        'хуучин сервер (сонголт ирээгүй, алхам 0.1): 0.01/0.05 гарахгүй',
        (tester) async {
      await pumpPicker(tester, step: 0.1);
      expect(find.textContaining(RegExp(r'^0\.01 ')), findsNothing);
      expect(find.textContaining(RegExp(r'^0\.05 ')), findsNothing);
      expect(find.textContaining(RegExp(r'^0\.2 ')), findsOneWidget);
    });

    testWidgets('алхмын үржвэр биш, үлдэгдлээс их сонголт нуугдана',
        (tester) async {
      await pumpPicker(tester,
          step: 0.05,
          max: 0.25,
          options: const [0.01, 0.05, 0.1, 0.2, 0.3, 0.5, 1]);
      expect(find.textContaining(RegExp(r'^0\.01 ')), findsNothing);
      expect(find.textContaining(RegExp(r'^0\.05 ')), findsOneWidget);
      expect(find.textContaining(RegExp(r'^0\.2 ')), findsOneWidget);
      expect(find.textContaining(RegExp(r'^0\.3 ')), findsNothing);
    });

    test('clampGrams', () {
      expect(GoldGramsPicker.clampGrams(0.1, 15, 0.01), 0.1);
      expect(GoldGramsPicker.clampGrams(0.07, 15, 0.01), 0.07);
      expect(GoldGramsPicker.clampGrams(0.07, 15, 0.05), 0.05);
      expect(GoldGramsPicker.clampGrams(0.004, 15, 0.01), 0.01);
      expect(GoldGramsPicker.clampGrams(20, 15, 0.01), 15);
      expect(GoldGramsPicker.clampGrams(0.1, 0.03, 0.01), 0.03);
      expect(GoldGramsPicker.clampGrams(0.29, 15, 0.01), 0.29);
    });
  });

  test('GoldQuote.step: шинэ талбар байвал түүнийг, үгүй бол хуучин алхам', () {
    GoldQuote q({double? pay}) => GoldQuote(
        rate: 1,
        pricePerGram: 423500,
        laborPerGram: 0,
        taxPercent: 0,
        minStepGrams: 0.1,
        payStepGrams: pay);
    expect(q().step, 0.1);
    expect(q(pay: 0.01).step, 0.01);
    expect(q(pay: 0).step, 0.1);
    expect(q(pay: 0.5).step, 0.1);
    expect(q(pay: 0.01).amountFor(0.01), 4235);
    expect(q(pay: 0.01).amountFor(0.05), 21175);
  });
}
