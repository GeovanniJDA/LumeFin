create table notification_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email_due_reminders boolean not null default true,
  days_before integer not null default 3 check (days_before between 0 and 15),
  updated_at timestamptz not null default now()
);

alter table notification_preferences enable row level security;

create policy "owner" on notification_preferences
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Um registro por item e data de vencimento: garante que o lembrete
-- diário não repita o mesmo aviso. Escrito apenas pela Edge Function
-- com service role (RLS só expõe leitura ao dono).
create table due_reminder_log (
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('bill', 'card')),
  ref_id text not null,
  due_date date not null,
  sent_on date not null default current_date,
  created_at timestamptz not null default now(),
  primary key (user_id, kind, ref_id, due_date)
);

create index due_reminder_log_sent_on_idx on due_reminder_log (sent_on);

alter table due_reminder_log enable row level security;

create policy "owner read" on due_reminder_log
  for select
  using (auth.uid() = user_id);
