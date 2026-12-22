import { useEffect, useRef, useState, type FormEvent } from 'react';
import { formatMoney } from '../FinancialOverviewTab/financialCharts';
import { useTranslations } from '../../lib/i18n';

interface FinancialLiveCtx {
  range?: string;
  activeView?: 'overview' | 'recommendations';
  kpis?: {
    gross_billed: number;
    net_billed: number;
    discounts: number;
    collected: number;
    outstanding: number;
    expenses: number;
    net_profit: number;
    orders: number;
    collection_rate: number;
    profit_margin: number;
    avg_order_value: number;
    avg_discount_pct: number;
  };
  topTestName?: string;
  topTestRevenue?: number;
  topPhysicianName?: string;
  topPhysicianRevenue?: number;
  recommendationsCount?: number;
}

interface DashboardLiveCtx {
  total?: number;
  pending?: number;
  finished?: number;
  uniqueTests?: number;
  topTests?: Array<[string, number]>;
  activeView?: string;
}

interface SharedAssistantContext {
  financial?: FinancialLiveCtx;
  dashboard?: DashboardLiveCtx;
}

interface ChatMessage {
  id: number;
  role: 'assistant' | 'user';
  text: string;
  tips?: string[];
}

interface TabGuide {
  title: string;
  titleAr: string;
  icon: string;
  quickQuestions: string[];
  quickQuestionsAr: string[];
  overviewEn: string;
  overviewAr: string;
}

