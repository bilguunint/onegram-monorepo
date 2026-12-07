import 'package:flutter/material.dart';
import 'package:onegrgold/elements/app_ui.dart';
import 'package:onegrgold/elements/installment_terms_parts.dart';
import 'package:onegrgold/l10n/app_locale.dart';
import 'package:onegrgold/models/product_model.dart';
import 'package:onegrgold/repositories/product_repository.dart';
import 'package:onegrgold/screens/app_new_screen/products_screen/gold_grams_picker.dart';
import 'package:onegrgold/screens/app_new_screen/products_screen/product_format.dart';
import 'package:onegrgold/style/app_text.dart';
import 'package:onegrgold/style/colors.dart';

/// Алтан эдлэлийн тооцоолуур: хэрэглэгч өдөрт цуглуулах граммаа сонгоно,
/// систем өнөөдрийн ханшаар төлбөр ба ойролцоо хоногийг харуулна.
/// Баталбал өдрийн граммыг (double) буцаана; цуцалбал null.
class GoldInstallmentSetupSheet extends StatefulWidget {
  final Product product;
  const GoldInstallmentSetupSheet({super.key, required this.product});

  @override
  State<GoldInstallmentSetupSheet> createState() =>
      _GoldInstallmentSetupSheetState();
}

class _GoldInstallmentSetupSheetState extends State<GoldInstallmentSetupSheet> {
  final ProductRepository _repo = ProductRepository();
  GoldQuote? _quote;
  Object? _error;
  double _daily = 0.1;
  bool _termsAccepted = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final q = await _repo.fetchGoldQuote(
        kind: widget.product.kindParam,
        productId: widget.product.id,
      );
      if (!mounted) return;
      setState(() {
        _quote = q;
        // Анхдагч сонголт хуучин алхам (0.1) хэвээр; 0.01 / 0.05-ыг хэрэглэгч
        // өөрөө сонгоно.
        _daily = GoldGramsPicker.clampGrams(
          q.minStepGrams,
          widget.product.totalGrams,
          q.step,
        );
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.product;
    final q = _quote;
    final days = q == null || _daily <= 0
        ? 0
        : ((p.totalGrams * 100).round() / (_daily * 100).round()).ceil();
    // Агуулга (нөхцөлийн бүтэн текстийн хамт) НЭГ л гүйлгээнд багтана;
    // зөвшөөрлийн чагт ба "Цуцлах/Батлах" товч доор ҮРГЭЛЖ харагдана —
    // жижиг дэлгэц, томруулсан фонттой утсанд ч далдлагдахгүй.
    return AppSheet(
      title: wtr(widget.product.unit, 'gold.start_title'),
      padding: EdgeInsets.fromLTRB(
        20,
        8,
        20,
        MediaQuery.of(context).viewInsets.bottom + 16,
      ),
      footer: InstallmentTermsFooter(
        accepted: _termsAccepted,
        onAcceptedChanged: (v) => setState(() => _termsAccepted = v),
        onCancel: () => Navigator.of(context).pop(null),
        onConfirm: _termsAccepted && q != null
            ? () => Navigator.of(context).pop(_daily)
            : null,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            p.name,
            style: AppText.caption,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          const SizedBox(height: 10),
          if (q == null)
            AppCard(
              color: CustomColors.surfaceAlt,
              radius: 16,
              child: Row(
                children: [
                  if (_error == null)
                    const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                      ),
                    ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      _error == null
                          ? wtr(
                              widget.product.unit,
                              'gold.quote_loading',
                            )
                          : wtr(
                              widget.product.unit,
                              'gold.quote_error',
                            ),
                      style: AppText.caption,
                    ),
                  ),
                  if (_error != null)
                    TextButton(
                      onPressed: _load,
                      child: Text(tr('common.retry')),
                    ),
                ],
              ),
            )
          else ...[
            AppCard(
              color: CustomColors.surfaceAlt,
              radius: 16,
              padding: const EdgeInsets.symmetric(
                horizontal: 14,
                vertical: 4,
              ),
              child: Column(
                children: [
                  AppInfoRow(
                    label: wtr(
                      widget.product.unit,
                      'gold.total_grams',
                    ),
                    value: formatGrams(
                      p.totalGrams,
                      widget.product.unit,
                    ),
                  ),
                  AppInfoRow(
                    label: wtr(
                      widget.product.unit,
                      'gold.price_per_gram_short',
                    ),
                    value: formatMNT(q.pricePerGram),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 4),
            if (!p.isSilverJewelry)
              Text(
                wtr(widget.product.unit, 'gold.price_formula_hint', {
                  'rate': formatMNT(q.rate),
                  'tax': q.taxPercent == q.taxPercent.roundToDouble()
                      ? q.taxPercent.toInt()
                      : q.taxPercent,
                  'labor': formatMNT(q.laborPerGram),
                }),
                style: AppText.caption.copyWith(fontSize: 11),
              ),
            const SizedBox(height: 14),
            Text(
              wtr(widget.product.unit, 'gold.daily_grams'),
              style: AppText.sectionTitle,
            ),
            const SizedBox(height: 8),
            GoldGramsPicker(
              value: _daily,
              max: p.totalGrams,
              step: q.step,
              options: q.stepOptions,
              showStepper: false,
              unit: p.unit,
              onChanged: (g) => setState(() => _daily = g),
            ),
            const SizedBox(height: 10),
            AppCard(
              color: CustomColors.surfaceAlt,
              radius: 16,
              padding: const EdgeInsets.symmetric(
                horizontal: 14,
                vertical: 4,
              ),
              child: AppInfoRow(
                label: wtr(widget.product.unit, 'gold.today_payment'),
                value:
                    '${formatMNT(q.amountFor(_daily))} · ~$days ${wtr(widget.product.unit, 'gold.days_short')}',
                valueColor: CustomColors.accent,
              ),
            ),
          ],
          const SizedBox(height: 14),
          const InstallmentTermsBox(),
        ],
      ),
    );
  }
}
