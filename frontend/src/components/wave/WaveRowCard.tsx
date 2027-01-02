import type { ReactNode } from 'react';
import { Card, Text, makeStyles, tokens } from '@fluentui/react-components';
import type { WaveRow } from '../../types';
import { categoryName, day, money } from './shared';

const useStyles = makeStyles({
  card: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalXS },
  head: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalM },
  title: { flex: 1, minWidth: 0, overflowWrap: 'anywhere' },
  quiet: { color: tokens.colorNeutralForeground3 },
  actions: { display: 'flex', flexWrap: 'wrap', gap: tokens.spacingHorizontalS },
});

/** One expense as Wave will see it, or saw it. */
export default function WaveRowCard({ row, select, children, actions }: {
  row: WaveRow;
  /** A checkbox, on the rows that can be sent */
  select?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const styles = useStyles();
  return (
    <Card className={styles.card}>
      <div className={styles.head}>
        {select}
        <div className={styles.title}>
          <Text weight="semibold" block>{row.description}</Text>
          <Text size={200} className={styles.quiet}>
            {day(row.date)}{row.paid_from ? ` · ${row.paid_from}` : ''}
          </Text>
        </div>
        <Text weight="semibold">{money(row.amount)}</Text>
      </div>
      {row.lines.map((line, i) => (
        <Text key={i} size={200} className={styles.quiet}>
          {line.category ? categoryName(line.category) : 'Item'}
          {line.wave_category ? ` → ${line.wave_category}` : ''}: {money(line.amount)}
        </Text>
      ))}
      {children}
      {actions && <div className={styles.actions}>{actions}</div>}
    </Card>
  );
}
