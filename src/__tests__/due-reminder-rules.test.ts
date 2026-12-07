import { describe, it, expect } from 'vitest';
import {
  DEFAULT_DAYS_BEFORE,
  buildDueItems,
  projectRecurringBills,
  renderEmail,
} from '../../supabase/functions/due-reminders/rules.ts';
import type { BillRow, CardRow } from '../../supabase/functions/due-reminders/rules.ts';

const makeBill = (overrides: Partial<BillRow> = {}): BillRow => ({
  id: 'b1',
  user_id: 'u1',
  category_id: 'cat-1',
  amount: 100,
  due_date: '2025-01-10',
  reference_month: '2025-01',
  is_recurring: false,
  status: 'pending',
  ...overrides,
});

const makeCard = (overrides: Partial<CardRow> = {}): CardRow => ({
  id: 'c1',
  user_id: 'u1',
  name: 'Nubank',
  due_date: '2025-01-12',
  invoice_amount: 500,
  status: 'open',
  ...overrides,
});

const categories = new Map([['cat-1', 'Luz']]);

describe('projectRecurringBills (edge function)', () => {
  it('projects one occurrence per category+amount', () => {
    const bills = [
      makeBill({ id: 'a', is_recurring: true, reference_month: '2025-01', due_date: '2025-01-10' }),
      makeBill({ id: 'b', is_recurring: true, reference_month: '2025-02', due_date: '2025-02-10' }),
    ];

    const projected = projectRecurringBills(bills, '2025-06');

    expect(projected).toHaveLength(1);
    expect(projected[0].id).toBe('recurring-a-2025-06');
    expect(projected[0].due_date).toBe('2025-06-10');
  });

  it('does not project when the month already has the recurring bill', () => {
    const bills = [
      makeBill({ id: 'a', is_recurring: true, reference_month: '2025-01', due_date: '2025-01-10' }),
      makeBill({ id: 'b', is_recurring: true, reference_month: '2025-06', due_date: '2025-06-10' }),
    ];

    expect(projectRecurringBills(bills, '2025-06')).toHaveLength(0);
  });

  it('ignores non-recurring bills and months before the reference month', () => {
    const nonRecurring = makeBill({ id: 'a', is_recurring: false, reference_month: '2025-01' });
    const future = makeBill({ id: 'b', is_recurring: true, reference_month: '2025-06' });

    expect(projectRecurringBills([nonRecurring], '2025-07')).toHaveLength(0);
    expect(projectRecurringBills([future], '2025-05')).toHaveLength(0);
  });

  it('rewrites id and clamps day 31 to the month length', () => {
    const bills = [
      makeBill({ id: 'a', is_recurring: true, due_date: '2025-01-31', reference_month: '2025-01' }),
    ];

    const [projected] = projectRecurringBills(bills, '2025-02');

    expect(projected.id).toBe('recurring-a-2025-02');
    expect(projected.due_date).toBe('2025-02-28');
  });
});

