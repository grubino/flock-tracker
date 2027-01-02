import type { AxiosError } from 'axios';

export const money = (amount: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(parseFloat(amount));

/** A plain "2027-01-05", shown without moving it into a time zone. */
export const day = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
  });

export const categoryName = (category: string) =>
  category.charAt(0).toUpperCase() + category.slice(1).replace(/_/g, ' ');

export const problemText = (error: unknown) => {
  const detail = (error as AxiosError<{ detail?: unknown }>)?.response?.data?.detail;
  return typeof detail === 'string' ? detail : 'That did not work. Try again.';
};
