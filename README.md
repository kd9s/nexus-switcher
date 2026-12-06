# Nexus Switcher

تطبيق سطح مكتب خفيف وسريع لنظام Windows مبني بـ **Rust** و**Tauri v2** لإدارة وتبديل حسابات **Steam** والمنصات الأخرى، مع مكتبة ألعاب موحّدة ومراقب أداء ومحسّن VRAM ونسخ احتياطي تلقائي.

> **الإصدار `v2.0.0`:** انتقال كامل من Electron إلى **Rust / Tauri v2** — حجم مثبّت ~2.5 MB بدلاً من ~78 MB واستهلاك رام أخف بكثير في الخلفية. (نسخة Electron السابقة `v1.0.6` محفوظة في فرع `archive/electron-v1` وفي Releases).

## الميزات الرئيسية

- **تبديل حسابات Steam:** قراءة `loginusers.vdf` وتعديل Registry مباشرة (`winreg`)، ربط تلقائي للألعاب بالحساب المالك، وملاحظات لكل حساب.
- **اللانشر الموحّد وتبديل الجلسات:** دعم **Epic Games**، **Discord**، **Discord Canary** (مع مراقب تسجيل الدخول ومنع التكرار)، **Riot Games**، **EA App**، **Ubisoft Connect**، و**Battle.net**.
- **مكتبة الألعاب الموحّدة:** اكتشاف الألعاب المثبّتة، تتبّع وقت اللعب، أغلفة مخصّصة، تفاصيل `.acf`، ومتتبع الألعاب المجانية.
- **الأداء وVRAM:** مراقبة لحظية للـ CPU/RAM/GPU (`sysinfo`)، مُعزّز الألعاب (`Game Boost`)، تنظيف Shader Cache، إعادة تشغيل تعريف GPU عبر Win32 API مباشرة، وفحص حالة خوادم Steam بالتوازي.
- **النسخ الاحتياطي والتشفير:** نسخ احتياطي يدوي وتلقائي إلى `Documents/NexusSteamBackup`، وتشفير محلي عبر Windows DPAPI (متوافق مع ملفات `safeStorage` من الإصدارات السابقة).
- **واجهة ثنائية اللغة:** العربية / English مع أيقونة شريط المهام (`System Tray`) وقفل النسخة الواحدة (`Single Instance`).

## المتطلبات للبناء من المصدر

- Windows 10/11 (WebView2 مثبّت مسبقاً)
- [Rust](https://rustup.rs/) (`1.77+`) + Visual Studio Build Tools (MSVC)
- [Node.js](https://nodejs.org/) 18+ (لتشغيل `npx @tauri-apps/cli@2` عند بناء مثبّت NSIS)

## البناء والتشغيل

```powershell
# بناء النسخة المحمولة + مثبّت Windows (NSIS)
.\scripts\build.ps1
```

يبني السكربت المشروع في مسار ASCII مؤقت داخل `%LOCALAPPDATA%` (لتفادي مشاكل المسارات العربية مع NSIS ومزامنة OneDrive)، وينسخ المخرجات إلى مجلد `dist/`.

لتشغيل اختبارات Rust وتدقيق الواجهة:

```powershell
cargo test --manifest-path src-tauri/Cargo.toml
node scripts/check-dom-refs.js
node scripts/check-i18n.js
```

## حفظ البيانات

تُحفظ إعدادات الحسابات والملاحظات وأوقات اللعب وجلسات المنصات في:

`%APPDATA%\nexus-switcher\`

متوافق بالكامل مع بيانات الإصدارات السابقة (`v1.x`) دون أي فقدان للبيانات عند الترقية.

## الترخيص

هذا المشروع مفتوح المصدر ومرخّص بموجب رخصة **MIT** — راجع ملف [LICENSE](LICENSE) للتفاصيل.
