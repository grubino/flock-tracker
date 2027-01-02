import { useQuery } from '@tanstack/react-query';
import { paymentAccountsApi } from './api';
import type { PaymentAccount } from '../types';

/** The accounts an expense can be paid from: none until an admin adds them on the Wave page. */
export function usePaymentAccounts(): PaymentAccount[] {
  const { data } = useQuery({
    queryKey: ['payment-accounts'],
    queryFn: () => paymentAccountsApi.getAll().then(res => res.data),
  });
  // A server without this route answers with something else
  return Array.isArray(data) ? data : [];
}
