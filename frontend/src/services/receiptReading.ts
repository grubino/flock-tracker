import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { receiptsApi, vendorsApi } from './api';
import { waitForTask } from './tasks';
import type { ExpenseLineItemCreate, Receipt, ReceiptReading, Vendor } from '../types';

/** Has the AI worker read a stored receipt, and waits for what it found. */
export async function readReceipt(receiptId: number, cancelled?: () => boolean): Promise<ReceiptReading> {
  const started = (await receiptsApi.process(receiptId)).data;
  if (started.status === 'completed' && started.result) return started.result;
  const taskId = started.task_id!;
  return waitForTask(() => receiptsApi.getTaskStatus(taskId).then(r => r.data), cancelled);
}

/** The reading kept with a receipt. What the old OCR left behind does not count. */
export function storedReading(receipt: Receipt): ReceiptReading | null {
  return receipt.extracted_data?.read_by ? receipt.extracted_data : null;
}

export function readingLineItems(reading: ReceiptReading): ExpenseLineItemCreate[] {
  return reading.line_items.map(line => ({
    description: line.description,
    category: line.category,
    amount: line.amount,
    quantity: line.quantity ?? undefined,
    unit_price: line.unit_price ?? undefined,
  }));
}

/** The shop already in the list under this name, if there is one. */
export async function findVendor(name: string): Promise<Vendor | undefined> {
  const found = (await vendorsApi.getAll({ search: name })).data;
  return found.find(v => v.name.toLowerCase() === name.toLowerCase());
}

/** The receipt named by /expenses/new?receipt=ID, once it has loaded. */
export function useReceiptToReview() {
  const [params] = useSearchParams();
  const id = Number(params.get('receipt')) || null;
  const query = useQuery({
    queryKey: ['receipts', id],
    queryFn: () => receiptsApi.getById(id!).then(r => r.data),
    enabled: id !== null,
    // The reading may have arrived since this was last looked at
    refetchOnMount: 'always',
  });
  return { id, receipt: query.isFetchedAfterMount ? query.data : undefined, isError: query.isError };
}
