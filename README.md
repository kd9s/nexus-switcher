# Nexus Switcher

تطبيق سطح مكتب خفيف وسريع لنظام Windows مبني بـ **Rust** و**Tauri v2** لإدارة وتبديل حسابات **Steam** و9 منصات ألعاب وتواصل، مع مكتبة ألعاب موحّدة ومراقب أداء وخطط طاقة ويندوز وتحليل مساحات الأقراص والألعاب وتحديث مباشر داخل التطبيق.

> **النسخة الحالية (`v2.2.x` — Rust / Tauri v2):** حجم مثبّت **`~2.23 MB`** فقط (بدلاً من `~78 MB` في Electron) واستهلاك ذاكرة منخفض جداً في الخلفية، مع تنفيذ أصيل لعمليات Registry وVDF وDXGI/PDH GPU وPowrProf وWinRT Notifications عبر Rust. *(نسخة Electron السابقة `v1.0.6` محفوظة في فرع `archive/electron-v1` وفي Releases).*

## الميزات الرئيسية

- **إدارة وتبديل حسابات Steam:** قراءة `loginusers.vdf` وتعديل Registry مباشرة (`winreg`)، ربط وتبديل تلقائي للألعاب بالحساب المالك، بحث فوري، ملاحظات لكل حساب، وأوضاع تشغيل Steam (**عادي / صامت `-silent` / بدون أصدقاء / Big Picture**).
- **التبديل السريع من شريط المهام (`Tray Quick-Switch`) وإشعارات ويندوز الأصلية:** تبديل حسابات Steam وجميع المنصات المحفوظة بضغطة زر من الـ System Tray مع إشعارات **WinRT Toast** الأصلية باسم وأيقونة التطبيق.
- **إغلاق جميع اللانشرات بضغطة واحدة (`Kill All Launchers`):** زر في الهيدر وفي شريط المهام لإغلاق لانشرات الألعاب المفتوحة وتحرير الرام فوراً مع **استثناء Discord / Discord Canary** تلقائياً لحماية المكالمات الصوتية.
- **اللانشر الموحّد وتبديل جلسات 9 منصات:** دعم **Epic Games** (بأسلوب TcNo + Registry)، **Discord**، **Discord Canary** (مع مراقب تسجيل الدخول ومنع التكرار)، **Riot Games**، **EA App**، **Ubisoft Connect**، **Battle.net**، **Rockstar Games**، و**GOG Galaxy**.
- **مكتبة الألعاب الموحّدة:** اكتشاف الألعاب المثبّتة (**Steam / Epic / Xbox / Battle.net / EA / GOG / Rockstar**)، تتبّع وقت اللعب، أغلفة مخصّصة، تفاصيل `.acf`، ومتتبع الألعاب المجانية.
- **الأداء، خطط الطاقة، والأقراص:**
  - مراقبة لحظية للـ CPU/RAM/GPU لجميع كروت **NVIDIA / AMD / Intel** عبر **Win32 DXGI + PDH** (صفر PowerShell).
  - تبديل خطة طاقة ويندوز بـ **Win32 `PowrProf`** (**متوازن / أداء عالي / أداء فائق**).
  - تحليل مساحة الأقراص المحلية وأكبر 10 ألعاب مثبّتة مع فتح مجلد اللعبة مباشرة.
  - مُعزّز الألعاب (`Game Boost`)، تنظيف Shader Cache، تنظيف كاش اللانشرات الآمن، إعادة تشغيل تعريف GPU، وفحص حالة خوادم Steam بالتوازي.
- **النسخ الاحتياطي، التشفير، والتحديث الداخلي:**
  - نسخ احتياطي تلقائي ويدوي إلى `Documents/NexusSteamBackup` + **تصدير/استيراد بملف واحد (`.json`)**.
  - تشفير محلي عبر Windows DPAPI (متوافق مع ملفات `safeStorage` من الإصدارات السابقة).
  - تحديث مباشر بضغطة زر من داخل التطبيق مع شريط تقدم لحظي.
- **واجهة ثنائية اللغة معزولة بالكامل:** العربية (`RTL`) / English (`LTR`)، `ES Modules` منظّمة داخل `ui/js/`، وسياسة `CSP` مشدّدة (`script-src 'self'`).

## المتطلبات للبناء من المصدر

- Windows 10/11 (WebView2 مثبّت مسبقاً)
- [Rust](https://rustup.rs/) (`1.77+`) + Visual Studio Build Tools (MSVC)
- [Node.js](https://nodejs.org/) 20+ (لتشغيل `npx @tauri-apps/cli@2` وسكربتات التدقيق)

## البناء والاختبار

```powershell
# بناء النسخة المحمولة + مثبّت Windows (NSIS) وتنظيف المثبّتات القديمة في dist/
.\scripts\build.ps1
```

يبني السكربت المشروع في مسار ASCII مؤقت داخل `%LOCALAPPDATA%` (لتفادي مشاكل المسارات العربية مع NSIS ومزامنة OneDrive)، وينسخ أحدث المخرجات إلى `dist/`.

لتشغيل الاختبارات وتدقيق الواجهة:

```powershell
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
node --check ui/app.js
Get-ChildItem ui/js/*.js | ForEach-Object { node --check $_.FullName }
node scripts/check-dom-refs.js
node scripts/check-i18n.js
```

## حفظ البيانات

تُحفظ إعدادات الحسابات والملاحظات وأوقات اللعب وجلسات المنصات في:

`%APPDATA%\nexus-switcher\`

متوافق بالكامل مع بيانات الإصدارات السابقة (`v1.x` / `v2.x`) دون أي فقدان للبيانات عند الترقية.

## الترخيص

هذا المشروع مفتوح المصدر ومرخّص بموجب رخصة **MIT** — راجع ملف [LICENSE](LICENSE) للتفاصيل.
