import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  Button, Checkbox, MessageBar, MessageBarBody, Spinner, Tab, TabList, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import { waveApi } from '../../services/api';
import type { WaveOverview, WaveRow } from '../../types';
import WaveRowCard from './WaveRowCard';
import WaveSetupTab from './WaveSetupTab';
import { day, money, problemText } from './shared';

type TabName = 'send' | 'match' | 'attention' | 'done' | 'setup';

const useStyles = makeStyles({
  page: { maxWidth: '900px', margin: '0 auto', padding: tokens.spacingVerticalXL },
  stack: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM, marginTop: tokens.spacingVerticalL },
  bar: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: tokens.spacingHorizontalM },
});

const rowKey = (row: WaveRow) => (row.record_id !== null ? `r${row.record_id}` : `e${row.expense_id}`);

export default function WavePage() {
  const styles = useStyles();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<TabName>('send');
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [refused, setRefused] = useState<string[]>([]);

  const overview = useQuery({
    queryKey: ['wave', 'overview'],
    queryFn: () => waveApi.overview().then(res => res.data),
    staleTime: 0,
    refetchOnMount: 'always',
    // While the worker has something to do
    refetchInterval: query => (query.state.data?.sending.length ? 3000 : false),
  });

  const act = useMutation({
    mutationFn: (work: () => Promise<unknown>) => work(),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['wave'] }),
  });

  const data: WaveOverview | undefined = overview.data;
  const toSend = data?.to_send ?? [];
  const chosen = toSend.filter(row => ticked.has(row.expense_id!));

  const send = (rows: WaveRow[]) => {
    const total = rows.reduce((sum, row) => sum + parseFloat(row.amount), 0);
    const what = rows.length === 1 ? '1 expense' : `${rows.length} expenses`;
    if (!window.confirm(`Send ${what} (${money(total.toFixed(2))}) to Wave? ` +
      'They cannot be changed or removed from here afterwards.')) return;
    setRefused([]);
    act.mutate(async () => {
      const result = await waveApi.send(rows.map(row => ({ expense_id: row.expense_id!, fingerprint: row.fingerprint! })));
      setRefused(result.data.refused.map(item => {
        const row = rows.find(r => r.expense_id === item.expense_id);
        return `${row?.description ?? 'An expense'}: ${item.reason}`;
      }));
      setTicked(new Set());
    });
  };

  const button = (label: string, work: () => Promise<unknown>, primary = false) => (
    <Button size="small" appearance={primary ? 'primary' : 'secondary'} disabled={act.isPending}
      onClick={() => act.mutate(work)}>
      {label}
    </Button>
  );

  const editLink = (row: WaveRow) => row.expense_id !== null && (
    <Link to={`/expenses/${row.expense_id}/edit`}>Edit expense</Link>
  );

  const alreadyThere = (row: WaveRow, label = 'Already in Wave') =>
    button(label, () => waveApi.markDone(row.expense_id!));

  const attention = (row: WaveRow) => {
    const record = row.record_id!;
    switch (row.kind) {
      case 'incomplete':
        return (
          <WaveRowCard key={rowKey(row)} row={row} actions={<>{editLink(row)}{alreadyThere(row)}</>}>
            {row.problems.map(problem => <Text key={problem} weight="semibold">{problem}</Text>)}
          </WaveRowCard>
        );
      case 'failed':
        return (
          <WaveRowCard key={rowKey(row)} row={row} actions={<>
            {row.problems.length === 0 && (
              <Button size="small" appearance="primary" disabled={act.isPending} onClick={() => send([row])}>
                Send again
              </Button>
            )}
            {editLink(row)}{alreadyThere(row)}
          </>}>
            <Text weight="semibold">Wave did not take it: {row.error}</Text>
            {row.problems.map(problem => <Text key={problem}>{problem}</Text>)}
          </WaveRowCard>
        );
      case 'unknown':
        return (
          <WaveRowCard key={rowKey(row)} row={row} actions={<>
            {button('Send again', () => waveApi.resend(record), true)}
            {row.expense_id !== null
              ? alreadyThere(row, 'It is in Wave')
              : <>
                {button('It is in Wave', () => waveApi.confirmSent(record))}
                {button('It is not, forget it', () => waveApi.undo(record))}
              </>}
          </>}>
            <Text weight="semibold">No reply came back, so Wave may or may not have it.</Text>
            <Text size={200}>Sending again is safe: Wave refuses a repeat. {row.error}</Text>
          </WaveRowCard>
        );
      case 'changed':
        return (
          <WaveRowCard key={rowKey(row)} row={row}
            actions={button('I have fixed it in Wave', () => waveApi.acknowledge(record))}>
            <Text weight="semibold">
              Changed since it went to Wave, where it is {money(row.sent!.amount)} on {day(row.sent!.date)}.
              Make the same change there.
            </Text>
          </WaveRowCard>
        );
      default:
        return (
          <WaveRowCard key={rowKey(row)} row={row}
            actions={button('I have removed it from Wave', () => waveApi.acknowledge(record))}>
            <Text weight="semibold">Deleted here, but still in Wave. Delete it there too.</Text>
          </WaveRowCard>
        );
    }
  };

  const count = (rows?: WaveRow[]) => (rows?.length ? ` (${rows.length})` : '');

  return (
    <div className={styles.page}>
      <Text size={800} weight="semibold" block>Wave</Text>
      <TabList selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as TabName)}>
        <Tab value="send">To send{count(data?.to_send)}</Tab>
        <Tab value="match">Match in Wave{count(data?.match)}</Tab>
        <Tab value="attention">Needs attention{count(data?.attention)}</Tab>
        <Tab value="done">Done</Tab>
        <Tab value="setup">Setup</Tab>
      </TabList>

      <div className={styles.stack}>
        {tab === 'setup' ? <WaveSetupTab /> : (
          <>
            {overview.isError && (
              <MessageBar intent="error"><MessageBarBody>{problemText(overview.error)}</MessageBarBody></MessageBar>
            )}
            {act.isError && (
              <MessageBar intent="error"><MessageBarBody>{problemText(act.error)}</MessageBarBody></MessageBar>
            )}
            {refused.map(reason => (
              <MessageBar key={reason} intent="warning"><MessageBarBody>Not sent. {reason}</MessageBarBody></MessageBar>
            ))}
            {data && !data.start_date && (
              <MessageBar intent="warning">
                <MessageBarBody>Nothing is listed until WAVE_START_DATE is set on the server.</MessageBarBody>
              </MessageBar>
            )}
            {!data && !overview.isError && <Spinner label="Loading…" />}
          </>
        )}

        {data && tab === 'send' && (
          <>
            <Text size={200}>Paid from accounts Wave does not see. Check the split, then send.</Text>
            {toSend.length === 0 && <Text>Nothing to send.</Text>}
            {toSend.length > 0 && (
              <div className={styles.bar}>
                <Checkbox label="All" checked={chosen.length === toSend.length}
                  onChange={(_, d) => setTicked(new Set(d.checked ? toSend.map(r => r.expense_id!) : []))} />
                <Button appearance="primary" disabled={act.isPending || chosen.length === 0}
                  onClick={() => send(chosen)}>
                  Send {chosen.length || ''} to Wave
                </Button>
              </div>
            )}
            {toSend.map(row => (
              <WaveRowCard key={rowKey(row)} row={row}
                actions={<>{editLink(row)}{alreadyThere(row)}</>}
                select={
                  <Checkbox aria-label={`Send ${row.description}`} checked={ticked.has(row.expense_id!)}
                    onChange={(_, d) => {
                      const next = new Set(ticked);
                      if (d.checked) next.add(row.expense_id!);
                      else next.delete(row.expense_id!);
                      setTicked(next);
                    }} />
                } />
            ))}
            {data.sending.length > 0 && (
              <>
                <Spinner size="tiny" label="Waiting to be sent. If it stays here, check that the Wave worker is running." />
                {data.sending.map(row => (
                  <WaveRowCard key={rowKey(row)} row={row}
                    actions={row.state === 'queued' && button('Cancel', () => waveApi.undo(row.record_id!))} />
                ))}
              </>
            )}
          </>
        )}

        {data && tab === 'match' && (
          <>
            <Text size={200}>
              Wave already gets these from the bank. Find each there, give it these categories, then tick it off.
            </Text>
            {data.match.length === 0 && <Text>Nothing to match.</Text>}
            {data.match.map(row => (
              <WaveRowCard key={rowKey(row)} row={row}
                actions={<>{alreadyThere(row, 'Done in Wave')}{editLink(row)}</>} />
            ))}
          </>
        )}

        {data && tab === 'attention' && (
          <>
            {data.attention.length === 0 && <Text>Nothing needs attention.</Text>}
            {data.attention.map(attention)}
          </>
        )}

        {data && tab === 'done' && (
          <>
            <Text size={200}>{data.done_count} done. The latest are shown.</Text>
            {data.done.map(row => (
              <WaveRowCard key={rowKey(row)} row={row}
                actions={row.state === 'done_in_wave' && button('Undo', () => waveApi.undo(row.record_id!))}>
                <Text size={200}>{row.state === 'sent' ? 'Sent from here' : 'Ticked off by hand'}</Text>
              </WaveRowCard>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