const TAB_GUIDES: Record<string, TabGuide> = {
  dashboard: {
    title: 'Main Dashboard',
    titleAr: 'لوحة التحكم الرئيسية',
    icon: '🏠',
    quickQuestions: [
      'How do I filter Ordered Tests (e.g. CBC + Pending)?',
      'How do I pin or remove financial graphs here?',
      'What do the 4 KPI cards show?',
    ],
    quickQuestionsAr: [
      'ازاي أفلتر التحاليل المطلوبة (مثلاً CBC + معلق)؟',
      'ازاي أثبّت أو أحذف الرسوم البيانية المالية هنا؟',
      'إيه هي الكروت الأربعة في لوحة التحكم؟',
      'شرح لوحة التحكم بالكامل',
    ],
    overviewEn:
      '🏠 **Main Dashboard:** Your live lab command center.\n' +
      '• Click any of the 4 KPI cards (**Total Visits**, **Pending Samples**, **Finished**, **Tests Ordered**) to open detailed filterable tables.\n' +
      '• Inside **Tests Ordered**, you can combine multiple filters together — e.g. **Test = CBC** + **Status = Pending** + **Physician** + **Date Range** — and immediately see the total matching count!\n' +
      '• You can also customize which **Financial Graphs** appear right on the Dashboard using the graph picker.',
    overviewAr:
      '🏠 **لوحة التحكم الرئيسية (Dashboard):**\n' +
      '• اضغط على أي كارت من الكروت الأربعة (**إجمالي الزيارات، العينات المعلقة، المنتهية، التحاليل المطلوبة**) لفتح جدول مفصل.\n' +
      '• داخل **التحاليل المطلوبة (Tests Ordered)** يمكنك دمج أكثر من فلتر معاً — مثل تحليل **CBC** + حالة **Pending (معلق)** + **اسم الطبيب** + **التاريخ** — ويظهر لك العدد الإجمالي فوراً!\n' +
      '• يمكنك أيضاً تثبيت أو إزالة الرسوم البيانية المالية على الصفحة الرئيسية.',
  },
  clients: {
    title: 'Clients Directory',
    titleAr: 'دليل المرضى',
    icon: '👥',
    quickQuestions: [
      'How do I book tests for an existing patient?',
      'How do I view a patient’s visit history & reports?',
      'How do Fraction Discounts work during booking?',
    ],
    quickQuestionsAr: [
      'ازاي أحجز تحاليل لمريض مسجل؟',
      'ازاي أشوف سجل زيارات وتقارير المريض؟',
      'يعني إيه خصم الكسور (Fraction Discount)؟',
      'شرح دليل المرضى',
    ],
    overviewEn:
      '👥 **Clients Directory:** Manage every registered patient.\n' +
      '• Search by name, phone, or ID, edit patient details/allergies, view complete **Visit History**, or click **Book Test** to start a new order & checkout.\n' +
      '• During checkout, staff can apply **Discount (%)**, a flat **Fraction Discount (EGP)**, and record partial payments with automatic remaining balance tracking.',
    overviewAr:
      '👥 **دليل المرضى (Clients Directory):**\n' +
      '• ابحث عن أي مريض بالاسم أو الهاتف أو الكود، عدّل بياناته أو الحساسية، استعرض **سجل زياراته وتقاريره**، أو اضغط **Book Test** لحجز تحاليل جديدة.\n' +
      '• في شاشة الدفع يمكنك تطبيق **نسبة خصم (%)** وأيضاً **خصم كسور ثابت بالجنيه (Fraction Discount)** وتسجيل الدفع الجزئي.',
  },
  'add-client': {
    title: 'Add New Client',
    titleAr: 'إضافة مريض جديد',
    icon: '➕',
    quickQuestions: [
      'What fields are required to register a patient?',
      'How do I apply Discount % and Fraction Discount?',
      'How do I record partial payments?',
    ],
    quickQuestionsAr: [
      'إيه البيانات المطلوبة لتسجيل مريض جديد؟',
      'ازاي أطبّق نسبة الخصم وخصم الكسور؟',
      'ازاي أسجّل دفع جزئي ومتبقي على المريض؟',
    ],
    overviewEn:
      '➕ **Add Client:** Register new patients quickly (Name, Age/DOB, Gender, Phone, Allergies) and book their first lab visit right away.\n' +
      '• Remember to enter the **Referring Physician** name so the Financial Tab can track doctor referral growth and campaigns!',
    overviewAr:
      '➕ **إضافة مريض جديد:** سجّل بيانات المريض (الاسم، العمر، النوع، الهاتف، الحساسية) واحجز أول زيارة له مباشرة.\n' +
      '• لا تنسَ إدخال **اسم الطبيب المحوّل** ليتمكن التبويب المالي من تحليل تحويلات الأطباء واقتراح حملات الترويج!',
  },
  physicians: {
    title: 'Referring Physicians',
    titleAr: 'الأطباء المحوّلون',
    icon: '🩺',
    quickQuestions: [
      'How do physicians sync with other tabs?',
      'What happens if I rename a physician?',
      'How do I view all visits & transactions for a physician?',
    ],
    quickQuestionsAr: [
      'ازاي قائمة الأطباء بتتزامن مع باقي التبويبات؟',
      'إيه اللي بيحصل لو عدّلت اسم طبيب؟',
      'ازاي أشوف كل الزيارات والمعاملات الخاصة بطبيب معين؟',
    ],
    overviewEn:
      '🩺 **Referring Physicians:** Central directory of doctors your patients visit (Specialty, Phone, Email, Clinic/Hospital, Referral Discount %, Notes).\n' +
      '• **Auto-Sync Everywhere:** Adding or editing a physician immediately updates autocomplete dropdowns in **Book Tests**, **Dashboard**, **Transaction History**, **Statistics**, and **Reports**.\n' +
      '• **Rename Cascade:** Renaming a physician automatically updates all linked visits and Financial A/B tests.\n' +
      '• **One-Click Drilldown:** Click any physician row or use **Visits / Txns** buttons to jump directly to filtered Dashboard visits or Transaction History.',
    overviewAr:
      '🩺 **الأطباء المحوّلون (Physicians):** دليل موحّد للأطباء الذين يزورهم مرضاك (التخصص، الهاتف، البريد، العيادة/المستشفى، نسبة خصم التحويل، والملاحظات).\n' +
      '• **مزامنة تلقائية شاملة:** أي طبيب تضيفه أو تعدّله يظهر فوراً في قوائم الإكمال التلقائي في **حجز التحاليل**، **لوحة التحكم**، **سجل المعاملات**، **الإحصائيات**، و**التقارير**.\n' +
      '• **تحديث الاسم تلقائياً:** تعديل اسم طبيب يحدّث تلقائياً جميع زياراته السابقة واختبارات A/B المرتبطة به.\n' +
      '• **انتقال سريع مفلتر:** اضغط على أي طبيب لعرض ملفه والانتقال مباشرة لزياراته أو معاملاته المالية.',
  },
  'pending-samples': {
    title: 'Pending Samples',
    titleAr: 'العينات المعلقة',
    icon: '🧪',
    quickQuestions: [
      'How do I collect a sample & print tube barcodes?',
      'What happens after a sample is marked Collected?',
    ],
    quickQuestionsAr: [
      'ازاي أسحب العينة وأطبع باركود الأنبوبة؟',
      'إيه اللي بيحصل بعد ما أضغط Collect؟',
    ],
    overviewEn:
      '🧪 **Pending Samples:** Shows patients whose tests are booked and waiting for sample collection.\n' +
      '• Print **Sample Tube Barcode Stickers** (with adjustable margins) and click **Collect** once the specimen is drawn — the visit moves into **Test Results**.',
    overviewAr:
      '🧪 **العينات المعلقة (Pending Samples):** تعرض الزيارات التي تنتظر سحب العينة.\n' +
      '• اطبع **باركود الأنابيب** (مع إمكانية تعديل المقاس والهوامش) ثم اضغط **Collect** بعد سحب العينة لتنتقل الزيارة إلى **نتائج التحاليل**.',
  },
  'tech-screen': {
    title: 'Technician Screen',
    titleAr: 'شاشة الفني',
    icon: '🔬',
    quickQuestions: [
      'How does the Technician Screen work?',
      'How do auto-calculated formulas work?',
    ],
    quickQuestionsAr: [
      'ازاي أستخدم شاشة الفني؟',
      'ازاي بتشتغل المعادلات الحسابية التلقائية؟',
    ],
    overviewEn:
      '🔬 **Technician Screen:** Focused lab bench view for technicians to enter test parameters quickly on collected samples and flag abnormal or derived values.',
    overviewAr:
      '🔬 **شاشة الفني (Tech Screen):** واجهة سريعة ومبسطة للفنيين لإدخال نتائج العينات المسحوبة مع حساب المعادلات التلقائية وتمييز القيم غير الطبيعية.',
  },
  'test-results': {
    title: 'Test Results & Delivery',
    titleAr: 'نتائج التحاليل والواتساب',
    icon: '📋',
    quickQuestions: [
      'What happens if internet disconnects while sending reports?',
      'What does "Finished (Failed to Send)" mean?',
      'How do I resend results via WhatsApp?',
      'How does Results Approval work?',
    ],
    quickQuestionsAr: [
      'إيه اللي بيحصل لو الإنترنت فصل أثناء إرسال التقارير؟',
      'يعني إيه "مكتمل (فشل الإرسال)"؟',
      'ازاي أعيد إرسال النتيجة على الواتساب؟',
      'ازاي بيشتغل اعتماد النتائج (Approval)؟',
    ],
    overviewEn:
      '📋 **Test Results & Delivery:** Enter lab values, approve results, generate branded PDF reports, and deliver via WhatsApp.\n' +
      '• If internet drops while sending, reports are flagged **`🚩 Suspended (Waiting for Internet)`** and **auto-sent** once connection returns — notifying you & admins with highlighted records!\n' +
      '• If delivery fails for a non-network reason (e.g. missing phone), status becomes **`Finished (Failed to Send)`** and you can click **🔄 Retry / Resend** anytime.',
    overviewAr:
      '📋 **نتائج التحاليل والإرسال (Test Results):** إدخال النتائج، اعتمادها، وإصدار تقارير PDF وإرسالها بالواتساب.\n' +
      '• لو انقطع الإنترنت أثناء الإرسال يظهر علم **`🚩 معلق (بانتظار الإنترنت)`**، وبمجرد عودة الإنترنت يتم **إرسالها تلقائياً** ويصل إشعار للموظف والإدارة وعند الضغط عليه تفتح السجلات المرسلة مظللة بالأخضر!\n' +
      '• ويمكنك إعادة إرسال أي نتيجة في أي وقت بزر **🔄 Retry / Resend**.',
  },
  reports: {
    title: 'Reports Archive',
    titleAr: 'أرشيف التقارير',
    icon: '📄',
    quickQuestions: [
      'How do I print or resend a patient report?',
      'What does the Suspended flag mean?',
    ],
    quickQuestionsAr: [
      'ازاي أطبع أو أعيد إرسال تقرير مريض؟',
      'يعني إيه علامة التقرير المعلق (Suspended)؟',
    ],
    overviewEn:
      '📄 **Reports Archive:** Browse, preview, download, print, or resend completed patient PDF reports and patient medical history links.',
    overviewAr:
      '📄 **أرشيف التقارير (Reports):** استعرض واطبع وأعد إرسال جميع تقارير الـ PDF المكتملة وروابط السجل الطبي الكامل للمرضى.',
  },
  'test-list': {
    title: 'Test Directory & Panels',
    titleAr: 'دليل التحاليل والباقات',
    icon: '🧬',
    quickQuestions: [
      'How do I add a test and its parameters in one step?',
      'How do Formulas & Gender Reference Ranges work?',
      'How do Test Panels speed up booking?',
    ],
    quickQuestionsAr: [
      'ازاي أضيف تحليل جديد مع معاييره (Parameters) في خطوة واحدة؟',
      'ازاي أعمل معادلات تلقائية ومدى مرجعي للذكور والإناث؟',
      'ازاي أستخدم الباقات (Panels) لتسريع الحجز؟',
    ],
    overviewEn:
      '🧬 **Test Directory:** Configure your lab test catalog, prices, sample types, and **Test Panels**.\n' +
      '• Clicking **+ Add New Test** opens a **full-screen window** where you enter Test Name, Sample Type, Price **and all Result Parameters** together in one step!',
    overviewAr:
      '🧬 **دليل التحاليل (Test List):** إدارة أسعار التحاليل وأنواع العينات والباقات (**Panels**).\n' +
      '• عند الضغط على **+ Add New Test** تفتح **نافذة ملء الشاشة** لإدخال اسم التحليل ونوع العينة والسعر **وجميع معايير النتيجة (Parameters)** وحفظهم معاً في خطوة واحدة!',
  },
  'price-check': {
    title: 'Price Check Estimator',
    titleAr: 'الاستعلام عن الأسعار',
    icon: '💲',
    quickQuestions: [
      'How do I calculate a quick price quote for a patient?',
    ],
    quickQuestionsAr: [
      'ازاي أحسب تكلفة سريعة لمريض قبل الحجز؟',
    ],
    overviewEn:
      '💲 **Price Check:** Quickly select multiple tests or panels to quote an instant price estimate to walk-in or phone patients without creating a visit.',
    overviewAr:
      '💲 **الاستعلام عن الأسعار (Price Check):** اختر عدة تحاليل أو باقات لحساب التكلفة الإجمالية فوراً وإخبار المريض بدون إنشاء زيارة.',
  },
  'transaction-history': {
    title: 'Transaction History',
    titleAr: 'سجل المعاملات والفواتير',
    icon: '🧾',
    quickQuestions: [
      'How do I filter by Physician, Test, or Unpaid Only?',
      'How does Fraction Discount show up here?',
      'How do I collect remaining fees (Complete Payment)?',
    ],
    quickQuestionsAr: [
      'ازاي أفلتر الفواتير بالطبيب أو التحليل أو غير المدفوعة؟',
      'ازاي بيظهر خصم الكسور (Fraction Discount) هنا؟',
      'ازاي أحصّل المبلغ المتبقي (Complete Payment)؟',
    ],
    overviewEn:
      '🧾 **Transaction History:** Complete billing ledger for all patient orders.\n' +
      '• Filter by **Date Range**, **Referring Physician**, **Test / Bundle**, or **🚩 Show Unpaid Only**.\n' +
      '• Shows both **Discount (%)** and flat **Fraction Discount (EGP)**, and lets you collect follow-up installments with **💰 Complete Payment**.',
    overviewAr:
      '🧾 **سجل المعاملات (Transaction History):** سجل كامل لكل فواتير المرضى.\n' +
      '• يمكنك الفلترة بـ **التاريخ، الطبيب المحوّل، التحليل/الباقة، أو الفواتير غير المسددة بالكامل**.\n' +
      '• يظهر به نسبة الخصم % وخصم الكسور بالجنيه، ويمكنك تحصيل المتبقي بزر **💰 Complete Payment**.',
  },
  'financial-overview': {
    title: 'Financial Intelligence & A/B Lab',
    titleAr: 'التبويب المالي الذكي واختبارات A/B',
    icon: '📊',
    quickQuestions: [
      'What is Net Billed vs Cash Collected?',
      'How does A/B Testing work?',
      'What is Break-Even Volume Lift?',
      'How do Physician Tiers work?',
      'How to customize or pin graphs?',
    ],
    quickQuestionsAr: [
      'إيه الفرق بين صافي الفواتير (Net Billed) والمحصل (Cash Collected)؟',
      'يعني إيه اختبارات A/B (A/B Testing) وازاي أستخدمها؟',
      'يعني إيه نقطة التعادل (Break-Even Lift) وتقييم الفرصة؟',
      'ازاي أقرأ تصنيفات الأطباء المحوّلين (Physician Tiers)؟',
      'ازاي أعدّل أو أثبّت رسم بياني في الصفحة الرئيسية؟',
    ],
    overviewEn:
      '📊 **Financial Intelligence Dashboard** has two sub-tabs:\n' +
      '1. **Overview & Graphs:** Real-time Net Billed, Cash Collected, Collection Rate, Expenses, Net Profit & Margin, plus customizable graphs you can pin (`📌`) to the Main Dashboard.\n' +
      '2. **Recommendations & A/B Lab:** Data-driven test discount targets, Promo Bundles, Physician outreach tiers, What-If Simulator, and live A/B Testing.',
    overviewAr:
      '📊 **التبويب المالي الذكي** يتكون من جزئين:\n' +
      '1. **النظرة العامة والرسوم البيانية (Overview & Graphs):** صافي الفواتير، المحصل فعلياً، نسبة التحصيل، المصروفات، صافي الربح، وبناء أو تثبيت الرسوم البيانية.\n' +
      '2. **التوصيات واختبارات A/B (Recommendations & A/B Lab):** اقتراح التحاليل المناسبة للخصم، الباقات الترويجية، تصنيف الأطباء المحوّلين، المحاكي التفاعلي، واختبارات A/B المباشرة.',
  },
  payments: {
    title: 'Payments & Expenses',
    titleAr: 'المدفوعات والمصروفات',
    icon: '💸',
    quickQuestions: [
      'How do expenses affect Net Profit?',
      'How do I categorize lab payments?',
    ],
    quickQuestionsAr: [
      'ازاي المصروفات بتأثر على صافي الربح؟',
      'ازاي أصنّف مصروفات المعمل؟',
    ],
    overviewEn:
      '💸 **Payments (Expenses):** Record all outgoing lab expenses (reagents, supplies, rent, salaries, external lab referral fees). Every expense automatically feeds into **Financial Overview → Net Profit** and **Expense Breakdown** charts.',
    overviewAr:
      '💸 **المدفوعات والمصروفات (Payments):** تسجيل جميع مصروفات المعمل (كيماويات، مستلزمات، إيجار، رواتب، رسوم معامل خارجية) وتُخصم تلقائياً لحساب **صافي الربح** في التبويب المالي.',
  },
  'day-close': {
    title: 'Day Close & Referrals',
    titleAr: 'إغلاق اليومية والتحويلات',
    icon: '🗓️',
    quickQuestions: [
      'How does Day Close reconciliation work?',
      'How do I track Lab-to-Lab external referrals?',
    ],
    quickQuestionsAr: [
      'ازاي بيتم تقفيل اليومية (Day Close)؟',
      'ازاي أتابع التحاليل المحوّلة لمعامل خارجية (Lab-to-Lab)؟',
    ],
    overviewEn:
      '🗓️ **Day Close & Shift Handover:** Click **🔒 Close Shift** before Lab-to-Lab to enter drawer Cash, Visa, Wallet, Unpaid patient balances, and shift payments, compare side-by-side against System totals (highlighting `+ve` / `-ve` differences), and add feedback comments. Submitted shifts lock automatically until an **Admin approves an edit**. Regular users see Shift Close & Lab-to-Lab; Admins see full daily financials & audits.',
    overviewAr:
      '🗓️ **إغلاق اليومية وتقفيل الشفت (Day Close):** اضغط **🔒 تقفيل الشفت** قبل قسم التحويلات لإدخال الكاش والفيزا والمحافظ والمتبقي ومصروفات الشفت ومقارنتها تلقائياً بإجمالي النظام مع إظهار الفروقات (`+` أو `−`) وإضافة تعليق تفسيري. يُقفل الشفت بعد الإرسال ولا يُعدّل إلا بموافقة **المدير**. الموظف يرى تقفيل الشفت والتحويلات، والمدير يرى كافة التفاصيل.',
  },
  warehouse: {
    title: 'Warehouse & Barcodes',
    titleAr: 'المخزن والباركود',
    icon: '📦',
    quickQuestions: [
      'How do Box & Bottle Barcodes work?',
      'How is Scans per Bottle auto-calculated?',
      'How can Admin change Amount per Scan?',
      'What happens when a Box or Bottle finishes?',
    ],
    quickQuestionsAr: [
      'ازاي بيشتغل باركود الكرتونة والعبوات (Box & Bottle)؟',
      'ازاي بيتحسب عدد المسحات للعبوة تلقائياً؟',
      'ازاي الـ Admin يعدّل الكمية المسحوبة في كل مسحة؟',
      'إيه اللي بيحصل لما الكرتونة أو العبوة تخلص؟',
    ],
    overviewEn:
      '📦 **Warehouse Management:** Track stock, purchase bills, expiry dates (FEFO), Work Orders, and **Box + Bottle Barcodes**:\n' +
      '• When adding an item (e.g., EDTA), set **bottles/box (12)**, **total per bottle (1000 ml)**, and **each scan takes (10 ml)** → **Total Scans (100)** auto-calculates!\n' +
      '• Receiving a bill mints **1 Box Barcode** (`WB-...`, 1 scan = 1 bottle taken) + **12 Bottle Barcodes** (`WBU-...`, 1 scan = 10 ml taken).\n' +
      '• Use **🔫 Scan Box / Bottle** to scan either; when finished, a **memo** appears, the **barcode expires**, and **Admins & authorized Warehouse staff** get notified!',
    overviewAr:
      '📦 **إدارة المخزن والباركود (Warehouse):**\n' +
      '• عند إضافة صنف (مثل EDTA) حدد **عدد العبوات بالكرتونة (12)**، **سعة العبوة (1000 ml)**، و**الكمية لكل مسحة (10 ml)** ← يحسب النظام تلقائياً **100 مسحة للعبوة**!\n' +
      '• عند استلام فاتورة يتولد **باركود للكرتونة** (كل مسحة = سحب عبوة حتى تنتهي الـ 12 عبوة) + **باركود لكل عبوة** (كل مسحة = خصم 10 ml ويمكن للـ Admin تعديلها في أي وقت).\n' +
      '• عند انتهاء الكرتونة أو العبوة يظهر **تنبيه (Memo)** وينتهي الباركود ويصل إشعار للـ Admin وموظفي المخزن المصرح لهم.',
  },
  'hr-management': {
    title: 'HR & Attendance',
    titleAr: 'شؤون الموظفين والحضور',
    icon: '👔',
    quickQuestions: [
      'How does Attendance check-in/out & work hours work?',
      'How do I configure weekly days off & vacations?',
    ],
    quickQuestionsAr: [
      'ازاي بيشتغل تسجيل الحضور والانصراف وساعات العمل؟',
      'ازاي أضبط الإجازات الأسبوعية والسنوية والعطلات؟',
    ],
    overviewEn:
      '👔 **HR & Attendance:** Manage staff profiles, salaries, daily check-in/out attendance sessions, monthly attendance percentages, vacations, holidays, and payroll emails.',
    overviewAr:
      '👔 **شؤون الموظفين والحضور (HR):** إدارة ملفات الموظفين والرواتب وتسجيل الحضور والانصراف اليومي ونسب الالتزام والإجازات والعطلات الرسمية.',
  },
  statistics: {
    title: 'Lab Statistics',
    titleAr: 'إحصائيات المعمل',
    icon: '📈',
    quickQuestions: [
      'What analytics are shown in Statistics?',
      'How is Statistics different from Financial Overview?',
    ],
    quickQuestionsAr: [
      'إيه التحليلات المعروضة في الإحصائيات؟',
      'إيه الفرق بين الإحصائيات والتبويب المالي؟',
    ],
    overviewEn:
      '📈 **Statistics:** Operational lab analytics (patient volumes, test trends, demographics, and sample throughput) complementing the revenue/profit focus of **Financial Overview**.',
    overviewAr:
      '📈 **الإحصائيات (Statistics):** تحليلات تشغيلية لأعداد المرضى والتحاليل والاتجاهات اليومية، مكملة للتحليلات المالية والأرباح في **التبويب المالي**.',
  },
  settings: {
    title: 'System Settings',
    titleAr: 'إعدادات النظام',
    icon: '⚙️',
    quickQuestions: [
      'How do I update Lab Logo, Name & Signature?',
      'How do I connect a fingerprint device for Clock In/Out?',
      'How do I connect Wi-Fi cameras & grant camera access?',
      'How does Master IP Lock work?',
      'How do I configure Google Drive automatic backup?',
    ],
    quickQuestionsAr: [
      'ازاي أغيّر اسم المعمل والشعار وتوقيع الطبيب؟',
      'ازاي أربط جهاز البصمة لتسجيل الحضور والانصراف؟',
      'ازاي أربط كاميرات الواي فاي وأمنح صلاحية عرضها للمدراء؟',
      'ازاي بيشتغل قفل الـ IP لحساب الـ Master؟',
      'ازاي أفعّل النسخ الاحتياطي التلقائي على Google Drive؟',
    ],
    overviewEn:
      '⚙️ **System Settings (Master Only):** Organized into sub-tabs (Identity & Branding, Reports & Approval, Security & Master IP Lock, Backup & Google Drive, Appearance). Each sub-tab has its own **Save** button — unsaved edits reset automatically if you leave.',
    overviewAr:
      '⚙️ **إعدادات النظام (Settings):** مقسمة لتبويبات فرعية (هوية المعمل والشعار والتوقيع، إعدادات التقارير والاعتماد، قفل الـ IP للـ Master، النسخ الاحتياطي على Google Drive). كل تبويب له زر حفظ مستقل وتُلغى التعديلات غير المحفوظة تلقائياً عند المغادرة.',
  },
  security: {
    title: 'Security & RBAC',
    titleAr: 'الأمان والصلاحيات',
    icon: '🔐',
    quickQuestions: [
      'How do Roles & Permissions work?',
      'How do I approve a Password Reset Request?',
    ],
    quickQuestionsAr: [
      'ازاي بتشتغل الأدوار والصلاحيات (Roles & Permissions)؟',
      'ازاي أوافق على طلب استعادة كلمة المرور؟',
    ],
    overviewEn:
      '🔐 **Security & RBAC:** Create user accounts, define custom **Roles** and tab-level **Permissions** (including WhatsApp Pairing and Warehouse permissions), enforce session/login hours, and handle password recovery requests.',
    overviewAr:
      '🔐 **الأمان والصلاحيات (Security):** إنشاء حسابات الموظفين وتحديد الأدوار والصلاحيات لكل تبويب (بما فيها ربط الواتساب والمخزن)، وتحديد ساعات الدخول والموافقة على طلبات استعادة كلمة المرور.',
  },
  'activity-log': {
    title: 'Activity Audit Log',
    titleAr: 'سجل النشاطات والتدقيق',
    icon: '🕵️',
    quickQuestions: [
      'What actions are recorded in the Activity Log?',
    ],
    quickQuestionsAr: [
      'إيه العمليات اللي بتتسجل في سجل النشاطات؟',
    ],
    overviewEn:
      '🕵️ **Activity Log:** Complete audit trail recording who created, updated, scanned, approved, disposed, or changed key records (including Admin changes to Warehouse Amount/Scan, A/B tests, and suspended report recoveries).',
    overviewAr:
      '🕵️ **سجل النشاطات (Activity Log):** سجل تدقيق كامل يوثّق من قام بإنشاء أو تعديل أو اعتماد أو مسح أو إرسال العمليات المهمة بالتاريخ والوقت واسم المستخدم.',
  },
  'system-logs': {
    title: 'System Logs & Diagnostics',
    titleAr: 'سجلات النظام والأخطاء',
    icon: '📜',
    quickQuestions: [
      'How do I download logs by hours, day, month, or year?',
      'What errors and system events are tracked here?',
    ],
    quickQuestionsAr: [
      'ازاي أحمّل سجلات النظام حسب الساعات أو اليوم أو الشهر أو السنة؟',
      'إيه الأخطاء وأحداث النظام اللي بتتسجل هنا؟',
    ],
    overviewEn:
      '📜 **System Logs:** Tracks backend Python exceptions, frontend JS errors, HTTP 4xx/5xx failures, API write latencies, and integration logs. Filter by **Hours**, **Day**, **Month**, **Year**, Level, or Source, inspect stack traces on click, and click **⬇️ Download Logs** (.LOG / .CSV / .JSON) to export all matching entries.',
    overviewAr:
      '📜 **سجلات النظام والأخطاء (System Logs):** تتابع أخطاء الخادم والواجهة وطلبات HTTP وسرعة الاستجابة. فلتر حسب **الساعات** أو **اليوم** أو **الشهر** أو **السنة** والمستوى والمصدر، واضغط على أي سجل لعرض التفاصيل، أو اضغط **⬇️ تحميل السجلات** بصيغة LOG / CSV / JSON.',
  },
  whatsapp: {
    title: 'WhatsApp Gateway & Messaging',
    titleAr: 'خدمة الواتساب والرسائل',
    icon: '💬',
    quickQuestions: [
      'How do I pair WhatsApp via QR code?',
      'How do I customize the patient notification message?',
      'What happens if internet drops while sending?',
    ],
    quickQuestionsAr: [
      'ازاي أربط الواتساب عن طريق QR Code؟',
      'ازاي أعدّل نص الرسالة اللي بتوصل للمريض؟',
      'إيه اللي بيحصل لو الإنترنت فصل أثناء الإرسال؟',
    ],
    overviewEn:
      '💬 **WhatsApp Service:** Connect to your External WhatsApp Gateway (`POST /api/v1/messages/send`), set the **QR Pairing URL** opened by the top-bar WhatsApp icon, and customize the **Patient Notification Message**.\n' +
      '• Patients receive clickable links **plus the actual PDF report attached**, and if internet drops, reports are queued and auto-sent once connection returns!',
    overviewAr:
      '💬 **خدمة الواتساب (WhatsApp):** ربط المعمل ببوابة الواتساب الخارجية، تحديد رابط مسح الـ QR Code، وتخصيص نص الرسالة التي تصل للمريض مع **إرفاق ملف تقرير الـ PDF تلقائياً** وإعادة الإرسال التلقائي عند انقطاع وعودة الإنترنت.',
  },
};

