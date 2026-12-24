/**
 * Comprehensive, User-Name-Safe Arabic UI Translator
 * ------------------------------------------------
 * Translates all UI chrome (headings, buttons, table headers, labels, badges,
 * statuses, modals, empty states, tooltips, and placeholders) into natural Arabic
 * when `app_lang === 'AR'`, while STRICTLY preserving user-entered data such as
 * patient names, physician names, employee names, test names, usernames, emails,
 * warehouse item names, comments, barcodes, and URLs.
 *
 * Works across both the main React+Vanilla app and standalone pages
 * (results_entry.html, cameras_monitor.html, whatsapp_pairing.html).
 * Stores original English text in WeakMaps so toggling AR -> EN restores everything
 * losslessly without reloading.
 */
(function () {
    'use strict';

    // Exact English UI phrase -> Arabic translation (case-insensitive lookup via normalized key)
    const EXTRA_AR_PHRASES = {
        // --- NAVIGATION, HEADERS & GENERIC ACTIONS ---
        'Back to Dashboard': 'العودة إلى لوحة التحكم',
        'Main Dashboard': 'لوحة التحكم الرئيسية',
        'Laboratory Dashboard': 'لوحة تحكم المعمل',
        'Clients Directory': 'دليل المرضى',
        'Test Directory & Panels': 'دليل التحاليل والمجموعات',
        'Test Results & Delivery': 'نتائج التحاليل والتسليم',
        'Financial Intelligence & A/B Lab': 'الذكاء المالي ومختبر A/B',
        'Financial Intelligence Dashboard': 'لوحة الذكاء المالي',
        'Day Close & Referrals': 'إغلاق اليوم والتحويلات',
        'Payments & Expenses': 'المدفوعات والمصروفات',
        'Warehouse & Barcodes': 'المخزن والباركود',
        'HR & Attendance': 'الموارد البشرية والحضور',
        'HR & Staff': 'الموارد البشرية والموظفون',
        'Security & RBAC': 'الأمان وإدارة الصلاحيات',
        'Activity Audit Log': 'سجل نشاط التدقيق',
        'Lab Statistics': 'إحصائيات المعمل',
        'System Logs': 'سجلات النظام',
        'Reports Archive': 'أرشيف التقارير',
        'Price Check Estimator': 'حاسبة أسعار التحاليل',
        'Technician Screen': 'شاشة الفني',
        'Lab Workspace': 'مساحة عمل المعمل',
        'Clinic Workspace': 'مساحة عمل العيادة',
        'Workspace': 'مساحة العمل',
        'View As:': 'عرض بصلاحيات:',
        'View As': 'عرض بصلاحيات',
        'Lab Master (Full Access)': 'المشرف العام للمعمل (صلاحيات كاملة)',
        'Close': 'إغلاق',
        'Closed': 'مغلق',
        'Open': 'فتح',
        'Cancel': 'إلغاء',
        'Save': 'حفظ',
        'Saved': 'تم الحفظ',
        'Edit': 'تعديل',
        'Delete': 'حذف',
        'Remove': 'إزالة',
        'Create': 'إنشاء',
        'Add': 'إضافة',
        'Apply': 'تطبيق',
        'Reset': 'إعادة ضبط',
        'Refresh': 'تحديث',
        'Refresh Analytics': 'تحديث التحليلات',
        'Download': 'تنزيل',
        'Export Excel': 'تصدير إكسل',
        'Export to Excel': 'تصدير إلى إكسل',
        'Print': 'طباعة',
        'Preview': 'معاينة',
        'Confirm': 'تأكيد',
        'Discard': 'تجاهل',
        'Done': 'تم',
        'Next': 'التالي',
        'Prev': 'السابق',
        'Previous': 'السابق',
        'Back': 'رجوع',
        'View': 'عرض',
        'Details': 'التفاصيل',
        'Details →': 'التفاصيل ←',
        'Clear All': 'مسح الكل',
        'Clear Filters': 'مسح الفلاتر',
        'Clear test search': 'مسح بحث التحاليل',
        'Select All': 'تحديد الكل',
        'Select all visible records': 'تحديد كل السجلات الظاهرة',
        'Move Up': 'تحريك لأعلى',
        'Move Down': 'تحريك لأسفل',
        'Fullscreen': 'ملء الشاشة',
        'Loading...': 'جاري التحميل...',
        'Loading…': 'جاري التحميل…',
        'Checking connection...': 'جاري فحص الاتصال...',
        'No results match your filters.': 'لا توجد نتائج تطابق الفلاتر المحددة.',
        'No entries match your filters.': 'لا توجد سجلات تطابق الفلاتر.',
        'All': 'الكل',
        'Any': 'الكل',
        'Other': 'أخرى',
        'None': 'لا يوجد',
        '— None —': '— لا يوجد —',
        'Auto': 'تلقائي',
        'Active': 'نشط',
        'Inactive': 'غير نشط',
        'Currently Active': 'نشط حالياً',
        'Enabled': 'مفعّل',
        'Disabled': 'معطّل',
        'Optional': 'اختياري',
        'Required': 'مطلوب',
        'Summary': 'الملخص',
        'Summary:': 'الملخص:',
        'Note': 'ملاحظة',
        'Notes': 'ملاحظات',
        'Reason': 'السبب',
        'Type': 'النوع',
        'Status': 'الحالة',
        'Status:': 'الحالة:',
        'Date': 'التاريخ',
        'Time': 'الوقت',
        'Date & Time': 'التاريخ والوقت',
        'Date Created': 'تاريخ الإنشاء',
        'Date Recorded': 'تاريخ التسجيل',
        'Dates': 'التواريخ',
        'Start': 'البداية',
        'End': 'النهاية',
        'Start Date': 'تاريخ البداية',
        'End Date': 'تاريخ النهاية',
        'End Date (Optional)': 'تاريخ الانتهاء (اختياري)',
        'From': 'من',
        'To': 'إلى',
        'From Date': 'من تاريخ',
        'To Date': 'إلى تاريخ',
        'Timestamp': 'الوقت والتاريخ',
        'Timestamp (Cairo)': 'التوقيت (القاهرة)',
        'Last Updated': 'آخر تحديث',
        'Latest Activity': 'آخر نشاط',
        'Updated': 'محدّث',
        'Today': 'اليوم',
        'This Week': 'هذا الأسبوع',
        'This Month': 'هذا الشهر',
        'This Year': 'هذا العام',
        'All Time': 'كل الوقت',
        '7 Days': '7 أيام',
        '30 Days': '30 يوماً',
        '90 Days': '90 يوماً',
        'Hours': 'ساعات',
        'Day': 'يوم',
        'Month': 'شهر',
        'Year': 'سنة',
        'Quick range…': 'فترة سريعة…',
        'Mon': 'الاثنين',
        'Tue': 'الثلاثاء',
        'Wed': 'الأربعاء',
        'Thu': 'الخميس',
        'Fri': 'الجمعة',
        'Sat': 'السبت',
        'Sun': 'الأحد',
        'EGP': 'ج.م',
        'days': 'أيام',
        'hrs': 'ساعة',
        'ms': 'مللي ثانية',
        'or': 'أو',
        'visits': 'زيارات',
        'orders': 'طلبات',
        'patients': 'مرضى',
        'scans': 'مسحة',

        // --- SORTING & FILTERS ---
        'Newest → Oldest': 'الأحدث ← الأقدم',
        'Oldest → Newest': 'الأقدم ← الأحدث',
        'Sort: Newest → Oldest': 'الترتيب: الأحدث ← الأقدم',
        'Sort: Oldest → Newest': 'الترتيب: الأقدم ← الأحدث',
        'Toggle chronological sort order': 'تبديل الترتيب الزمني',
        'Toggle sorting between Newest → Oldest and Oldest → Newest': 'تبديل الترتيب بين الأحدث والأقدم',
        'Click to switch between Newest → Oldest and Oldest → Newest': 'اضغط للتبديل بين الأحدث والأقدم',
        'Click to toggle Newest / Oldest': 'اضغط للتبديل بين الأحدث والأقدم',
        'Click to toggle sort order': 'اضغط لتبديل الترتيب',
        'All Activity': 'كل الأنشطة',
        'All Attendance': 'كل الحضور',
        'All Categories': 'كل التصنيفات',
        'All Events': 'كل الأحداث',
        'All Levels': 'كل المستويات',
        'All Methods': 'كل طرق الدفع',
        'All Roles': 'كل الأدوار',
        'All Sources': 'كل المصادر',
        'All Specialties': 'كل التخصصات',
        'All Statuses': 'كل الحالات',
        'All Users': 'كل المستخدمين',
        'Filter ID...': 'تصفية بالرقم...',
        'Filter by bill date': 'تصفية بتاريخ الفاتورة',
        'Filter physician...': 'تصفية بالطبيب...',
        'Filter test...': 'تصفية بالتحليل...',
        'Search item name...': 'ابحث باسم الصنف...',
        'Search username or employee...': 'ابحث باسم المستخدم أو الموظف...',
        'Search description, user, resource...': 'ابحث في الوصف أو المستخدم أو المورد...',
        'Search test or patient name...': 'ابحث باسم التحليل أو المريض...',
        'Search Code, Name, Phone...': 'ابحث بالكود أو الاسم أو الهاتف...',
        'Search lab tests or type a custom test name & press Add...': 'ابحث في التحاليل أو اكتب اسم تحليل مخصص واضغط إضافة...',
        'Filter employees by name, role, or Fingerprint ID...': 'صفّ الموظفين بالاسم أو الوظيفة أو رقم البصمة...',
        'Select option...': 'اختر خياراً...',
        'Select type...': 'اختر النوع...',
        'Select item type...': 'اختر نوع الصنف...',
        'Select count...': 'اختر العدد...',
        'Select size unit...': 'اختر وحدة العبوة...',
        'Select unit...': 'اختر الوحدة...',
        'Select scope': 'اختر النطاق',
        'Add new option...': 'إضافة خيار جديد...',

        // --- OFFLINE & PENDING SYNC ---
        'Online': 'متصل',
        'Offline': 'غير متصل',
        'Idle': 'خامل',
        'CONNECTING': 'جاري الاتصال',
        'Offline · Working Locally': 'غير متصل · العمل محلياً',
        'Offline · Working Locally ▾': 'غير متصل · العمل محلياً ▾',
        'Pending Sync': 'بانتظار المزامنة',
        'Pending Sync & Offline Queue': 'بانتظار المزامنة وقائمة الانتظار المحلية',
        'Processes Pending Sync': 'العمليات بانتظار المزامنة',
        'Suspended WhatsApp Reports (Waiting for Internet)': 'تقارير واتساب المعلّقة (بانتظار الإنترنت)',
        'Sync & Resend Now': 'مزامنة وإعادة الإرسال الآن',
        'Track every process waiting to sync to the server and suspended WhatsApp reports.': 'تابع كل عملية تنتظر المزامنة مع الخادم وتقارير واتساب المعلّقة.',
        'Click to inspect pending offline processes & suspended reports': 'اضغط لعرض العمليات المحلية المعلّقة وتقارير واتساب',
        'Saved locally offline — will sync automatically when internet returns': 'محفوظ محلياً بدون إنترنت — ستتم المزامنة تلقائياً عند عودة الإنترنت',
        'Internet interrupted — will auto-send once connection is restored': 'انقطع الإنترنت — سيتم الإرسال تلقائياً فور عودة الاتصال',
        'Internet restored — resending report via WhatsApp...': 'عاد الإنترنت — جاري إعادة إرسال التقرير عبر واتساب...',
        'Internet restored — resending suspended report via WhatsApp...': 'عاد الإنترنت — جاري إعادة إرسال التقرير المعلّق عبر واتساب...',
        'Delivered automatically after internet restoration': 'تم التسليم تلقائياً بعد عودة الإنترنت',
        'Failed due to WhatsApp service error — select to resend manually': 'فشل بسبب خطأ في خدمة واتساب — حدده لإعادة الإرسال يدوياً',
        'Suspended (Waiting for Internet)': 'معلّق (بانتظار الإنترنت)',
        'Finished (Failed to Send)': 'مكتمل (فشل الإرسال)',
        'Resending...': 'جاري إعادة الإرسال...',
        'Retry Send': 'إعادة محاولة الإرسال',
        'Resend Results': 'إعادة إرسال النتائج',
        'Resend to Patient': 'إعادة إرسال للمريض',
        'Optional manual trigger to send immediately without waiting for the automatic retry cycle': 'تشغيل يدوي اختياري للإرسال فوراً دون انتظار دورة إعادة المحاولة التلقائية',

        // --- DASHBOARD & PATIENTS ---
        'All Patients': 'جميع المرضى',
        'Samples Waiting For Collection': 'عينات بانتظار السحب',
        'Collected': 'تم السحب',
        'Ordered Tests': 'التحاليل المطلوبة',
        'Latest Registered Clients': 'أحدث المرضى المسجلين',
        'Most Demanded Tests': 'أكثر التحاليل طلباً',
        'Matching Orders:': 'الطلبات المطابقة:',
        'Pending:': 'قيد الانتظار:',
        'Collected / Finished:': 'تم السحب / مكتمل:',
        'Distinct Tests:': 'تحاليل مختلفة:',
        'Add New Client': 'إضافة مريض جديد',
        'Open Clients Directory': 'فتح دليل المرضى',
        'Patient Code': 'كود المريض',
        'Patient Count': 'عدد المرضى',
        'Patient Gender': 'جنس المريض',
        'Full Name': 'الاسم الكامل',
        'Full Name *': 'الاسم الكامل *',
        'Date of Birth': 'تاريخ الميلاد',
        'Contact Person': 'شخص التواصل',
        'Address': 'العنوان',
        'Email': 'البريد الإلكتروني',
        'Recovery Email': 'بريد استرداد الحساب',
        'Registered On': 'تاريخ التسجيل',
        'Book Test': 'حجز تحليل',
        'Visit History': 'سجل الزيارات',
        'Edit Patient': 'تعديل بيانات المريض',
        'Order Now': 'احجز الآن',
        'New Order': 'طلب جديد',
        'Enter Results': 'إدخال النتائج',
        'Upload PDF Report': 'رفع تقرير PDF',
        'Upload Additional PDF': 'رفع ملف PDF إضافي',
        'Print Report': 'طباعة التقرير',
        'Collect Sample': 'سحب العينة',
        'Finish Selected': 'إنهاء المحدد',
        'Delete Selected': 'حذف المحدد',
        'Unfinished Reports Only': 'التقارير غير المكتملة فقط',
        'View Related Visits': 'عرض الزيارات المرتبطة',
        'View Visits': 'عرض الزيارات',
        'Visit Results': 'نتائج الزيارة',
        'Visits on This Date': 'الزيارات في هذا التاريخ',
        'Total Visits': 'إجمالي الزيارات',
        'Unique Patients': 'المرضى الفريدون',
        'Ordered Test Volume Breakdown': 'تفصيل حجم التحاليل المطلوبة',
        'Total Demanded': 'إجمالي الطلبات',
        'Pending Collection': 'بانتظار السحب',
        'Collected / In Lab / Delivered': 'تم السحب / بالمعمل / تم التسليم',
        'Times Demanded': 'مرات الطلب',
        'Times Ordered': 'مرات الحجز',
        'Latest Tests': 'أحدث التحاليل',
        'Top 5 ordered tests across all visits': 'أكثر 5 تحاليل طلباً في جميع الزيارات',
        'No visits booked on this date.': 'لا توجد زيارات محجوزة في هذا التاريخ.',
        'Click to view patient details': 'اضغط لعرض تفاصيل المريض',
        'Click to view full patient record': 'اضغط لعرض ملف المريض الكامل',
        'Click to view ordered test breakdown': 'اضغط لعرض تفصيل التحليل المطلوب',
        'Click to open patient visit history & reports': 'اضغط لفتح سجل زيارات وتقارير المريض',
        'Recently registered patient. Use the actions below to book lab tests, open visit history, or edit their profile.': 'مريض مسجل حديثاً. استخدم الإجراءات أدناه لحجز تحاليل أو عرض السجل أو تعديل البيانات.',
        'Patient master profile. Use the quick actions below to book new lab tests, view past visit reports, or edit personal information.': 'الملف الرئيسي للمريض. استخدم الإجراءات السريعة أدناه لحجز تحاليل جديدة أو عرض التقارير أو تعديل البيانات.',
        'Shows how many times this test was booked across visits, split between samples still awaiting collection and samples already collected or delivered.': 'يعرض عدد مرات حجز هذا التحليل عبر الزيارات، مقسماً بين العينات بانتظار السحب والعينات المسحوبة أو المُسلّمة.',
        'Customize Graphs': 'تخصيص الرسوم البيانية',
        'Customize Main Dashboard Graphs': 'تخصيص رسوم لوحة التحكم الرئيسية',
        'Default Dashboard Chart': 'الرسم البياني الافتراضي للوحة التحكم',
        'Restore Default Graph': 'استعادة الرسم الافتراضي',
        'Delete this graph from Main Dashboard': 'إزالة هذا الرسم من لوحة التحكم الرئيسية',
        'Remove this graph from Main Dashboard': 'إزالة هذا الرسم من لوحة التحكم الرئيسية',
        'Open Financial Graphs': 'فتح الرسوم المالية',

        // --- TRANSACTIONS, PAYMENTS & DISCOUNT ---
        'Transactions': 'المعاملات',
        'Transaction ID': 'رقم المعاملة',
        'Transactions Count': 'عدد المعاملات',
        'Total Transactions': 'إجمالي المعاملات',
        'Open Transaction History': 'فتح سجل المعاملات',
        'View Transaction History': 'عرض سجل المعاملات',
        'View Transactions': 'عرض المعاملات',
        'View Related Transactions': 'عرض المعاملات المرتبطة',
        'Complete Payment': 'استكمال الدفع',
        'Complete Payment in Transaction History': 'استكمال الدفع في سجل المعاملات',
        'Settle in Transaction History': 'تسوية في سجل المعاملات',
        'Show Unpaid in Transaction History': 'عرض غير المسددة في سجل المعاملات',
        'Unpaid in Current Filter': 'غير المسددة في الفلتر الحالي',
        'Open Payments Tab': 'فتح تبويب المدفوعات',
        'Payment Date': 'تاريخ الدفع',
        'Payment Count': 'عدد المدفوعات',
        'Payment Entries': 'قيود المدفوعات',
        'Cash': 'نقدي',
        'Visa': 'فيزا',
        'Visa / Card': 'فيزا / بطاقة',
        'InstaPay': 'إنستا باي',
        'Vodafone Cash': 'فودافون كاش',
        'Wallet': 'محفظة إلكترونية',
        'Paid': 'مدفوع',
        'Fully Paid': 'مدفوع بالكامل',
        'Unpaid': 'غير مدفوع',
        'Amount (EGP)': 'المبلغ (ج.م)',
        'Amount Paid': 'المبلغ المدفوع',
        'Amount Paid Now': 'المبلغ المدفوع الآن',
        'Amount Received Now': 'المبلغ المستلم الآن',
        'Remaining': 'المتبقي',
        'Remaining:': 'المتبقي:',
        'Remaining Amount': 'المبلغ المتبقي',
        'Remaining Fees': 'الرسوم المتبقية',
        'Remaining Fees:': 'الرسوم المتبقية:',
        'Remaining Receivables': 'المستحقات المتبقية',
        'Outstanding': 'المتأخرات',
        'Outstanding (EGP)': 'المتأخرات (ج.م)',
        'Outstanding Fees': 'الرسوم المتبقية',
        'Total Outstanding': 'إجمالي المتبقي',
        'Total Due': 'إجمالي المستحق',
        'Total Due (After Discount)': 'إجمالي المستحق (بعد الخصم)',
        'Total Paid': 'إجمالي المدفوع',
        'Total Paid Out': 'إجمالي المصروفات المدفوعة',
        'Total Billed': 'إجمالي الفواتير',
        'Total Discounts': 'إجمالي الخصومات',
        'Total Discounts Granted': 'إجمالي الخصومات الممنوحة',
        'Discounts': 'الخصومات',
        'Discount %:': 'نسبة الخصم %:',
        'Discount (%)': 'الخصم (%)',
        'Fraction Discount': 'خصم مبلغ ثابت',
        'Fraction Discount (EGP)': 'خصم مبلغ ثابت (ج.م)',
        'Fraction Discounts Given (Period)': 'الخصومات الثابتة الممنوحة (الفترة)',
        'Fraction EGP:': 'خصم ثابت (ج.م):',
        'Total Fraction Discounts': 'إجمالي الخصومات الثابتة',
        'Optional flat amount subtracted from total after % discount': 'مبلغ ثابت اختياري يُخصم من الإجمالي بعد نسبة الخصم',
        'Expense Amount': 'مبلغ المصروف',
        'Expense Category': 'فئة المصروف',
        'Expenses': 'المصروفات',
        'Expenses (EGP)': 'المصروفات (ج.م)',
        'Rent': 'إيجار',
        'Supplier': 'مورّد',
        'Service': 'خدمة',
        'Bill': 'فاتورة',
        'Synced with Transaction History': 'متزامن مع سجل المعاملات',
        'Patient has an open remaining balance from a partial payment.': 'المريض لديه رصيد متبقٍ مفتوح من دفع جزئي.',
        'Outgoing laboratory expense record. Included automatically in Day Close net payments and financial totals.': 'قيد مصروفات معملية صادر. يُحتسب تلقائياً في صافي مدفوعات إغلاق اليوم والإجماليات المالية.',

        // --- FINANCIAL OVERVIEW, CUSTOM GRAPHS & A/B RECOMMENDATIONS ---
        'Add & Configure New Graph': 'إضافة وإعداد رسم بياني جديد',
        'Financial Summary & KPI Cards': 'ملخص الأداء وبطاقات المؤشرات المالية',
        'Configured Graphs': 'الرسوم البيانية المهيأة',
        'Load More Graphs': 'تحميل المزيد من الرسوم',
        'Show Less (Back to 5)': 'عرض أقل (العودة إلى 5)',
        'Custom Financial Graph': 'رسم بياني مالي مخصص',
        'Chart Title (Optional)': 'عنوان الرسم (اختياري)',
        'Graph Type': 'نوع الرسم البياني',
        'Card Width': 'عرض البطاقة',
        'Half Width (1/2)': 'نصف العرض (1/2)',
        'Full Width (Wide)': 'العرض الكامل (واسع)',
        'Color': 'اللون',
        'Accent Color': 'اللون المميز',
        'Combo (Bar + Line)': 'مركّب (أعمدة + خط)',
        'Vertical Bar': 'أعمدة رأسية',
        'Horizontal Bar': 'أعمدة أفقية',
        'Line Chart': 'مخطط خطي',
        'Gradient Area': 'مخطط مساحي متدرج',
        'Doughnut': 'مخطط حلقي',
        'Pie Chart': 'مخطط دائري',
        'Polar Area': 'مخطط قطبي',
        'Radar Chart': 'مخطط راداري',
        'Scatter (X vs Y)': 'مخطط تشتت (X مقابل Y)',
        'X-Axis Name (Optional)': 'اسم المحور السيني X (اختياري)',
        'Y-Axis Name (Optional)': 'اسم المحور الصادي Y (اختياري)',
        'Secondary Y-Axis Name (Optional)': 'اسم المحور الصادي الثانوي Y2 (اختياري)',
        'X-Axis Numeric Metric': 'المقياس الرقمي للمحور السيني X',
        'Y-Axis Primary Metric': 'المقياس الأساسي للمحور الصادي Y',
        'Compare With (Optional Y2)': 'المقارنة مع (محور ثانوي Y2 اختياري)',
        'None (Single Series)': 'بدون (سلسلة واحدة)',
        'Swap X & Y Axes (flip horizontal / vertical orientation)': 'عكس المحورين X و Y (تبديل الاتجاه الأفقي والرأسي)',
        'Date (Active Range)': 'التاريخ (الفترة النشطة)',
        'Month (12 Months)': 'الشهر (12 شهراً)',
        'Day of Week': 'يوم الأسبوع',
        'Edit graph relation, type, or axis names': 'تعديل العلاقة أو نوع الرسم أو أسماء المحاور',
        'Edit custom graph relation, type, or axes': 'تعديل العلاقة أو نوع الرسم المخصص أو المحاور',
        'Delete / remove graph': 'حذف / إزالة الرسم',
        'Delete custom graph': 'حذف الرسم المخصص',
        'Restore default graphs': 'استعادة الرسوم الافتراضية',
        '12-Month Revenue vs. Profit Margin': 'إيرادات 12 شهراً مقابل هامش الربح',
        'Expense Breakdown by Category': 'تفصيل المصروفات حسب الفئة',
        'Test Revenue vs. Order Demand': 'إيرادات التحاليل مقابل الطلب',
        'Revenue vs. Profit Over Time': 'الإيرادات مقابل الأرباح بمرور الوقت',
        'Revenue by Patient Gender': 'الإيرادات حسب جنس المريض',
        'Today Revenue': 'إيرادات اليوم',
        'Yesterday Revenue': 'إيرادات الأمس',
        'This Month Revenue': 'إيرادات هذا الشهر',
        'This Year Revenue': 'إيرادات هذا العام',
        'Collected Today': 'المحصّل اليوم',
        'Collected This Week': 'المحصّل هذا الأسبوع',
        'Collected This Month': 'المحصّل هذا الشهر',
        'Collected So Far': 'المحصّل حتى الآن',
        'Collection Rate': 'نسبة التحصيل',
        'Collected Revenue (EGP)': 'الإيرادات المحصّلة (ج.م)',
        'Cash Collected (EGP)': 'النقدية المحصّلة (ج.م)',
        'Gross Billed (Before Discount)': 'إجمالي الفواتير (قبل الخصم)',
        'Gross Revenue': 'إجمالي الإيرادات',
        'Net Billed (EGP)': 'صافي الفواتير (ج.م)',
        'Net Revenue': 'صافي الإيرادات',
        'Current Net Revenue': 'صافي الإيرادات الحالي',
        'Current Revenue (EGP)': 'الإيرادات الحالية (ج.م)',
        'Net Profit': 'صافي الربح',
        'Net Profit (EGP)': 'صافي الربح (ج.م)',
        'Profit Margin': 'هامش الربح',
        'Profit Margin (%)': 'هامش الربح (%)',
        'Net Cash (Collected − Payments)': 'صافي النقدية (المحصّل − المدفوعات)',
        'Net Cash After Expenses': 'صافي النقدية بعد المصروفات',
        'Expense-to-Revenue Ratio': 'نسبة المصروفات إلى الإيرادات',
        'Average Order Value (AOV)': 'متوسط قيمة الطلب (AOV)',
        'Avg Order Value (AOV)': 'متوسط قيمة الطلب (AOV)',
        'Average Ticket (AOV)': 'متوسط الفاتورة (AOV)',
        'Avg Ticket': 'متوسط الفاتورة',
        'Avg Ticket Value': 'متوسط قيمة الفاتورة',
        'AOV:': 'متوسط الطلب:',
        'Avg Tests / Order': 'متوسط التحاليل / طلب',
        'Orders Count': 'عدد الطلبات',
        'Order Count': 'عدد الطلبات',
        'Total Orders': 'إجمالي الطلبات',
        'Discounted Orders': 'الطلبات بخصم',
        'Orders with Remaining Fees': 'الطلبات ذات الرسوم المتبقية',
        'Effective Discount Rate': 'معدل الخصم الفعلي',
        'Peak Weekday': 'أعلى يوم في الأسبوع',
        'Top Category': 'أعلى فئة',
        'Top Revenue Test': 'أعلى تحليل إيراداً',
        'Top Recommended Test': 'أفضل تحليل موصى به',
        'Top Physician Partner': 'أفضل طبيب شريك',
        'Top Referred Tests': 'أكثر التحاليل المحوّلة',
        'Revenue (EGP)': 'الإيرادات (ج.م)',
        'All Insights': 'كل التحليلات',
        'Recommended Tests for Discounts & Promotions': 'التحاليل الموصى بتطبيق خصومات وعروض عليها',
        'Recommended Promotion & Bundle Campaigns': 'حملات العروض والباقات الموصى بها',
        'Physician Partnership & Sales Growth Recommendations': 'توصيات شراكات الأطباء ونمو المبيعات',
        'Physician Referral Sales & Growth Tiers': 'مبيعات تحويلات الأطباء ومستويات النمو',
        'Test Discount Opportunity & Uplift Forecast': 'فرص خصم التحاليل وتوقعات زيادة المبيعات',
        'Test Discount Targets — Revenue vs Demand': 'أهداف خصم التحاليل — الإيرادات مقابل الطلب',
        'Live Patient A/B Benchmark (Full Price vs Discounted)': 'معيار A/B المباشر للمرضى (السعر الكامل مقابل الخصم)',
        'Observed Patient A/B Benchmark': 'معيار A/B المرصود للمرضى',
        'Active & Historical A/B Experiments (Live Transaction Tracking)': 'تجارب A/B النشطة والسابقة (متابعة مباشرة للمعاملات)',
        'What-If A/B Discount & Fraction Simulator': 'محاكي خصومات A/B والخصم الثابت (ماذا لو)',
        'Simulate % discount + flat fraction discount before launching a campaign': 'جرّب نسبة الخصم + الخصم الثابت قبل إطلاق الحملة',
        'Select Test to Simulate': 'اختر تحليلاً للمحاكاة',
        'Load in Simulator': 'تحميل في المحاكي',
        'A/B Test': 'اختبار A/B',
        'A/B Action': 'إجراء A/B',
        'Open A/B Lab': 'فتح مختبر A/B',
        'Launch A/B Test': 'بدء اختبار A/B',
        'Launch New A/B Test': 'بدء اختبار A/B جديد',
        'Launch A/B Pricing / Promo Test': 'بدء اختبار تسعير / عرض A/B',
        'Launch Bundle A/B Test': 'بدء اختبار باقة A/B',
        'Track Physician A/B Campaign': 'متابعة حملة طبيب A/B',
        'Running A/B Experiments': 'تجارب A/B الجارية',
        'Total Saved A/B Experiments': 'إجمالي تجارب A/B المحفوظة',
        'Experiment & Target': 'التجربة والهدف',
        'Experiment Name': 'اسم التجربة',
        'Target Type': 'نوع الهدف',
        'Target Name': 'اسم الهدف',
        'Campaign Hypothesis / Notes': 'فرضية الحملة / ملاحظات',
        'Control A (Full Price)': 'المجموعة A (السعر الكامل)',
        'Control A — Full Price': 'المجموعة A — السعر الكامل',
        'Control A (Full Price) Orders': 'طلبات المجموعة A (السعر الكامل)',
        'Control A (Orders / Patients)': 'المجموعة A (الطلبات / المرضى)',
        'Control A Avg Order Value': 'متوسط طلب المجموعة A',
        'Control A Disc (%)': 'خصم المجموعة A (%)',
        'Control A Revenue & AOV': 'إيرادات ومتوسط طلب المجموعة A',
        'Control Group A — Full Price Orders': 'المجموعة الضابطة A — طلبات بالسعر الكامل',
        'Variant B (Discounted)': 'المجموعة B (بخصم)',
        'Variant B (Promo)': 'المجموعة B (عرض)',
        'Variant B — Discounted (% / Fraction)': 'المجموعة B — بخصم (% / ثابت)',
        'Variant B (Discounted) Orders': 'طلبات المجموعة B (بخصم)',
        'Variant B (Orders / Patients)': 'المجموعة B (الطلبات / المرضى)',
        'Variant B Avg Order Value': 'متوسط طلب المجموعة B',
        'Variant B Disc (%)': 'خصم المجموعة B (%)',
        'Variant B Offer': 'عرض المجموعة B',
        'Variant Offer': 'العرض التجريبي',
        'Variant Fraction (EGP)': 'الخصم الثابت للمجموعة B (ج.م)',
        'Variant B Revenue & AOV': 'إيرادات ومتوسط طلب المجموعة B',
        'Variant Group B — Discounted Orders': 'المجموعة التجريبية B — طلبات بخصم',
        'Full Price (Control A) vs Discounted Orders (Variant B)': 'السعر الكامل (A) مقابل الطلبات بخصم (B)',
        'Full-Price Avg Basket': 'متوسط السلة بالسعر الكامل',
        'Discounted Avg Basket': 'متوسط السلة بالخصم',
        'Observed Basket Lift': 'الزيادة المرصودة في السلة',
        'Observed A/B Basket Lift': 'الزيادة المرصودة في سلة A/B',
        'AOV Lift': 'زيادة متوسط الطلب',
        'AOV Lift vs Control A': 'زيادة متوسط الطلب مقارنة بـ A',
        'Revenue Lift': 'زيادة الإيرادات',
        'Lift & Confidence': 'الزيادة ومستوى الثقة',
        'Statistical Confidence': 'الثقة الإحصائية',
        'Verdict': 'الحكم / النتيجة',
        'Opportunity Score': 'درجة الفرصة',
        'Score': 'التقييم',
        'Break-Even Lift': 'زيادة التعادل المطلوبة',
        'Break-Even Volume Lift': 'نسبة زيادة الحجم للتعادل',
        'Break-Even Volume Needed': 'حجم الطلبات اللازم للتعادل',
        'Expected Vol Lift:': 'زيادة الحجم المتوقعة:',
        'Est. Monthly Uplift': 'الزيادة الشهرية المقدرة',
        'Est. Monthly Uplift (EGP)': 'الزيادة الشهرية المقدرة (ج.م)',
        'Est. Monthly Revenue Uplift': 'زيادة الإيرادات الشهرية المقدرة',
        'Est. Monthly Sales Uplift': 'زيادة المبيعات الشهرية المقدرة',
        'Estimated Monthly Sales Uplift': 'زيادة المبيعات الشهرية المقدرة',
        'Est. Uplift / Mo': 'الزيادة المقدرة / شهر',
        'Projected Monthly Uplift': 'الزيادة الشهرية المتوقعة',
        'Projected Monthly Rev': 'الإيرادات الشهرية المتوقعة',
        'Net Monthly Impact': 'الأثر الشهري الصافي',
        'Bundle Campaigns Found': 'حملات الباقات المكتشفة',
        'High-Impact Discount Tests': 'تحاليل ذات أثر عالٍ للخصم',
        'Test Bundle (A + B)': 'باقة تحاليل (أ + ب)',
        'Test / Bundle': 'تحليل / باقة',
        'Test & Strategy': 'التحليل والاستراتيجية',
        'Test, Bundle (A + B), or Physician': 'تحليل أو باقة (أ + ب) أو طبيب',
        'Regular Combined Price': 'السعر المجمّع العادي',
        'Suggested Bundle Price': 'سعر الباقة المقترح',
        'Suggested Discount': 'الخصم المقترح',
        'Suggested Offer': 'العرض المقترح',
        'Suggested Top Offer': 'أفضل عرض مقترح',
        'Recommended Offer': 'العرض الموصى به',
        'Recommended Sales Campaign': 'حملة المبيعات الموصى بها',
        'Promo Net Price': 'صافي سعر العرض',
        'Catalog Price': 'سعر القائمة',
        'Standard Price': 'السعر القياسي',
        'Average Price': 'متوسط السعر',
        'Historical Co-Occurrences': 'مرات الطلب المشترك السابقة',
        'Est. Additional Bundles / Mo': 'الباقات الإضافية المقدرة / شهر',
        'Repeat Patient Rate': 'معدل عودة المرضى',
        'Repeat Patient Rate (A vs B)': 'معدل عودة المرضى (A مقابل B)',
        'Tests / Order (A vs B)': 'التحاليل / طلب (A مقابل B)',
        'Cooling / Re-Engage MDs': 'أطباء متراجعون (إعادة تفعيل)',
        'Physician & Tier': 'الطبيب والمستوى',
        'Physician & A/B Campaigns': 'الأطباء وحملات A/B',
        'Physician Outreach & Active A/B Tests': 'التواصل مع الأطباء وتجارب A/B النشطة',
        'Referring Physicians — Sales & Visits Impact': 'الأطباء المحوّلون — أثر المبيعات والزيارات',
        'Prior vs Recent Visits': 'الزيارات السابقة مقابل الحديثة',
        'Referrals / Rev': 'التحويلات / الإيرادات',
        'Orders / Rev': 'الطلبات / الإيرادات',
        'Orders / Unique Patients': 'الطلبات / المرضى الفريدون',
        'View Discount Targets': 'عرض أهداف الخصم',
        'View Physician Campaigns': 'عرض حملات الأطباء',
        'View Bundle Tests': 'عرض تحاليل الباقة',
        'Visits with Bundle': 'زيارات الباقة',
        'Transactions with Bundle': 'معاملات الباقة',
        'Plot in Financial Graphs': 'رسم في المخططات المالية',
        'Plot Tests in Financial Graphs': 'رسم التحاليل في المخططات المالية',
        'Plot Physicians in Graphs': 'رسم الأطباء في المخططات',
        'Open Test List': 'فتح قائمة التحاليل',
        'View in Test List': 'عرض في قائمة التحاليل',
        'Trend': 'الاتجاه',
        'Track': 'متابعة',
        'MDs': 'أطباء',
        'No test data available in this range yet.': 'لا توجد بيانات تحاليل في هذه الفترة بعد.',
        'No test orders in this period.': 'لا توجد طلبات تحاليل في هذه الفترة.',
        'No transactions in this range.': 'لا توجد معاملات في هذه الفترة.',
        'No physician referral data in this range.': 'لا توجد بيانات تحويلات أطباء في هذه الفترة.',

        // --- DAY CLOSE & SHIFT HANDOVER ---
        'Close Shift': 'إغلاق الوردية',
        'Close Shift & Handover': 'إغلاق الوردية والتسليم',
        'Open Day Close': 'فتح إغلاق اليوم',
        'Back to Close Shift': 'العودة إلى إغلاق الوردية',
        'Inspecting records for Shift Close': 'مراجعة السجلات لإغلاق الوردية',
        'Cash in Drawer': 'النقدية في الدرج',
        'Cash in Drawer:': 'النقدية في الدرج:',
        'Cash:': 'نقدي:',
        'Visa:': 'فيزا:',
        'Wallet:': 'المحافظ:',
        'Unpaid (Patients Remaining):': 'غير المدفوع (متبقي على المرضى):',
        'Payments Done in Shift:': 'المدفوعات المنفذة في الوردية:',
        'Total Remainings Now (System):': 'إجمالي المتبقي الآن (النظام):',
        'Total Remainings Now (User):': 'إجمالي المتبقي الآن (المستخدم):',
        'Total Remainings Now': 'إجمالي المتبقي الآن',
        'Differences (User − System):': 'الفروقات (المستخدم − النظام):',
        'Exact Match': 'مطابق تماماً',
        '+ve Surplus': 'فائض (+)',
        '-ve Shortage': 'عجز (−)',
        'Edit Request Reason:': 'سبب طلب التعديل:',
        'Comment / Explain Feedback': 'تعليق / توضيح ملاحظة',
        'Edit Shift Close': 'تعديل إغلاق الوردية',
        'Request Admin Edit Approval': 'طلب موافقة المدير للتعديل',
        'Waiting for Admin Approval': 'بانتظار موافقة المدير',
        'Approve Edit for User': 'اعتماد التعديل للمستخدم',
        'Lock Shift': 'قفل الوردية',
        'Optional note for your colleague or Admin...': 'ملاحظة اختيارية لزميلك أو للمدير...',
        'Click to check Cash transactions': 'اضغط لمراجعة المعاملات النقدية',
        'Click to check Visa transactions': 'اضغط لمراجعة معاملات الفيزا',
        'Referral Fee': 'رسوم التحويل',
        'Referral Revenue (EGP)': 'إيرادات التحويلات (ج.م)',
        'Referral Discount %': 'خصم التحويل %',
        'Mark Fee Paid': 'تحديد الرسوم كمدفوعة',
        'Sent Date': 'تاريخ الإرسال',
        'Received Date': 'تاريخ الاستلام',
        'Received At': 'تاريخ ووقت الاستلام',
        'Requested At': 'تاريخ الطلب',

        // --- WAREHOUSE & BARCODES ---
        'New Bill': 'فاتورة جديدة',
        'Create New Bill': 'إنشاء فاتورة جديدة',
        'Create New Order Bill': 'إنشاء فاتورة طلب جديدة',
        'Create a new purchase bill for warehouse stock': 'إنشاء فاتورة شراء جديدة لمخزون المخزن',
        'Warehouse Bill': 'فاتورة المخزن',
        'Warehouse Order Bill': 'فاتورة طلب مخزن',
        'Warehouse Bills History': 'سجل فواتير المخزن',
        'Warehouse Work Order': 'أمر صرف مخزن',
        'Warehouse Work Orders': 'أوامر صرف المخزن',
        'Create Work Order': 'إنشاء أمر صرف',
        'Order Stock': 'طلب مخزون',
        'Receive into Warehouse': 'استلام في المخزن',
        'Receive & Generate Barcodes': 'استلام وتوليد الباركود',
        'Receive': 'استلام',
        'Received': 'تم الاستلام',
        'Pending Receive': 'بانتظار الاستلام',
        '— Not Delivered Yet': '— لم يُسلَّم بعد',
        'Requested': 'مطلوبة',
        'Confirmed': 'مؤكدة',
        'Delivered': 'تم التسليم',
        'Mixed': 'مختلطة',
        'Needs confirmation first': 'بانتظار التأكيد أولاً',
        'Scan Box or Bottle Barcode': 'مسح باركود الصندوق أو الزجاجة',
        'Scan or type barcode (WB-... or WBU-...) and press Enter': 'امسح أو اكتب الباركود (WB-... أو WBU-...) واضغط Enter',
        'Simple Batch (Box Only)': 'دفعة بسيطة (الصندوق فقط)',
        'Boxes + Individual Bottles / Units': 'صناديق + زجاجات / وحدات فردية',
        'Creates 1 barcode for the received stock — best for gloves, syringes, or simple items.': 'ينشئ باركوداً واحداً للمخزون المستلم — مثالي للقفازات والسرنجات والأصناف البسيطة.',
        'Tracks each box AND each bottle/vial inside it with separate scan barcodes.': 'يتابع كل صندوق وكل زجاجة/عبوة بداخله بباركودات مسح منفصلة.',
        'How should barcodes be tracked for this delivery?': 'كيف تريد تتبع الباركود لهذه الشحنة؟',
        'What is inside each box?': 'ماذا يوجد داخل كل صندوق؟',
        'Box Contents & Bottle Barcode Tracking': 'محتويات الصندوق وتتبع باركود الزجاجات',
        'Optional — for boxes with bottles/vials': 'اختياري — للصناديق التي تحتوي على زجاجات/عبوات',
        'Item Type Inside Box': 'نوع القطع داخل الصندوق',
        'Count per Box': 'العدد في كل صندوق',
        'Bottle Package Unit': 'وحدة عبوة الزجاجة',
        'Total per Bottle': 'الكمية الإجمالية لكل زجاجة',
        'Measure Unit': 'وحدة القياس',
        'Measure Unit (material inside)': 'وحدة القياس (للمادة بالداخل)',
        'Box Packaging': 'تعبئة الصندوق',
        'Box Barcode': 'باركود الصندوق',
        'Box Barcodes:': 'باركودات الصناديق:',
        'Bottle Barcode': 'باركود الزجاجة',
        'Bottle Scan Deduction:': 'الخصم لكل مسحة للزجاجة:',
        'WAREHOUSE BOX BARCODE': 'باركود صندوق المخزن',
        'Barcodes That Will Be Generated:': 'الباركودات التي سيتم توليدها:',
        'Print Box Label': 'طباعة ملصق الصندوق',
        'Est. Scans': 'المسحات المقدرة',
        'Scans': 'المسحات',
        'Volume / Amount': 'الحجم / الكمية',
        'Volume / Consumption': 'الحجم / الاستهلاك',
        'Contents / Remaining': 'المحتوى / المتبقي',
        'Present Stock': 'المخزون الحالي',
        'Current Stock': 'المخزون الحالي',
        'Stock Level': 'مستوى المخزون',
        'Stock Quantity': 'كمية المخزون',
        'In Stock': 'متوفر',
        'Low Stock': 'مخزون منخفض',
        'Critical Level': 'الحد الحرج',
        'Critical Threshold': 'الحد الحرج',
        'Outer Unit': 'الوحدة الخارجية',
        'Item Name': 'اسم الصنف',
        'Item / Bill Summary': 'الصنف / ملخص الفاتورة',
        'Item/s': 'الصنف/الأصناف',
        'Qty': 'الكمية',
        'Quantity': 'الكمية',
        'Order Qty': 'الكمية المطلوبة',
        'Ordered Qty': 'الكمية المطلوبة',
        'Quantity to Request': 'الكمية المطلوب صرفها',
        'Price Per Unit': 'سعر الوحدة',
        'Price Per Unit (EGP)': 'سعر الوحدة (ج.م)',
        'Price/Unit': 'سعر الوحدة',
        'Price/Unit (EGP)': 'سعر الوحدة (ج.م)',
        'Total Price (EGP)': 'السعر الإجمالي (ج.م)',
        'Total': 'الإجمالي',
        'Order ID': 'رقم الطلب',
        'Order ID:': 'رقم الطلب:',
        'Bill ID:': 'رقم الفاتورة:',
        'Work Order ID:': 'رقم أمر الصرف:',
        'Ordered By (User)': 'طُلب بواسطة (المستخدم)',
        'Ordered By:': 'طُلب بواسطة:',
        'Issued By:': 'صادر بواسطة:',
        'Fulfilled': 'تم الصرف',
        'Expiry': 'تاريخ الانتهاء',
        'Expiry:': 'الانتهاء:',
        'Exp:': 'انتهاء:',
        'Has Expired Batch': 'توجد دفعة منتهية الصلاحية',
        'Expired Batch Flagged': 'تم تعليم دفعة منتهية الصلاحية',
        'Review Expired Batches': 'مراجعة الدفعات منتهية الصلاحية',
        'View Batches (FEFO)': 'عرض الدفعات (الأقرب انتهاءً أولاً)',
        'No expired batches — nothing to review.': 'لا توجد دفعات منتهية الصلاحية للمراجعة.',
        'No items are currently low on stock.': 'لا توجد أصناف منخفضة المخزون حالياً.',
        'No items selected. Check some items in the warehouse table first.': 'لم يتم تحديد أصناف. حدد أصنافاً من جدول المخزن أولاً.',
        'No individual sub-units generated for this batch.': 'لم يتم توليد وحدات فرعية لهذه الدفعة.',
        'Sorted oldest expiry first — withdraw from the top (FEFO).': 'مرتبة حسب الأقرب لانتهاء الصلاحية أولاً — اسحب من الأعلى (FEFO).',
        'FEFO Warning:': 'تنبيه انتهاء الصلاحية (FEFO):',
        'Edit Item': 'تعديل الصنف',
        'Loading bottle barcodes…': 'جاري تحميل باركودات الزجاجات…',
        'Failed to load batches.': 'تعذر تحميل الدفعات.',
        'Failed to load expired batches.': 'تعذر تحميل الدفعات المنتهية.',
        'Already configured by Admin — Admin can edit this anytime': 'تم إعداده بواسطة المدير — يمكن للمدير تعديله في أي وقت',

        // --- SYSTEM LOGS ---
        'Backend / Python': 'الخادم / بايثون',
        'Frontend / Browser JS': 'الواجهة / جافاسكريبت المتصفح',
        'HTTP / API Calls': 'طلبات HTTP / API',
        'HTTP Request': 'طلب HTTP',
        'System Lifecycle': 'دورة حياة النظام',
        'Errors & Critical Only': 'الأخطاء والحرجة فقط',
        'Info': 'معلومات',
        'Warning': 'تحذير',
        'Error': 'خطأ',
        'Critical': 'حرج',
        'Endpoint / Status': 'المسار / الحالة',
        'Path / URL': 'المسار / الرابط',
        'User & IP': 'المستخدم و IP',
        'IP Address': 'عنوان IP',
        'Writes, startup & health': 'عمليات الحفظ والتشغيل والصحة',
        'Choose log download format': 'اختر صيغة تنزيل السجلات',
        'Download all logs matching the active time & level filters': 'تنزيل كل السجلات المطابقة لفلاتر الوقت والمستوى النشطة',
        'Remove log entries older than 30 days': 'حذف سجلات الأقدم من 30 يوماً',
        'Custom number of hours': 'عدد ساعات مخصص',

        // --- SETTINGS: CLOCK IN/OUT, CAMERAS, WHATSAPP, BACKUP, EMAIL ---
        'Clock In': 'تسجيل حضور',
        'Clock Out': 'تسجيل انصراف',
        'Clocked Out': 'منصرف',
        'In': 'حاضر',
        'Out': 'منصرف',
        'In Office Now': 'في المكتب الآن',
        'Live Office Status': 'حالة المكتب المباشرة',
        'Live Attendance': 'الحضور المباشر',
        'Attendance': 'الحضور',
        'Attendance %': 'نسبة الحضور %',
        'Attendance Performance': 'أداء الحضور',
        'Attendance Work Hours / Day': 'ساعات العمل اليومية للحضور',
        'Attendance Best Practices': 'أفضل ممارسات الحضور',
        'Manage Attendance': 'إدارة الحضور',
        'On Vacation': 'في إجازة',
        'Worked': 'ساعات العمل',
        'Expected': 'المتوقع',
        'Progress': 'التقدم',
        'Active Mode': 'الوضع النشط',
        'Manual Input (Traditional)': 'الإدخال اليدوي (التقليدي)',
        'Biometric Fingerprint': 'جهاز البصمة البيومترية',
        'Fingerprint Biometric Device': 'جهاز البصمة البيومترية',
        'Hybrid (Fingerprint + Manual)': 'هجين (البصمة + اليدوي)',
        'Allow Admin / HR Manual Override': 'السماح بالتعديل اليدوي للمدير / الموارد البشرية',
        'Employee Biometric Mapping': 'ربط الموظفين بجهاز البصمة',
        'Mapped Staff': 'الموظفون المرتبطون',
        'Unmapped': 'غير مرتبط',
        'Device Fingerprint ID': 'معرّف البصمة بالجهاز',
        'Fingerprint Device ID': 'معرّف جهاز البصمة',
        'User ID / PIN': 'رقم المستخدم / PIN',
        'Device ID': 'معرّف الجهاز',
        'Fingerprint Terminal Brand / Protocol': 'نوع / بروتوكول جهاز البصمة',
        'Terminal Display Name': 'اسم عرض الجهاز',
        'Connection Mode': 'وضع الاتصال',
        'Device LAN IP Address *': 'عنوان IP المحلي للجهاز *',
        'Device Port': 'منفذ الجهاز',
        'Device Serial Number (Optional Security Lock)': 'الرقم التسلسلي للجهاز (قفل أمان اختياري)',
        'Auto-Sync Interval (Seconds)': 'فترة المزامنة التلقائية (ثوانٍ)',
        'Anti-Double-Tap Debounce (Seconds)': 'منع التكرار السريع للبصمة (ثوانٍ)',
        'Double-Tap Ignored': 'تم تجاهل البصمة المكررة',
        'Biometric Webhook API Token (Header: X-Biometric-Token)': 'رمز مصادقة Webhook للبصمة (Header: X-Biometric-Token)',
        'ZKTeco / iClock ADMS Cloud Server URL': 'رابط خادم ZKTeco / iClock ADMS',
        'JSON Webhook Endpoint (POST)': 'رابط JSON Webhook (POST)',
        '1st Fingerprint ➔ Clock IN': 'البصمة الأولى ⬅ تسجيل حضور',
        '2nd Fingerprint ➔ Clock OUT': 'البصمة الثانية ⬅ تسجيل انصراف',
        '3rd Fingerprint ➔ Split Shift IN': 'البصمة الثالثة ⬅ حضور وردية إضافية',
        'Scan In / Out': 'مسح حضور / انصراف',
        'Test Scan': 'تجربة المسح',
        'Live Test Scan': 'تجربة مسح مباشر',
        'Save Mappings': 'حفظ الربط',
        'Loading Clock In / Out configuration...': 'جاري تحميل إعدادات الحضور والانصراف...',
        'Clock In / Out configuration is saved': 'تم حفظ إعدادات الحضور والانصراف',
        'You have unsaved Clock In/Out configuration edits': 'لديك تعديلات غير محفوظة في إعدادات الحضور والانصراف',
        'Click to configure Manual vs. Fingerprint Biometric Clock In/Out': 'اضغط لإعداد الحضور اليدوي مقابل جهاز البصمة',
        'Wi-Fi Cameras': 'كاميرات الواي فاي',
        'Live Cameras Split-Screen Monitor (Opens in New Window)': 'شاشة عرض الكاميرات المقسمة المباشرة (تفتح في نافذة جديدة)',
        'Split Window Layout': 'تخطيط الشاشة المقسمة',
        '1 × 1 (Single Focus)': '1 × 1 (كاميرا واحدة)',
        '2 × 1 (Side by Side)': '2 × 1 (جنباً إلى جنب)',
        '2 × 2 (Quad Split)': '2 × 2 (رباعي)',
        '3 × 2 (6 Cameras)': '3 × 2 (6 كاميرات)',
        '3 × 3 (9 Cameras)': '3 × 3 (9 كاميرات)',
        'RTSP (Live Video via Server Proxy)': 'RTSP (بث فيديو مباشر عبر الخادم)',
        'HTTP MJPEG (Direct Live Stream)': 'HTTP MJPEG (بث حي مباشر)',
        'HTTP JPEG Snapshot (Auto-Refresh)': 'HTTP JPEG (لقطات متجددة تلقائياً)',
        'Web UI / Embed Iframe URL': 'رابط واجهة ويب / Iframe',
        'Reconnect All': 'إعادة اتصال الكل',
        'Hide from wall': 'إخفاء من الشاشة',
        '0 Displaying': '0 قيد العرض',
        'WhatsApp Service': 'خدمة واتساب',
        'WhatsApp Status': 'حالة واتساب',
        'WhatsApp Gateway & Messaging': 'بوابة واتساب والرسائل',
        'WhatsApp Device Connection & Pairing': 'ربط واقتران جهاز واتساب',
        'WhatsApp Device Connection & Pairing (Opens in New Tab)': 'ربط واقتران جهاز واتساب (يفتح في تبويب جديد)',
        'WhatsApp Standalone Pairing Window': 'نافذة ربط واتساب المستقلة',
        'Device Connection & Pairing': 'ربط واقتران الجهاز',
        'External WhatsApp QR Pairing': 'ربط QR لواتساب الخارجي',
        'Scan with WhatsApp to link device': 'امسح الرمز عبر واتساب لربط الجهاز',
        'WhatsApp device is linked and ready to deliver patient reports.': 'جهاز واتساب مرتبط وجاهز لإرسال تقارير المرضى.',
        'Built-in Standalone Service (POST /api/whatsapp/send)': 'الخدمة المستقلة المدمجة (POST /api/whatsapp/send)',
        'External Gateway (POST /api/v1/messages/send · X-API-Key)': 'البوابة الخارجية (POST /api/v1/messages/send · X-API-Key)',
        'Direct SMS': 'رسالة نصية مباشرة (SMS)',
        'Save Message': 'حفظ الرسالة',
        'Save Policies': 'حفظ السياسات',
        'SMTP Server': 'خادم SMTP',
        'SMTP Username': 'اسم مستخدم SMTP',
        'SMTP Password / App Password': 'كلمة مرور SMTP / التطبيق',
        'From Address (optional)': 'عنوان المرسل (اختياري)',
        'Use SSL (port 465)': 'استخدام SSL (منفذ 465)',
        'Send test email to...': 'إرسال بريد تجريبي إلى...',
        'Provider': 'المزود',
        'Other (Custom SMTP)': 'أخرى (SMTP مخصص)',
        'OAuth 2.0 Web Client ID': 'معرّف عميل OAuth 2.0',
        'Refresh Token': 'رمز التحديث (Refresh Token)',
        'Leave blank for My Drive root': 'اتركه فارغاً للمجلد الرئيسي في Drive',

        // --- SECURITY & RBAC ---
        'Manage User & Permissions': 'إدارة المستخدم والصلاحيات',
        'New User Account': 'حساب مستخدم جديد',
        'Total Users': 'إجمالي المستخدمين',
        'TOTAL USERS': 'إجمالي المستخدمين',
        'Total Accounts': 'إجمالي الحسابات',
        'Total System Users': 'إجمالي مستخدمي النظام',
        'Online Now': 'متصل الآن',
        'ONLINE NOW': 'متصل الآن',
        'Online Right Now': 'المتصلون الآن',
        'Online Users Right Now': 'المستخدمون المتصلون الآن',
        'Online Presence': 'حالة التواجد',
        'Online Status': 'حالة الاتصال',
        'Awaiting First Login': 'بانتظار أول تسجيل دخول',
        'AWAITING FIRST LOGIN': 'بانتظار أول تسجيل دخول',
        'Awaiting First Login / Password Change': 'بانتظار أول دخول / تغيير كلمة المرور',
        'Accounts Requiring Password Change': 'حسابات تتطلب تغيير كلمة المرور',
        'First Login Pending': 'بانتظار أول دخول',
        'Pending First Login': 'بانتظار أول دخول',
        'Must Change Password': 'يجب تغيير كلمة المرور',
        'Deactivated': 'معطّل',
        'DEACTIVATED': 'معطّل',
        'Deactivated Accounts': 'الحسابات المعطّلة',
        'Deactivated Users': 'المستخدمون المعطّلون',
        'System Roles': 'أدوار النظام',
        'Role Name': 'اسم الدور',
        'Role / Title': 'الدور / المسمى الوظيفي',
        'Role *': 'الدور *',
        'Default Tabs': 'التبويبات الافتراضية',
        'Tab Permissions': 'صلاحيات التبويبات',
        'Allow users with this role to sign in': 'السماح لمستخدمي هذا الدور بتسجيل الدخول',
        'Account Active (uncheck to deactivate)': 'الحساب نشط (أزل التحديد للتعطيل)',
        'Exempt from Daily Logout / Login Hours Policy': 'مستثنى من سياسة ساعات الدخول والخروج اليومية',
        'Exempt from HR Daily Logout & Login Hours Policy': 'مستثنى من سياسة ساعات الدخول والخروج اليومية للموارد البشرية',
        'Link HR Employee (optional)': 'ربط بموظف في الموارد البشرية (اختياري)',
        'Linked Employee': 'الموظف المرتبط',
        'System Username': 'اسم مستخدم النظام',
        'Username (lab_ prefix auto-added)': 'اسم المستخدم (تُضاف بادئة lab_ تلقائياً)',
        'Password & Sign-in Policy': 'سياسة كلمات المرور وتسجيل الدخول',
        'System Security Policies': 'سياسات أمان النظام',
        'Password Recovery Requests': 'طلبات استعادة كلمة المرور',
        'Login / Logout Hours Policy': 'سياسة ساعات الدخول والخروج',
        'Daily Logout Time': 'وقت تسجيل الخروج اليومي',
        'Login Allowed Again From': 'إعادة السماح بالدخول من الساعة',
        'Idle Auto-Logout': 'تسجيل خروج تلقائي عند الخمول',
        'Idle Sign-out (minutes, 0 = off)': 'خروج تلقائي بعد الخمول (دقائق، 0 = معطّل)',
        'Never (Stay Logged In)': 'أبداً (البقاء متصلاً)',
        'After 30 Mins': 'بعد 30 دقيقة',
        'After 1 Hour': 'بعد ساعة واحدة',
        'After 2 Hours': 'بعد ساعتين',
        'Min Password Length': 'الحد الأدنى لطول كلمة المرور',
        'Require letters and numbers': 'يتطلب حروفاً وأرقاماً',
        'Require uppercase and lowercase letters': 'يتطلب حروفاً كبيرة وصغيرة',
        'Require at least one symbol': 'يتطلب رمزاً واحداً على الأقل',
        'Max Failed Attempts Before Lockout': 'الحد الأقصى للمحاولات الفاشلة قبل القفل',
        'Lockout Duration (minutes)': 'مدة القفل (بالدقائق)',
        'Password Expiry (days, 0 = never)': 'انتهاء صلاحية كلمة المرور (أيام، 0 = لا تنتهي)',
        'Show demo accounts on sign-in page': 'إظهار الحسابات التجريبية في صفحة الدخول',
        'Sign-in Page Notice': 'ملاحظة صفحة تسجيل الدخول',
        'Sign-in Page Live Preview': 'معاينة مباشرة لصفحة تسجيل الدخول',
        'All users have completed first login.': 'أكمل جميع المستخدمين تسجيل الدخول الأول.',
        'No accounts are currently deactivated.': 'لا توجد حسابات معطّلة حالياً.',
        'No staff users are currently online.': 'لا يوجد موظفون متصلون حالياً.',
        'No one online right now.': 'لا يوجد أحد متصل الآن.',
        'Login': 'تسجيل الدخول',
        'Logout': 'تسجيل الخروج',
        'Failed Login': 'فشل تسجيل الدخول',
        'Active Sessions': 'الجلسات النشطة',

        // --- HR, PHYSICIANS, TESTS & RESULTS ENTRY ---
        'Employee': 'الموظف',
        'Edit Employee': 'تعديل بيانات الموظف',
        'Review / Edit Profile': 'مراجعة / تعديل الملف',
        'Join Date': 'تاريخ الانضمام',
        'Salary': 'الراتب',
        'Salary (EGP)': 'الراتب (ج.م)',
        'Monthly Salary': 'الراتب الشهري',
        'Pathologist': 'أخصائي باثولوجي',
        'Lab Technician': 'فني معمل',
        'Phlebotomist': 'أخصائي سحب عينات',
        'No excused-hours entries.': 'لا توجد أذونات ساعات.',
        'No holidays configured.': 'لا توجد إجازات رسمية مضافة.',
        'No sessions this day.': 'لا توجد جلسات حضور في هذا اليوم.',
        'Referring Physician': 'الطبيب المحوّل',
        'Last Referral Date': 'تاريخ آخر تحويل',
        'Total Referral Revenue': 'إجمالي إيرادات التحويلات',
        'Total Referred Visits': 'إجمالي الزيارات المحوّلة',
        'Total Visits Referred': 'إجمالي الزيارات المحوّلة',
        'Unique Patients Referred': 'المرضى الفريدون المحوّلون',
        'Frequent Demanded / Potential Tests': 'التحاليل المتكررة / المحتملة',
        'View this physician': 'عرض هذا الطبيب',
        'From Visits (Unsaved)': 'من الزيارات (غير محفوظ)',
        'Synced across booking & filters': 'متزامن مع الحجز والفلاتر',
        'Lab Test': 'التحليل المعملي',
        'Test Panels': 'مجموعات التحاليل',
        'Existing Panels': 'المجموعات الحالية',
        'Assigned Panels': 'المجموعات المعيّنة',
        'Included Tests': 'التحاليل المشمولة',
        'Required Sample Type': 'نوع العينة المطلوبة',
        'Catalog ID': 'رقم الدليل',
        'Configure Parameters': 'إعداد المعايير',
        'Loading parameters…': 'جاري تحميل المعايير…',
        'Different reference range for male/female': 'مدى مرجعي مختلف للذكور والإناث',
        'Reference Range': 'المدى المرجعي',
        'Ref. Range': 'المدى المرجعي',
        'Measured Value': 'القيمة المقاسة',
        'Organize Report Layout': 'تنظيم تخطيط التقرير',
        'Save Layout': 'حفظ التخطيط',
        'Reset to Default': 'إعادة للافتراضي',
        'Preview Report': 'معاينة التقرير',
        'Save & Finalize': 'حفظ واعتماد',
        'Public Report Link': 'رابط التقرير العام',
        'Offline Cached Page': 'صفحة مخزّنة محلياً (بدون إنترنت)',
        'Event': 'الحدث',
        'Event Type': 'نوع الحدث',
        'Resource': 'المورد',
        'Record': 'السجل',
        'Recorded By': 'سُجّل بواسطة',
        'Created By': 'أُنشئ بواسطة',
        'Name & Activity': 'الاسم والنشاط',
        'Barcode': 'الباركود',
        'Label': 'التسمية',
        'Not assigned': 'غير معيّن',
        'Could not connect to database.': 'تعذر الاتصال بقاعدة البيانات.',
        // --- AUDIT PASS: REMAINING MULTI-TAB UI STRINGS ---
        'Page': 'صفحة',
        'total)': 'إجمالي)',
        'Showing': 'عرض',
        'Import Excel': 'استيراد إكسل',
        'Manage Panels': 'إدارة المجموعات',
        'Formula & Section Help': 'مساعدة المعادلات والأقسام',
        'Bundle tests that are commonly ordered together (e.g. "Lipid Profile") with a custom color for quick-select while booking. Purely a shortcut — the technician can still add/remove individual tests afterward.': 'جمّع التحاليل التي تُطلب معاً عادةً (مثل «ملف الدهون») بلون مخصص للاختيار السريع عند الحجز. مجرد اختصار — يظل بإمكان الفني إضافة أو حذف أي تحليل لاحقاً.',
        '+ New Panel': '+ مجموعة جديدة',
        'New Panel': 'مجموعة جديدة',
        'Panel Name': 'اسم المجموعة',
        'Panel Preview': 'معاينة المجموعة',
        'Member Tests': 'التحاليل المشمولة',
        'Selected:': 'المحدد:',
        'tests)': 'تحليل)',
        'Wallet / InstaPay': 'محفظة / إنستا باي',
        'Show Unpaid Only': 'عرض غير المسددة فقط',
        'Custom Graph ·': 'رسم بياني مخصص ·',
        'Inflows, expenses & net profitability over time': 'التدفقات الواردة والمصروفات وصافي الربحية بمرور الوقت',
        'Scan Box / Bottle': 'مسح صندوق / زجاجة',
        'Bills History': 'سجل الفواتير',
        'Work Orders': 'أوامر الصرف',
        'Expired Only': 'المنتهية فقط',
        'Review Expired': 'مراجعة المنتهي',
        'Chemicals': 'كيماويات',
        'Consumables': 'مستهلكات',
        'Reagents': 'كواشف',
        'Stationery': 'أدوات مكتبية',
        'saved in directory': 'محفوظ في الدليل',
        'Click any row to view visits': 'اضغط على أي صف لعرض الزيارات',
        'Manual Clock In/Out': 'تسجيل الحضور والانصراف اليدوي',
        'Manual Clock In/Out ⚙': 'تسجيل الحضور والانصراف اليدوي ⚙',
        '+ Add Employee': '+ إضافة موظف',
        'Add Employee': 'إضافة موظف',
        'Add New Employee': 'إضافة موظف جديد',
        'Upload Photo': 'رفع صورة',
        'System Username (For Activity Tracking)': 'اسم مستخدم النظام (لتتبع النشاط)',
        'Link this employee to a system login to track their live presence.': 'اربط هذا الموظف بحساب دخول في النظام لتتبع تواجده المباشر.',
        'Save Employee': 'حفظ الموظف',
        'Attendance —': 'الحضور —',
        'Sessions': 'جلسات الحضور',
        'Excused Hours (Permissions)': 'الأذونات (ساعات مستأذنة)',
        'Vacations': 'الإجازات',
        'These settings apply to all logged-in staff immediately.': 'تُطبّق هذه الإعدادات فوراً على جميع الموظفين المسجلين.',
        'Applies to all users except the master account and users exempted in Security → Manage Access.': 'ينطبق على جميع المستخدمين باستثناء الحساب الرئيسي (Master) والمستخدمين المستثنين من الأمان ← إدارة الصلاحيات.',
        'Required whenever Daily Logout Time is set (reasonable window: 15 mins – 20 hrs).': 'مطلوب عند تحديد وقت تسجيل الخروج اليومي (نطاق مناسب: 15 دقيقة – 20 ساعة).',
        'Credited': 'محتسب',
        '.LOG (Text)': 'ملف نصي (.LOG)',
        '.CSV (Excel)': 'ملف إكسل (.CSV)',
        '.JSON': 'ملف (.JSON)',
        'Click to filter errors': 'اضغط لتصفية الأخطاء',
        'Click to filter warnings': 'اضغط لتصفية التحذيرات',
        'Measured server latency': 'زمن استجابة الخادم المقاس',
        'Users': 'المستخدمون',
        'Roles': 'الأدوار',
        'Policy': 'السياسات',
        '+ New User': '+ مستخدم جديد',
        'New User': 'مستخدم جديد',
        'Dark': 'داكن',
        'Light': 'فاتح',
        'Sends JSON { to, text, sync: true } with X-API-Key header to /api/v1/messages/send.': 'يرسل طلب JSON بصيغة { to, text, sync: true } مع ترويسة X-API-Key إلى /api/v1/messages/send.',
        'Root URL without /admin/ (e.g. http://143.47.244.219:5000 or http://127.0.0.1:5000).': 'الرابط الأساسي بدون /admin/ (مثال: http://143.47.244.219:5000 أو http://127.0.0.1:5000).',
        'When set, clicking the top-bar 💬 WhatsApp button redirects authorized users directly to this QR pairing link.': 'عند ضبطه، يؤدي الضغط على زر 💬 واتساب في الشريط العلوي إلى تحويل المستخدمين المخوّلين مباشرة إلى رابط ربط QR هذا.',
    };

    // Normalized lowercase map populated from EXTRA_AR_PHRASES + /static/translations.json
    const PHRASE_MAP = new Map();

    function normalizeKey(str) {
        return String(str || '')
            .replace(/\u00A0/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
    }

    function seedMapFromObject(obj) {
        for (const [en, ar] of Object.entries(obj)) {
            const k = normalizeKey(en);
            if (k && ar) PHRASE_MAP.set(k, ar);
        }
    }
    seedMapFromObject(EXTRA_AR_PHRASES);

    function ingestTranslationsJson(transJson) {
        if (!transJson || !transJson.EN || !transJson.AR) return;
        function walk(enNode, arNode) {
            if (enNode && arNode && typeof enNode === 'object' && typeof arNode === 'object') {
                for (const key of Object.keys(enNode)) {
                    if (key in arNode) walk(enNode[key], arNode[key]);
                }
            } else if (typeof enNode === 'string' && typeof arNode === 'string') {
                const k = normalizeKey(enNode);
                // Avoid short 1-2 char keys or template-only strings that could collide with names
                if (k && k.length >= 3 && !k.includes('{') && !PHRASE_MAP.has(k)) {
                    PHRASE_MAP.set(k, arNode.trim());
                }
            }
        }
        walk(transJson.EN, transJson.AR);
    }

    // Dynamic UI pattern rules — ONLY known structured UI labels, preserving user names/IDs/numbers!
    const DYNAMIC_PATTERNS = [
        // Financial Load More / Showing X of Y
        [
            /^Showing\s+(\d[\d,]*)\s+of\s+(\d[\d,]*)\s+configured graphs(.*)$/i,
            (_, a, b, rest) => {
                let tail = '';
                const moreM = rest.match(/(\d[\d,]*)\s+more not mounted yet/i);
                if (moreM) tail = ` · ${moreM[1]} رسوم إضافية غير محمّلة بعد (توفيراً للذاكرة)`;
                else if (/all graphs loaded/i.test(rest)) tail = ' · تم تحميل جميع الرسوم';
                return `عرض ${a} من ${b} رسوم بيانية مهيأة${tail}`;
            },
        ],
        [
            /^Load More Graphs\s*\(\+(\d+)\)$/i,
            (_, n) => `تحميل المزيد من الرسوم (+${n})`,
        ],
        [
            /^Show All\s*\((\d+)\)$/i,
            (_, n) => `عرض الكل (${n})`,
        ],
        [
            /^Showing\s+(\d[\d,]*)\s+of\s+(\d[\d,]*)\s+bill record\(s\)(.*)$/i,
            (_, a, b) => `عرض ${a} من ${b} فاتورة · يمكنك التصفية مباشرة داخل أي عمود أدناه.`,
        ],
        [
            /^Page\s+(\d+)\s+of\s+(\d+)(?:\s*\(([\d,]+)\s*total\))?$/i,
            (_, p, tot, cnt) => (cnt ? `صفحة ${p} من ${tot} (الإجمالي ${cnt})` : `صفحة ${p} من ${tot}`),
        ],
        // View As / Manage / Physician shortcuts (strictly preserves username / physician name!)
        [
            /^Viewing as:\s*(.+)$/i,
            (_, who) => `عرض بصلاحيات: ${who}`,
        ],
        [
            /^Manage\s*[—–-]\s*(.+)$/i,
            (_, who) => `إدارة — ${who}`,
        ],
        [
            /^Visits by\s+(.+)$/i,
            (_, who) => `زيارات ${who}`,
        ],
        [
            /^Transactions by\s+(.+)$/i,
            (_, who) => `معاملات ${who}`,
        ],
        [
            /^View All\s+(.+)\s+Visits$/i,
            (_, tn) => `عرض كل زيارات ${tn}`,
        ],
        [
            /^View Pending\s+(.+)$/i,
            (_, tn) => `عرض المعلّق من ${tn}`,
        ],
        [
            /^Transactions\s*\((.+)\)$/i,
            (_, tn) => `المعاملات (${tn})`,
        ],
        [
            /^Patient ID:\s*(.+)$/i,
            (_, code) => `رقم المريض: ${code}`,
        ],
        [
            /^Day Close:\s*(.+)$/i,
            (_, dt) => `إغلاق اليوم: ${dt}`,
        ],
        [
            /^Date:\s*(.+)$/i,
            (_, dt) => `التاريخ: ${dt}`,
        ],
        [
            /^Month:\s*(.+)$/i,
            (_, dt) => `الشهر: ${dt}`,
        ],
        [
            /^Year:\s*(.+)$/i,
            (_, dt) => `السنة: ${dt}`,
        ],
        [
            /^Custom Graph\s*·\s*(.+)$/i,
            (_, r) => `رسم بياني مخصص · ${translateExactOrKeep(r)}`,
        ],
        // Warehouse dynamic labels
        [
            /^(\d[\d,]*)\s+scans\s*\/\s*(.+)$/i,
            (_, n, unit) => `${n} مسحة / ${translateUnitWord(unit)}`,
        ],
        [
            /^(\d[\d,]*)\s+scans\s*\((.+)\)$/i,
            (_, n, expr) => `${n} مسحة (${expr})`,
        ],
        [
            /^(\d[\d,]*)\s+scans$/i,
            (_, n) => `${n} مسحة`,
        ],
        [
            /^Box\s+(\d+)\/(\d+)$/i,
            (_, a, b) => `صندوق ${a}/${b}`,
        ],
        [
            /^(\d+)\/(\d+)\s+received$/i,
            (_, a, b) => `${a}/${b} تم الاستلام`,
        ],
        [
            /^How many\s+([a-zA-Z]+)\s+per box\?$/i,
            (_, u) => `كم عدد (${translateUnitWord(u)}) في كل صندوق؟`,
        ],
        [
            /^Package Label of each\s+([a-zA-Z]+)$/i,
            (_, u) => `وحدة عبوة كل ${translateUnitWord(u)}`,
        ],
        [
            /^Total Quantity per\s+([a-zA-Z]+)$/i,
            (_, u) => `الكمية الإجمالية لكل ${translateUnitWord(u)}`,
        ],
        [
            /^Quantity per\s+([a-zA-Z]+)\s+Scan\s*\(([^)]+)\)(.*)$/i,
            (_, u, m, tail) => `الكمية لكل مسحة لـ ${translateUnitWord(u)} (${m})${tail}`,
        ],
        [
            /^Material Inside Each\s+([a-zA-Z]+)\s*&\s*Per-Scan Usage$/i,
            (_, u) => `المادة داخل كل ${translateUnitWord(u)} والاستهلاك لكل مسحة`,
        ],
        [
            /^Auto-Calculated:\s*([\d,]+)\s+scans finish each\s+([a-zA-Z]+)\s*\((.+)\)$/i,
            (_, n, u, expr) => `محسوب تلقائياً: ${n} مسحة تُنهي كل ${translateUnitWord(u)} (${expr})`,
        ],
        [
            /^Print All\s+(\d+)\s+([a-zA-Z]+)\s+Labels$/i,
            (_, n, u) => `طباعة كل ${n} ملصق (${translateUnitWord(u)})`,
        ],
        [
            /^Individual\s+([a-zA-Z]+)\s+Barcodes\s*\((\d+)\)$/i,
            (_, u, n) => `باركودات ${translateUnitWord(u)} الفردية (${n})`,
        ],
        [
            /^Individual\s+([a-zA-Z]+)\s+Barcodes:$/i,
            (_, u) => `باركودات ${translateUnitWord(u)} الفردية:`,
        ],
        [
            /^(\d+)\.\s*Quantity Received\s*\(([^)]+)\)$/i,
            (_, num, u) => `${num}. الكمية المستلمة (${translateUnitWord(u)})`,
        ],
        [
            /^(\d+)\.\s*Expiry Date\s*\*?$/i,
            (_, num) => `${num}. تاريخ انتهاء الصلاحية *`,
        ],
        [
            /^(\d+)\.\s*How should barcodes be tracked for this delivery\?$/i,
            (_, num) => `${num}. كيف تريد تتبع الباركود لهذه الشحنة؟`,
        ],
        // Counts & Badges
        [
            /^(\d[\d,]*)\s+Pending$/i,
            (_, n) => `${n} قيد الانتظار`,
        ],
        [
            /^(\d[\d,]*)\s+Collected$/i,
            (_, n) => `${n} تم السحب`,
        ],
        [
            /^(\d[\d,]*)\s+orders?$/i,
            (_, n) => `${n} طلب`,
        ],
        [
            /^(\d[\d,]*)\s+unpaid orders?$/i,
            (_, n) => `${n} طلب غير مسدد`,
        ],
        [
            /^(\d[\d,]*)\s+categories$/i,
            (_, n) => `${n} فئات`,
        ],
        [
            /^(\d[\d,]*)\s+visits?$/i,
            (_, n) => `${n} زيارة`,
        ],
        [
            /^(\d[\d,]*)\s+item\(s\)$/i,
            (_, n) => `${n} صنف`,
        ],
        [
            /^(\d[\d,]*)\s+order\(s\)$/i,
            (_, n) => `${n} طلب`,
        ],
        [
            /^(\d[\d,]*)\s+sample\(s\)$/i,
            (_, n) => `${n} عينة`,
        ],
        [
            /^(\d[\d,]*)\s+Unpaid$/i,
            (_, n) => `${n} غير مسدد`,
        ],
        [
            /^(\d[\d,]*)\s+Displaying$/i,
            (_, n) => `${n} قيد العرض`,
        ],
        [
            /^([+-]?[\d,.]+)\s+EGP(\s+Due)?$/i,
            (_, amt, due) => `${amt} ج.م${due ? ' مستحق' : ''}`,
        ],
        [
            /^Unpaid\s*\((\d+)\)$/i,
            (_, n) => `غير مسدد (${n})`,
        ],
        [
            /^Peak:\s*(.+)$/i,
            (_, d) => `الذروة: ${translateExactOrKeep(d)}`,
        ],
        [
            /^Margin:\s*(.+)$/i,
            (_, m) => `الهامش: ${m}`,
        ],
        [
            /^([+-]?[\d.]+)%\s+Margin$/i,
            (_, m) => `هامش ${m}%`,
        ],
        [
            /^([\d.]+)%\s+Collected$/i,
            (_, m) => `${m}% محصّل`,
        ],
        [
            /^Recent Scans This Session\s*\((\d+)\)$/i,
            (_, n) => `عمليات المسح الحديثة في هذه الجلسة (${n})`,
        ],
        [
            /^·?\s*(\d[\d,]*)\s+more not mounted yet\s*\(saving memory\)$/i,
            (_, n) => `· ${n} رسوم إضافية غير محمّلة بعد (توفيراً للذاكرة)`,
        ],
        [
            /^Daily logout is set to:\s*([0-9:]+)(.*)$/i,
            (_, tm) => `تم ضبط تسجيل الخروج اليومي على: ${tm} (يُستثنى الحساب الرئيسي والمستخدمون المستثنون فقط)`,
        ],
        [
            /^Login resumes at:\s*([0-9:]+)$/i,
            (_, tm) => `يُستأنف تسجيل الدخول عند: ${tm}`,
        ],
        [
            /^Lockout window:\s*([0-9:]+)\s*→\s*([0-9:]+)\s*\(([^)]+)\)$/i,
            (_, a, b, dur) => `فترة الإغلاق: ${a} ← ${b} (${dur})`,
        ],
        [
            /^Day\s+(\d{4}-\d{2}-\d{2})$/i,
            (_, dt) => `يوم ${dt}`,
        ],
        [
            /^Month\s+(\d{4}-\d{2})$/i,
            (_, dt) => `شهر ${dt}`,
        ],
        [
            /^Year\s+(\d{4})$/i,
            (_, yr) => `سنة ${yr}`,
        ],
        [
            /^Last\s+(\d+)\s+Hour\(s\)$/i,
            (_, h) => `آخر ${h} ساعة`,
        ],
        [
            /^([A-Za-z0-9 %()\/-]+)\s+vs\.\s+([A-Za-z0-9 %()\/-]+)\s+by\s+([A-Za-z0-9 %()\/-]+)$/i,
            (_, a, b, dim) => {
                const ta = translateExactOrKeep(a.trim());
                const tb = translateExactOrKeep(b.trim());
                const td = translateExactOrKeep(dim.trim());
                // Only translate if at least two parts matched known metric/dimension UI names
                const hits = (ta !== a.trim() ? 1 : 0) + (tb !== b.trim() ? 1 : 0) + (td !== dim.trim() ? 1 : 0);
                return hits >= 2 ? `${ta} مقابل ${tb} حسب ${td}` : `${a} vs. ${b} by ${dim}`;
            },
        ],
    ];

    const UNIT_WORDS_AR = {
        bottles: 'زجاجات',
        bottle: 'زجاجة',
        vials: 'قوارير',
        vial: 'قارورة',
        tubes: 'أنابيب',
        tube: 'أنبوبة',
        strips: 'شرائط',
        strip: 'شريط',
        kits: 'أطقم',
        kit: 'طقم',
        packs: 'عبوات',
        pack: 'عبوة',
        ampoules: 'أمبولات',
        ampoule: 'أمبول',
        cartridges: 'خراطيش',
        cartridge: 'خرطوشة',
        boxes: 'صناديق',
        box: 'صندوق',
        units: 'وحدات',
        unit: 'وحدة',
        pcs: 'قطعة',
        tests: 'تحليل',
    };

    function translateUnitWord(word) {
        const k = String(word || '').trim().toLowerCase();
        return UNIT_WORDS_AR[k] || word;
    }

    // Separate leading/trailing emojis (including surrogate pairs & variation selectors),
    // bullets, arrows & whitespace from core text using Unicode property escapes
    const EDGE_PREFIX_RE = /^([\s\p{Extended_Pictographic}\u2600-\u27BF\uFE0E\uFE0F\u200B-\u200F\u200D•·→➔←↓↑▲▼✕×✓✔●○+−-]+)(.*)$/u;
    const EDGE_SUFFIX_RE = /^(.*?)([\s\p{Extended_Pictographic}\u2600-\u27BF\uFE0E\uFE0F\u200B-\u200F\u200D:→➔←↓↑▾▴]+)$/u;

    function translateExactOrKeep(raw) {
        if (!raw || typeof raw !== 'string') return raw;
        // Skip strings without at least 2 ASCII letters (already Arabic, pure numbers, symbols, etc.)
        if (!/[A-Za-z]{2,}/.test(raw)) return raw;
        // Skip URLs, emails, barcodes, API paths
        const trimmed = raw.trim();
        if (/^(https?:\/\/|rtsp:\/\/|\/api\/|WB-|WBU-|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i.test(trimmed)) {
            return raw;
        }

        // 1. Direct exact lookup (including emojis if present)
        const direct = PHRASE_MAP.get(normalizeKey(trimmed));
        if (direct) {
            return raw.replace(trimmed, direct);
        }

        // 2. Strip leading emoji/symbol prefix & trailing punctuation, try lookup + dynamic patterns
        let prefix = '';
        let suffix = '';
        let core = trimmed;

        const pm = core.match(EDGE_PREFIX_RE);
        if (pm && pm[2].trim()) {
            prefix = pm[1];
            core = pm[2].trim();
        }
        const sm = core.match(EDGE_SUFFIX_RE);
        if (sm && sm[1].trim()) {
            core = sm[1].trim();
            suffix = sm[2];
        }

        const coreHit = PHRASE_MAP.get(normalizeKey(core));
        if (coreHit) {
            const leadWs = raw.match(/^\s*/)[0];
            const trailWs = raw.match(/\s*$/)[0];
            return `${leadWs}${prefix}${coreHit}${suffix}${trailWs}`;
        }

        // Also check core + suffix (for phrases ending with ":" or "?" stored in map)
        const coreWithSuffixHit = PHRASE_MAP.get(normalizeKey(core + suffix));
        if (coreWithSuffixHit) {
            const leadWs = raw.match(/^\s*/)[0];
            const trailWs = raw.match(/\s*$/)[0];
            return `${leadWs}${prefix}${coreWithSuffixHit}${trailWs}`;
        }

        // 3. Dynamic UI pattern rules
        for (const [regex, replacer] of DYNAMIC_PATTERNS) {
            const m = core.match(regex);
            if (m) {
                const translated = replacer(...m);
                const leadWs = raw.match(/^\s*/)[0];
                const trailWs = raw.match(/\s*$/)[0];
                return `${leadWs}${prefix}${translated}${suffix}${trailWs}`;
            }
        }

        // 4. Unknown text (e.g. user-entered patient/doctor/item/test name) -> LEAVE 100% UNTOUCHED!
        return raw;
    }

    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA', 'SVG']);
    const originalTextMap = new WeakMap();
    const originalAttrMap = new WeakMap();

    function shouldSkipElement(el) {
        if (!el || el.nodeType !== 1) return false;
        if (SKIP_TAGS.has(el.tagName)) return true;
        if (el.hasAttribute('data-no-translate') || el.classList.contains('notranslate')) return true;
        return false;
    }

    function translateTextNode(node, isArabic) {
        if (!node || node.nodeType !== 3) return;
        const parent = node.parentElement;
        if (!parent || shouldSkipElement(parent)) return;
        // Skip option inside #language-selector or #workspace-selector? Keep #language-selector untouched!
        if (parent.closest && parent.closest('#language-selector, [data-no-translate], .notranslate')) return;

        const current = node.nodeValue || '';
        if (!current.trim()) return;

        if (isArabic) {
            // If React or vanilla JS updated this text node to new English text, record the new original
            if (/[A-Za-z]{2,}/.test(current)) {
                const translated = translateExactOrKeep(current);
                if (translated !== current) {
                    if (!originalTextMap.has(node) || originalTextMap.get(node) !== current) {
                        originalTextMap.set(node, current);
                    }
                    node.nodeValue = translated;
                }
            }
        } else {
            // Restore original English text if we translated this node previously
            if (originalTextMap.has(node)) {
                const orig = originalTextMap.get(node);
                if (node.nodeValue !== orig) {
                    node.nodeValue = orig;
                }
                originalTextMap.delete(node);
            }
        }
    }

    function translateElementAttrs(el, isArabic) {
        if (!el || el.nodeType !== 1 || shouldSkipElement(el)) return;
        if (el.closest && el.closest('#language-selector, [data-no-translate], .notranslate')) return;

        const attrs = ['placeholder', 'title', 'aria-label'];
        for (const attr of attrs) {
            if (!el.hasAttribute(attr)) continue;
            const val = el.getAttribute(attr) || '';
            if (!val.trim()) continue;
            let saved = originalAttrMap.get(el);

            if (isArabic) {
                if (/[A-Za-z]{2,}/.test(val)) {
                    const tr = translateExactOrKeep(val);
                    if (tr !== val) {
                        if (!saved) {
                            saved = {};
                            originalAttrMap.set(el, saved);
                        }
                        saved[attr] = val;
                        el.setAttribute(attr, tr);
                    }
                }
            } else if (saved && saved[attr] !== undefined) {
                el.setAttribute(attr, saved[attr]);
                delete saved[attr];
            }
        }
    }

    let _applying = false;
    let _observer = null;
    let _pendingRaf = null;

    function getActiveLang() {
        return (localStorage.getItem('app_lang') || 'EN').toUpperCase();
    }

    function applyArabicUiTranslations(langOverride, rootNode) {
        const lang = (langOverride || getActiveLang()).toUpperCase();
        const isArabic = lang === 'AR';
        const root = rootNode || document.body;
        if (!root) return;

        // Sync direction & lang attribute on standalone pages too
        if (root === document.body) {
            document.body.dir = isArabic ? 'rtl' : 'ltr';
            document.documentElement.lang = isArabic ? 'ar' : 'en';
            if (isArabic) document.body.classList.add('arabic-layout');
            else document.body.classList.remove('arabic-layout');
        }

        _applying = true;
        try {
            const walker = document.createTreeWalker(
                root,
                NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
                {
                    acceptNode(node) {
                        if (node.nodeType === 1 && shouldSkipElement(node)) {
                            return NodeFilter.FILTER_REJECT;
                        }
                        return NodeFilter.FILTER_ACCEPT;
                    },
                }
            );
            let cur = walker.currentNode;
            while (cur) {
                if (cur.nodeType === 3) {
                    translateTextNode(cur, isArabic);
                } else if (cur.nodeType === 1) {
                    translateElementAttrs(cur, isArabic);
                }
                cur = walker.nextNode();
            }
        } finally {
            _applying = false;
        }
    }

    function scheduleTranslate() {
        if (_pendingRaf) return;
        _pendingRaf = requestAnimationFrame(() => {
            _pendingRaf = null;
            if (getActiveLang() === 'AR') {
                applyArabicUiTranslations('AR', document.body);
            }
        });
    }

    function startObserver() {
        if (_observer || !document.body) return;
        _observer = new MutationObserver((mutations) => {
            if (_applying || getActiveLang() !== 'AR') return;
            for (const m of mutations) {
                if (m.type === 'childList' && m.addedNodes.length > 0) {
                    scheduleTranslate();
                    return;
                }
                if (m.type === 'characterData') {
                    scheduleTranslate();
                    return;
                }
            }
        });
        _observer.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
        });
    }

    // Load /static/translations.json into PHRASE_MAP as well so every key in translations.json
    // also acts as a fallback phrase translation for hardcoded text matching its EN value.
    // When running inside an offline cached popup, hydrate from localStorage with zero network requests.
    const _AR_TRANS_CACHE_KEY = 'lab_cached_translations_json';
    try {
        const cachedRaw = localStorage.getItem(_AR_TRANS_CACHE_KEY);
        if (cachedRaw) {
            const cachedJson = JSON.parse(cachedRaw);
            if (cachedJson) ingestTranslationsJson(cachedJson);
        }
    } catch {}

    const _isLocalOrLan = (() => {
        try {
            const h = (window.location.hostname || '').toLowerCase();
            if (!h || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
            if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
        } catch {}
        return false;
    })();
    const _isOfflineCtx = Boolean(
        window.__OFFLINE_RESULTS_ENTRY_MODE__ ||
        (!_isLocalOrLan && typeof navigator !== 'undefined' && navigator.onLine === false) ||
        (window.opener && !window.opener.closed && window.opener._offlineModeActive)
    );
    if (!_isOfflineCtx) {
        fetch('/static/translations.json')
            .then((r) => (r.ok ? r.json() : null))
            .then((json) => {
                if (json) {
                    try { localStorage.setItem(_AR_TRANS_CACHE_KEY, JSON.stringify(json)); } catch {}
                    ingestTranslationsJson(json);
                    if (getActiveLang() === 'AR') {
                        applyArabicUiTranslations('AR', document.body);
                    }
                }
            })
            .catch(() => {});
    }

    window.applyArabicUiTranslations = applyArabicUiTranslations;
    window.translateUiPhraseToAr = translateExactOrKeep;

    function boot() {
        startObserver();
        if (getActiveLang() === 'AR') {
            applyArabicUiTranslations('AR', document.body);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }

    window.addEventListener('lab:language-changed', (e) => {
        const lang = (e && e.detail && e.detail.lang) || getActiveLang();
        // Run immediately and once more after React re-renders
        applyArabicUiTranslations(lang, document.body);
        setTimeout(() => applyArabicUiTranslations(lang, document.body), 60);
    });

    window.addEventListener('storage', (e) => {
        if (e.key === 'app_lang') {
            const lang = getActiveLang();
            applyArabicUiTranslations(lang, document.body);
            setTimeout(() => applyArabicUiTranslations(lang, document.body), 60);
        }
    });
})();
