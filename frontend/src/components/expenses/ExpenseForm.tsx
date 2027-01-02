import React, { useState, useEffect, useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import {
  Card,
  Text,
  Button,
  Input,
  Label,
  Dropdown,
  Option,
  Textarea,
  makeStyles,
  tokens,
  Combobox,
  Divider,
  Table,
  TableHeader,
  TableRow,
  TableHeaderCell,
  TableBody,
  TableCell,
  Spinner,
  MessageBar,
  MessageBarBody
} from '@fluentui/react-components';
import { Delete24Regular, Add24Regular } from '@fluentui/react-icons';
import { expensesApi, vendorsApi } from '../../services/api';
import { ExpenseCategory } from '../../types';
import type { ExpenseCreateRequest, Expense, VendorCreateRequest, Receipt, ReceiptReading, ExpenseLineItemCreate } from '../../types';
import { findVendor, readingLineItems, storedReading, useReceiptToReview } from '../../services/receiptReading';
import ReceiptUpload from '../receipts/ReceiptUpload';
import ReceiptImageViewer from '../receipts/ReceiptImageViewer';
import { RECEIPT_UPLOADS_ENABLED } from '../../lib/features';
import { usePaymentAccounts } from '../../services/paymentAccounts';

interface ExpenseFormInnerProps {
  expense?: Expense;
  isEdit?: boolean;
  /** A receipt that has already been read, to be checked and saved */
  reviewReceipt?: Receipt;
}

const useStyles = makeStyles({
  container: {
    maxWidth: '800px',
    margin: '0 auto',
    padding: tokens.spacingVerticalXL,
  },
  form: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalL,
  },
  formGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))',
    gap: tokens.spacingVerticalL,
    '& > *': {
      minWidth: 0, // Allow grid items to shrink
    },
  },
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalS,
    minWidth: 0, // Allow flex items to shrink below content size
  },
  dropdown: {
    width: '100%',
    maxWidth: '100%',
    minWidth: 0,
    '& button': {
      width: '100%',
      maxWidth: '100%',
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    },
    '& button span': {
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    },
  },
  lineItemsTable: {
    tableLayout: 'fixed',
    width: '100%',
    '& th:nth-of-type(1)': { width: '40%' }, // Description - larger
    '& th:nth-of-type(2)': { width: '25%' }, // Category
    '& th:nth-of-type(3)': { width: '12%' }, // Quantity
    '& th:nth-of-type(4)': { width: '13%' }, // Amount
    '& th:nth-of-type(5)': { width: '10%' }, // Actions
    '& input': {
      width: '100%',
      maxWidth: '100%',
      minWidth: 0,
      boxSizing: 'border-box',
    },
  },
  actions: {
    display: 'flex',
    gap: tokens.spacingHorizontalM,
    marginTop: tokens.spacingVerticalL,
    '@media (max-width: 768px)': {
      flexDirection: 'column',
      gap: tokens.spacingVerticalS,
    },
  },
  lineItemHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: tokens.spacingVerticalS,
    '@media (max-width: 768px)': {
      flexDirection: 'column',
      alignItems: 'stretch',
      gap: tokens.spacingVerticalS,
    },
  },
});