function hasArabicChars(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

function getActiveTabFromDOM(): string {
  const active = document.querySelector<HTMLElement>('.tab-content.active');
  if (active?.id) return active.id;
  return 'dashboard';
}

function getSharedContext(): SharedAssistantContext {
  const w = window as unknown as { __labAssistantContext?: SharedAssistantContext };
  return w.__labAssistantContext || {};
}

function buildReply(query: string, activeTab: string, uiLang: 'en' | 'ar'): { text: string; tips?: string[] } {
  const q = query.trim().toLowerCase();
  // Reply in Arabic whenever Arabic UI mode is active OR the user typed in Arabic!
  const ar = uiLang === 'ar' || hasArabicChars(q);
  const shared = getSharedContext();
  const fk = shared.financial?.kpis;
  const dc = shared.dashboard;
  const tabGuide = TAB_GUIDES[activeTab] || TAB_GUIDES.dashboard;
  const tabTips = (ar ? tabGuide.quickQuestionsAr : tabGuide.quickQuestions).slice(0, 3);

  // 1. Generic "explain this tab"
  if (
    (q.includes('explain') && (q.includes('tab') || q.includes('page') || q.includes('here'))) ||
    (ar && (q.includes('شرح') || q.includes('بالكامل')) && !q.includes('خصم') && !q.includes('كسر') && !q.includes('a/b') && !q.includes('باركود') && !q.includes('تحصيل') && !q.includes('ربح') && !q.includes('طبيب') && !q.includes('إنترنت') && !q.includes('انترنت'))
  ) {
    let extra = '';
    if (activeTab === 'financial-overview' && fk) {
      extra = ar
        ? `\n\n📊 أرقامك الحالية (${shared.financial?.range || '30d'}): صافي الفواتير **${formatMoney(fk.net_billed)} ج.م** · المحصل **${formatMoney(fk.collected)} ج.م** (${fk.collection_rate}%) · صافي الربح **${formatMoney(fk.net_profit)} ج.م**.`
        : `\n\n📊 Live snapshot (${shared.financial?.range || '30d'}): Net Billed **${formatMoney(fk.net_billed)} EGP** · Collected **${formatMoney(fk.collected)} EGP** (${fk.collection_rate}%) · Net Profit **${formatMoney(fk.net_profit)} EGP**.`;
    } else if (activeTab === 'dashboard' && dc) {
      extra = ar
        ? `\n\n📊 وضعك الآن: إجمالي **${dc.total ?? 0}** · معلق **${dc.pending ?? 0}** · منتهي **${dc.finished ?? 0}** · تحاليل مميزة **${dc.uniqueTests ?? 0}**.`
        : `\n\n📊 Live snapshot: Total **${dc.total ?? 0}** · Pending **${dc.pending ?? 0}** · Finished **${dc.finished ?? 0}** · Unique Tests **${dc.uniqueTests ?? 0}**.`;
    }
    return { text: (ar ? tabGuide.overviewAr : tabGuide.overviewEn) + extra, tips: tabTips };
  }

  // 2. Suspended reports & internet interruption auto-recovery
  if (
    q.includes('suspend') ||
    q.includes('internet') ||
    q.includes('offline') ||
    q.includes('disconnect') ||
    q.includes('إنترنت') ||
    q.includes('انترنت') ||
    q.includes('فصل') ||
    q.includes('انقطع') ||
    q.includes('معلق') && (activeTab === 'test-results' || activeTab === 'reports' || activeTab === 'whatsapp')
  ) {
    return {
      text: ar
        ? '🚩 **انقطاع الإنترنت وتعليق إرسال التقارير (Suspended Delivery):**\n' +
          '• لو انقطع الإنترنت أو بوابة الواتساب أثناء إرسال التقارير للمرضى، يظهر علم **`🚩 معلق (بانتظار الإنترنت)`** بجانب كل تقرير لم يُرسل.\n' +
          '• بمجرد عودة الإنترنت، يقوم النظام **بإرسال جميع التقارير المعلقة تلقائياً** عبر الواتساب (مع مرفق الـ PDF).\n' +
          '• فور نجاح الإرسال يصل إشعار للموظف والـ Admin؛ وعند الضغط على الإشعار يتم تحويلك مباشرة إلى **نتائج التحاليل** وتظهر السجلات التي أُرسلت بعد التعليق **مظللة باللون الأخضر مع علامة ✨ Sent After Suspension** لتمييزها بسهولة!'
        : '🚩 **Internet Interruption & Automatic Suspended Delivery:**\n' +
          '• If the internet or WhatsApp gateway disconnects while sending reports, affected reports are flagged **`🚩 Suspended (Waiting for Internet)`** and safely queued.\n' +
          '• As soon as internet returns, the background recovery worker **automatically sends all suspended reports via WhatsApp** (with PDF attachments).\n' +
          '• A notification is sent to staff & Admins — clicking it redirects directly to **Test Results** with every recovered report **highlighted in green (`✨ Sent After Suspension`)**!',
      tips: tabTips,
    };
  }

  // 3. Add Test + Parameters in one full-screen window
  if (
    (q.includes('parameter') || q.includes('معايير') || q.includes('معادلات') || q.includes('مرجعي')) &&
    (activeTab === 'test-list' || q.includes('add') || q.includes('أضيف') || q.includes('اضيف') || q.includes('step') || q.includes('خطوة'))
  ) {
    return {
      text: ar
        ? '🧬 **إضافة تحليل جديد مع المعايير (Parameters) في خطوة واحدة:**\n' +
          '1. من **دليل التحاليل (Test List)** اضغط **+ Add New Test**.\n' +
          '2. تفتح نافذة **ملء الشاشة** فيها بيانات التحليل بالأعلى (الاسم، نوع العينة، السعر) وجدول **المعايير (Result Parameters)** أسفلها مباشرة.\n' +
          '3. أضف المعايير، الوحدات، المدى المرجعي (مع خيار **M/F** للذكور والإناث)، والمعادلات التلقائية بالضغط على **🔗** — ثم اضغط **Save Test & Parameters** ليُحفظ الكل دفعة واحدة!'
        : '🧬 **Adding a Test & Its Parameters in One Step:**\n' +
          '1. Click **+ Add New Test** in **Test Directory** — a **full-screen window** opens.\n' +
          '2. Fill in **Test Name, Sample Type, and Price** at the top, then add all **Result Parameters** (Unit, M/F gender ranges, Ref Low/High, `🔗` Formulas, Absolute Count, Sections) right underneath.\n' +
          '3. Click **Save Test & Parameters** to save the test and all parameters together!',
      tips: tabTips,
    };
  }

  // 4. Dashboard Ordered Tests multi-filter (CBC + Pending)
  if (
    q.includes('cbc') ||
    q.includes('ordered test') ||
    (q.includes('filter') && activeTab === 'dashboard') ||
    q.includes('كم تحليل') ||
    (q.includes('فلتر') && activeTab === 'dashboard')
  ) {
    return {
      text: ar
        ? '🔍 **فلترة التحاليل المطلوبة (Tests Ordered) بأكثر من شرط معاً:**\n' +
          '1. من **لوحة التحكم (Dashboard)** اضغط على كارت **Tests Ordered**.\n' +
          '2. اكتب اسم التحليل في خانة **Test** (مثلاً `CBC`) واختر الحالة في **Status** (مثلاً `Pending`) ويمكنك إضافة **الطبيب** أو **التاريخ** معاً.\n' +
          '3. يظهر لك شريط الإحصاء بالأعلى فوراً: إجمالي الطلبات المطابقة، المعلقة، والمنتهية — واضغط **👁️ View Matching Visits** لرؤية المرضى أنفسهم!'
        : '🔍 **Filtering Ordered Tests with Multiple Filters (e.g. CBC + Pending):**\n' +
          '1. On the **Main Dashboard**, click the **Tests Ordered** KPI card.\n' +
          '2. Enter **`CBC`** in the **Test** filter AND select **`Pending`** in the **Status** dropdown (you can also combine **Physician** and **From/To Dates**!).\n' +
          '3. The live summary bar immediately shows exact **Matching Orders**, **Pending**, and **Collected** counts — and you can click **👁️ View Matching Visits** or any test row to inspect those patients!',
      tips: tabTips,
    };
  }

  // 5. Warehouse Box & Bottle Barcodes
  if (
    q.includes('box') ||
    q.includes('bottle') ||
    q.includes('barcode') ||
    q.includes('warehouse') ||
    q.includes('fefo') ||
    q.includes('amount per scan') ||
    q.includes('scans per bottle') ||
    q.includes('باركود') ||
    q.includes('كرتون') ||
    q.includes('عبوة') ||
    q.includes('عبوات') ||
    q.includes('مسحة') ||
    q.includes('مسحات') ||
    q.includes('مخزن')
  ) {
    return {
      text: ar
        ? '📦 **نظام باركود الكراتين والعبوات في المخزن:**\n' +
          '• عند إضافة صنف (مثل EDTA) أدخل نوع العبوات (`bottles`)، العدد بالكرتونة (`12`)، سعة العبوة (`1000 ml`)، والكمية لكل مسحة (`10 ml`) ← يحسب النظام تلقائياً **100 مسحة للعبوة** (`1000 ÷ 10`).\n' +
          '• عند استلام فاتورة (Receive) يتولد **باركود للكرتونة** (`WB-...`، كل مسحة = سحب عبوة حتى تنتهي الـ 12 عبوة) + **12 باركود للعبوات** (`WBU-...`، كل مسحة = خصم 10 ml).\n' +
          '• استخدم زر **🔫 Scan Box / Bottle** للمسح؛ وعند انتهاء الكرتونة أو العبوة يظهر تنبيه **Memo** وتنتهي صلاحية الباركود ويصل إشعار للـ Admin وموظفي المخزن.\n' +
          '• يمكن للـ **Admin/Master** تعديل كمية المسحة (Each Scan Takes) في أي وقت من **Edit Item** أو من داخل **🏷 Batches**.'
        : '📦 **Warehouse Box & Bottle Barcode Tracking:**\n' +
          '• **Add Item:** Enter **Item Type** (`bottles`), **Count per Box** (`12`), **Total per Bottle** (`1000 ml`), and **Each Scan Takes** (`10 ml`). **Total Scans per Bottle (`100 scans`)** auto-calculates!\n' +
          '• **Receive Bill:** Mints **1 Box Barcode (`WB-...`)** (12 scans = 12 bottles taken) + **12 Individual Bottle Barcodes (`WBU-...`)** (each deducts `10 ml`/scan).\n' +
          '• **Scan (`🔫 Scan Box / Bottle`):** Works with both Box and Bottle barcodes. When a box or bottle hits 0, a **completion memo** appears, its **barcode expires**, and **Admins + authorized Warehouse users** get notified.\n' +
          '• **Admin Edit Anytime:** Admin/Master can update **Each Scan Takes** anytime in **Edit Item** or inside **🏷 Batches**.',
      tips: tabTips,
    };
  }

  // 6. A/B Testing
  if (q.includes('a/b') || q.includes('ab test') || q.includes('control') || q.includes('variant') || q.includes('confidence') || q.includes('verdict') || q.includes('اختبار')) {
    return {
      text: ar
        ? '🧪 **اختبار A/B (في التبويب المالي → التوصيات):**\n' +
          'يقارن بشكل عملي بين مجموعتين من المرضى لمعرفة هل الخصم يزود المبيعات فعلاً:\n' +
          '• **المجموعة A (Control):** المرضى الذين دفعوا السعر الكامل بدون خصم.\n' +
          '• **المجموعة B (Variant):** المرضى الذين حصلوا على خصم (نسبة % أو خصم كسر بالجنيه).\n\n' +
          'يحسب النظام تلقائياً من الفواتير الفعلية: عدد الطلبات، الإيرادات، متوسط الفاتورة (**AOV**)، نسبة الزيادة (**Lift %**)، ومستوى الثقة الإحصائية (**Confidence %**)، ويحدد المجموعة الرابحة!'
        : '🧪 **How A/B Testing Works (Financial → Recommendations):**\n' +
          '• **Control Group A:** Real patient orders paid at full price.\n' +
          '• **Variant Group B:** Real patient orders using your promo (`%` discount or flat `EGP` Fraction Discount).\n' +
          '• Tracks **Orders, Revenue, AOV Lift %, and Statistical Confidence %** automatically and shows a live verdict (**Variant B Winning**, **Control A Winning**, or **Collecting Data**).',
      tips: ar
        ? ['يعني إيه نقطة التعادل (Break-Even Lift)؟', 'يعني إيه خصم الكسور (Fraction Discount)؟']
        : ['What is Break-Even Volume Lift?', 'What is Fraction Discount?'],
    };
  }

  // 7. Break-Even Volume Lift / Opportunity Score / Simulator
  if (q.includes('break') || q.includes('even') || q.includes('elastic') || q.includes('score') || q.includes('simulat') || q.includes('lift') || q.includes('تعادل') || q.includes('تقييم') || q.includes('محاكي')) {
    return {
      text: ar
        ? '📈 **نقطة التعادل (Break-Even Volume Lift) وتقييم الفرصة:**\n' +
          '• **نقطة التعادل:** أقل نسبة زيادة مطلوبة في عدد المرضى لتعويض الخصم.\n' +
          '  *مثال:* لو عملت خصم **10%** على تحليل، تحتاج فقط **+11.1%** طلبات إضافية لتحقيق نفس الإيراد — وأي مريض إضافي بعد ذلك هو **زيادة صافية في المبيعات!**\n' +
          '• **تقييم الفرصة (Opportunity Score من 100):** يرتب التحاليل الأكثر قدرة على زيادة المبيعات عند عمل خصم لها.\n' +
          '• جرّب **🧮 المحاكي (What-If Simulator)** لتجربة أي خصم % + خصم كسر قبل تطبيقه فعلياً!'
        : '📈 **Break-Even Volume Lift & Opportunity Score:**\n' +
          '• **Break-Even Lift** (`discount ÷ (1 - discount)`) is the extra volume needed so a discount keeps revenue flat. E.g. a **10% discount** needs **+11.1% more orders** — anything above that is pure growth!\n' +
          '• **Opportunity Score (0–100)** ranks tests by price, demand gap, and observed discounted basket lift.\n' +
          '• Test scenarios safely in the **🧮 What-If Simulator** before launching.',
      tips: tabTips,
    };
  }

  // 8. Fraction Discount
  if (q.includes('fraction') || q.includes('flat') || q.includes('كسر') || q.includes('الكسور') || (q.includes('discount') && !q.includes('bundle')) || q.includes('خصم')) {
    return {
      text: ar
        ? '💸 **خصم الكسور / الخصم النقدي الثابت (Fraction Discount):**\n' +
          'في شاشة الدفع يوجد حقلان للخصم:\n' +
          '1. **نسبة الخصم (%):** تُخصم أولاً (مثلاً 10%).\n' +
          '2. **خصم الكسور (Fraction Discount بالجنيه):** مبلغ نقدي ثابت يخصمه الموظف بعد النسبة (مثلاً خصم 25 ج.م لتقريب الفاتورة أو كقسيمة خصم).\n\n' +
          'المعادلة: `الإجمالي بعد النسبة − خصم الكسور = صافي المطلوب دفعه` (ويظهر في الإيصال وسجل المعاملات والتقارير المالية).' +
          (fk ? `\n📊 إجمالي الخصومات في الفترة الحالية (${shared.financial?.range || '30d'}): **${formatMoney(fk.discounts)} ج.م**.` : '')
        : '💸 **Fraction Discount (Flat EGP Discount):**\n' +
          'Located right under **Discount (%)** during checkout. After applying `%` discount, any flat EGP amount typed into **Fraction Discount** is subtracted too (never below 0 EGP) and printed on the receipt + Transaction History.' +
          (fk ? `\n\n📊 Total discounts given (${shared.financial?.range || '30d'}): **${formatMoney(fk.discounts)} EGP**.` : ''),
      tips: tabTips,
    };
  }

  // 9. Net Billed vs Cash Collected / Outstanding / Partial Payments
  if (
    q.includes('billed') ||
    q.includes('collect') ||
    q.includes('gross') ||
    q.includes('outstanding') ||
    q.includes('remaining') ||
    q.includes('unpaid') ||
    q.includes('partial') ||
    q.includes('تحصيل') ||
    q.includes('متبقي') ||
    q.includes('جزئي') ||
    q.includes('فواتير') ||
    q.includes('محصل')
  ) {
    return {
      text: ar
        ? '💰 **صافي الفواتير مقابل المحصل والمتبقي:**\n' +
          '• **Gross Billed:** إجمالي أسعار التحاليل قبل أي خصم.\n' +
          '• **Net Billed (صافي الفواتير):** المطلوب من المرضى بعد الخصومات (% + الكسور).\n' +
          '• **Cash Collected (المحصل):** الفلوس التي دخلت الخزنة فعلياً.\n' +
          '• **Outstanding (المتبقي):** مبالغ الدفع الجزئي التي ما زالت على المرضى (يمكن تحصيلها من **سجل المعاملات → Complete Payment**).\n' +
          (fk ? `\n📊 وضعك الآن (${shared.financial?.range || '30d'}): صافي الفواتير **${formatMoney(fk.net_billed)} ج.م** · المحصل **${formatMoney(fk.collected)} ج.م** (${fk.collection_rate}%) · المتبقي **${formatMoney(fk.outstanding)} ج.م**.` : '')
        : '💰 **Net Billed vs. Cash Collected & Remaining Fees:**\n' +
          '• **Gross Billed:** Total catalog value before discounts.\n' +
          '• **Net Billed:** Total owed after `%` and Fraction Discounts.\n' +
          '• **Cash Collected:** Actual payments received so far.\n' +
          '• **Outstanding:** Unpaid partial balances (settle via **Transaction History → Complete Payment**).' +
          (fk ? `\n\n📊 Current period (${shared.financial?.range || '30d'}): Net Billed **${formatMoney(fk.net_billed)} EGP** · Collected **${formatMoney(fk.collected)} EGP** (${fk.collection_rate}%) · Outstanding **${formatMoney(fk.outstanding)} EGP**.` : ''),
      tips: tabTips,
    };
  }

  // 10. Net Profit / Expenses / Margin
  if (q.includes('profit') || q.includes('margin') || q.includes('expense') || q.includes('ربح') || q.includes('مصروف') || q.includes('هامش')) {
    return {
      text: ar
        ? '📊 **صافي الربح وهامش الربح (Net Profit & Margin):**\n' +
          '• `صافي الربح = المحصل فعلياً − المصروفات` (المسجلة في تبويب **المدفوعات Payments**).\n' +
          '• `هامش الربح % = (صافي الربح ÷ المحصل) × 100`.' +
          (fk ? `\n\n📈 وضعك الحالي: المحصل **${formatMoney(fk.collected)} ج.م** − المصروفات **${formatMoney(fk.expenses)} ج.م** = صافي ربح **${formatMoney(fk.net_profit)} ج.م** (**${fk.profit_margin}%**).` : '')
        : '📊 **Net Profit & Profit Margin:**\n' +
          '• **Net Profit** = `Cash Collected − Expenses` (expenses come from the **Payments** tab).\n' +
          '• **Profit Margin** = `Net Profit ÷ Cash Collected × 100%`.' +
          (fk ? `\n\n📈 Current period: Collected **${formatMoney(fk.collected)} EGP** − Expenses **${formatMoney(fk.expenses)} EGP** = **${formatMoney(fk.net_profit)} EGP** (**${fk.profit_margin}%** margin).` : ''),
      tips: tabTips,
    };
  }

  // 11. Physician Tiers / Referrals
  if (q.includes('physician') || q.includes('doctor') || q.includes('refer') || q.includes('طبيب') || q.includes('اطباء') || q.includes('أطباء') || q.includes('دكتور')) {
    return {
      text: ar
        ? '🩺 **تصنيف الأطباء المحوّلين (Physician Tiers):**\n' +
          'يقارن النظام تحويلات كل طبيب في النصف الأخير من الفترة بالنصف السابق لها:\n' +
          '• **Top Champion (أخضر/تيل):** أطباء يرسلون أعلى عدد تحويلات ومعدلهم مستقر أو متزايد.\n' +
          '• **Re-Engage / Cooling (أحمر):** أطباء انخفضت تحويلاتهم بنسبة 25%+ — تواصل معهم سريعاً بعرض خاص!\n' +
          '• **High-Value Rising Star (ذهبي):** متوسط فواتير مرضاهم مرتفع ولديهم فرصة كبيرة لزيادة العدد.\n\n' +
          '💡 اضغط على أي طبيب لفتح **زياراته أو فواتيره أو تحاليله** مفلترة باسمه مباشرة!'
        : '🩺 **Physician Referral Growth Tiers:**\n' +
          '• **Teal — Top Champion:** High volume & steady/growing referrals.\n' +
          '• **Red — Re-Engage (Cooling):** Referrals dropped ≥25% recently — reach out with a patient voucher!\n' +
          '• **Gold — High-Value Rising Star:** High average ticket per patient.\n' +
          '💡 Click any physician row to open **Visits**, **Transactions**, or **Tests** pre-filtered for that exact doctor!',
      tips: tabTips,
    };
  }

  // 12. WhatsApp / Failed to Send / QR Pairing
  if (q.includes('whatsapp') || q.includes('failed to send') || q.includes('resend') || q.includes('qr') || q.includes('pdf') || q.includes('واتساب') || q.includes('رسالة') || q.includes('فشل')) {
    return {
      text: ar
        ? '💬 **إرسال النتائج عبر واتساب وربط الـ QR:**\n' +
          '• اضغط أيقونة الواتساب في الشريط العلوي لفتح صفحة مسح الـ **QR Code** للمستخدمين المصرح لهم.\n' +
          '• عند اعتماد النتيجة تصل للمريض روابط التقرير والسجل الطبي **مع إرفاق ملف الـ PDF تلقائياً**.\n' +
          '• لو انقطع الإنترنت يُعلّق التقرير ويُرسل تلقائياً عند عودته؛ ولو فشل الإرسال لسبب آخر (مثل عدم وجود رقم هاتف) تصبح الحالة **مكتمل (فشل الإرسال)** ويمكن إعادة الإرسال بزر **🔄 Retry / Resend**.'
        : '💬 **WhatsApp Delivery & QR Pairing:**\n' +
          '• Click the top-bar WhatsApp icon to open the QR pairing page for authorized users.\n' +
          '• Approving results sends clickable links **plus the actual PDF report attached**.\n' +
          '• Internet outages suspend & auto-resend reports; other errors mark status **`Finished (Failed to Send)`**, notify Master, and allow **🔄 Resend / Retry** anytime.',
      tips: tabTips,
    };
  }

  // 13. Custom Graphs & Pinning
  if (q.includes('graph') || q.includes('chart') || q.includes('pin') || q.includes('custom') || q.includes('رسم') || q.includes('رسوم') || q.includes('تثبيت')) {
    return {
      text: ar
        ? '📊 **تخصيص وتثبيت الرسوم البيانية:**\n' +
          '• في **التبويب المالي** اضغط **+ Custom Graph** لبناء رسم بياني جديد واختيار المتغيرات ونوع الرسم وأسماء المحاور.\n' +
          '• على كل كارت رسم بياني: **📌** لتثبيته في الصفحة الرئيسية (Dashboard)، **✏️** لتعديله، و**🗑️** لإخفائه.'
        : '📊 **Custom & Pinned Graphs:**\n' +
          'In **Financial Overview**, click **✨ + Custom Graph** to create any custom chart, click **📌** on any graph to pin/unpin it on the **Main Dashboard**, **✏️** to edit axes/relations, or **🗑️** to remove it.',
      tips: tabTips,
    };
  }

  // 14. Bundles / Panels / Approvals / Settings / Security / KPIs
  if (q.includes('bundle') || q.includes('panel') || q.includes('باقة') || q.includes('باقات')) {
    return {
      text: ar
        ? '🎁 **الباقات (Panels & Promo Bundles):**\n' +
          '• في **دليل التحاليل** أنشئ **Test Panels** لتجميع التحاليل وحجزها بضغطة واحدة.\n' +
          '• في **التبويب المالي → التوصيات** يكتشف النظام تلقائياً التحاليل التي يطلبها المرضى معاً ويقترح باقات ترويجية بخصم 10%–12% لرفع متوسط الفاتورة!'
        : '🎁 **Test Panels & Promo Bundles:**\n' +
          '• In **Test Directory**, create **Test Panels** for 1-click booking.\n' +
          '• In **Financial → Recommendations**, the engine discovers co-ordered test pairs and suggests 10%–12% bundle promos to lift AOV!',
      tips: tabTips,
    };
  }
  if (q.includes('approv') || q.includes('اعتماد')) {
    return {
      text: ar
        ? '✅ **اعتماد النتائج (Results Approval):** عند تفعيلها من الإعدادات، تدخل النتائج المكتملة في حالة **بانتظار الاعتماد (Waiting for Approval)** حتى يراجعها المشرف/الطبيب ويضغط **Approve & Send** لإصدار وإرسال التقرير.'
        : '✅ **Results Approval:** When enabled in Settings, completed lab results enter `Awaiting Approval` until a permitted reviewer approves them in **Test Results** (triggering PDF/WhatsApp delivery).',
      tips: tabTips,
    };
  }
  if (q.includes('camera') || q.includes('cctv') || q.includes('rtsp') || q.includes('mjpeg') || q.includes('wifi') || q.includes('كاميرا') || q.includes('كاميرات') || q.includes('واي فاي')) {
    return {
      text: ar
        ? '📹 **كاميرات الواي فاي وشاشة العرض المقسمة:**\n' +
          '• افتح **الإعدادات ← 📹 الكاميرات** واضغط **📡 فحص شبكة الواي فاي** للبحث التلقائي عن الكاميرات المتصلة بنفس الراوتر (ONVIF / RTSP / MJPEG) أو أضف عنوان الـ IP يدوياً.\n' +
          '• اضغط **🖥️ فتح نافذة الكاميرات المقسمة** (أو زر **📹 الكاميرات** في الشريط العلوي) لعرض جميع الكاميرات المفعّلة في نافذة مستقلة تنقسم تلقائياً حسب عدد الكاميرات.\n' +
          '• لمنح صلاحية العرض لموظف أو مدير (Admin)، افتح **الأمان ← إدارة الصلاحيات (Manage Access)** وفعّل صلاحية **مراقبة الكاميرات المباشرة**.'
        : '📹 **Wi-Fi Cameras & Split-Screen Monitor:**\n' +
          '• Open **Settings → 📹 Cameras** and click **📡 Scan Wi-Fi Network** to auto-discover ONVIF/RTSP/MJPEG cameras on your Wi-Fi router, or add a camera IP manually using brand presets (Hikvision, Dahua, Tapo, EZVIZ, Reolink, Phone IP Webcam, ESP32-CAM).\n' +
          '• Click **🖥️ Open Live Split-Screen Window** (or the **📹 Cameras** button in the top bar) to view all enabled cameras in a separate auto-split window.\n' +
          '• To grant an Admin or staff user access, go to **Security → Manage Access** and enable **Live Cameras Monitor**.',
      tips: tabTips,
    };
  }
  if (q.includes('ip lock') || q.includes('master') || q.includes('backup') || q.includes('drive') || q.includes('role') || q.includes('permission') || q.includes('password') || q.includes('صلاحيات') || q.includes('نسخ') || q.includes('كلمة المرور') || q.includes('شعار')) {
    return {
      text: ar
        ? '🔐 **الأمان والإعدادات:**\n' +
          '• من تبويب **الأمان (Security):** إنشاء الحسابات، الأدوار والصلاحيات، ساعات الدخول، والموافقة على طلبات استعادة كلمة المرور.\n' +
          '• من **الإعدادات (Settings):** تعديل اسم وشعار وتوقيع المعمل، قفل الـ IP للـ Master، والنسخ الاحتياطي التلقائي على **Google Drive**.'
        : '🔐 **Security & Settings:** Manage user accounts, custom Roles, tab Permissions, and Password Resets in **Security**. Configure Lab Branding/Signature, Master IP Lock, and Google Drive Auto-Backups in **Settings**.',
      tips: tabTips,
    };
  }
  if (q.includes('kpi') || q.includes('4 kpi') || q.includes('كروت') || q.includes('الكروت')) {
    return {
      text: ar
        ? '🏠 **الكروت الأربعة في لوحة التحكم:**\n' +
          `• **إجمالي الزيارات والمرضى:** كل الزيارات والمرضى المسجلين${dc ? ` (**${dc.total ?? 0}**)` : ''}.\n` +
          `• **العينات المعلقة:** بانتظار سحب العينة${dc ? ` (**${dc.pending ?? 0}**)` : ''}.\n` +
          `• **المنتهية / المسحوبة:** عينات تم سحبها أو معالجتها${dc ? ` (**${dc.finished ?? 0}**)` : ''}.\n` +
          `• **التحاليل المطلوبة (Tests Ordered):** اضغط عليها لفلترة أي تحليل (مثلاً \`CBC\`) + الحالة (\`Pending\`) + الطبيب + التاريخ معاً${dc ? ` (**${dc.uniqueTests ?? 0}** تحليل مميز)` : ''}!`
        : '🏠 **Dashboard KPI Cards:**\n' +
          `• **Total Visits / Patients:** All visits + registered patients${dc ? ` (**${dc.total ?? 0}**)` : ''}.\n` +
          `• **Pending Samples:** Booked visits awaiting sample collection${dc ? ` (**${dc.pending ?? 0}**)` : ''}.\n` +
          `• **Finished / Collected:** Samples collected & processed${dc ? ` (**${dc.finished ?? 0}**)` : ''}.\n` +
          `• **Tests Ordered:** Click to filter by any **Test** (e.g. \`CBC\`) + **Status** (e.g. \`Pending\`) + **Physician** + **Date**${dc ? ` (**${dc.uniqueTests ?? 0}** unique tests)` : ''}!`,
      tips: tabTips,
    };
  }

  // Default: give the active tab's guide in the chosen language!
  return {
    text:
      (ar ? tabGuide.overviewAr : tabGuide.overviewEn) +
      (ar
        ? '\n\n💡 يمكنك سؤالي عن أي زر أو رقم أو فلتر في هذا التبويب أو أي تبويب آخر في البرنامج!'
        : '\n\n💡 Ask me about any metric, filter, button, or workflow on this tab — or switch tabs and I’ll adapt automatically!'),
    tips: tabTips,
  };
}

function renderFormattedLines(text: string) {
  return text.split('\n').map((line, i) => {
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    return (
      <div key={i} style={{ minHeight: line ? undefined : 7, lineHeight: 1.55 }}>
        {parts.map((part, j) =>
          part.startsWith('**') && part.endsWith('**') ? (
            <strong key={j} style={{ color: 'var(--text)' }}>
              {part.slice(2, -2)}
            </strong>
          ) : (
            <span key={j}>{part}</span>
          )
        )}
      </div>
    );
  });
}

function makeWelcomeMessage(lang: 'en' | 'ar'): ChatMessage {
  return {
    id: 1,
    role: 'assistant',
    text:
      lang === 'ar'
        ? 'أهلاً بك! أنا **المساعد الذكي للمعمل** 🤖\nأتكيّف تلقائياً مع التبويب المفتوح أمامك! اسألني بالعربية عن أي شاشة أو فلتر أو رسم بياني أو باركود أو حسابات مالية وسأشرحها لك ببساطة.'
        : 'Hi! I\'m your **Lab Assistant** 🤖\nI adapt automatically to whichever tab you\'re using! Ask me anything in **English or Arabic** to understand any screen, filter, graph, barcode, or calculation.',
  };
}

export default function AppAssistantChat() {
  const { lang: appLang } = useTranslations();
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<string>(() => getActiveTabFromDOM());
  const [chatLang, setChatLang] = useState<'en' | 'ar'>(() =>
    appLang === 'ar' || document.documentElement.dir === 'rtl' ? 'ar' : 'en'
  );
  const [userOverrodeLang, setUserOverrodeLang] = useState(false);
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    makeWelcomeMessage(appLang === 'ar' || document.documentElement.dir === 'rtl' ? 'ar' : 'en'),
  ]);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Stay in sync when the user switches the global app language (EN <-> AR) unless manually overridden in chat
  useEffect(() => {
    if (userOverrodeLang) return;
    const nextLang: 'en' | 'ar' = appLang === 'ar' ? 'ar' : 'en';
    setChatLang(nextLang);
    setMessages((prev) => (prev.length === 1 && prev[0].id === 1 ? [makeWelcomeMessage(nextLang)] : prev));
  }, [appLang, userOverrodeLang]);

  useEffect(() => {
    const syncTab = () => {
      const next = getActiveTabFromDOM();
      setActiveTab((prev) => (prev === next ? prev : next));
    };
    syncTab();

    const observer = new MutationObserver(syncTab);
    document.querySelectorAll('.tab-content').forEach((el) => {
      observer.observe(el, { attributes: true, attributeFilter: ['class'] });
    });

    const onOpenEvent = () => {
      syncTab();
      setOpen(true);
    };
    const onSubTab = () => setTimeout(syncTab, 30);
    const onNavClick = (e: MouseEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.('.nav-item[data-tab]')) {
        setTimeout(syncTab, 30);
      }
    };

    window.addEventListener('lab:open-assistant', onOpenEvent);
    window.addEventListener('lab:subtab-changed', onSubTab);
    document.addEventListener('click', onNavClick);

    return () => {
      observer.disconnect();
      window.removeEventListener('lab:open-assistant', onOpenEvent);
      window.removeEventListener('lab:subtab-changed', onSubTab);
      document.removeEventListener('click', onNavClick);
    };
  }, []);

  useEffect(() => {
    if (open) {
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
    }
  }, [messages, open]);

  const guide = TAB_GUIDES[activeTab] || TAB_GUIDES.dashboard;
  const isAr = chatLang === 'ar';
  const currentQuickQuestions = isAr ? guide.quickQuestionsAr : guide.quickQuestions;
  const currentTabTitle = isAr ? guide.titleAr : guide.title;

  function toggleChatLang() {
    const nextLang: 'en' | 'ar' = isAr ? 'en' : 'ar';
    setUserOverrodeLang(true);
    setChatLang(nextLang);
    setMessages((prev) =>
      prev.length === 1 && prev[0].id === 1
        ? [makeWelcomeMessage(nextLang)]
        : [
            ...prev,
            {
              id: Date.now(),
              role: 'assistant',
              text:
                nextLang === 'ar'
                  ? `تم التبديل إلى **اللغة العربية** ✅\nأنت الآن في تبويب **${guide.icon} ${guide.titleAr}** — اضغط على أي سؤال جاهز بالأعلى أو اكتب سؤالك!`
                  : `Switched to **English** ✅\nYou're currently on **${guide.icon} ${guide.title}** — pick a quick question above or type yours!`,
              tips: (nextLang === 'ar' ? guide.quickQuestionsAr : guide.quickQuestions).slice(0, 3),
            },
          ]
    );
  }

  function askQuestion(questionText: string) {
    const trimmed = questionText.trim();
    if (!trimmed) return;
    const reply = buildReply(trimmed, activeTab, chatLang);
    setMessages((prev) => [
      ...prev,
      { id: Date.now(), role: 'user', text: trimmed },
      { id: Date.now() + 1, role: 'assistant', text: reply.text, tips: reply.tips },
    ]);
    setInput('');
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    askQuestion(input);
  }

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title={isAr ? `اسأل المساعد عن ${guide.titleAr}` : `Ask Assistant about ${guide.title}`}
          style={{
            position: 'fixed',
            right: isAr ? undefined : 22,
            left: isAr ? 22 : undefined,
            bottom: 22,
            zIndex: 950,
            padding: '10px 16px',
            borderRadius: 999,
            border: '1px solid rgba(45, 212, 191, 0.45)',
            background: 'linear-gradient(135deg, #0f766e, #0284c7)',
            color: '#fff',
            fontWeight: 700,
            fontSize: 13,
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.4)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            direction: isAr ? 'rtl' : 'ltr',
          }}
        >
          <span>🤖</span>
          <span>{isAr ? 'المساعد الذكي' : 'Ask Assistant'}</span>
        </button>
      )}

      {open && (
        <div
          className="glass-panel"
          style={{
            position: 'fixed',
            right: isAr ? undefined : 22,
            left: isAr ? 22 : undefined,
            bottom: 22,
            width: 405,
            maxWidth: 'calc(100vw - 32px)',
            height: 550,
            maxHeight: 'calc(100vh - 80px)',
            zIndex: 980,
            display: 'flex',
            flexDirection: 'column',
            borderRadius: 14,
            border: '1px solid rgba(45, 212, 191, 0.4)',
            boxShadow: '0 20px 50px rgba(0,0,0,0.55)',
            overflow: 'hidden',
            padding: 0,
            direction: isAr ? 'rtl' : 'ltr',
          }}
        >
          {/* Header synced to active tab + instant EN/عربي switch */}
          <div
            style={{
              padding: '12px 14px',
              background: 'linear-gradient(135deg, rgba(20,184,166,0.22), rgba(56,189,248,0.18))',
              borderBottom: '1px solid rgba(255,255,255,0.1)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text)' }}>
                🤖 {isAr ? 'المساعد' : 'Assistant'} · {guide.icon} {currentTabTitle}
              </div>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                {isAr ? 'اسأل عن أي شيء في هذا التبويب بالعربية' : 'Ask about anything on this tab (English / عربي)'}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="btn ghost"
                style={{
                  padding: '3px 9px',
                  fontSize: 11.5,
                  borderColor: 'var(--gold)',
                  color: 'var(--gold)',
                  fontWeight: 700,
                }}
                onClick={toggleChatLang}
                title={isAr ? 'Switch Assistant to English' : 'التبديل إلى النسخة العربية'}
              >
                {isAr ? 'EN' : 'عربي'}
              </button>
              <button
                type="button"
                className="btn ghost"
                style={{ padding: '3px 9px', fontSize: 14 }}
                onClick={() => setOpen(false)}
                title={isAr ? 'تصغير المساعد' : 'Minimize Assistant'}
              >
                ✕
              </button>
            </div>
          </div>

          {/* Context-aware quick question chips in the active language */}
          <div
            style={{
              padding: '8px 12px',
              borderBottom: '1px solid rgba(255,255,255,0.06)',
              display: 'flex',
              gap: 6,
              overflowX: 'auto',
              flexShrink: 0,
            }}
          >
            {currentQuickQuestions.map((qq) => (
              <button
                key={qq}
                type="button"
                onClick={() => askQuestion(qq)}
                style={{
                  whiteSpace: 'nowrap',
                  fontSize: 11.5,
                  padding: '4px 10px',
                  borderRadius: 99,
                  border: '1px solid rgba(45,212,191,0.35)',
                  background: 'rgba(45,212,191,0.08)',
                  color: 'var(--teal)',
                  cursor: 'pointer',
                }}
              >
                {qq}
              </button>
            ))}
          </div>

          {/* Messages */}
          <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {messages.map((m) => (
              <div
                key={m.id}
                style={{
                  alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                  maxWidth: '90%',
                  padding: '9px 12px',
                  borderRadius: 10,
                  fontSize: 12.5,
                  direction: hasArabicChars(m.text) || isAr ? 'rtl' : 'ltr',
                  textAlign: hasArabicChars(m.text) || isAr ? 'right' : 'left',
                  background:
                    m.role === 'user'
                      ? 'linear-gradient(135deg, rgba(20,184,166,0.28), rgba(56,189,248,0.24))'
                      : 'rgba(255,255,255,0.05)',
                  border:
                    m.role === 'user'
                      ? '1px solid rgba(45,212,191,0.4)'
                      : '1px solid rgba(255,255,255,0.1)',
                  color: 'var(--text)',
                }}
              >
                {renderFormattedLines(m.text)}
                {m.tips && m.tips.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 8 }}>
                    {m.tips.map((tip) => (
                      <button
                        key={tip}
                        type="button"
                        onClick={() => askQuestion(tip)}
                        style={{
                          fontSize: 11,
                          padding: '3px 8px',
                          borderRadius: 99,
                          border: '1px solid rgba(255,255,255,0.16)',
                          background: 'rgba(0,0,0,0.22)',
                          color: 'var(--gold)',
                          cursor: 'pointer',
                        }}
                      >
                        {tip}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            <div ref={bottomRef} />
          </div>

          {/* Input */}
          <form
            onSubmit={handleSubmit}
            style={{
              padding: 10,
              borderTop: '1px solid rgba(255,255,255,0.08)',
              display: 'flex',
              gap: 8,
              background: 'rgba(0,0,0,0.18)',
            }}
          >
            <input
              type="text"
              placeholder={isAr ? `اكتب سؤالك حول ${guide.titleAr}...` : `Ask about ${guide.title}...`}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              style={{ flex: 1, padding: '8px 10px', fontSize: 12.5, direction: isAr ? 'rtl' : 'ltr' }}
            />
            <button
              type="submit"
              className="btn"
              style={{ background: 'var(--teal)', color: '#04121d', fontWeight: 'bold', padding: '0 14px', fontSize: 12.5 }}
            >
              {isAr ? 'اسأل' : 'Ask'}
            </button>
          </form>
        </div>
      )}
    </>
  );
}