describe('buildDueItems', () => {
  const today = '2025-01-10';

  it('includes pending bills overdue or inside the window, skipping paid ones', () => {
    const bills = [
      makeBill({ id: 'late', due_date: '2025-01-09' }),
      makeBill({ id: 'soon', due_date: '2025-01-13' }),
      makeBill({ id: 'later', due_date: '2025-01-14' }),
      makeBill({ id: 'paid', status: 'paid', due_date: '2025-01-09' }),
    ];

    const items = buildDueItems(bills, [], categories, today, DEFAULT_DAYS_BEFORE);

    expect(items.map((item) => item.refId)).toEqual(['late', 'soon']);
    expect(items[0]).toMatchObject({ kind: 'bill', name: 'Luz', overdue: true, amountCents: 10000 });
    expect(items[1].overdue).toBe(false);
  });

  it('uses the configured days before as the window edge', () => {
    const bills = [
      makeBill({ id: 'today', due_date: '2025-01-10' }),
      makeBill({ id: 'tomorrow', due_date: '2025-01-11' }),
    ];

    expect(buildDueItems(bills, [], categories, today, 0).map((item) => item.refId)).toEqual(['today']);
    expect(buildDueItems(bills, [], categories, today, 1).map((item) => item.refId)).toEqual([
      'today',
      'tomorrow',
    ]);
  });

  it('alerts only on open invoices, ignoring closed and paid cards', () => {
    const cards = [
      makeCard({ id: 'late', due_date: '2025-01-09' }),
      makeCard({ id: 'soon', due_date: '2025-01-12' }),
      makeCard({ id: 'closed', status: 'closed', due_date: '2025-01-12' }),
      makeCard({ id: 'paid', status: 'paid', due_date: '2025-01-09' }),
    ];

    const items = buildDueItems([], cards, categories, today, DEFAULT_DAYS_BEFORE);

    expect(items.map((item) => item.refId)).toEqual(['late', 'soon']);
    expect(items[0]).toMatchObject({ kind: 'card', name: 'Cartão: Nubank', amountCents: 50000 });
  });

  it('includes the projection of a recurring bill missing from the current month', () => {
    const bills = [
      makeBill({ id: 'rec', is_recurring: true, reference_month: '2020-01', due_date: '2020-01-10' }),
    ];

    const items = buildDueItems(bills, [], categories, today, DEFAULT_DAYS_BEFORE);

    expect(items.map((item) => item.refId)).toEqual(['rec', 'recurring-rec-2025-01']);
    expect(items[1].date).toBe('2025-01-10');
  });

  it('keeps a recurring bill already recorded this month out of the projections', () => {
    const bills = [
      makeBill({ id: 'old', is_recurring: true, reference_month: '2020-01', due_date: '2020-01-01' }),
      makeBill({ id: 'now', is_recurring: true, reference_month: '2025-01', due_date: '2025-01-11' }),
    ];

    const items = buildDueItems(bills, [], categories, today, DEFAULT_DAYS_BEFORE);

    expect(items.map((item) => item.refId)).toEqual(['old', 'now']);
  });

  it('deduplicates items and sorts them by date then name', () => {
    const bills = [
      makeBill({ id: 'b', category_id: 'cat-2', due_date: '2025-01-12' }),
      makeBill({ id: 'a', due_date: '2025-01-12' }),
      makeBill({ id: 'c', due_date: '2025-01-11' }),
    ];
    const names = new Map([
      ['cat-1', 'Luz'],
      ['cat-2', 'Água'],
    ]);

    const duplicated = buildDueItems([...bills, bills[0]], [], names, today, DEFAULT_DAYS_BEFORE);

    expect(duplicated).toHaveLength(3);
    expect(duplicated.map((item) => item.refId)).toEqual(['c', 'b', 'a']);
  });

  it('falls back to a generic name for an unknown category', () => {
    const [item] = buildDueItems(
      [makeBill({ category_id: 'missing' })],
      [],
      categories,
      today,
      DEFAULT_DAYS_BEFORE,
    );

    expect(item.name).toBe('Conta');
  });
});

describe('renderEmail', () => {
  const appUrl = 'https://app.example';
  const items = [
    {
      kind: 'bill' as const,
      refId: 'b1',
      name: 'Luz & <b>Água</b>',
      date: '2025-01-09',
      amountCents: 1000,
      overdue: true,
    },
    {
      kind: 'card' as const,
      refId: 'c1',
      name: 'Cartão: Nubank',
      date: '2025-01-12',
      amountCents: 2500,
      overdue: false,
    },
  ];

  it('renders the items with escaped names and a total', () => {
    const { html } = renderEmail(items, '2025-01-10', appUrl);

    expect(html).toContain('Luz &amp; &lt;b&gt;Água&lt;/b&gt;');
    expect(html).not.toContain('<b>Água</b>');
    expect(html).toContain('09/01/2025 · vencida');
    expect(html).toContain('Total:');
    expect(html).toContain('https://app.example/app/due-dates');
  });

  it('links the footer to the reminders card in the profile', () => {
    const { html } = renderEmail(items, '2025-01-10', appUrl);

    expect(html).toContain('href="https://app.example/app/profile#due-reminders"');
    expect(html).toContain('Desativar lembretes');
  });

  it('summarizes overdue items in the subject', () => {
    const { subject } = renderEmail(items, '2025-01-10', appUrl);
    const { subject: clean } = renderEmail([items[1]], '2025-01-10', appUrl);

    expect(subject).toBe('LumeFin — 1 conta ou fatura vencida');
    expect(clean).toBe('LumeFin — vencimentos de 10/01/2025');
  });
});
