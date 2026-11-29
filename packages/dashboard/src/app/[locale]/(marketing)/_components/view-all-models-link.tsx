'use client';

import { ArrowRight, CircleNotch } from '@phosphor-icons/react';
import { useLinkStatus } from 'next/link';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';

/**
 * 模型区的「查看全部模型 →」出口（issue #27）。
 *
 * 该链接是全站唯一没开 prefetch 的关键出口之一：点击后才发 RSC 请求，
 * 弱网下可能几百毫秒到数秒没有任何反馈，用户于是连点。useLinkStatus
 * 能在导航一开始就给出 pending，把「点了有反应」补上。
 */
function ViewAllModelsArrow() {
  const { pending } = useLinkStatus();

  if (pending) {
    return <CircleNotch aria-hidden size={14} className="animate-spin" />;
  }
  return <ArrowRight aria-hidden size={14} />;
}

export function ViewAllModelsLink() {
  const t = useTranslations('models');

  return (
    <Link
      prefetch={false}
      href="/models"
      data-track-event="view_all_models_clicked"
      className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--brand-yellow-deep)] hover:text-[var(--brand-ink)] transition-colors"
    >
      {t('viewAll')}
      <ViewAllModelsArrow />
    </Link>
  );
}
