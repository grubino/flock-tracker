import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button, Card, Input, Label, MessageBar, MessageBarBody, Select, Spinner, Switch, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import { waveApi } from '../../services/api';
import type { ExpenseCategory, PaymentAccount, WaveSetup } from '../../types';
import { categoryName, problemText } from './shared';

const useStyles = makeStyles({
  stack: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: tokens.spacingHorizontalM },
  field: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalXXS, minWidth: '200px' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: tokens.spacingHorizontalM },
});

type AccountFields = Omit<PaymentAccount, 'id'>;

const NEW_ACCOUNT: AccountFields = {
  name: '', wave_account_id: null, imported_by_wave: true, is_default: false, is_active: true,
};

function AccountForm({ account, waveAccounts, busy, onSave }: {
  account: AccountFields | PaymentAccount;
  waveAccounts: WaveSetup['accounts'];
  busy: boolean;
  onSave: (account: AccountFields | PaymentAccount) => void;
}) {
  const styles = useStyles();
  const [draft, setDraft] = useState(account);
  const id = 'id' in account ? String(account.id) : 'new';
  const set = (patch: Partial<AccountFields>) => setDraft({ ...draft, ...patch });
  const label = draft.name || 'the new account';
  return (
    <Card>
      <div className={styles.row}>
        <div className={styles.field}>
          <Label htmlFor={`name-${id}`}>{id === 'new' ? 'New paying account' : 'Name'}</Label>
          <Input id={`name-${id}`} value={draft.name} onChange={e => set({ name: e.target.value })}
            placeholder="e.g. Personal card" />
        </div>
        <div className={styles.field}>
          <Label htmlFor={`wave-${id}`}>Account in Wave</Label>
          <Select id={`wave-${id}`} value={draft.wave_account_id ?? ''}
            onChange={(_, data) => set({ wave_account_id: data.value || null })}>
            <option value="">Not linked</option>
            {waveAccounts.filter(a => a.type !== 'EXPENSE' && a.type !== 'INCOME').map(a => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </Select>
        </div>
        <Switch label="Wave imports this account from the bank" checked={draft.imported_by_wave}
          aria-label={`Wave imports ${label} from the bank`}
          onChange={(_, data) => set({ imported_by_wave: data.checked })} />
        <Switch label="Default" checked={draft.is_default} aria-label={`${label} is the default`}
          onChange={(_, data) => set({ is_default: data.checked })} />
        {id !== 'new' && (
          <Switch label="In use" checked={draft.is_active} aria-label={`${label} is in use`}
            onChange={(_, data) => set({ is_active: data.checked })} />
        )}
        <Button appearance={id === 'new' ? 'primary' : 'secondary'} disabled={busy || !draft.name.trim()}
          onClick={() => onSave(draft)}>
          {id === 'new' ? 'Add account' : 'Save'}
        </Button>
      </div>
    </Card>
  );
}

export default function WaveSetupTab() {
  const styles = useStyles();
  const queryClient = useQueryClient();
  // Remounts the "new account" form once the account has been added
  const [added, setAdded] = useState(0);
  const setup = useQuery({
    queryKey: ['wave', 'setup'],
    queryFn: () => waveApi.setup().then(res => res.data),
    staleTime: 0,
    refetchInterval: query => (query.state.data?.sync.pending ? 3000 : false),
  });

  const change = useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    onSettled: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['wave'] }),
      queryClient.invalidateQueries({ queryKey: ['payment-accounts'] }),
    ]),
  });

  if (setup.isError) {
    return <MessageBar intent="error"><MessageBarBody>{problemText(setup.error)}</MessageBarBody></MessageBar>;
  }
  if (!setup.data) return <Spinner label="Loading…" />;
  const { accounts, categories, payment_accounts: paymentAccounts, sync } = setup.data;
  const expenseAccounts = accounts.filter(a => a.type === 'EXPENSE');

  const saveAccount = (account: AccountFields | PaymentAccount) => change.mutate(async () => {
    if ('id' in account) await waveApi.updateAccount(account);
    else {
      await waveApi.addAccount(account);
      setAdded(n => n + 1);
    }
  });

  return (
    <div className={styles.stack}>
      {change.isError && (
        <MessageBar intent="error"><MessageBarBody>{problemText(change.error)}</MessageBarBody></MessageBar>
      )}
      <div className={styles.row}>
        <Button disabled={sync.pending} onClick={() => change.mutate(() => waveApi.refresh())}>
          {sync.pending ? 'Reading from Wave…' : 'Refresh from Wave'}
        </Button>
        <Text size={200}>{accounts.length} Wave accounts known</Text>
      </div>
      {sync.error && (
        <MessageBar intent="warning">
          <MessageBarBody>The last refresh failed: {sync.error}</MessageBarBody>
        </MessageBar>
      )}

      <Text size={500} weight="semibold">Paying accounts</Text>
      <Text size={200}>
        Turn "Wave imports this account" off only for accounts whose transactions do not reach Wave by
        themselves. Expenses from those can be sent.
      </Text>
      {paymentAccounts.map(account => (
        <AccountForm key={`${account.id}-${JSON.stringify(account)}`} account={account} waveAccounts={accounts}
          busy={change.isPending} onSave={saveAccount} />
      ))}
      <AccountForm key={`new-${added}`} account={NEW_ACCOUNT} waveAccounts={accounts}
        busy={change.isPending} onSave={saveAccount} />

      <Text size={500} weight="semibold">Categories</Text>
      <div className={styles.grid}>
        {(Object.keys(categories) as ExpenseCategory[]).map(category => (
          <div key={category} className={styles.field}>
            <Label htmlFor={`category-${category}`}>{categoryName(category)}</Label>
            <Select id={`category-${category}`} value={categories[category] ?? ''}
              onChange={(_, data) => change.mutate(() => waveApi.setCategory(category, data.value || null))}>
              <option value="">Not chosen</option>
              {expenseAccounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </div>
        ))}
      </div>
    </div>
  );
}
