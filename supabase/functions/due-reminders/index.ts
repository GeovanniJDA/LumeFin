// Lembrete diário de vencimento — executado por cron.
//
// Secrets obrigatórios: RESEND_API_KEY, REMINDER_FROM_EMAIL, CRON_SECRET.
// Opcional: APP_URL (link do e-mail, padrão produção).
//
// Chamada: POST com header `x-cron-secret: <CRON_SECRET>`.
// Agendamento sugerido (Supabase SQL editor, pg_cron + pg_net): ver README
// da sessão no dev-context.

import { createClient } from 'npm:@supabase/supabase-js@2';

const TIME_ZONE = 'America/Sao_Paulo';
const DEFAULT_DAYS_BEFORE = 3;
const DEFAULT_APP_URL = 'https://lumefin1.vercel.app';
const PAGE_SIZE = 1000;

interface BillRow {
  id: string;
  user_id: string;
  category_id: string;
  amount: number;
  due_date: string;
  reference_month: string;
  is_recurring: boolean;
  status: string;
}

interface CardRow {
  id: string;
  user_id: string;
  name: string;
  due_date: string;
  invoice_amount: number;
  status: string;
}

interface DueItem {
  kind: 'bill' | 'card';
  refId: string;
  name: string;
  date: string;
  amountCents: number;
  overdue: boolean;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const todayInTimeZone = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

const shiftDate = (date: string, days: number) => {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};

const lastDayOfMonth = (month: string) => {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
};

const formatDate = (date: string) => date.split('-').reverse().join('/');

const formatCurrency = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);

const toCents = (value: unknown) => Math.round(Number(value ?? 0) * 100);

const billKey = (bill: BillRow) => `${bill.category_id}-${bill.amount}`;

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

// Mesmas regras de src/lib/due-dates.ts: uma ocorrência por categoria+valor,
// com o dia do vencimento ajustado ao último dia de meses curtos.
function projectRecurringBills(bills: BillRow[], month: string): BillRow[] {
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

function buildDueItems(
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

function renderEmail(items: DueItem[], today: string, appUrl: string) {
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
        Para desativar, acesse Perfil → Lembretes de vencimento.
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

async function sendEmail(apiKey: string, from: string, to: string, subject: string, html: string) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ from, to: [to], subject, html }),
  });

  if (!response.ok) {
    throw new Error(`Resend ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
}

async function fetchPaged<T>(
  query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await query(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') {
    return json({ error: 'method not allowed' }, 405);
  }

  const cronSecret = Deno.env.get('CRON_SECRET');
  if (!cronSecret || request.headers.get('x-cron-secret') !== cronSecret) {
    return json({ error: 'unauthorized' }, 401);
  }

  const resendKey = Deno.env.get('RESEND_API_KEY');
  const from = Deno.env.get('REMINDER_FROM_EMAIL');
  if (!resendKey || !from) {
    return json({ error: 'missing RESEND_API_KEY or REMINDER_FROM_EMAIL' }, 500);
  }

  const appUrl = Deno.env.get('APP_URL') ?? DEFAULT_APP_URL;
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ error: 'missing supabase env' }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });

  try {
    const today = todayInTimeZone();

    const [bills, cards, categories, preferences] = await Promise.all([
      fetchPaged<BillRow>((from, to) =>
        supabase
          .from('bills')
          .select('id,user_id,category_id,amount,due_date,reference_month,is_recurring,status')
          .or('status.eq.pending,is_recurring.eq.true')
          .order('due_date')
          .range(from, to),
      ),
      fetchPaged<CardRow>((from, to) =>
        supabase
          .from('credit_cards')
          .select('id,user_id,name,due_date,invoice_amount,status')
          .eq('status', 'open')
          .order('due_date')
          .range(from, to),
      ),
      fetchPaged<{ id: string; name: string }>((from, to) =>
        supabase.from('bill_categories').select('id,name').range(from, to),
      ),
      fetchPaged<{ user_id: string; email_due_reminders: boolean; days_before: number }>((from, to) =>
        supabase
          .from('notification_preferences')
          .select('user_id,email_due_reminders,days_before')
          .range(from, to),
      ),
    ]);

    const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
    const prefByUser = new Map(preferences.map((preference) => [preference.user_id, preference]));

    const billsByUser = new Map<string, BillRow[]>();
    for (const bill of bills) {
      const list = billsByUser.get(bill.user_id) ?? [];
      list.push(bill);
      billsByUser.set(bill.user_id, list);
    }

    const cardsByUser = new Map<string, CardRow[]>();
    for (const card of cards) {
      const list = cardsByUser.get(card.user_id) ?? [];
      list.push(card);
      cardsByUser.set(card.user_id, list);
    }

    const userIds = [...new Set([...billsByUser.keys(), ...cardsByUser.keys()])];

    let emailsSent = 0;
    let skipped = 0;
    const failures: string[] = [];
    let recipients: Map<string, string> | null = null;

    for (const userId of userIds) {
      const preference = prefByUser.get(userId);
      if (preference && preference.email_due_reminders === false) {
        skipped += 1;
        continue;
      }

      const items = buildDueItems(
        billsByUser.get(userId) ?? [],
        cardsByUser.get(userId) ?? [],
        categoryNames,
        today,
        preference?.days_before ?? DEFAULT_DAYS_BEFORE,
      );

      if (items.length === 0) continue;

      const { data: sentRows, error: logError } = await supabase
        .from('due_reminder_log')
        .select('kind,ref_id,due_date')
        .eq('user_id', userId);

      if (logError) throw new Error(logError.message);

      const alreadySent = new Set(
        (sentRows ?? []).map((row) => `${row.kind}|${row.ref_id}|${row.due_date}`),
      );
      const newItems = items.filter((item) => !alreadySent.has(`${item.kind}|${item.refId}|${item.date}`));

      if (newItems.length === 0) {
        skipped += 1;
        continue;
      }

      if (!recipients) {
        recipients = new Map<string, string>();
        for (let page = 1; ; page += 1) {
          const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: PAGE_SIZE });
          if (error) throw new Error(error.message);
          for (const user of data.users) {
            if (user.email) recipients.set(user.id, user.email);
          }
          if (data.users.length < PAGE_SIZE) break;
        }
      }

      const email = recipients.get(userId);
      if (!email) {
        skipped += 1;
        continue;
      }

      const { subject, html } = renderEmail(items, today, appUrl);

      try {
        await sendEmail(resendKey, from, email, subject, html);
        emailsSent += 1;

        const { error: insertError } = await supabase.from('due_reminder_log').upsert(
          newItems.map((item) => ({
            user_id: userId,
            kind: item.kind,
            ref_id: item.refId,
            due_date: item.date,
          })),
          { onConflict: 'user_id,kind,ref_id,due_date', ignoreDuplicates: true },
        );

        if (insertError) console.error('due_reminder_log insert failed', userId, insertError.message);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`${userId}: ${message}`);
        console.error('due reminder failed', userId, message);
      }

      // Resend free tier aceita ~2 requisições por segundo.
      await new Promise((resolve) => setTimeout(resolve, 350));
    }

    return json({ today, usersChecked: userIds.length, emailsSent, skipped, failures });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('due-reminders failed', message);
    return json({ error: message }, 500);
  }
});
