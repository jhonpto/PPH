create schema if not exists cc_private;
revoke all on schema cc_private from public,anon,authenticated;
create table public.daily_cash(id uuid primary key default gen_random_uuid(),user_id uuid not null default auth.uid() references auth.users,day date not null,amount numeric(14,2) not null check(amount::text <> 'NaN'),note text not null default '',created_at timestamptz not null default now());
create table public.closed_months(id uuid primary key default gen_random_uuid(),user_id uuid not null default auth.uid() references auth.users,month date not null check(extract(day from month)=1),locked boolean not null default true,unique(user_id,month));
create table public.finance_history(id uuid primary key default gen_random_uuid(),user_id uuid not null,actor text not null,created_at timestamptz not null default clock_timestamp(),entity text not null,record_id uuid not null,reason text,previous jsonb,current_data jsonb);
create index on public.finance_history(user_id,created_at desc);
alter table public.services add column supplier text,add column supplier_cost numeric(14,2), add constraint cost_internal check((supplier_cost is null and supplier is null) or (category='supplier_part' and supplier_cost>=0 and supplier_cost::text<>'NaN' and length(trim(supplier))>0 and supplier is not null and supplier_cost is not null));
do $$declare t text;begin
foreach t in array array['daily_cash','closed_months','finance_history'] loop
execute format('alter table public.%I enable row level security',t);
execute format('revoke all on public.%I from anon,authenticated,public',t);
execute format('grant select on public.%I to authenticated',t);
execute format('create policy own on public.%I for all to authenticated using (user_id=(select auth.uid())) with check (user_id=(select auth.uid()))',t);
if t<>'finance_history' then execute format('grant insert,update on public.%I to authenticated',t); end if;
end loop;
foreach t in array array['daily_cash','stores','services','payments','payment_allocations','closed_months'] loop
execute format('alter table public.%I add column change_reason text,add column revision int not null default 1',t);
if t<>'closed_months' then execute format('alter table public.%I add column canceled uuid',t); end if;
execute format('revoke delete,truncate on public.%I from public,anon,authenticated',t);
end loop;end$$;
create unique index one_daily_cash on public.daily_cash(user_id,day) where canceled is null;
create function cc_private.guard() returns trigger language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); j jsonb:=to_jsonb(new); b jsonb:=to_jsonb(old); why text:=nullif(trim(new.change_reason),''); d date; paydate date;begin
if u is null or new.user_id<>u or new.user_id is null then raise exception 'Sem permissão';end if;
perform pg_advisory_xact_lock(hashtextextended(u::text,1));
if tg_op='UPDATE' then
if old.user_id<>u or old.id<>new.id or why is null then raise exception 'Informe o motivo da alteração';end if;
new.revision:=old.revision+1;
else new.revision:=1;end if;
if tg_table_name='closed_months' then
if tg_op='UPDATE' and new.month<>old.month then raise exception 'Mês inválido';end if;
elsif tg_table_name='payment_allocations' then
select paid_at into paydate from public.payments where id=new.payment_id and user_id=u;
if paydate is null or not exists(select 1 from public.services s join public.payments p on p.store_id=s.store_id where p.id=new.payment_id and s.id=new.service_id and s.user_id=u and (new.canceled is not null or (p.canceled is null and s.canceled is null))) then raise exception 'Vínculo inválido';end if;
if tg_op='UPDATE' and (j-array['canceled','change_reason','revision'])<>(b-array['canceled','change_reason','revision']) then raise exception 'Estorne o pagamento';end if;
if new.canceled is null and new.amount+(select coalesce(sum(amount),0) from public.payment_allocations where service_id=new.service_id and canceled is null and id<>new.id)>(select amount from public.services where id=new.service_id) then raise exception 'Saldo alterado. Atualize a tela.';end if;
elsif tg_table_name in ('services','payments') then
if j->>'canceled' is null and not exists(select 1 from public.stores where id=new.store_id and user_id=u and canceled is null) then raise exception 'Lojista indisponível';end if;
if tg_table_name='services' then
if new.category='supplier_part' and new.supplier_cost is null and (tg_op='INSERT' or j->>'canceled' is not distinct from b->>'canceled') then raise exception 'Informe o custo e o fornecedor';end if;
if tg_op='UPDATE' and exists(select 1 from public.payment_allocations where service_id=new.id and canceled is null) then raise exception 'Estorne o recebimento antes de alterar a nota';end if;
elsif tg_op='UPDATE' and (j-array['canceled','change_reason','revision'])<>(b-array['canceled','change_reason','revision']) then raise exception 'Estorne o pagamento';end if;
end if;
for d in select unnest(array[coalesce(j->>'day',j->>'service_date',j->>'paid_at')::date,coalesce(b->>'day',b->>'service_date',b->>'paid_at')::date,paydate]) loop
if exists(select 1 from public.closed_months where user_id=u and locked and month=date_trunc('month',d)::date) then raise exception 'Mês fechado. Reabra em Caixa com justificativa.';end if;
end loop;
new.change_reason:=null;
insert into public.finance_history(user_id,actor,entity,record_id,reason,previous,current_data) values(u,coalesce(auth.jwt()->>'email',u::text),tg_table_name,new.id,why,b,to_jsonb(new));
return new;end$$;
do $$declare t text;begin foreach t in array array['daily_cash','stores','services','payments','payment_allocations','closed_months'] loop
execute format('create trigger cc_guard before insert or update on public.%I for each row execute function cc_private.guard()',t);end loop;end$$;
create function public.cc_cancel(kind text, target uuid, why text, restore_batch uuid default null) returns void language plpgsql security invoker set search_path=public as $$
declare k uuid:=gen_random_uuid();begin
perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,1));
if restore_batch is not null then
update stores set canceled=null,change_reason=why where canceled=restore_batch;
update services set canceled=null,change_reason=why where canceled=restore_batch;
update payments set canceled=null,change_reason=why where canceled=restore_batch;
update payment_allocations set canceled=null,change_reason=why where canceled=restore_batch;
update daily_cash set canceled=null,change_reason=why where canceled=restore_batch;
return;end if;
if kind='daily_cash' then update daily_cash set canceled=k,change_reason=why where id=target and canceled is null;return;end if;
if kind in ('payments','stores','history','all') then
update payment_allocations set canceled=k,change_reason=why where canceled is null and payment_id in(select id from payments where canceled is null and (kind='all' or case when kind='payments' then id=target else store_id=target end));
update payments set canceled=k,change_reason=why where canceled is null and (kind='all' or case when kind='payments' then id=target else store_id=target end);
end if;
if kind in ('services','stores','history','all') then update services set canceled=k,change_reason=why where canceled is null and (kind='all' or case when kind='services' then id=target else store_id=target end);end if;
if kind in ('stores','all') then update stores set canceled=k,change_reason=why where canceled is null and (kind='all' or id=target);end if;
end$$;
create function public.cc_receive(client uuid,dt date,cash numeric,medium text,memo text,items jsonb,pid uuid) returns void language plpgsql security invoker set search_path=public as $$
begin
perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,1));
if cash<=0 or coalesce((select sum(amount) from jsonb_to_recordset(items) as x(amount numeric)),0)<cash then raise exception 'Valor inválido';end if;
insert into payments(id,store_id,paid_at,amount,method,note) values(pid,client,dt,cash,medium,memo);
insert into payment_allocations(payment_id,service_id,amount) select pid,service_id,amount from jsonb_to_recordset(items) as x(service_id uuid, amount numeric);
end$$;
revoke execute on function public.cc_cancel,public.cc_receive from public,anon;
grant execute on function public.cc_cancel,public.cc_receive to authenticated;