const ExpenseFormInner: React.FC<ExpenseFormInnerProps> = ({ expense, isEdit = false, reviewReceipt }) => {
  const styles = useStyles();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const reading = reviewReceipt ? storedReading(reviewReceipt) : null;

  const [selectedCategory, setSelectedCategory] = useState<string[]>(
    [expense?.category ?? reading?.category ?? ExpenseCategory.FEED]
  );
  const [amount, setAmount] = useState(expense?.amount || reading?.amount || '');
  const [description, setDescription] = useState(expense?.description || reading?.description || '');
  const [notes, setNotes] = useState(expense?.notes || reading?.notes || '');
  const [vendorSearchQuery, setVendorSearchQuery] = useState(expense?.vendor?.name || reading?.vendor_name || '');
  const [selectedVendorId, setSelectedVendorId] = useState<number | null>(expense?.vendor_id || null);
  const [expenseDate, setExpenseDate] = useState(
    expense?.expense_date?.split('T')[0] ?? reading?.expense_date ?? new Date().toISOString().split('T')[0]
  );
  // undefined: not chosen here, so a new expense takes the default account
  const [chosenAccount, setChosenAccount] = useState<number | null | undefined>(
    expense ? expense.payment_account_id ?? null : undefined
  );
  const paymentAccounts = usePaymentAccounts();
  const paidFromId = chosenAccount === undefined
    ? paymentAccounts.find(a => a.is_default)?.id ?? null
    : chosenAccount;
  const paidFromName = paidFromId === null
    ? 'Not recorded'
    : paymentAccounts.find(a => a.id === paidFromId)?.name ?? 'An account no longer in use';
  const [showReceiptUpload, setShowReceiptUpload] = useState(!isEdit && !reviewReceipt && RECEIPT_UPLOADS_ENABLED);
  const [lineItems, setLineItems] = useState<ExpenseLineItemCreate[]>(
    expense?.line_items || (reading ? readingLineItems(reading) : [])
  );
  const [receiptId, setReceiptId] = useState<number | null>(expense?.receipt_id || reviewReceipt?.id || null);
  const [receiptFilename, setReceiptFilename] = useState<string | undefined>(expense?.receipt?.filename ?? reviewReceipt?.filename);

  // What was read from the receipt the form was filled from
  const [filledFrom, setFilledFrom] = useState<ReceiptReading | null>(reading);

  const matchVendor = (name: string) => {
    findVendor(name)
      .then(found => { if (found) setSelectedVendorId(found.id); })
      .catch(() => { /* it can still be picked by hand */ });
  };
  const readVendorName = reading?.vendor_name;
  useEffect(() => {
    if (readVendorName) matchVendor(readVendorName);
  }, [readVendorName]);

  // Debounce vendor search
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(vendorSearchQuery);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(vendorSearchQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [vendorSearchQuery]);

  const { data: vendors } = useQuery({
    queryKey: ['vendors', { search: debouncedSearchQuery }],
    queryFn: () => vendorsApi.getAll({
      search: debouncedSearchQuery.length >= 2 ? debouncedSearchQuery : undefined
    }).then(res => res.data),
    enabled: debouncedSearchQuery.length >= 2,
  });

  const createVendorMutation = useMutation({
    mutationFn: (data: VendorCreateRequest) => vendorsApi.create(data),
    onSuccess: (response) => {
      queryClient.invalidateQueries({ queryKey: ['vendors'] });
      setSelectedVendorId(response.data.id);
      setVendorSearchQuery(response.data.name);
    },
  });

  const filteredVendors = useMemo(() => {
    if (!debouncedSearchQuery || debouncedSearchQuery.length < 2) return [];
    return vendors || [];
  }, [vendors, debouncedSearchQuery]);

  const afterCreate = () => {
    if (reviewReceipt && location.key !== 'default') navigate(-1);
    else navigate('/expenses');
  };

  const createMutation = useMutation({
    mutationFn: (data: ExpenseCreateRequest) => expensesApi.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
      afterCreate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (data: Partial<ExpenseCreateRequest>) =>
      expense ? expensesApi.update(expense.id, data) : Promise.reject(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['expenses'] });
      navigate('/expenses');
    },
  });

  const handleCreateNewVendor = () => {
    if (vendorSearchQuery.trim()) {
      createVendorMutation.mutate({
        name: vendorSearchQuery.trim()
      });
    }
  };

  const handleVendorSelect = (vendorId: number, vendorName: string) => {
    setSelectedVendorId(vendorId);
    setVendorSearchQuery(vendorName);
  };

  const handleReceiptComplete = (receipt: Receipt, result: ReceiptReading | null) => {
    setReceiptId(receipt.id);
    setReceiptFilename(receipt.filename);
    setFilledFrom(result);

    if (result) {
      setSelectedCategory([result.category]);
      if (result.vendor_name) {
        setVendorSearchQuery(result.vendor_name);
        setSelectedVendorId(null);
        matchVendor(result.vendor_name);
      }
      if (result.amount) setAmount(result.amount);
      if (result.expense_date) setExpenseDate(result.expense_date);
      if (result.description) setDescription(result.description);
      if (result.notes) setNotes(result.notes);
      if (result.line_items.length > 0) setLineItems(readingLineItems(result));
    }

    // Hide upload and show form
    setShowReceiptUpload(false);
  };

  const handleAddLineItem = () => {
    setLineItems([...lineItems, {
      description: '',
      amount: '0',
      category: selectedCategory[0] as typeof ExpenseCategory[keyof typeof ExpenseCategory]
    }]);
  };

  const handleRemoveLineItem = (index: number) => {
    setLineItems(lineItems.filter((_, i) => i !== index));
  };

  const handleLineItemChange = (index: number, field: keyof ExpenseLineItemCreate, value: string) => {
    const newLineItems = [...lineItems];
    newLineItems[index] = { ...newLineItems[index], [field]: value };

    // Auto-calculate unit_price when amount or quantity changes
    const item = newLineItems[index];
    if (field === 'amount' || field === 'quantity') {
      const amount = parseFloat(item.amount || '0');
      const quantity = parseFloat(item.quantity || '0');
      if (quantity > 0) {
        item.unit_price = (amount / quantity).toFixed(2);
      } else {
        item.unit_price = '0';
      }
    }

    setLineItems(newLineItems);

    // Recalculate total amount
    const total = newLineItems.reduce((sum, item) => sum + parseFloat(item.amount || '0'), 0);
    setAmount(total.toFixed(2));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    const expenseData: ExpenseCreateRequest = {
      category: selectedCategory[0] as typeof ExpenseCategory[keyof typeof ExpenseCategory],
      amount: amount,
      description,
      notes: notes || undefined,
      vendor_id: selectedVendorId || undefined,
      receipt_id: receiptId || undefined,
      payment_account_id: paymentAccounts.length > 0 ? paidFromId : undefined,
      expense_date: new Date(expenseDate).toISOString(),
      line_items: lineItems.length > 0 ? lineItems : undefined,
    };

    if (isEdit) {
      updateMutation.mutate(expenseData);
    } else {
      createMutation.mutate(expenseData);
    }
  };

  const categoryOptions = Object.entries(ExpenseCategory).map(([key, value]) => ({
    key: value,
    text: key.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, l => l.toUpperCase())
  }));

  return (
    <div className={styles.container}>
      {!isEdit && showReceiptUpload && (
        <>
          <ReceiptUpload onComplete={handleReceiptComplete} />
          <Divider style={{ margin: `${tokens.spacingVerticalXL} 0` }}>
            OR
          </Divider>
          <Button onClick={() => setShowReceiptUpload(false)}>
            Enter Expense Manually
          </Button>
        </>
      )}

      {(!showReceiptUpload || isEdit) && (
        <>
          {/* Show receipt image if available */}
          {receiptId && (
            <ReceiptImageViewer
              receiptId={receiptId}
              receiptFilename={receiptFilename}
            />
          )}

          <Card>
            <Text size={600} weight="semibold">
              {isEdit ? 'Edit Expense' : 'Add New Expense'}
            </Text>
            {!isEdit && RECEIPT_UPLOADS_ENABLED && (
              <Button
                onClick={() => setShowReceiptUpload(true)}
                style={{ marginTop: tokens.spacingVerticalS }}
              >
                Upload Receipt Instead
              </Button>
            )}
            {filledFrom && (
              <MessageBar intent={filledFrom.expense_date ? 'info' : 'warning'} style={{ marginTop: tokens.spacingVerticalS }}>
                <MessageBarBody>
                  Filled in from the receipt. Check it before saving.
                  {!filledFrom.expense_date && ' No date was found on it.'}
                </MessageBarBody>
              </MessageBar>
            )}
            <form onSubmit={handleSubmit} className={styles.form}>
          <div className={styles.formGrid}>
            <div className={styles.field}>
              <Label htmlFor="category" required>Category</Label>
              <Dropdown
                id="category"
                className={styles.dropdown}
                value={categoryOptions.find(opt => opt.key === selectedCategory[0])?.text || ''}
                selectedOptions={selectedCategory}
                onOptionSelect={(_, data) => setSelectedCategory(data.selectedOptions)}
              >
                {categoryOptions.map(option => (
                  <Option key={option.key} value={option.key}>
                    {option.text}
                  </Option>
                ))}
              </Dropdown>
            </div>

            <div className={styles.field}>
              <Label htmlFor="amount" required>Amount ($)</Label>
              <Input
                id="amount"
                type="number"
                step="0.01"
                min="0"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
              />
            </div>

            <div className={styles.field}>
              <Label htmlFor="expenseDate" required>Date</Label>
              <Input
                id="expenseDate"
                type="date"
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                required
              />
            </div>

            <div className={styles.field}>
              <Label htmlFor="vendor">Vendor</Label>
              <Combobox
                id="vendor"
                placeholder="Type to search vendors..."
                value={vendorSearchQuery}
                onInput={(e) => {
                  setVendorSearchQuery(e.currentTarget.value);
                  if (!e.currentTarget.value) {
                    setSelectedVendorId(null);
                  }
                }}
                onOptionSelect={(_, data) => {
                  if (data.optionValue?.startsWith('create-new-')) {
                    handleCreateNewVendor();
                  } else if (data.optionValue) {
                    const vendor = filteredVendors.find(v => v.name === data.optionValue);
                    if (vendor) {
                      handleVendorSelect(vendor.id, vendor.name);
                    }
                  }
                }}
                freeform
              >
                {debouncedSearchQuery.length >= 2 && filteredVendors.length === 0 && (
                  <>
                    <Option key="no-results" text="No matching vendors found" disabled>
                      No matching vendors found
                    </Option>
                    <Option
                      key="create-new"
                      text={`Create new vendor named "${vendorSearchQuery}"`}
                      value={`create-new-${vendorSearchQuery}`}
                    >
                      Create new vendor named "{vendorSearchQuery}"
                    </Option>
                  </>
                )}
                {filteredVendors.map(vendor => (
                  <Option
                    key={vendor.id}
                    text={vendor.name}
                    value={vendor.name}
                  >
                    {vendor.name}
                  </Option>
                ))}
              </Combobox>
            </div>
          </div>

          {paymentAccounts.length > 0 && (
            <div className={styles.field}>
              <Label htmlFor="paidFrom">Paid from</Label>
              <Dropdown
                id="paidFrom"
                className={styles.dropdown}
                value={paidFromName}
                selectedOptions={[String(paidFromId ?? '')]}
                onOptionSelect={(_, data) => setChosenAccount(data.optionValue ? Number(data.optionValue) : null)}
              >
                <Option value="">Not recorded</Option>
                {paymentAccounts.map(account => (
                  <Option key={account.id} value={String(account.id)}>{account.name}</Option>
                ))}
              </Dropdown>
            </div>
          )}

          <div className={styles.field}>
            <Label htmlFor="description" required>Description</Label>
            <Input
              id="description"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              required
            />
          </div>

          <div className={styles.field}>
            <Label htmlFor="notes">Notes</Label>
            <Textarea
              id="notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={4}
            />
          </div>

          {/* Line Items Section */}
          <div className={styles.field}>
            <div className={styles.lineItemHeader}>
              <Label>Line Items</Label>
              <Button
                size="small"
                icon={<Add24Regular />}
                onClick={handleAddLineItem}
                type="button"
                style={{ width: '100%' }}
              >
                Add Line Item
              </Button>
            </div>

            {lineItems.length > 0 && (
              <Table className={styles.lineItemsTable}>
                <TableHeader>
                  <TableRow>
                    <TableHeaderCell>Description</TableHeaderCell>
                    <TableHeaderCell>Category</TableHeaderCell>
                    <TableHeaderCell>Quantity</TableHeaderCell>
                    <TableHeaderCell>Amount ($)</TableHeaderCell>
                    <TableHeaderCell></TableHeaderCell>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lineItems.map((item, index) => {
                    // Unit price is calculated automatically in handleLineItemChange
                    // when quantity or amount changes

                    return (
                      <TableRow key={index}>
                        <TableCell>
                          <Input
                            value={item.description}
                            onChange={(e) => handleLineItemChange(index, 'description', e.target.value)}
                            placeholder="Item description"
                            required
                          />
                        </TableCell>
                        <TableCell>
                          <Dropdown
                            className={styles.dropdown}
                            value={categoryOptions.find(opt => opt.key === item.category)?.text || ''}
                            selectedOptions={item.category ? [item.category] : []}
                            onOptionSelect={(_, data) => handleLineItemChange(index, 'category', data.selectedOptions[0])}
                          >
                            {categoryOptions.map(option => (
                              <Option key={option.key} value={option.key}>
                                {option.text}
                              </Option>
                            ))}
                          </Dropdown>
                        </TableCell>
                        <TableCell>
                          <Input
                            type="number"
                            step="0.01"
                            min="0"
                            value={item.quantity || ''}
                            onChange={(e) => handleLineItemChange(index, 'quantity', e.target.value)}
                            placeholder="Qty"
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            type="number"
                            step="0.01"
                            min="0"
                            value={item.amount}
                            onChange={(e) => handleLineItemChange(index, 'amount', e.target.value)}
                            placeholder="Total"
                            required
                          />
                        </TableCell>
                        <TableCell>
                          <Button
                            icon={<Delete24Regular />}
                            appearance="subtle"
                            onClick={() => handleRemoveLineItem(index)}
                            type="button"
                            aria-label="Delete line item"
                          />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </div>

          <div className={styles.actions}>
            <Button type="submit" appearance="primary" style={{ flex: 1, width: '100%' }}>
              {isEdit ? 'Update Expense' : 'Create Expense'}
            </Button>
            <Button type="button" onClick={() => navigate('/expenses')} style={{ flex: 1, width: '100%' }}>
              Cancel
            </Button>
          </div>
        </form>
        </Card>
        </>
      )}
    </div>
  );
};

// Wrapper component that fetches expense data when in edit mode
const ExpenseForm: React.FC<{ isEdit?: boolean }> = ({ isEdit = false }) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const review = useReceiptToReview();

  const { data: expense, isLoading, error } = useQuery({
    queryKey: ['expenses', id],
    queryFn: () => expensesApi.getById(parseInt(id!)).then(res => res.data),
    enabled: isEdit && !!id,
  });

  if (isEdit && isLoading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '400px' }}>
        <Spinner label="Loading expense..." />
      </div>
    );
  }

  if (isEdit && error) {
    return (
      <div style={{ padding: tokens.spacingVerticalXL, textAlign: 'center' }}>
        <Text size={500} weight="semibold">Error loading expense</Text>
        <div style={{ marginTop: tokens.spacingVerticalM }}>
          <Button onClick={() => navigate('/expenses')}>Back to Expenses</Button>
        </div>
      </div>
    );
  }

  if (isEdit && !expense) {
    return (
      <div style={{ padding: tokens.spacingVerticalXL, textAlign: 'center' }}>
        <Text size={500} weight="semibold">Expense not found</Text>
        <div style={{ marginTop: tokens.spacingVerticalM }}>
          <Button onClick={() => navigate('/expenses')}>Back to Expenses</Button>
        </div>
      </div>
    );
  }

  if (!isEdit && review.id !== null && !review.receipt) {
    return (
      <div style={{ padding: tokens.spacingVerticalXL, textAlign: 'center' }}>
        {review.isError
          ? <Text size={500} weight="semibold">Could not load that receipt</Text>
          : <Spinner label="Loading receipt..." />}
      </div>
    );
  }

  return (
    <ExpenseFormInner
      key={review.id ?? 'new'}
      expense={expense}
      isEdit={isEdit}
      reviewReceipt={isEdit ? undefined : review.receipt}
    />
  );
};

export default ExpenseForm;
