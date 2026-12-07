// Regras de vencimento do lembrete diário.
//
// Este módulo é puro (sem Deno, sem Supabase) para poder ser coberto pelos
// testes do app em src/__tests__/due-reminder-rules.test.ts. As regras
// espelham src/lib/due-dates.ts: uma ocorrência por categoria+valor e o dia
// do vencimento ajustado ao último dia de meses curtos.

export const DEFAULT_DAYS_BEFORE = 3;

export interface BillRow {
  id: string;
  user_id: string;
  category_id: string;
  amount: number;
  due_date: string;
  reference_month: string;
  is_recurring: boolean;
  status: string;
}

export interface CardRow {
  id: string;
  user_id: string;
  name: string;
  due_date: string;
  invoice_amount: number;
  status: string;
}

export interface DueItem {
  kind: 'bill' | 'card';
  refId: string;
  name: string;
  date: string;
  amountCents: number;
  overdue: boolean;
}

export const shiftDate = (date: string, days: number) => {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};

export const lastDayOfMonth = (month: string) => {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
};

export const formatDate = (date: string) => date.split('-').reverse().join('/');

export const formatCurrency = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);

export const toCents = (value: unknown) => Math.round(Number(value ?? 0) * 100);

const billKey = (bill: BillRow) => `${bill.category_id}-${bill.amount}`;

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export function projectRecurringBills(bills: BillRow[], month: string): BillRow[] {
  const daysInMonth = lastDayOfMonth(month);
  const existingKeys = new Set(
    bills
      .filter((bill) => bill.is_recurring && bill.reference_month === month)
      .map(billKey),
  );

  const seenKeys = new Set<string>();
  return bills
    .filter((bill) => bill.is_recurring && bill.reference_month < month)
    .filter((bill) => {
      const key = billKey(bill);
      if (existingKeys.has(key) || seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    })
    .map((bill) => ({
      ...bill,
      id: `recurring-${bill.id}-${month}`,
      due_date: `${month}-${String(Math.min(Number(bill.due_date.slice(8, 10)), daysInMonth)).padStart(2, '0')}`,
    }));
}

export function buildDueItems(
  bills: BillRow[],
  cards: CardRow[],
  categoryNames: Map<string, string>,
  today: string,
  daysBefore: number,
): DueItem[] {
  const month = today.slice(0, 7);
  const windowEnd = shiftDate(today, daysBefore);
  const inWindow = (date: string) => date <= windowEnd;

  const monthKeys = new Set(
    bills.filter((bill) => bill.reference_month === month).map(billKey),
  );

  const billItems: DueItem[] = [
    ...bills.filter((bill) => bill.status === 'pending'),
    ...projectRecurringBills(bills, month).filter((bill) => !monthKeys.has(billKey(bill))),
  ]
    .filter((bill) => inWindow(bill.due_date))
    .map((bill) => ({
      kind: 'bill' as const,
      refId: bill.id,
      name: categoryNames.get(bill.category_id) ?? 'Conta',
      date: bill.due_date,
      amountCents: toCents(bill.amount),
      overdue: bill.due_date < today,
    }));

  const cardItems: DueItem[] = cards
    .filter((card) => card.status === 'open' && inWindow(card.due_date))
    .map((card) => ({
      kind: 'card' as const,
      refId: card.id,
      name: `Cartão: ${card.name}`,
      date: card.due_date,
      amountCents: toCents(card.invoice_amount),
      overdue: card.due_date < today,
    }));

  const seen = new Set<string>();
  return [...billItems, ...cardItems]
    .filter((item) => {
      const key = `${item.kind}|${item.refId}|${item.date}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

export function renderEmail(items: DueItem[], today: string, appUrl: string) {
  const totalCents = items.reduce((sum, item) => sum + item.amountCents, 0);
  const overdueCount = items.filter((item) => item.overdue).length;
  const soonCount = items.length - overdueCount;
  const summary = [
    overdueCount > 0 ? `${overdueCount} vencida${overdueCount > 1 ? 's' : ''}` : null,
    soonCount > 0 ? `${soonCount} vencendo em breve` : null,
  ]
    .filter(Boolean)
    .join(' e ');

  const rows = items
    .map(
      (item) => `
      <tr>
        <td style="padding:8px 0;border-bottom:1px solid #f4f4f5;color:#18181b;font-size:14px">${escapeHtml(item.name)}</td>
        <td style="padding:8px 0;border-bottom:1px solid #f4f4f5;color:${item.overdue ? '#b91c1c' : '#71717a'};font-size:13px;text-align:right;white-space:nowrap">${formatDate(item.date)}${item.overdue ? ' · vencida' : ''}</td>
        <td style="padding:8px 0;border-bottom:1px solid #f4f4f5;color:#18181b;font-size:14px;font-weight:600;text-align:right;white-space:nowrap">${formatCurrency(item.amountCents)}</td>
      </tr>`,
    )
    .join('');

  const html = `<!doctype html>
<html lang="pt-BR">
  <body style="margin:0;background:#f4f4f5;padding:24px;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e4e4e7;border-radius:16px;overflow:hidden">
      <div style="background:#18181b;padding:20px 24px">
        <div style="color:#f59e0b;font-size:18px;font-weight:700">LumeFin</div>
        <div style="color:#a1a1aa;font-size:13px;margin-top:2px">Lembretes de vencimento</div>
      </div>
      <div style="padding:24px">
        <p style="margin:0 0 4px;color:#18181b;font-size:16px;font-weight:600">Vencimentos de ${formatDate(today)}</p>
        <p style="margin:0 0 20px;color:#71717a;font-size:13px">${summary}.</p>
        <table style="width:100%;border-collapse:collapse">${rows}</table>
        <p style="margin:16px 0 24px;color:#18181b;font-size:14px">Total: <strong>${formatCurrency(totalCents)}</strong></p>
        <a href="${appUrl}/app/due-dates" style="display:inline-block;background:#f59e0b;color:#18181b;font-size:14px;font-weight:600;text-decoration:none;padding:10px 18px;border-radius:10px">Ver vencimentos</a>
      </div>
      <div style="padding:16px 24px;border-top:1px solid #e4e4e7;color:#a1a1aa;font-size:12px;line-height:1.5">
        Você recebe este e-mail porque ativou os lembretes de vencimento no LumeFin.
        <a href="${appUrl}/app/profile#due-reminders" style="color:#71717a;text-decoration:underline">Desativar lembretes</a>
      </div>
    </div>
  </body>
</html>`;

  const subject =
    overdueCount > 0
      ? `LumeFin — ${overdueCount} conta${overdueCount > 1 ? 's' : ''} ou fatura${overdueCount > 1 ? 's' : ''} vencida${overdueCount > 1 ? 's' : ''}`
      : `LumeFin — vencimentos de ${formatDate(today)}`;

  return { subject, html };
}
