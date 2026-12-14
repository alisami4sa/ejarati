# إجاراتي (EJARATI)

تطبيق ويب لإدارة العمارات والشقق ودفعات الإيجار في السعودية.

## الدخول

**إيميل → رمز OTP (6 أرقام) → دخول**  
الإرسال عبر [Resend](https://resend.com) — بدون SMTP داخل Supabase.

## إعداد Resend (دقيقتان)

1. سجّل في [resend.com](https://resend.com) مجاناً
2. **API Keys → Create API Key** وانسخ المفتاح `re_...`
3. ضعه في `.env`:

```env
RESEND_API_KEY="re_xxxxxxxx"
RESEND_FROM_EMAIL="إجاراتي <onboarding@resend.dev>"
AUTH_SECRET="any-long-random-string"
```

> مع `onboarding@resend.dev` يوصل الإيميل **فقط** لبريد حسابك في Resend (للاختبار).  
> لاحقاً اربط دومينك في Resend عشان ترسل لأي إيميل.

## قاعدة البيانات (Supabase Postgres)

```env
DATABASE_URL="postgresql://...pooler...:6543/postgres?pgbouncer=true"
DIRECT_URL="postgresql://...pooler...:5432/postgres"
```

## التشغيل والفحص محلياً

استخدم Node.js 22 أو 24 وقاعدة PostgreSQL محلية مخصصة للتجربة. انسخ
`.env.example` إلى `.env` واضبط `DATABASE_URL` و`DIRECT_URL` على القاعدة
المحلية. لا تستخدم قاعدة الإنتاج للاختبار.

```bash
npm ci
npm run db:migrate
npm run dev
```

افتح http://localhost:3002. يلزم إعداد Resend ومفتاح الجلسة لتجربة تسجيل الدخول بالبريد.

```bash
npm run lint
npm test
npm run build
```

`npm run build` لا يتصل بقاعدة البيانات ولا يطبق الترحيلات.
لتشغيل اختبار PostgreSQL ضمن `npm test`، اضبط `EJARATI_TEST_DATABASE_URL`
على عنوان قاعدة الاختبار المحلية بعد تطبيق الترحيلات. الاختبار ينشئ ويحذف
بيانات تجريبية ولا يرسل رسائل بريد.

## PWA

التطبيق قابل للتثبيت على الجوال (Add to Home Screen) بعد النشر على HTTPS (Vercel).

- iPhone: Safari → مشاركة → إضافة إلى الشاشة الرئيسية  
- Android: Chrome → تثبيت التطبيق / Add to Home screen  

## تذكير الإيجار التلقائي

كل يوم الساعة **8:00 صباحاً بتوقيت السعودية** يفحص النظام الدفعات غير المدفوعة التي تستحق بعد **10 أيام** بالضبط، ويرسل إيميل تلقائي عبر Resend لبريد المالك — بدون زر أو إعدادات.

على Vercel أضف:

```env
CRON_SECRET="long-random-secret"
```

(يُستخدم لحماية مسار `/api/cron/rent-reminders`)

## النشر على Vercel

أضف كل متغيرات `.env` في إعدادات المشروع. عند وجود ترحيلات جديدة، طبّقها
بشكل منفصل بعد الموافقة وقبل نشر الإصدار الذي يعتمد عليها.
