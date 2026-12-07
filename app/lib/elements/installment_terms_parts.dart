import 'package:flutter/material.dart';
import 'package:onegrgold/elements/app_ui.dart';
import 'package:onegrgold/elements/terms_accept_checkbox.dart';
import 'package:onegrgold/elements/terms_content.dart';
import 'package:onegrgold/l10n/app_locale.dart';
import 'package:onegrgold/style/app_text.dart';
import 'package:onegrgold/style/colors.dart';

/// Хуваан төлөлтийн нөхцөлийн текст (гарчигтай хүрээ). Өөрөө гүйлгэдэггүй —
/// sheet-ийн ганц гүйлгээнд багтана (давхар гүйлгээ нь жижиг дэлгэц дээр
/// чагт руу хүрэхэд саад болдог байсан).
class InstallmentTermsBox extends StatelessWidget {
  const InstallmentTermsBox({super.key});

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(tr('purchase.terms_title'), style: AppText.sectionTitle),
        const SizedBox(height: 8),
        Container(
          width: double.infinity,
          decoration: BoxDecoration(
            color: CustomColors.surfaceAlt,
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: CustomColors.surfaceBorder),
          ),
          padding: const EdgeInsets.all(12),
          // Firestore terms/installment — админаас удирдана.
          child: const TermsContent(termsKey: 'installment', compact: true),
        ),
      ],
    );
  }
}

/// Sheet-ийн доор тогтмол харагдах хэсэг: зөвшөөрлийн чагт + Цуцлах/Батлах.
class InstallmentTermsFooter extends StatelessWidget {
  final bool accepted;
  final ValueChanged<bool> onAcceptedChanged;
  final VoidCallback onCancel;

  /// null бол "Батлах" идэвхгүй.
  final VoidCallback? onConfirm;

  /// Тестэд жинхэнэ (Firebase шаарддаг) чагтыг орлуулах.
  final Widget? checkbox;

  const InstallmentTermsFooter({
    super.key,
    required this.accepted,
    required this.onAcceptedChanged,
    required this.onCancel,
    required this.onConfirm,
    this.checkbox,
  });

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const AppDivider(),
        const SizedBox(height: 6),
        // Анх удаа чагтлахад гарын үсэг зуруулна.
        checkbox ??
            TermsAcceptCheckbox(
              termsKey: 'installment',
              value: accepted,
              onChanged: onAcceptedChanged,
              label: tr('purchase.terms_accept'),
              labelStyle: AppText.body.copyWith(fontSize: 13),
            ),
        const SizedBox(height: 10),
        Row(
          children: [
            Expanded(
              child: AppPrimaryButton(
                label: tr('common.cancel'),
                outlined: true,
                onPressed: onCancel,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: AppPrimaryButton(
                label: tr('common.confirm'),
                onPressed: onConfirm,
              ),
            ),
          ],
        ),
      ],
    );
  }
}
