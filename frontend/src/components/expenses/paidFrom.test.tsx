import { describe, it, expect, vi, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '../../test/test-utils';
import { expensesApi, paymentAccountsApi } from '../../services/api';
import ExpenseForm from './ExpenseForm';

const account = (id: number, name: string, is_default = false) =>
  ({ id, name, is_default, wave_account_id: null, imported_by_wave: true, is_active: true });

describe('Paid from', () => {
  beforeEach(() => {
    vi.mocked(expensesApi.create).mockResolvedValue({ data: {} } as never);
  });

  const fillAndSave = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(screen.getByLabelText(/Amount/), '5');
    await user.type(screen.getByLabelText(/Description/), 'Pellets');
    await user.click(screen.getByRole('button', { name: 'Create Expense' }));
    await waitFor(() => expect(expensesApi.create).toHaveBeenCalled());
    return vi.mocked(expensesApi.create).mock.calls[0][0];
  };

  it('saves a new expense against the default account', async () => {
    vi.mocked(paymentAccountsApi.getAll).mockResolvedValue(
      { data: [account(1, 'Bank'), account(2, 'Personal card', true)] } as never);
    render(<ExpenseForm />);

    expect(await screen.findByRole('combobox', { name: 'Paid from' })).toHaveTextContent('Personal card');
    expect((await fillAndSave(userEvent.setup())).payment_account_id).toBe(2);
  });

  it('is not asked while there are no accounts', async () => {
    vi.mocked(paymentAccountsApi.getAll).mockResolvedValue({ data: [] } as never);
    render(<ExpenseForm />);

    const sent = await fillAndSave(userEvent.setup());
    expect(screen.queryByText('Paid from')).not.toBeInTheDocument();
    expect(sent.payment_account_id).toBeUndefined();
  });
});
