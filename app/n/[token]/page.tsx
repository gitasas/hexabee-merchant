'use client';

import { use } from 'react';
import { PayLangProvider } from '../../pay/i18n';
import NoticeScreen from './NoticeScreen';

/**
 * A payment notice: one payer's unpaid invoices from earlier periods, payable
 * in one payment (hexabee-backend/app/notices.py). The short path keeps the
 * link inside one SMS segment.
 */
export default function NoticePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  return (
    <PayLangProvider>
      <NoticeScreen token={token} />
    </PayLangProvider>
  );
}
