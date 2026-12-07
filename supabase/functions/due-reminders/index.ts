// Lembrete diário de vencimento — executado por cron.
//
// Secrets obrigatórios: RESEND_API_KEY, REMINDER_FROM_EMAIL, CRON_SECRET.
// Opcional: APP_URL (link do e-mail, padrão produção).
//
// Chamada: POST com header `x-cron-secret: <CRON_SECRET>`.
// Agendamento sugerido (Supabase SQL editor, pg_cron + pg_net): ver README
// da sessão no dev-context.
//
// As regras de vencimento ficam em ./rules.ts para serem cobertas por
// src/__tests__/due-reminder-rules.test.ts.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildDueItems, renderEmail } from './rules.ts';
import type { BillRow, CardRow } from './rules.ts';

const TIME_ZONE = 'America/Sao_Paulo';
const DEFAULT_DAYS_BEFORE = 3;
const DEFAULT_APP_URL = 'https://lumefin1.vercel.app';
const PAGE_SIZE = 1000;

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
