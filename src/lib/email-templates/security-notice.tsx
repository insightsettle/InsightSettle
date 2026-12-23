import * as React from 'react'
import { BrandEmail } from './layout'
import type { TemplateEntry } from './registry'

/** Security notice to the account owner: a two-step reset was requested, or their two-step factor was removed. */
function SecurityNotice({ event = 'requested', sessionsEnded = false }: { event?: 'requested' | 'completed'; sessionsEnded?: boolean }) {
  const done = event === 'completed'
  // "Sessions were ended" only when revoking them succeeded; otherwise open sessions end within an hour.
  const arDone = sessionsEnded
    ? 'وافق موظفان في إنسايت على إزالة تطبيق المصادقة من حسابك وأُنهيت جلساتك. سجّل الدخول وفعّل الحماية الإضافية من جديد. إن لم تطلب ذلك فتواصل مع دعم إنسايت فوراً.'
    : 'وافق موظفان في إنسايت على إزالة تطبيق المصادقة من حسابك، وستنتهي أي جلسة مفتوحة خلال ساعة. سجّل الدخول وفعّل الحماية الإضافية من جديد. إن لم تطلب ذلك فتواصل مع دعم إنسايت فوراً.'
  const enDone = sessionsEnded
    ? 'Two Insight staff members approved removing the authenticator from your account and your sessions were ended. Sign in and turn on extra protection again. If you did not ask for this, contact Insight support now.'
    : 'Two Insight staff members approved removing the authenticator from your account. Any session still open will end within an hour. Sign in and turn on extra protection again. If you did not ask for this, contact Insight support now.'
  return (
    <BrandEmail
      preview={done ? 'أُزيل التحقق بخطوتين من حسابك · Two-step verification was removed from your account' : 'طُلبت إعادة ضبط التحقق بخطوتين · A two-step reset was requested'}
      ar={{
        heading: done ? 'أُزيل التحقق بخطوتين من حسابك' : 'طُلبت إعادة ضبط التحقق بخطوتين لحسابك',
        paragraphs: [done
          ? arDone
          : 'طُلبت إعادة ضبط التحقق بخطوتين لحسابك. لن يتغير شيء حتى يتأكد موظف ثانٍ من هويتك ويوافق. إن لم تطلب ذلك فتواصل مع دعم إنسايت فوراً.'],
      }}
      en={{
        heading: done ? 'Two-step verification was removed from your account' : 'A two-step reset was requested for your account',
        paragraphs: [done
          ? enDone
          : 'A reset of two-step verification was requested for your account. Nothing changes until a second staff member confirms who you are and approves it. If you did not ask for this, contact Insight support now.'],
      }}
    />
  )
}

export const template = {
  component: SecurityNotice,
  subject: (d: Record<string, any>) => d['event'] === 'completed' ? 'Two-step verification removed · أُزيل التحقق بخطوتين' : 'Two-step reset requested · طُلب إعادة ضبط التحقق بخطوتين',
  displayName: 'Security notice (two-step reset)',
  previewData: { event: 'requested' },
} satisfies TemplateEntry
