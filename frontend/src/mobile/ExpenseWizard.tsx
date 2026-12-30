import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera24Regular, Document24Regular } from '@fluentui/react-icons';
import api, { expensesApi, receiptsApi, vendorsApi } from '../services/api';
import { ExpenseCategory } from '../types';
import type { Expense, ExpenseCreateRequest, ExpenseLineItemCreate } from '../types';
import StatusScreen from './StatusScreen';
import Wizard, { type Step } from './Wizard';
import { errorText, friendlyDate, localDate, sendOrQueue, titleCase, useExit } from './helpers';
import { BigButton, Choice, Choices, DateChoice, DoneScreen, Field, FileButton, Loading, Message } from './ui';
import { RECEIPT_UPLOADS_ENABLED } from '../lib/features';

const CATEGORIES = Object.values(ExpenseCategory);
const AMOUNT = /^\d+(\.\d{1,2})?$/;
const cleanAmount = (value: string) => value.replace(/[$,\s]/g, '');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

interface ReadResult {
  amount?: string | number;
  vendor_name?: string;
  expense_date?: string;
  line_items?: Array<{ description: string; amount: string | number }>;
}

/** Runs OCR and then expense extraction on an uploaded receipt. */
async function readReceipt(receiptId: number, cancelled: () => boolean): Promise<ReadResult> {
  const started = (await receiptsApi.process(receiptId, 'got-ocr')).data;
  if (started.status === 'processing' && started.task_id) {
    for (let attempt = 0; ; attempt += 1) {
      await sleep(2000);
      if (cancelled()) throw new Error('cancelled');
      const task = (await receiptsApi.getTaskStatus(started.task_id)).data;
      if (task.status === 'completed') break;
      if (task.status === 'failed' || attempt >= 150) throw new Error('could not read');
    }
  }
  const extracted = (await receiptsApi.extractExpense(receiptId)).data;
  if (extracted.status !== 'success' || !extracted.expense_data) throw new Error('could not read');
  return extracted.expense_data as ReadResult;
}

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

  if (isEdit && !existing.data) return <StatusScreen error={existing.isError} />;
  return <ExpenseSteps key={`${id}-${run}`} expense={existing.data} onAgain={() => setRun(n => n + 1)} />;
}

function ExpenseSteps({ expense, onAgain }: { expense?: Expense; onAgain: () => void }) {
  const queryClient = useQueryClient();
  const exit = useExit('/expenses');

  const [receiptId, setReceiptId] = useState<number | null>(expense?.receipt_id ?? null);
  const [receiptState, setReceiptState] = useState<'idle' | 'sending' | 'reading'>('idle');
  const [receiptProblem, setReceiptProblem] = useState('');
  const [amount, setAmount] = useState(expense?.amount != null ? String(expense.amount) : '');
  const [category, setCategory] = useState<ExpenseCategory | null>(expense?.category ?? null);
  const [description, setDescription] = useState(expense?.description ?? '');
  const [vendor, setVendor] = useState<{ id: number; name: string } | null>(
    expense?.vendor ? { id: expense.vendor.id, name: expense.vendor.name } : null,
  );
  const [vendorSearch, setVendorSearch] = useState('');
  // A shop named on the receipt that is not in the list yet
  const [readVendor, setReadVendor] = useState('');
  const [date, setDate] = useState(expense?.expense_date.slice(0, 10) ?? localDate());
  const [notes, setNotes] = useState(expense?.notes ?? '');
  const [items, setItems] = useState<ExpenseLineItemCreate[]>(expense?.line_items ?? []);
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
      const total = cleanAmount(String(result.amount ?? ''));
      if (total && !Number.isNaN(Number(total))) setAmount(Number(total).toFixed(2));
      if (/^\d{4}-\d{2}-\d{2}/.test(result.expense_date ?? '')) setDate(result.expense_date!.slice(0, 10));
      const lines = (result.line_items ?? []).map(i => ({ description: i.description, amount: String(i.amount) }));
      if (lines.length > 0) {
        setItems(lines);
        setDescription(lines.length === 1 ? lines[0].description : 'Multiple items');
      }
      if (result.vendor_name) {
        const name = result.vendor_name;
        const found = (await vendorsApi.getAll({ search: name })).data
          .find(v => v.name.toLowerCase() === name.toLowerCase());
        if (cancelled()) return;
        if (found) setVendor({ id: found.id, name: found.name });
        else {
          setVendorSearch(name);
          setReadVendor(name);
        }
      }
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
        {!expense && <BigButton onClick={onAgain}>Add another</BigButton>}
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
      name={expense ? 'Edit expense' : 'Add expense'}
      steps={steps}
      startAtReview={!!expense}
      saveLabel={expense ? 'Save changes' : 'Save expense'}
      onSave={() => save.mutate()}
      saving={save.isPending}
      error={save.isError ? errorText(save.error) : null}
      dirty={dirty}
      onExit={exit}
      reviewExtra={receiptId !== null && <ReceiptPhoto receiptId={receiptId} />}
    />
  );
}
