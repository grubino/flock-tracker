import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera24Regular, Document24Regular } from '@fluentui/react-icons';
import api, { expensesApi, receiptsApi, vendorsApi } from '../services/api';
import { ExpenseCategory } from '../types';
import type { Expense, ExpenseCreateRequest, ExpenseLineItemCreate, Receipt } from '../types';
import { findVendor, readReceipt, readingLineItems, storedReading, useReceiptToReview } from '../services/receiptReading';
import StatusScreen from './StatusScreen';
import Wizard, { type Step } from './Wizard';
import { errorText, friendlyDate, localDate, sendOrQueue, titleCase, useExit } from './helpers';
import { BigButton, Choice, Choices, DateChoice, DoneScreen, Field, FileButton, Loading, Message } from './ui';
import { RECEIPT_UPLOADS_ENABLED } from '../lib/features';
import { usePaymentAccounts } from '../services/paymentAccounts';

const CATEGORIES = Object.values(ExpenseCategory);
const AMOUNT = /^\d+(\.\d{1,2})?$/;
const cleanAmount = (value: string) => value.replace(/[$,\s]/g, '');

/** Kept out of the query cache, which is persisted to storage and cannot hold a Blob. */
function ReceiptPhoto({ receiptId }: { receiptId: number }) {
  const [url, setUrl] = useState('');

  useEffect(() => {
    let objectUrl = '';
    let gone = false;
    api.get<Blob>(`/api/receipts/${receiptId}/image`, { responseType: 'blob' })
      .then(res => {
        if (gone || !res.data.type.startsWith('image/')) return;
        objectUrl = URL.createObjectURL(res.data);
        setUrl(objectUrl);
      })
      .catch(() => { /* the "Receipt: Attached" row still says there is one */ });
    return () => {
      gone = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [receiptId]);

  return url ? <img className="m-photo" src={url} alt="Receipt" /> : null;
}

export default function ExpenseWizard({ isEdit = false }: { isEdit?: boolean }) {
  const { id } = useParams<{ id: string }>();
  const [run, setRun] = useState(0);
  const existing = useQuery({
    queryKey: ['expenses', id],
    queryFn: () => expensesApi.getById(Number(id)).then(res => res.data),
    enabled: isEdit,
  });
  const review = useReceiptToReview();

  if (isEdit && !existing.data) return <StatusScreen error={existing.isError} />;
  if (!isEdit && review.id !== null && !review.receipt) return <StatusScreen error={review.isError} />;
  return (
    <ExpenseSteps
      key={`${id}-${review.id}-${run}`}
      expense={existing.data}
      reviewReceipt={isEdit ? undefined : review.receipt}
      onAgain={() => setRun(n => n + 1)}
    />
  );
}

interface ExpenseStepsProps {
  expense?: Expense;
  /** A receipt that has already been read, to be checked and saved */
  reviewReceipt?: Receipt;
  onAgain: () => void;
}

function ExpenseSteps({ expense, reviewReceipt, onAgain }: ExpenseStepsProps) {
  const queryClient = useQueryClient();
  const exit = useExit('/expenses');
  const reading = reviewReceipt ? storedReading(reviewReceipt) : null;

  const [receiptId, setReceiptId] = useState<number | null>(expense?.receipt_id ?? reviewReceipt?.id ?? null);
  const [receiptState, setReceiptState] = useState<'idle' | 'sending' | 'reading'>('idle');
  const [receiptProblem, setReceiptProblem] = useState('');
  const [amount, setAmount] = useState(expense?.amount != null ? String(expense.amount) : reading?.amount ?? '');
  const [category, setCategory] = useState<ExpenseCategory | null>(expense?.category ?? reading?.category ?? null);
  const [description, setDescription] = useState(expense?.description ?? reading?.description ?? '');
  const [vendor, setVendor] = useState<{ id: number; name: string } | null>(
    expense?.vendor ? { id: expense.vendor.id, name: expense.vendor.name } : null,
  );
  const [vendorSearch, setVendorSearch] = useState('');
  // A shop named on the receipt that is not in the list yet
  const [readVendor, setReadVendor] = useState('');
  const [date, setDate] = useState(expense?.expense_date.slice(0, 10) ?? reading?.expense_date ?? localDate());
  const [notes, setNotes] = useState(expense?.notes ?? reading?.notes ?? '');
  const [items, setItems] = useState<ExpenseLineItemCreate[]>(
    expense?.line_items ?? (reading ? readingLineItems(reading) : []),
  );
  // undefined: not chosen here, so a new expense takes the default account
  const [chosenAccount, setChosenAccount] = useState<number | null | undefined>(
    expense ? expense.payment_account_id ?? null : undefined,
  );
  const paymentAccounts = usePaymentAccounts();
  const paidFromId = chosenAccount === undefined
    ? paymentAccounts.find(a => a.is_default)?.id ?? null
    : chosenAccount;
  const [dirty, setDirty] = useState(false);

  // Bumped to abandon a receipt that is still being sent or read
  const attempt = useRef(0);
  useEffect(() => () => { attempt.current += 1; }, []);

  const change = <T,>(setter: (value: T) => void) => (value: T) => {
    setDirty(true);
    setter(value);
  };

  const search = vendorSearch.trim();
  const vendors = useQuery({
    queryKey: ['vendors', { search }],
    queryFn: () => vendorsApi.getAll({ search: search.length >= 2 ? search : undefined }).then(r => r.data),
  });
  const matches = (vendors.data ?? []).filter(v => v.name.toLowerCase().includes(search.toLowerCase()));

  const addVendor = useMutation({
    mutationFn: (name: string) => vendorsApi.create({ name }).then(r => r.data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['vendors'] }),
  });

  /** Selects the shop named on a receipt, or offers to add it. */
  const takeVendorName = async (name: string, cancelled: () => boolean = () => false) => {
    const found = await findVendor(name).catch(() => undefined);
    if (cancelled()) return;
    if (found) setVendor({ id: found.id, name: found.name });
    else {
      setVendorSearch(name);
      setReadVendor(name);
    }
  };
  const readVendorName = reading?.vendor_name;
  useEffect(() => {
    if (readVendorName) void takeVendorName(readVendorName);
  }, [readVendorName]);

  const handleReceipt = async (file: File, finish: () => void) => {
    const mine = ++attempt.current;
    const cancelled = () => attempt.current !== mine;
    setDirty(true);
    setReceiptProblem('');
    setReceiptState('sending');
    let id: number;
    try {
      id = (await receiptsApi.upload(file)).data.id;
    } catch {
      if (cancelled()) return;
      setReceiptState('idle');
      setReceiptProblem('The receipt could not be sent. Try again, or carry on without it.');
      return;
    }
    if (cancelled()) return;
    setReceiptId(id);
    setReceiptState('reading');
    try {
      const result = await readReceipt(id, cancelled);
      if (cancelled()) return;
      if (result.amount) setAmount(result.amount);
      if (result.expense_date) setDate(result.expense_date);
      if (result.description) setDescription(result.description);
      if (result.notes) setNotes(result.notes);
      setCategory(result.category);
      if (result.line_items.length > 0) setItems(readingLineItems(result));
      if (result.vendor_name) await takeVendorName(result.vendor_name, cancelled);
      if (cancelled()) return;
      setReceiptState('idle');
      finish();
    } catch {
      if (cancelled()) return;
      setReceiptState('idle');
      setReceiptProblem('The receipt is attached, but it could not be read. Type the details in.');
    }
  };

  const setItem = (index: number, patch: Partial<ExpenseLineItemCreate>) => {
    const next = items.map((item, i) => {
      if (i !== index) return item;
      const merged = { ...item, ...patch };
      const quantity = parseFloat(merged.quantity ?? '0');
      if (patch.amount !== undefined && quantity > 0) {
        merged.unit_price = (parseFloat(merged.amount || '0') / quantity).toFixed(2);
      }
      return merged;
    });
    replaceItems(next);
  };

  const replaceItems = (next: ExpenseLineItemCreate[]) => {
    change(setItems)(next);
    if (next.length > 0) {
      setAmount(next.reduce((sum, i) => sum + (parseFloat(i.amount) || 0), 0).toFixed(2));
    }
  };

  const save = useMutation({
    networkMode: 'always',
    mutationFn: () => {
      const data: ExpenseCreateRequest = {
        category: category!,
        amount: cleanAmount(amount),
        description: description.trim(),
        notes: notes || undefined,
        vendor_id: vendor?.id,
        receipt_id: receiptId ?? undefined,
        payment_account_id: paymentAccounts.length > 0 ? paidFromId : undefined,
        expense_date: new Date(date).toISOString(),
        // An empty list on edit means "remove all items"
        line_items: expense || items.length > 0 ? items : undefined,
      };
      return sendOrQueue(expense ? expensesApi.update(expense.id, data) : expensesApi.create(data));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['expenses'] }),
  });

  if (save.isSuccess) {
    return (
      <DoneScreen title="Expense saved" queued={save.data.queued} onClose={exit}>
        {!expense && !reviewReceipt && <BigButton onClick={onAgain}>Add another</BigButton>}
        <BigButton variant="primary" onClick={exit}>Done</BigButton>
      </DoneScreen>
    );
  }

  const amountValid = AMOUNT.test(cleanAmount(amount));
  const steps: Step[] = [];

  if (!expense && RECEIPT_UPLOADS_ENABLED) {
    steps.push({
      id: 'receipt',
      title: 'Got a receipt?',
      blank: receiptId === null,
      // While a receipt is in flight the only ways on are the buttons in the step itself
      complete: receiptState === 'idle',
      summary: { label: 'Receipt', value: receiptId ? 'Attached' : 'None' },
      content: nav => receiptState !== 'idle' ? (
        <>
          <Loading label={receiptState === 'sending' ? 'Sending the receipt…' : 'Reading the receipt…'} />
          <BigButton
            onClick={() => {
              attempt.current += 1;
              setReceiptState('idle');
              nav.advance();
            }}
          >
            Type it in myself
          </BigButton>
        </>
      ) : (
        <>
          {receiptProblem && <Message kind="warning">{receiptProblem}</Message>}
          {receiptId !== null && <Message>Receipt attached.</Message>}
          <FileButton label="Take a photo" accept="image/*" capture variant="primary"
            icon={<Camera24Regular />} onFile={file => handleReceipt(file, nav.finish)} />
          <FileButton label="Choose a file" accept="image/jpeg,image/png,application/pdf"
            icon={<Document24Regular />} onFile={file => handleReceipt(file, nav.finish)} />
        </>
      ),
    });
  }

  const paidFromStep: Step = {
    id: 'paid',
    title: 'Paid from?',
    autoAdvance: true,
    blank: paidFromId === null,
    summary: {
      label: 'Paid from',
      value: paidFromId === null
        ? 'Not recorded'
        : paymentAccounts.find(a => a.id === paidFromId)?.name ?? 'An account no longer in use',
    },
    content: nav => (
      <Choices>
        {paymentAccounts.map(account => (
          <Choice key={account.id} title={account.name} selected={paidFromId === account.id}
            onClick={() => { change(setChosenAccount)(account.id); nav.advance(); }} />
        ))}
        <Choice title="Not recorded" selected={paidFromId === null}
          onClick={() => { change(setChosenAccount)(null); nav.advance(); }} />
      </Choices>
    ),
  };

  steps.push(
    {
      id: 'amount',
      title: 'How much?',
      complete: amountValid,
      summary: { label: 'Amount', value: `$${amount}` },
      content: nav => (
        <Field label="Amount ($)" inputMode="decimal" value={amount} onChange={change(setAmount)} onEnter={nav.advance}
          error={amount && !amountValid ? 'Enter a number, like 24.50' : undefined} />
      ),
    },
    {
      id: 'category',
      title: 'What kind of cost?',
      complete: category !== null,
      autoAdvance: true,
      summary: { label: 'Category', value: category ? titleCase(category) : '' },
      content: nav => (
        <Choices columns={2}>
          {CATEGORIES.map(c => (
            <Choice key={c} title={titleCase(c)} selected={category === c}
              onClick={() => { change(setCategory)(c); nav.advance(); }} />
          ))}
        </Choices>
      ),
    },
    {
      id: 'description',
      title: 'What was it?',
      complete: description.trim() !== '',
      summary: { label: 'Description', value: description },
      content: nav => (
        <Field label="Description" value={description} placeholder="e.g. Layer pellets"
          onChange={change(setDescription)} onEnter={nav.advance} />
      ),
    },
    {
      id: 'vendor',
      title: 'Which shop?',
      blank: vendor === null,
      summary: { label: 'Shop', value: vendor?.name ?? (readVendor ? `None (receipt says ${readVendor})` : 'None') },
      content: nav => {
        const pick = (next: { id: number; name: string } | null) => {
          setReadVendor('');
          change(setVendor)(next);
          nav.advance();
        };
        const exact = matches.some(v => v.name.toLowerCase() === search.toLowerCase());
        return (
          <>
            <Field label="Search shops" type="search" value={vendorSearch} onChange={setVendorSearch} />
            {addVendor.isError && <Message kind="error">{errorText(addVendor.error)}</Message>}
            <Choices>
              {search && !exact && (
                <Choice
                  title={addVendor.isPending ? 'Adding…' : `Add "${search}"`}
                  subtitle="New shop"
                  onClick={() => {
                    if (!addVendor.isPending) {
                      addVendor.mutate(search, { onSuccess: v => pick({ id: v.id, name: v.name }) });
                    }
                  }}
                />
              )}
              <Choice title="No shop" selected={vendor === null} onClick={() => pick(null)} />
              {matches.map(v => (
                <Choice key={v.id} title={v.name} selected={vendor?.id === v.id}
                  onClick={() => pick({ id: v.id, name: v.name })} />
              ))}
            </Choices>
          </>
        );
      },
    },
    ...(paymentAccounts.length > 0 ? [paidFromStep] : []),
    {
      id: 'date',
      title: 'When?',
      complete: date !== '',
      summary: { label: 'Date', value: friendlyDate(date) },
      content: nav => <DateChoice value={date} onChange={change(setDate)} onPicked={nav.advance} />,
    },
    {
      id: 'items',
      title: 'Items on the receipt',
      hint: 'The total follows the items.',
      reviewOnly: true,
      complete: items.every(i => i.description.trim() !== '' && AMOUNT.test(cleanAmount(i.amount))),
      summary: { label: 'Items', value: items.length ? `${items.length} listed` : 'None' },
      content: () => (
        <>
          {items.map((item, i) => (
            <div key={i} className="m-card">
              <Field label={`Item ${i + 1}`} value={item.description} onChange={v => setItem(i, { description: v })} />
              <Field label="Amount ($)" inputMode="decimal" value={String(item.amount)} onChange={v => setItem(i, { amount: v })} />
              <BigButton variant="danger" onClick={() => replaceItems(items.filter((_, j) => j !== i))}>
                Remove item {i + 1}
              </BigButton>
            </div>
          ))}
          <BigButton onClick={() => replaceItems([...items, { description: '', amount: '0', category: category ?? undefined }])}>
            Add an item
          </BigButton>
        </>
      ),
    },
    {
      id: 'notes',
      title: 'Notes',
      reviewOnly: true,
      summary: { label: 'Notes', value: notes || 'None' },
      content: () => <Field label="Notes" multiline value={notes} onChange={change(setNotes)} />,
    },
  );

  return (
    <Wizard
      name={expense ? 'Edit expense' : reading ? 'Check the receipt' : 'Add expense'}
      steps={steps}
      startAtReview={!!expense || !!reading}
      saveLabel={expense ? 'Save changes' : 'Save expense'}
      onSave={() => save.mutate()}
      saving={save.isPending}
      error={save.isError ? errorText(save.error) : null}
      dirty={dirty}
      onExit={exit}
      reviewExtra={(
        <>
          {reading && !reading.expense_date && (
            <Message kind="warning">No date was found on the receipt. Check the date.</Message>
          )}
          {receiptId !== null && <ReceiptPhoto receiptId={receiptId} />}
        </>
      )}
    />
  );
}
