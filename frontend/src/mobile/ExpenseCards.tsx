import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger } from '@fluentui/react-components';
import { MoreVertical24Regular } from '@fluentui/react-icons';
import type { Expense } from '../types';

/** The Android app's expense list: one card per expense, one field per line. */
export default function ExpenseCards({ expenses, categoryLabel, formatCurrency, formatDate, onOpen, onDelete }: {
  expenses: Expense[];
  categoryLabel: (category: string) => string;
  formatCurrency: (amount: string) => string;
  formatDate: (date: string) => string;
  onOpen: (id: number) => void;
  onDelete: (id: number) => void;
}) {
  return (
    <ul className="m-expenses">
      {expenses.map(expense => {
        const lines = expense.line_items?.length ?? 0;
        return (
          <li key={expense.id} className="m-expense">
            <button type="button" className="m-expense__body" onClick={() => onOpen(expense.id)}>
              <span className="m-expense__title">{expense.description}</span>
              <span className="m-expense__amount">{formatCurrency(expense.amount)}</span>
              <span>{formatDate(expense.expense_date)}</span>
              <span>{categoryLabel(expense.category)}</span>
              {expense.vendor && <span>{expense.vendor.name}</span>}
              {lines > 0 && <span className="m-expense__extra">{lines} line item{lines > 1 ? 's' : ''}</span>}
              {expense.receipt && <span className="m-expense__extra">📎 Receipt attached</span>}
            </button>
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <Button
                  appearance="subtle"
                  icon={<MoreVertical24Regular />}
                  aria-label={`Actions for ${expense.description}`}
                />
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  <MenuItem onClick={() => onOpen(expense.id)}>Edit</MenuItem>
                  <MenuItem onClick={() => onDelete(expense.id)}>Delete</MenuItem>
                </MenuList>
              </MenuPopover>
            </Menu>
          </li>
        );
      })}
    </ul>
  );
}
