import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle, ArrowLeft, Banknote, Check, ChevronDown, ChevronRight, ClipboardCopy,
  Copy, CreditCard, Download, FileText, Home, LogOut, MessageCircle, Mic, Pencil, Plus,
  ReceiptText, Search, Settings, Store as StoreIcon, Trash2, Users, X
} from 'lucide-react'
import { supabase, supabaseConfigured } from './supabase'

type Store = { id:string; name:string; phone:string; note:string; created_at:string }
type Category = 'service'|'shop_part'|'supplier_part'
const categoryLabels:Record<Category,string>={service:"Serviços",shop_part:"Peças da loja",supplier_part:"Peças de fornecedor"}
const categoryOf=(s:Service):Category=>s.category||"service"
type Service = { supplier?:string|null; supplier_cost?:number|null; category?:Category; id:string; store_id:string; service_date:string; device:string; description:string; amount:number; photo_url?:string|null; created_at:string }
type Payment = { id:string; store_id:string; paid_at:string; amount:number; method:string; note:string; created_at:string }
type Allocation = { id:string; payment_id:string; service_id:string; amount:number }
type DataSet = { stores:Store[]; services:Service[]; payments:Payment[]; allocations:Allocation[] }
type View = 'cash'|'dashboard'|'stores'|'payments'|'settings'|'store'

const money = (n:number) => n.toLocaleString('pt-BR',{style:'currency',currency:'BRL'})
const dateBR = (s:string) => new Date(s+'T12:00:00').toLocaleDateString('pt-BR')
const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Bahia'}).format(new Date())
const monthStart = () => { const d=new Date(); d.setDate(1); return d.toISOString().slice(0,10) }
const uid = () => crypto.randomUUID()
const digits = (s:string) => s.replace(/\D/g,'')
const maskMoney = (raw:string) => { const d=raw.replace(/\D/g,''); const n=Number(d||'0')/100; return n.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}) }
const unmaskMoney = (s:string) => Number(s.replace(/\./g,'').replace(',','.')) || 0
const moneyMaskFromNumber = (n:number) => maskMoney(Math.round(n*100).toString())
const localKey='centro-contas-v1'
const settingsKey='centro-contas-settings'
const themeKey='centro-contas-theme'

function applyTheme(t:string){
  if(t==='light'||t==='dark') document.documentElement.setAttribute('data-theme',t)
  else document.documentElement.removeAttribute('data-theme')
}

function loadLocal():DataSet {
  const raw=localStorage.getItem(localKey)
  return raw ? JSON.parse(raw) : {stores:[],services:[],payments:[],allocations:[]}
}
function saveLocal(d:DataSet){ localStorage.setItem(localKey,JSON.stringify(d)) }

async function uploadServicePhoto(file:File):Promise<string>{
  if(!supabaseConfigured){
    return await new Promise<string>((resolve,reject)=>{
      const r=new FileReader()
      r.onload=()=>resolve(r.result as string)
      r.onerror=()=>reject(r.error)
      r.readAsDataURL(file)
    })
  }
  const {data:{user}}=await supabase.auth.getUser()
  const path=`${user!.id}/${uid()}-${file.name}`
  const {error}=await supabase.storage.from('service-photos').upload(path,file)
  if(error) throw error
  return supabase.storage.from('service-photos').getPublicUrl(path).data.publicUrl
}

async function transcribeVoiceService(blob:Blob):Promise<{transcript:string;device:string;description:string;amount:number}>{
  const ext=blob.type.includes('mp4')?'mp4':blob.type.includes('ogg')?'ogg':'webm'
  const form=new FormData()
  form.append('audio',blob,`audio.${ext}`)
  const {data,error}=await supabase.functions.invoke('voice-service',{body:form})
  if(error) throw error
  if(data?.error) throw new Error(data.error)
  return data
}

export default function App(){
  useIdleLock()
  const [session,setSession]=useState<any>(null)
  const [authLoading,setAuthLoading]=useState(supabaseConfigured)
  const [data,setData]=useState<DataSet>({stores:[],services:[],payments:[],allocations:[]})
  const [loading,setLoading]=useState(true)
  const [view,setView]=useState<View>('dashboard')
  const [selectedStoreId,setSelectedStoreId]=useState<string>('')
  const [toast,setToast]=useState('')
  const [recovery,setRecovery]=useState(false)
  const [settings,setSettings]=useState(()=>JSON.parse(localStorage.getItem(settingsKey)||'{"businessName":"Centro do Reparo"}'))
  const [theme,setThemeState]=useState(()=>localStorage.getItem(themeKey)||'system')

  useEffect(()=>{ applyTheme(theme) },[theme])
  function setTheme(t:string){ localStorage.setItem(themeKey,t); setThemeState(t) }

  useEffect(()=>{
    if(!supabaseConfigured){ setData(loadLocal()); setLoading(false); setAuthLoading(false); return }
    supabase.auth.getSession().then(({data})=>{setSession(data.session);setAuthLoading(false)})
    const {data:sub}=supabase.auth.onAuthStateChange((event,s)=>{setSession(s); if(!s){setData({stores:[],services:[],payments:[],allocations:[]});setView('dashboard')} if(event==='PASSWORD_RECOVERY') setRecovery(true)})
    return ()=>sub.subscription.unsubscribe()
  },[])

  useEffect(()=>{
    if(!supabaseConfigured || !session) return
    refresh()
  },[session?.user?.id])

  const flash=(msg:string)=>{setToast(msg);setTimeout(()=>setToast(''),2200)}

  async function refresh(){
    setLoading(true)
    try{
      const [stores,services,payments,allocations]=await Promise.all(['stores','services','payments','payment_allocations'].map(t=>readRows(t,true)))
      setData({stores:stores.sort((a,b)=>a.name.localeCompare(b.name)),services:services.sort((a,b)=>b.service_date.localeCompare(a.service_date)),payments:payments.sort((a,b)=>b.paid_at.localeCompare(a.paid_at)),allocations})
    }catch(e:any){alert('Erro ao carregar. Atualize a página. '+e.message)}
    setLoading(false)
  }

  function mutateLocal(fn:(d:DataSet)=>DataSet){
    const next=fn(structuredClone(data)); setData(next); saveLocal(next)
  }

  async function addStore(payload:{name:string;phone:string;note:string}){
    if(supabaseConfigured){
      const {error}=await supabase.from('stores').insert(payload); if(error) throw error; await refresh()
    } else mutateLocal(d=>({...d,stores:[...d.stores,{id:uid(),...payload,created_at:new Date().toISOString()}]}))
    flash('Lojista cadastrado')
  }

  async function updateStore(id:string, payload:{name:string;phone:string;note:string}){
    if(supabaseConfigured){
      await correct('stores',data.stores.find(x=>x.id===id),payload); await refresh()
    } else mutateLocal(d=>({...d,stores:d.stores.map(s=>s.id===id?{...s,...payload}:s)}))
    flash('Lojista atualizado')
  }

  async function addService(input:NewItem|NewItem[],quantity=1){
    const items=Array.isArray(input)?input:[input]
    if(items.some(payload=>data.services.some(s=>s.store_id===payload.store_id&&s.service_date===payload.service_date&&s.device===payload.device&&s.amount===payload.amount&&s.description===payload.description&&categoryOf(s)===payload.category))&&!confirm('Já há lançamento igual neste dia. Salvar mesmo assim?'))throw Error('')
    const rows=Array.from({length:Math.max(1,quantity)},()=>items).flat()
    if(supabaseConfigured){
      const {error}=await supabase.from('services').insert(rows); if(error) throw error; await refresh()
    } else mutateLocal(d=>({...d,services:[...rows.map(r=>({id:uid(),...r,created_at:new Date().toISOString()})),...d.services]}))
    flash(rows.length>1?`${rows.length} lançamentos salvos`:'Lançamento salvo')
  }

  async function updateService(id:string, payload:{service_date:string;device:string;description:string;amount:number;category?:Category;photo_url?:string}){
    if(supabaseConfigured){
      await correct('services',data.services.find(x=>x.id===id),payload); await refresh()
    } else mutateLocal(d=>({...d,services:d.services.map(s=>s.id===id?{...s,...payload}:s)}))
    flash('Serviço atualizado')
  }

  async function deleteService(id:string){
    if(supabaseConfigured){ if(!await cancelEntry('services',id,refresh))return }
    else mutateLocal(d=>({...d,services:d.services.filter(x=>x.id!==id)}))
    flash('Serviço removido')
  }

  async function recordPayment(storeId:string, selectedServiceIds:string[], amount:number, method:string, note:string, discount:number=0){
    const allocations=planSettlement(storeId,selectedServiceIds,amount,discount,data)
    const cap=data.services.filter(s=>s.store_id===storeId&&selectedServiceIds.includes(s.id)).reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0)
    if(discount>0) note=`Total selecionado: ${money(cap)} · Desconto: ${money(discount)} · Recebido: ${money(amount)}${note?'\n'+note:''}`
    if(supabaseConfigured){
      const {error}=await supabase.rpc('cc_receive',{client:storeId,dt:today(),cash:amount,medium:method,memo:note,items:allocations,pid:uid()})
      if(error) throw error
      await refresh()
    } else {
      mutateLocal(d=>{
        const pid=uid();
        d.payments.unshift({id:pid,store_id:storeId,paid_at:today(),amount,method,note,created_at:new Date().toISOString()})
        d.allocations.push(...allocations.map(a=>({id:uid(),payment_id:pid,...a})))
        return d
      })
    }
    flash('Pagamento registrado')
  }

  async function deleteStore(id:string){
    if(supabaseConfigured){ if(!await cancelEntry('stores',id,refresh))return }
    else mutateLocal(d=>{ const serviceIds=d.services.filter(s=>s.store_id===id).map(s=>s.id); const payIds=d.payments.filter(p=>p.store_id===id).map(p=>p.id); return {stores:d.stores.filter(s=>s.id!==id),services:d.services.filter(s=>s.store_id!==id),payments:d.payments.filter(p=>p.store_id!==id),allocations:d.allocations.filter(a=>!serviceIds.includes(a.service_id)&&!payIds.includes(a.payment_id))} })
    setView('stores'); setSelectedStoreId(''); flash('Lojista removido')
  }

  async function resetStoreHistory(storeId:string){
    if(supabaseConfigured){
      if(!await cancelEntry('history',storeId,refresh))return
    } else mutateLocal(d=>{
      const serviceIds=d.services.filter(s=>s.store_id===storeId).map(s=>s.id)
      const payIds=d.payments.filter(p=>p.store_id===storeId).map(p=>p.id)
      return {stores:d.stores,services:d.services.filter(s=>s.store_id!==storeId),payments:d.payments.filter(p=>p.store_id!==storeId),allocations:d.allocations.filter(a=>!serviceIds.includes(a.service_id)&&!payIds.includes(a.payment_id))}
    })
    flash('Histórico zerado')
  }

  async function resetAll(){
    if(supabaseConfigured){
      if(!await cancelEntry('all',null,refresh))return
    } else { const empty={stores:[],services:[],payments:[],allocations:[]}; setData(empty); saveLocal(empty) }
    setView('dashboard'); flash('Tudo resetado')
  }

  function openStore(id:string){setSelectedStoreId(id);setView('store')}

  if(authLoading) return <Center><div className="loader"/></Center>
  if(supabaseConfigured && recovery) return <ResetPasswordScreen onDone={()=>setRecovery(false)}/>
  if(supabaseConfigured && !session) return <AuthScreen/>

  const store=data.stores.find(s=>s.id===selectedStoreId)
  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark">CR</div><div><b>Centro Contas</b><small>{settings.businessName}</small></div></div>
      <NavButton active={view==='dashboard'} icon={<Home/>} label="Visão geral" onClick={()=>setView('dashboard')}/>
      <NavButton active={view==='stores'||view==='store'} icon={<Users/>} label="Lojistas" onClick={()=>setView('stores')}/>
      <NavButton active={view==='payments'} icon={<ReceiptText/>} label="Pagamentos" onClick={()=>setView('payments')}/>
      <NavButton active={view==='cash'} icon={<Banknote/>} label="Caixa" onClick={()=>setView('cash')}/>
      <NavButton active={view==='settings'} icon={<Settings/>} label="Ajustes" onClick={()=>setView('settings')}/>
      <div className="sidebar-foot">{supabaseConfigured?<button className="text-button" onClick={()=>supabase.auth.signOut()}><LogOut size={17}/> Sair</button>:<span className="mode-pill">Modo local</span>}</div>
    </aside>

    <main className="main">
      {!supabaseConfigured && <div className="local-banner"><AlertTriangle size={18}/><span><b>Modo local:</b> pronto para testar. Configure o Supabase para sincronizar entre aparelhos.</span></div>}
      {loading?<Center><div className="loader"/></Center>:
        view==='dashboard'?<Dashboard data={data} onOpenStore={openStore} onNewService={(id)=>{setSelectedStoreId(id);setView('store')}} businessName={settings.businessName}/>:
        view==='stores'?<StoresPage data={data} onOpenStore={openStore} onAdd={addStore}/>:
        view==='payments'?<PaymentsPage refresh={refresh} data={data} businessName={settings.businessName}/>:
        view==='cash'?<Cash data={data} refresh={refresh}/>: 
        view==='settings'?<SettingsPage settings={settings} onSave={(s:any)=>{setSettings(s);localStorage.setItem(settingsKey,JSON.stringify(s));flash('Ajustes salvos')}} online={supabaseConfigured} theme={theme} onThemeChange={setTheme} onResetAll={resetAll}/>:
        store?<StorePage store={store} data={data} onBack={()=>setView('stores')} onAddService={addService} onDeleteService={deleteService} onUpdateService={updateService} onPayment={recordPayment} onDeleteStore={deleteStore} onUpdateStore={updateStore} onResetHistory={resetStoreHistory} businessName={settings.businessName}/>:null}
    </main>

    <nav className="bottom-nav">
      <NavButton active={view==='dashboard'} icon={<Home/>} label="Início" onClick={()=>setView('dashboard')}/>
      <NavButton active={view==='stores'||view==='store'} icon={<Users/>} label="Lojistas" onClick={()=>setView('stores')}/>
      <NavButton active={view==='payments'} icon={<ReceiptText/>} label="Pagamentos" onClick={()=>setView('payments')}/>
      <NavButton active={view==='cash'} icon={<Banknote/>} label="Caixa" onClick={()=>setView('cash')}/>
      <NavButton active={view==='settings'} icon={<Settings/>} label="Ajustes" onClick={()=>setView('settings')}/>
    </nav>
    {toast&&<div className="toast"><Check size={18}/>{toast}</div>}
  </div>
}

function Center({children}:{children:any}){return <div className="center">{children}</div>}
function NavButton({active,icon,label,onClick}:{active:boolean;icon:any;label:string;onClick:()=>void}){return <button className={'nav-button '+(active?'active':'')} onClick={onClick}>{icon}<span>{label}</span></button>}

function AuthScreen(){
  const [email,setEmail]=useState(''); const [pass,setPass]=useState(''); const [mode,setMode]=useState<'login'|'signup'|'forgot'>('login'); const [msg,setMsg]=useState(''); const [busy,setBusy]=useState(false)
  async function submit(e:any){
    e.preventDefault();setBusy(true);setMsg('')
    if(mode==='forgot'){
      const r=await supabase.auth.resetPasswordForEmail(email,{redirectTo:window.location.origin})
      setMsg(r.error?r.error.message:'Enviamos um link de redefinição para o seu e-mail.')
      setBusy(false); return
    }
    const r=mode==='login'?await supabase.auth.signInWithPassword({email,password:pass}):await supabase.auth.signUp({email,password:pass})
    if(r.error)setMsg(r.error.message); else if(mode==='signup')setMsg('Conta criada. Se a confirmação de e-mail estiver ativa, confirme antes de entrar.')
    setBusy(false)
  }
  return <Center><div className="auth-card"><div className="brand-mark big">CR</div><h1>Centro Contas</h1><p>{mode==='forgot'?'Informe seu e-mail para receber o link de redefinição.':'Controle de contas a receber dos lojistas.'}</p><form onSubmit={submit}><label>E-mail<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required/></label>{mode!=='forgot'&&<label>Senha<input type="password" value={pass} minLength={6} onChange={e=>setPass(e.target.value)} required/></label>}<button className="primary full" disabled={busy}>{busy?'Aguarde...':mode==='login'?'Entrar':mode==='signup'?'Criar conta':'Enviar link'}</button></form>{msg&&<div className="form-msg">{msg}</div>}{mode==='login'&&<button className="link" onClick={()=>{setMode('forgot');setMsg('')}}>Esqueci minha senha</button>}<button className="link" onClick={()=>{setMode(mode==='login'?'signup':'login');setMsg('')}}>{mode==='login'?'Primeiro acesso? Criar conta':mode==='signup'?'Já tenho conta':'Voltar para o login'}</button></div></Center>
}

function ResetPasswordScreen({onDone}:{onDone:()=>void}){
  const [pass,setPass]=useState(''); const [msg,setMsg]=useState(''); const [busy,setBusy]=useState(false)
  async function submit(e:any){
    e.preventDefault();setBusy(true);setMsg('')
    const r=await supabase.auth.updateUser({password:pass})
    if(r.error) setMsg(r.error.message)
    else { setMsg('Senha atualizada!'); setTimeout(onDone,900) }
    setBusy(false)
  }
  return <Center><div className="auth-card"><div className="brand-mark big">CR</div><h1>Nova senha</h1><p>Defina uma nova senha para continuar.</p><form onSubmit={submit}><label>Nova senha<input autoFocus type="password" value={pass} minLength={6} onChange={e=>setPass(e.target.value)} required/></label><button className="primary full" disabled={busy}>{busy?'Aguarde...':'Salvar nova senha'}</button></form>{msg&&<div className="form-msg">{msg}</div>}</div></Center>
}

function Dashboard({data,onOpenStore,onNewService,businessName}:{data:DataSet;onOpenStore:(id:string)=>void;onNewService:(id:string)=>void;businessName:string}){
  const [q,setQ]=useState('')
  const [period,setPeriod]=useState(initialPeriod)
  const range=periodRange(period)
  const scoped={...data,services:data.services.filter(s=>inPeriod(s.service_date,range)),payments:data.payments.filter(p=>inPeriod(p.paid_at,range))}
  const totals=useMemo(()=>{
    const open=scoped.services.reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0)
    const received=scoped.payments.reduce((sum,p)=>sum+p.amount,0)
    const debtors=new Set(scoped.services.filter(s=>serviceOutstanding(s.id,data)>0.009).map(s=>s.store_id)).size
    const old=scoped.services.filter(s=>ageDays(s.service_date)>30).reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0)
    return {open,received,debtors,old}
  },[data,period])
  const reminders=useMemo(()=>{
    const byStore=new Map<string,Service[]>()
    scoped.services.forEach(s=>{
      if(serviceOutstanding(s.id,data)>0.009 && ageDays(s.service_date)>=7){
        const arr=byStore.get(s.store_id)||[]; arr.push(s); byStore.set(s.store_id,arr)
      }
    })
    const list:{st:Store;services:Service[];total:number;days:number}[]=[]
    byStore.forEach((services,storeId)=>{
      const st=data.stores.find(x=>x.id===storeId)
      if(!st) return
      const total=services.reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0)
      const days=Math.max(...services.map(s=>ageDays(s.service_date)))
      list.push({st,services,total,days})
    })
    return list.sort((a,b)=>b.days-a.days)
  },[data,period])
  const rows=data.stores.map(st=>({st,open:storeOpen(st.id,scoped),old:storeOld(st.id,scoped)})).filter(x=>x.open>0.009 && x.st.name.toLowerCase().includes(q.toLowerCase())).sort((a,b)=>b.open-a.open)
  return <Page>
    <Header title="Visão geral" subtitle="Tudo que está na rua, sem precisar somar nada."/>
    <PeriodFilter value={period} onChange={setPeriod}/>
    <div className="metric-grid"><Metric label="Saldo atual dos serviços do período" value={money(totals.open)} strong/><Metric label="Entradas pela data do pagamento" value={money(totals.received)}/><Metric label="Lojistas devendo" value={String(totals.debtors)}/><Metric label="+30 dias" value={money(totals.old)} warn={totals.old>0}/></div>
    {period.mode==='all'&&<MonthlyChart data={data}/>}
    <PeriodActivity services={scoped.services} payments={scoped.payments} data={data}/>
    {reminders.length>0&&<><div className="section-head"><div><h2>Lembretes de cobrança</h2><p>Serviços em aberto há 7 dias ou mais.</p></div></div>
    <div className="list-card">{reminders.map(r=><div className="debtor-row" key={r.st.id}><div className="avatar">{r.st.name.slice(0,2).toUpperCase()}</div><div className="grow"><b>{r.st.name}</b><span>{money(r.total)} · há {r.days} dias</span></div><button className="whatsapp" disabled={!r.st.phone} onClick={()=>window.open(`https://wa.me/${normalizePhone(r.st.phone)}?text=${encodeURIComponent(buildReminderText(businessName,r.st,r.services,data))}`,'_blank')}><MessageCircle size={17}/>Lembrar</button></div>)}</div></>}
    <div className="section-head"><div><h2>Quem está devendo</h2><p>Ordenado pelo maior saldo em aberto.</p></div></div>
    <SearchBox value={q} onChange={setQ} placeholder="Buscar lojista"/>
    <div className="list-card">{rows.length?rows.map(({st,open,old})=><button className="debtor-row" key={st.id} onClick={()=>onOpenStore(st.id)}><div className="avatar">{st.name.slice(0,2).toUpperCase()}</div><div className="grow"><b>{st.name}</b><span>{old>0?`${money(old)} há mais de 30 dias`:'Sem atrasos acima de 30 dias'}</span></div><div className="row-money"><b>{money(open)}</b><ChevronRight/></div></button>):<Empty title="Nada em aberto" text="Quando lançar serviços para um lojista, eles aparecerão aqui."/>}</div>
  </Page>
}

function MonthlyChart({data}:{data:DataSet}){
  const [hover,setHover]=useState<number|null>(null)
  const months=useMemo(()=>{
    const now=new Date()
    const arr:{key:string;label:string;total:number}[]=[]
    for(let i=5;i>=0;i--){
      const d=new Date(now.getFullYear(),now.getMonth()-i,1)
      const key=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`
      const label=d.toLocaleDateString('pt-BR',{month:'short'}).replace('.','')
      arr.push({key,label,total:0})
    }
    data.payments.forEach(p=>{
      const key=p.paid_at.slice(0,7)
      const m=arr.find(x=>x.key===key)
      if(m) m.total+=p.amount
    })
    return arr
  },[data])
  const max=Math.max(1,...months.map(m=>m.total))
  return <div className="chart-card">
    <div className="section-head"><div><h2>Recebido por mês</h2><p>Últimos 6 meses.</p></div></div>
    <div className="bar-chart">{months.map((m,i)=><div className="bar-col" key={m.key} onMouseEnter={()=>setHover(i)} onMouseLeave={()=>setHover(null)} onTouchStart={()=>setHover(i)}>
      {hover===i&&<div className="bar-tooltip">{money(m.total)}</div>}
      <div className="bar-track"><div className="bar-fill" style={{height:(m.total/max*100)+'%'}}/></div>
      <span className="bar-label">{m.label}</span>
    </div>)}</div>
  </div>
}

function StoresPage({data,onOpenStore,onAdd}:{data:DataSet;onOpenStore:(id:string)=>void;onAdd:(p:any)=>Promise<void>}){
  const [modal,setModal]=useState(false); const [q,setQ]=useState('')
  const stores=data.stores.filter(s=>s.name.toLowerCase().includes(q.toLowerCase())).sort((a,b)=>a.name.localeCompare(b.name))
  return <Page><Header title="Lojistas" subtitle={`${data.stores.length} cadastrados`} action={<button className="primary" onClick={()=>setModal(true)}><Plus/>Novo lojista</button>}/><SearchBox value={q} onChange={setQ} placeholder="Buscar por nome"/><div className="list-card">{stores.map(st=><button className="debtor-row" key={st.id} onClick={()=>onOpenStore(st.id)}><div className="avatar"><StoreIcon/></div><div className="grow"><b>{st.name}</b><span>{st.phone||'Sem telefone'}</span></div><div className="row-money"><b className={storeOpen(st.id,data)>0?'danger-text':''}>{money(storeOpen(st.id,data))}</b><span>em aberto</span></div><ChevronRight/></button>)}{!stores.length&&<Empty title="Nenhum lojista" text="Cadastre seu primeiro lojista para começar."/>}</div>{modal&&<StoreModal onClose={()=>setModal(false)} onSave={async p=>{await onAdd(p);setModal(false)}}/>}</Page>
}

function StorePage({store,data,onBack,onAddService,onDeleteService,onUpdateService,onPayment,onDeleteStore,onUpdateStore,onResetHistory,businessName}:{store:Store;data:DataSet;onBack:()=>void;onAddService:(p:any,quantity?:number)=>Promise<void>;onDeleteService:(id:string)=>Promise<void>;onUpdateService:(id:string,p:any)=>Promise<void>;onPayment:(storeId:string,ids:string[],amount:number,method:string,note:string,discount?:number)=>Promise<void>;onDeleteStore:(id:string)=>Promise<void>;onUpdateStore:(id:string,p:any)=>Promise<void>;onResetHistory:(id:string)=>Promise<void>;businessName:string}){
  const [tab,setTab]=useState<'open'|'paid'|'all'>('open'); const [serviceModal,setServiceModal]=useState(false); const [editingService,setEditingService]=useState<Service|null>(null); const [paymentModal,setPaymentModal]=useState(false); const [statement,setStatement]=useState(false); const [editModal,setEditModal]=useState(false); const [selected,setSelected]=useState<string[]>([]); const [expandedGroups,setExpandedGroups]=useState<Set<string>>(new Set())
  const [period,setPeriod]=useState(initialPeriod)
  const range=periodRange(period)
  const changePeriod=(next:Period)=>{setPeriod(next);setSelected([]);setExpandedGroups(new Set())}
  const payments=data.payments.filter(p=>p.store_id===store.id&&inPeriod(p.paid_at,range))
  const services=data.services.filter(s=>s.store_id===store.id&&inPeriod(s.service_date,range)).sort((a,b)=>b.service_date.localeCompare(a.service_date))
  const visible=services.filter(s=>tab==='all'?true:tab==='open'?serviceOutstanding(s.id,data)>0.009:serviceOutstanding(s.id,data)<=0.009)
  const groups=visible.map(s=>({key:s.id,device:s.device,description:s.description,amount:s.amount,service_date:s.service_date,services:[s]}))
  const duplicateLock=useRef(false)
  const [duplicating,setDuplicating]=useState(false)
  async function duplicateService(s:Service){
    if(duplicateLock.current) return
    duplicateLock.current=true;setDuplicating(true)
    try {
      await onAddService(duplicatePayload(s))
      setTab('open');setSelected([])
    } catch(err:any){if(err.message)alert('Não foi possível duplicar: '+err.message)}
    finally {duplicateLock.current=false;setDuplicating(false)}
  }
  const selectedTotal=selected.reduce((sum,id)=>sum+serviceOutstanding(id,data),0)
  const paidTotal=payments.reduce((s,p)=>s+p.amount,0)
  const open=services.reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0)
  const old=services.filter(s=>ageDays(s.service_date)>30).reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0)
  const toggle=(id:string)=>setSelected(x=>x.includes(id)?x.filter(i=>i!==id):[...x,id])
  const toggleGroup=(ids:string[])=>setSelected(x=>ids.every(id=>x.includes(id))?x.filter(id=>!ids.includes(id)):Array.from(new Set([...x,...ids])))
  const toggleExpand=(key:string)=>setExpandedGroups(x=>{const n=new Set(x); n.has(key)?n.delete(key):n.add(key); return n})
  const openIds=visible.filter(s=>serviceOutstanding(s.id,data)>0.009).map(s=>s.id)
  return <Page>
    <button className="back" onClick={onBack}><ArrowLeft/>Lojistas</button>
    <div className="store-title"><div><h1>{store.name}</h1><p>{store.phone||'Sem WhatsApp cadastrado'}</p></div><div className="store-actions"><button className="secondary" onClick={()=>setEditModal(true)}><Pencil size={17}/>Editar</button><button className="primary" onClick={()=>setServiceModal(true)}><Plus/>Novo serviço</button></div></div>
    <PeriodFilter value={period} onChange={changePeriod}/>
    <div className="metric-grid store-metrics"><Metric label="Saldo atual dos serviços do período" value={money(open)} strong/><Metric label="Entradas pela data do pagamento" value={money(paidTotal)}/><Metric label="Serviços" value={String(services.length)}/><Metric label="+30 dias" value={money(old)} warn={old>0}/></div>
    <PeriodActivity services={services} payments={payments} data={data}/>
    <div className="action-strip"><button onClick={()=>setStatement(true)}><FileText/>Fechamento / cobrança</button>{selected.length>0&&<button className="receive" onClick={()=>setPaymentModal(true)}><Banknote/>Receber {money(selectedTotal)}</button>}</div>
    <div className="tabs"><button className={tab==='open'?'active':''} onClick={()=>{setTab('open');setSelected([])}}>Em aberto</button><button className={tab==='paid'?'active':''} onClick={()=>{setTab('paid');setSelected([])}}>Pagos</button><button className={tab==='all'?'active':''} onClick={()=>{setTab('all');setSelected([])}}>Todos</button></div>
    {tab==='open'&&visible.length>0&&<label className="select-all"><input type="checkbox" checked={openIds.length>0&&openIds.every(id=>selected.includes(id))} onChange={e=>setSelected(e.target.checked?openIds:[])}/> Selecionar todos em aberto</label>}
    <div className="service-list">{groups.map(g=>{
      if(g.services.length===1){
        const s=g.services[0]
        return <ServiceRow key={s.id} s={s} data={data} selected={selected.includes(s.id)} onToggle={()=>toggle(s.id)} onEdit={()=>setEditingService(s)} onDuplicate={()=>duplicateService(s)} duplicating={duplicating} onDelete={()=>confirm('Cancelar este lançamento?')&&onDeleteService(s.id)}/>
      }
      const ids=g.services.map(s=>s.id)
      const groupOutstanding=g.services.reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0)
      const anyOpen=g.services.some(s=>serviceOutstanding(s.id,data)>0.009)
      const allSelected=ids.every(id=>selected.includes(id))
      const expanded=expandedGroups.has(g.key)
      return <div className="service-group" key={g.key}>
        <div className="service-row">{anyOpen?<input className="check" type="checkbox" checked={allSelected} onChange={()=>toggleGroup(ids)}/>:<div className="paid-check"><Check/></div>}<div className="grow"><div className="service-top"><b>{g.device} ×{g.services.length}</b><span>{dateBR(g.service_date)}</span></div><p>{g.description||'Serviço'}</p></div><div className="service-price group"><div><b>{money(g.amount)}</b><span>cada</span></div><div><b>{money(groupOutstanding)}</b><span>{anyOpen?'em aberto':'pago'}</span></div></div><button className="icon" title={expanded?'Recolher':'Ver individualmente'} onClick={()=>toggleExpand(g.key)}>{expanded?<ChevronDown/>:<ChevronRight/>}</button></div>
        {expanded&&<div className="service-subgroup">{g.services.map(s=><ServiceRow key={s.id} s={s} data={data} selected={selected.includes(s.id)} onToggle={()=>toggle(s.id)} onEdit={()=>setEditingService(s)} onDuplicate={()=>duplicateService(s)} duplicating={duplicating} onDelete={()=>confirm('Cancelar este lançamento?')&&onDeleteService(s.id)}/>)}</div>}
      </div>
    })}{!visible.length&&<Empty title={tab==='open'?'Nenhum serviço em aberto':'Nenhum lançamento aqui'} text={tab==='open'?'Nenhum saldo em aberto nos serviços do período selecionado.':'Os serviços aparecerão conforme forem lançados.'}/>}</div>
    {serviceModal&&<ServiceModal services={data.services} storeId={store.id} onClose={()=>setServiceModal(false)} onSave={async (p,qty)=>{await onAddService(p,qty);setServiceModal(false)}}/>}
    {editingService&&<ServiceModal services={data.services} storeId={store.id} initial={editingService} onClose={()=>setEditingService(null)} onSave={async p=>{await onUpdateService(editingService.id,p);setEditingService(null)}}/>}
    {paymentModal&&<PaymentModal total={selectedTotal} onClose={()=>setPaymentModal(false)} onSave={async (amount,method,note,discount)=>{await onPayment(store.id,selected,amount,method,note,discount);setSelected([]);setPaymentModal(false)}}/>}
    {statement&&<StatementModal store={store} data={data} businessName={businessName} initialRange={range} onClose={()=>setStatement(false)}/>}
    {editModal&&<StoreModal initial={store} onClose={()=>setEditModal(false)} onSave={async p=>{await onUpdateStore(store.id,p);setEditModal(false)}}/>}
    <div className="danger-zone"><div className="store-actions"><button className="danger-outline" onClick={()=>confirm(`Zerar todo o histórico de ${store.name} (serviços e pagamentos)? O cadastro do lojista continua, só o histórico some. Os cancelamentos ficam no histórico.`)&&onResetHistory(store.id)}><Trash2/>Zerar histórico</button><button className="danger-outline" onClick={()=>confirm(`Excluir ${store.name} e todo o histórico? Os cancelamentos ficam no histórico.`)&&onDeleteStore(store.id)}><Trash2/>Excluir lojista</button></div></div>
  </Page>
}

function ServiceRow({s,data,selected,onToggle,onEdit,onDelete,onDuplicate,duplicating}:{s:Service;data:DataSet;selected:boolean;onToggle:()=>void;onEdit:()=>void;onDelete:()=>void;onDuplicate:()=>void;duplicating:boolean}){
  const out=serviceOutstanding(s.id,data); const discount=serviceDiscount(s.id,data); const paid=Math.max(0,s.amount-out-discount)
  return <div className={'service-row '+(out<=0.009?'paid':'')}>
    {out>0.009?<input className="check" type="checkbox" checked={selected} onChange={onToggle}/>:<div className="paid-check"><Check/></div>}
    {s.photo_url&&<a href={s.photo_url} target="_blank" rel="noreferrer"><img className="service-photo" src={s.photo_url} alt=""/></a>}
    <div className="grow"><div className="service-top"><b>{s.device}</b><span>{dateBR(s.service_date)}</span></div><p>{s.description||'Serviço'}</p><small>{categoryLabels[categoryOf(s)]}{s.supplier_cost!=null&&<> · {s.supplier} · Custo {money(s.supplier_cost)} · Margem {money(s.amount-s.supplier_cost-discount)}</>}</small>{discount>0?<small>Recebido {money(paid)} · Desconto {money(discount)}{out>0.009?` · Restante ${money(out)}`:''}</small>:paid>0&&out>0.009&&<small>Pago {money(paid)} · Restante {money(out)}</small>}</div>
    <div className="service-price"><b>{money(s.amount)}</b><span>{out<=0.009?(discount>0?'Quitado com desconto':'Pago'):out<s.amount?`${money(out)} aberto`:'Em aberto'}</span></div>
    <button className="icon" title="Duplicar serviço" aria-label={`Duplicar serviço ${s.device}`} disabled={duplicating} onClick={onDuplicate}><Copy/></button>
    {out>0.009&&servicePaid(s.id,data)<=0.009&&<><button className="icon" title="Editar" onClick={onEdit}><Pencil/></button><button className="icon danger" title="Excluir" onClick={onDelete}><Trash2/></button></>}
  </div>
}

function PaymentsPage({data,businessName,refresh}:{refresh:()=>Promise<void>;data:DataSet;businessName:string}){
  const [receipt,setReceipt]=useState<Payment|null>(null)
  return <Page><Header title="Pagamentos" subtitle="Histórico de tudo que entrou."/><div className="list-card">{data.payments.map(p=>{const st=data.stores.find(s=>s.id===p.store_id); const qty=data.allocations.filter(a=>a.payment_id===p.id).length; return <div key={p.id}><button className="debtor-row" onClick={()=>setReceipt(p)}><div className="avatar"><CreditCard/></div><div className="grow"><b>{st?.name||'Lojista removido'}</b><span>{dateBR(p.paid_at)} · {qty} serviço(s) · {p.method||'Não informado'}{paymentDiscount(p,data)>0?` · Desconto ${money(paymentDiscount(p,data))}`:''}</span></div><div className="row-money success"><b>{money(p.amount)}</b><ChevronRight/></div></button>{supabaseConfigured&&<button className="text-button" onClick={()=>confirm("Estornar este recebimento e reabrir o saldo?")&&cancelEntry("payments",p.id,refresh)}>Estornar</button>}</div>})}{!data.payments.length&&<Empty title="Nenhum pagamento ainda" text="As baixas realizadas aparecerão aqui."/>}</div>{receipt&&<ReceiptModal payment={receipt} data={data} businessName={businessName} onClose={()=>setReceipt(null)}/>}</Page>
}

function SettingsPage({settings,onSave,online,theme,onThemeChange,onResetAll}:{settings:any;onSave:(s:any)=>void;online:boolean;theme:string;onThemeChange:(t:string)=>void;onResetAll:()=>Promise<void>}){
  const [name,setName]=useState(settings.businessName||'Centro do Reparo')
  function resetAll(){
    if(prompt('Isso cancela TODOS os lojistas, serviços e pagamentos da conta (seu login continua). Para confirmar, digite RESETAR:')==='RESETAR') onResetAll()
  }
  return <Page><Header title="Ajustes" subtitle="Configurações simples do sistema."/><div className="panel narrow"><label>Nome no fechamento e recibo<input value={name} onChange={e=>setName(e.target.value)}/></label><button className="primary" onClick={()=>onSave({businessName:name})}>Salvar</button><hr/><h3>Aparência</h3><div className="tabs"><button className={theme==='system'?'active':''} onClick={()=>onThemeChange('system')}>Automático</button><button className={theme==='light'?'active':''} onClick={()=>onThemeChange('light')}>Claro</button><button className={theme==='dark'?'active':''} onClick={()=>onThemeChange('dark')}>Escuro</button></div><hr/><h3>Armazenamento</h3><p>{online?'Online com Supabase. Seus dados podem ser acessados em outros aparelhos usando a mesma conta.':'Local neste navegador. Ideal para teste; para uso real configure o Supabase conforme o README.'}</p><hr/><h3>Zona de risco</h3><p>Cancela lojistas e seus lançamentos. O caixa diário fica separado.</p><button className="danger-outline" onClick={resetAll}><Trash2/>Resetar tudo</button></div></Page>
}

function Header({title,subtitle,action}:{title:string;subtitle:string;action?:any}){return <div className="page-header"><div><h1>{title}</h1><p>{subtitle}</p></div>{action}</div>}
function Page({children}:{children:any}){return <div className="page">{children}</div>}
function Metric({label,value,strong,warn}:{label:string;value:string;strong?:boolean;warn?:boolean}){return <div className={'metric '+(strong?'strong ':'')+(warn?'warn':'')}><span>{label}</span><b>{value}</b></div>}
function SearchBox({value,onChange,placeholder}:{value:string;onChange:(v:string)=>void;placeholder:string}){return <div className="search"><Search/><input value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder}/></div>}
function Empty({title,text}:{title:string;text:string}){return <div className="empty"><ReceiptText/><b>{title}</b><span>{text}</span></div>}

function Modal({children,onClose,title}:{children:any;onClose:()=>void;title:string}){return <div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}><div className="modal"><div className="modal-head"><h2>{title}</h2><button className="icon" onClick={onClose}><X/></button></div>{children}</div></div>}

function StoreModal({initial,onClose,onSave}:{initial?:{name:string;phone:string;note:string};onClose:()=>void;onSave:(p:any)=>Promise<void>}){
  const [name,setName]=useState(initial?.name||''); const [phone,setPhone]=useState(initial?.phone||''); const [note,setNote]=useState(initial?.note||''); const [busy,setBusy]=useState(false)
  return <Modal title={initial?'Editar lojista':'Novo lojista'} onClose={onClose}><form onSubmit={async e=>{e.preventDefault();setBusy(true);try{await onSave({name,phone,note})}catch(e:any){if(e.message)alert(e.message)}finally{setBusy(false)}}}><label>Nome do lojista / loja<input autoFocus value={name} onChange={e=>setName(e.target.value)} required/></label><label>WhatsApp<input value={phone} onChange={e=>setPhone(e.target.value)} placeholder="(75) 99999-9999"/></label><label>Observação<textarea value={note} onChange={e=>setNote(e.target.value)} placeholder="Opcional"/></label><div className="modal-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary" disabled={busy}>{initial?'Salvar':'Cadastrar'}</button></div></form></Modal>
}

type NewItem=Omit<Service,'id'|'created_at'>
function serviceKey(value:string){
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim()
    .replace(/\bs\s*\/\s*(?:mensagem|msg)\b/g,'sem mensagem')
    .replace(/\bc\s*\/\s*(?:mensagem|msg)\b/g,'com mensagem')
    .replace(/\s+/g,' ')
}

function serviceShortcuts(services:Service[]){
  const common=[
    ['Subbat','Substituição de bateria'],
    ['Tela sem msg','Troca de tela sem mensagem'],
    ['Bat. sem msg','Troca de bateria sem mensagem'],
    ['Bat. com msg','Troca de bateria com mensagem'],
    ['Tela com msg','Troca de tela com mensagem'],
    ['Placa','Reparo em placa'],
    ['Subir %','Subir %'],
    ['Reparo câmera','Reparo em câmera']
  ]
  const presets=new Map(common.map(([label,value])=>[serviceKey(value),{label,value}]))
  const entries=new Map<string,{label:string;value:string;score:number;count:number;last:string}>()
  const now=Date.parse(today())
  for(const s of services){
    if(categoryOf(s)!=='service')continue
    const value=s.description?.trim().replace(/\s+/g,' ')
    if(!value||value.length>55||/\d{5,}|@|https?:|R\$/i.test(value))continue
    let key=serviceKey(value)
    if(/^(subir\s*%|subir porcentagem)$/.test(key))key='subir %'
    if(/^(sub\s*bat(?:eria)?\.?|troca de bateria)$/.test(key))key='substituicao de bateria'
    if(/^(bateria|tela) (sem|com) mensagem$/.test(key))key='troca de '+key
    const row=entries.get(key)??{...(presets.get(key)??{label:value,value}),score:0,count:0,last:''}
    row.score+=Math.pow(0.5,Math.max(0,now-Date.parse(s.service_date))/(45*86400000))
    row.count++
    if(s.service_date>row.last)row.last=s.service_date
    entries.set(key,row)
  }
  const ranked=[...entries].filter(([key,row])=>row.count>=2||presets.has(key))
    .sort((a,b)=>b[1].score-a[1].score||b[1].last.localeCompare(a[1].last))
    .map(([,row])=>({label:row.label,value:row.value}))
  for(const preset of presets.values())if(!ranked.some(r=>r.value===preset.value))ranked.push(preset)
  const pinned=ranked.findIndex(r=>r.label==='Subbat')
  if(pinned>=6)ranked.splice(5,0,...ranked.splice(pinned,1))
  return ranked
}

function ServiceShortcuts({services,value,choose}:{services:Service[];value:string;choose:(s:string)=>void}){
  const choices=useMemo(()=>serviceShortcuts(services),[services])
  const [more,setMore]=useState(false)
  const q=serviceKey(value)
  const matches=choices.filter(r=>serviceKey(r.label+' '+r.value).includes(q))
  const options=matches.length?[...matches,...choices.filter(r=>!matches.includes(r))]:choices
  return <div className="quick-services" role="group" aria-label="Atalhos de serviço">
    {options.slice(0,more?options.length:6).map(r=><button type="button" key={r.value} title={r.value} aria-pressed={serviceKey(r.value)===q} onClick={()=>{choose(r.value);setMore(false)}}>{r.label}</button>)}
    {options.length>6&&<button type="button" aria-expanded={more} onClick={()=>setMore(!more)}>{more?'Menos':'+ Mais'}</button>}
  </div>
}

function ServiceModal({services,storeId,initial,onClose,onSave}:{services:Service[];storeId:string;initial?:Service;onClose:()=>void;onSave:(p:any,quantity?:number)=>Promise<void>}){
  const editingPart=!!initial&&categoryOf(initial)!=='service'
  const [device,setDevice]=useState(initial?.device||'')
  const [description,setDescription]=useState(editingPart?'':initial?.description||'')
  const [amount,setAmount]=useState(initial&&!editingPart?moneyMaskFromNumber(initial.amount):'')
  const [date,setDate]=useState(initial?.service_date||today())
  const [quantity,setQuantity]=useState('1')
  const [photoFile,setPhotoFile]=useState<File|null>(null)
  const [photoPreview,setPhotoPreview]=useState(initial?.photo_url||'')
  const [busy,setBusy]=useState(false)
  const [hasPart,showPart]=useState(editingPart)
  const [outside,setOutside]=useState(initial?.category==='supplier_part')
  const [partName,setPartName]=useState(editingPart?initial.description:'')
  const [shopPrice,setShopPrice]=useState(initial?.category==='shop_part'?moneyMaskFromNumber(initial.amount):'')
  const [sale,setSale]=useState(initial?.category==='supplier_part'?moneyMaskFromNumber(initial.amount):'')
  const [supplier,setSupplier]=useState(initial?.supplier||'')
  const [cost,setCost]=useState(initial?.supplier_cost!=null?moneyMaskFromNumber(initial.supplier_cost):'')
  const price=outside?sale:shopPrice
  const setPrice=outside?setSale:setShopPrice
  const lock=useRef(false)
  const [recState,setRecState]=useState<'idle'|'recording'|'processing'>('idle')
  const [voiceMsg,setVoiceMsg]=useState('')
  const mediaRef=useRef<MediaRecorder|null>(null)
  const chunksRef=useRef<Blob[]>([])
  function pickPhoto(f:File|undefined){
    if(!f) return
    setPhotoFile(f)
    const r=new FileReader(); r.onload=()=>setPhotoPreview(r.result as string); r.readAsDataURL(f)
  }
  async function startRecording(){
    setVoiceMsg('')
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true})
      const rec=new MediaRecorder(stream)
      chunksRef.current=[]
      rec.ondataavailable=e=>{ if(e.data.size>0) chunksRef.current.push(e.data) }
      rec.onstop=async()=>{
        stream.getTracks().forEach(t=>t.stop())
        setRecState('processing')
        try{
          const blob=new Blob(chunksRef.current,{type:rec.mimeType||'audio/webm'})
          const result=await transcribeVoiceService(blob)
          if(result.device) setDevice(result.device)
          if(result.description) setDescription(result.description)
          if(result.amount) setAmount(moneyMaskFromNumber(result.amount))
          setVoiceMsg(result.transcript?`Entendi: "${result.transcript}". Confira os campos antes de salvar.`:'Não consegui entender direito, revise os campos.')
        } catch(err:any){ setVoiceMsg('Erro ao processar áudio: '+err.message) }
        finally { setRecState('idle') }
      }
      mediaRef.current=rec
      rec.start()
      setRecState('recording')
    } catch{ setVoiceMsg('Não consegui acessar o microfone. Verifique a permissão.') }
  }
  function stopRecording(){ mediaRef.current?.stop() }
  const qty=Number(quantity)
  const labor=unmaskMoney(amount),part=hasPart?unmaskMoney(price):0
  async function submit(e:any){
    e.preventDefault()
    if(lock.current)return
    lock.current=true;setBusy(true)
    try{
      if(!Number.isSafeInteger(qty)||qty<1||qty>1000)throw Error('Informe uma quantidade de 1 a 1.000.')
      if(!device.trim())throw Error('Informe o aparelho.')
      if(!hasPart&&!labor)throw Error('Informe a mão de obra ou adicione uma peça.')
      if(hasPart&&(!part||!partName.trim()))throw Error('Informe a peça e o preço de venda.')
      if(hasPart&&outside&&(!supplier.trim()||!cost))throw Error('Informe o fornecedor e o custo.')
      const photo_url=photoFile?await uploadServicePhoto(photoFile):(initial?.photo_url||undefined)
      const common={store_id:storeId,service_date:date,device:device.trim(),...(photo_url?{photo_url}:{})}
      const items:NewItem[]=[]
      if(labor)items.push({...common,description:description.trim(),category:'service',amount:labor,supplier:null,supplier_cost:null})
      if(hasPart)items.push({...common,description:partName.trim(),category:outside?'supplier_part':'shop_part',amount:part,supplier:outside?supplier.trim():null,supplier_cost:outside?unmaskMoney(cost):null})
      if(initial)await onSave(items[0])
      else await onSave(items,qty)
    }catch(e:any){if(e.message)alert(e.message)}finally{lock.current=false;setBusy(false)}
  }
  return <Modal title={initial?(editingPart?'Editar peça':'Editar serviço'):'Novo serviço'} onClose={onClose}><form className="service-entry" onSubmit={submit}>
    <style>{`
      .modal-backdrop:has(.service-entry){grid-template-columns:minmax(0,1fr);padding:12px}
      .modal:has(.service-entry){min-width:0;max-height:92dvh}
      .service-entry,.service-entry *{min-width:0;max-width:100%}
      .service-entry input{width:100%;font-size:16px}
      .quick-services{display:flex;flex-wrap:wrap;gap:6px;margin-top:-6px}
      .quick-services button{border:1px solid var(--border);border-radius:18px;padding:7px 11px;font-size:13px;font-weight:550;line-height:1.25;background:var(--secondary-bg);color:var(--text);overflow-wrap:anywhere;min-height:34px}
      .quick-services button[aria-pressed=true]{background:var(--brand);color:var(--brand-text)}
      .quick-services button[aria-expanded]{background:transparent;color:var(--text-2)}
      .service-entry .piece{display:grid;gap:12px;border:1px solid var(--border);border-radius:14px;padding:13px;background:var(--bg)}
      .service-entry .piece-head{display:flex;align-items:center;justify-content:space-between}
      .service-entry .piece-head button{color:var(--danger-text)}
      .service-entry .tabs{display:grid;grid-template-columns:1fr 1fr;margin:0}
      .service-entry .modal-actions{flex-wrap:wrap}
      .service-entry .payment-total{display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;margin:0}
    `}</style>
    {supabaseConfigured&&!editingPart&&<div className="voice-box"><button type="button" className={'voice-btn'+(recState==='recording'?' recording':'')} disabled={recState==='processing'||busy} onClick={recState==='recording'?stopRecording:startRecording}><Mic size={18}/>{recState==='recording'?'Gravando... toque para parar':recState==='processing'?'Processando áudio...':'Preencher por voz'}</button>{voiceMsg&&<p className="voice-msg">{voiceMsg}</p>}</div>}
    <label>Aparelho<input value={device} onChange={e=>setDevice(e.target.value)} placeholder="Ex.: iPhone 13 Pro" required/></label>
    {!editingPart&&<>
      <label>Serviço<input value={description} onChange={e=>setDescription(e.target.value)} placeholder="Ex.: Substituição de bateria"/></label>
      <ServiceShortcuts services={services} value={description} choose={setDescription}/>
      <label>Mão de obra (R$)<input inputMode="decimal" value={amount} onChange={e=>setAmount(maskMoney(e.target.value))} placeholder="0,00" required={!hasPart}/></label>
    </>}
    {!initial&&!hasPart&&<button type="button" className="secondary" onClick={()=>showPart(true)}><Plus/>Adicionar peça</button>}
    {hasPart&&<section className="piece">
      <div className="piece-head"><b>Peça</b>{!initial&&<button type="button" className="text-button" onClick={()=>showPart(false)}>Remover</button>}</div>
      <div className="tabs">{[false,true].map(v=><button type="button" key={String(v)} aria-pressed={outside===v} className={outside===v?'active':''} onClick={()=>setOutside(v)}>{v?'Fornecedor':'Minha loja'}</button>)}</div>
      <label>Nome da peça<input required value={partName} onChange={e=>setPartName(e.target.value)} placeholder="Ex.: Bateria iPhone 13"/></label>
      {outside&&<><label>Fornecedor local<input required value={supplier} onChange={e=>setSupplier(e.target.value)}/></label><label>Custo unitário (R$)<input required inputMode="decimal" placeholder="0,00" value={cost} onChange={e=>setCost(maskMoney(e.target.value))}/></label></>}
      <label>{outside?'Preço de venda (R$)':'Preço da peça (R$)'}<input required inputMode="decimal" value={price} onChange={e=>setPrice(maskMoney(e.target.value))} placeholder="0,00"/></label>
      {outside&&cost&&sale&&<small>Margem por peça · {money(part-unmaskMoney(cost))} · Uso interno</small>}
      {!initial&&!labor&&<small>Sem mão de obra, apenas a peça será lançada.</small>}
    </section>}
    <div className="form-grid"><label>Data<input type="date" value={date} onChange={e=>setDate(e.target.value)} required/></label>{!initial&&<label>Quantidade<input inputMode="numeric" required value={quantity} onChange={e=>setQuantity(e.target.value.replace(/\D/g,''))}/></label>}</div>
    {!initial&&qty>1&&<small>A quantidade se aplica a todos os itens acima.</small>}
    <label>Foto do aparelho (opcional){photoPreview&&<img className="photo-preview" src={photoPreview} alt=""/>}<input type="file" accept="image/*" capture="environment" onChange={e=>pickPhoto(e.target.files?.[0])}/></label>
    {hasPart&&labor>0&&<small>Mão de obra {money(labor*qty)} + peça {money(part*qty)}</small>}
    <div className="payment-total"><span>Total do cliente</span><b>{money((labor+part)*qty)}</b></div>
    <div className="modal-actions"><button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancelar</button><button className="primary" disabled={busy||recState!=='idle'}>{busy?'Salvando...':initial?'Salvar':hasPart&&labor?'Salvar os dois':hasPart?'Salvar peça':'Salvar serviço'}</button></div>
  </form></Modal>
}

function PaymentModal({total,onClose,onSave}:{total:number;onClose:()=>void;onSave:(amount:number,method:string,note:string,discount:number)=>Promise<void>}){
  const [amount,setAmount]=useState(moneyMaskFromNumber(total)); const [discountText,setDiscountText]=useState('0,00'); const [method,setMethod]=useState('PIX'); const [note,setNote]=useState(''); const [busy,setBusy]=useState(false); const lock=useRef(false)
  const val=unmaskMoney(amount),discount=unmaskMoney(discountText),net=+(total-discount).toFixed(2)
  const invalid=discount<0||discount>=total||val<=0||Math.round((val+discount)*100)>Math.round(total*100)
  function changeDiscount(raw:string){const masked=maskMoney(raw);setDiscountText(masked);setAmount(moneyMaskFromNumber(Math.max(0,total-unmaskMoney(masked))))}
  return <Modal title="Registrar pagamento" onClose={()=>{if(!lock.current)onClose()}}><div className="payment-total"><span>Total selecionado</span><b>{money(total)}</b></div><form onSubmit={async e=>{e.preventDefault();if(lock.current||invalid)return;lock.current=true;setBusy(true);try{await onSave(val,method,note,discount)}catch(err:any){alert(err.message)}finally{lock.current=false;setBusy(false)}}}>
    <label>Desconto geral (R$)<input inputMode="decimal" value={discountText} disabled={busy} onChange={e=>changeDiscount(e.target.value)}/></label>
    <div className="statement-preview"><div className="statement-line"><span>Total antes do desconto</span><b>{money(total)}</b></div><div className="statement-line"><span>Desconto</span><b>− {money(discount)}</b></div><div className="statement-total"><span>Total a pagar</span><b>{money(Math.max(0,net))}</b></div></div>
    {discount>=total&&<div className="info-box" role="alert">O desconto deve ser menor que o total; registre um pagamento de pelo menos R$ 0,01.</div>}
    <label>Valor recebido<input inputMode="decimal" value={amount} disabled={busy} onChange={e=>setAmount(maskMoney(e.target.value))} required/></label>
    {val>0&&val<net&&<div className="info-box">Pagamento parcial. Após o desconto e este recebimento, restam {money(net-val)} em aberto.</div>}
    <label>Forma de pagamento<select value={method} disabled={busy} onChange={e=>setMethod(e.target.value)}><option>PIX</option><option>Dinheiro</option><option>Transferência</option><option>Cartão</option><option>Outro</option></select></label><label>Observação<textarea value={note} disabled={busy} onChange={e=>setNote(e.target.value)} placeholder="Opcional"/></label><div className="modal-actions"><button type="button" className="secondary" disabled={busy} onClick={onClose}>Cancelar</button><button className="primary" disabled={busy||invalid}>{busy?'Registrando...':`Confirmar ${money(val)}`}</button></div></form></Modal>
}

function StatementModal({store,data,businessName,onClose,initialRange}:{store:Store;data:DataSet;businessName:string;onClose:()=>void;initialRange:{start:string;end:string;valid:boolean}}){
  const [start,setStart]=useState(initialRange.start||data.services.filter(s=>s.store_id===store.id).map(s=>s.service_date).sort()[0]||monthStart()); const [end,setEnd]=useState(initialRange.end||today()); const [copied,setCopied]=useState(false)
  const services=data.services.filter(s=>s.store_id===store.id && s.service_date>=start && s.service_date<=end && serviceOutstanding(s.id,data)>0.009).sort((a,b)=>a.service_date.localeCompare(b.service_date))
  const total=services.reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0)
  const text=buildStatementText(businessName,store,services,data,start,end)
  const copy=async()=>{await navigator.clipboard.writeText(text);setCopied(true);setTimeout(()=>setCopied(false),1500)}
  const whats=()=>window.open(`https://wa.me/${normalizePhone(store.phone)}?text=${encodeURIComponent(text)}`,'_blank')
  return <Modal title="Fechamento / cobrança" onClose={onClose}><div className="form-grid"><label>De<input type="date" value={start} onChange={e=>setStart(e.target.value)}/></label><label>Até<input type="date" value={end} onChange={e=>setEnd(e.target.value)}/></label></div><div className="statement-preview"><div className="receipt-brand">{businessName}</div><b>{store.name}</b><span>{dateBR(start)} a {dateBR(end)}</span>{services.map(s=><div className="statement-line" key={s.id}><span>{dateBR(s.service_date)} · {s.device}<small>{s.description}</small></span><b>{money(serviceOutstanding(s.id,data))}</b></div>)}<div className="statement-total"><span>Total em aberto</span><b>{money(total)}</b></div></div><div className="share-actions"><button className="secondary" onClick={copy}><ClipboardCopy/>{copied?'Copiado':'Copiar mensagem'}</button><button className="whatsapp" disabled={!store.phone} onClick={whats}><MessageCircle/>Abrir WhatsApp</button></div></Modal>
}

function ReceiptModal({payment,data,businessName,onClose}:{payment:Payment;data:DataSet;businessName:string;onClose:()=>void}){
  const store=data.stores.find(s=>s.id===payment.store_id)!; const allocs=data.allocations.filter(a=>a.payment_id===payment.id); const rows=allocs.map(a=>({a,s:data.services.find(s=>s.id===a.service_id)})).filter(x=>x.s)
  const remaining=store?storeOpen(store.id,data):0
  const discount=paymentDiscount(payment,data)
  const settled=+(payment.amount+discount).toFixed(2)
  const text=`${businessName}\nComprovante de pagamento\n\nCliente: ${store?.name||'-'}\nData: ${dateBR(payment.paid_at)}\n\n${rows.map(x=>`${x.s!.device} - ${x.s!.description||'Serviço'} - ${money(x.a.amount)}`).join('\n')}\n\n${discount>0?`Total baixado antes do desconto: ${money(settled)}\nDesconto concedido: ${money(discount)}\n`:''}Total recebido: ${money(payment.amount)}\nSaldo atual em aberto: ${money(remaining)}`
  const copy=()=>navigator.clipboard.writeText(text)
  const whats=()=>window.open(`https://wa.me/${normalizePhone(store?.phone||'')}?text=${encodeURIComponent(text)}`,'_blank')
  return <Modal title="Comprovante de pagamento" onClose={onClose}><div className="statement-preview printable"><div className="receipt-brand">{businessName}</div><b>Comprovante de pagamento</b><span>{store?.name}</span><span>{dateBR(payment.paid_at)} · {payment.method}</span>{rows.map(x=><div className="statement-line" key={x.a.id}><span>{x.s!.device}<small>{x.s!.description}</small></span><b>{money(x.a.amount)}</b></div>)}<>{discount>0&&<><div className="statement-line"><span>Total baixado antes do desconto</span><b>{money(settled)}</b></div><div className="statement-line"><span>Desconto concedido</span><b>− {money(discount)}</b></div></>}</><div className="statement-total"><span>Total recebido</span><b>{money(payment.amount)}</b></div><div className="receipt-balance">Saldo atual em aberto: <b>{money(remaining)}</b></div></div><div className="share-actions"><button className="secondary" onClick={copy}><ClipboardCopy/>Copiar</button><button className="secondary" onClick={()=>window.print()}><Download/>Salvar PDF</button><button className="whatsapp" disabled={!store?.phone} onClick={whats}><MessageCircle/>WhatsApp</button></div></Modal>
}

function groupServices(list:Service[]):{key:string;device:string;description:string;amount:number;service_date:string;services:Service[]}[]{
  const map=new Map<string,Service[]>()
  list.forEach(s=>{
    const key=`${s.device}|${s.description}|${s.amount}|${s.service_date}`
    const arr=map.get(key)||[]; arr.push(s); map.set(key,arr)
  })
  return Array.from(map.entries()).map(([key,services])=>({key,device:services[0].device,description:services[0].description,amount:services[0].amount,service_date:services[0].service_date,services}))
}
function servicePaid(serviceId:string,data:DataSet){return data.allocations.filter(a=>a.service_id===serviceId).reduce((s,a)=>s+a.amount,0)}
function serviceOutstanding(serviceId:string,data:DataSet){const srv=data.services.find(s=>s.id===serviceId);return srv?Math.max(0,+((srv.amount-servicePaid(serviceId,data)).toFixed(2))):0}
function storeOpen(storeId:string,data:DataSet){return data.services.filter(s=>s.store_id===storeId).reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0)}
function ageDays(date:string){return Math.floor((Date.now()-new Date(date+'T12:00:00').getTime())/86400000)}
function storeOld(storeId:string,data:DataSet){return data.services.filter(s=>s.store_id===storeId&&ageDays(s.service_date)>30).reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0)}
function normalizePhone(p:string){let d=digits(p); if(d && !d.startsWith('55')) d='55'+d; return d}
function buildStatementText(businessName:string,store:Store,services:Service[],data:DataSet,start:string,end:string){const body=services.map(s=>`${dateBR(s.service_date)} - ${s.device}${s.description?' - '+s.description:''} - ${money(serviceOutstanding(s.id,data))}`).join('\n');const total=services.reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0);return `${businessName}\n\nOlá! Segue seu fechamento:\n\n${body||'Nenhum serviço em aberto no período.'}\n\nTotal em aberto: ${money(total)}\nPeríodo: ${dateBR(start)} a ${dateBR(end)}`}
function buildReminderText(businessName:string,store:Store,services:Service[],data:DataSet){const body=services.map(s=>`${dateBR(s.service_date)} - ${s.device}${s.description?' - '+s.description:''} - ${money(serviceOutstanding(s.id,data))}`).join('\n');const total=services.reduce((sum,s)=>sum+serviceOutstanding(s.id,data),0);return `${businessName}\n\nOlá, ${store.name}! Passando para lembrar do(s) serviço(s) em aberto:\n\n${body}\n\nTotal: ${money(total)}\n\nQualquer dúvida, é só chamar!`}

type Period = { mode:'all'|'month'|'7'|'15'|'custom'; month:string; start:string; end:string }
const localDate=(d:Date)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
function initialPeriod():Period { const end=localDate(new Date()); return {mode:'all',month:end.slice(0,7),start:end.slice(0,7)+'-01',end} }
function periodRange(p:Period,now=new Date()) {
  if(p.mode==='all') return {start:'',end:'',valid:true}
  let start=p.start,end=p.end
  if(p.mode==='month') {
    if(!/^\d{4}-\d{2}$/.test(p.month)) return {start:'',end:'',valid:false}
    const [y,m]=p.month.split('-').map(Number)
    if(m<1||m>12) return {start:'',end:'',valid:false}
    start=p.month+'-01'; end=localDate(new Date(y,m,0))
  } else if(p.mode==='7'||p.mode==='15') {
    end=localDate(now); const first=new Date(now); first.setDate(first.getDate()-Number(p.mode)+1); start=localDate(first)
  }
  return {start,end,valid:!!start&&!!end&&start<=end}
}
function inPeriod(date:string,r:ReturnType<typeof periodRange>){return r.valid&&(!r.start||date>=r.start)&&(!r.end||date<=r.end)}

function PeriodFilter({value,onChange}:{value:Period;onChange:(p:Period)=>void}){
  const range=periodRange(value)
  return <div className="period-filter"><style>{`.period-filter{margin:0 0 20px;padding:16px;border:1px solid var(--border);border-radius:14px;background:var(--surface)}.period-fields{display:flex;flex-wrap:wrap;gap:12px}.period-fields label{display:grid;gap:7px;flex:1;min-width:160px;font-size:13px;font-weight:700;color:var(--text-muted)}.period-fields input,.period-fields select{width:100%;min-width:0;padding:11px 12px;border:1px solid var(--input-border);border-radius:10px;background:var(--surface);color:var(--text)}.period-filter small{display:block;margin-top:10px;color:var(--text-muted)}.period-activity{margin-bottom:20px}.period-activity h3{margin:8px 0}.period-activity p{margin:8px 0}@media(max-width:600px){.period-fields label{min-width:100%}}`}</style><div className="period-fields"><label>Período<select value={value.mode} onChange={e=>onChange({...value,mode:e.target.value as Period['mode']})}><option value="all">Geral — todo o período</option><option value="month">Mês específico</option><option value="7">Últimos 7 dias</option><option value="15">Últimos 15 dias</option><option value="custom">Personalizado</option></select></label>{value.mode==='month'&&<label>Mês e ano<input type="month" value={value.month} onChange={e=>onChange({...value,month:e.target.value})}/></label>}{value.mode==='custom'&&<><label>De<input type="date" value={value.start} max={value.end} onChange={e=>onChange({...value,start:e.target.value})}/></label><label>Até<input type="date" value={value.end} min={value.start} onChange={e=>onChange({...value,end:e.target.value})}/></label></>}</div><small role="status">{!range.valid?'Selecione um período válido: a data final deve ser igual ou posterior à inicial.':value.mode==='all'?'Todos os registros.':`${dateBR(range.start)} a ${dateBR(range.end)} · Lançamentos pela data da nota; recebimentos pela data do pagamento. Saldos em aberto são os atuais dos serviços selecionados.`}</small></div>
}
type ReceiptPart = {payment:Payment; service?:Service; cash:number; discount:number}
// Allocate cash and discounts in integer cents, using the same discount split as serviceDiscount.
function receiptParts(data:DataSet):ReceiptPart[]{
  const services=new Map(data.services.map(s=>[s.id,s]))
  const allocations=new Map<string,Allocation[]>()
  for(const a of data.allocations){const list=allocations.get(a.payment_id)||[];list.push(a);allocations.set(a.payment_id,list)}
  const parts:ReceiptPart[]=[]
  for(const payment of data.payments){
    const rows=(allocations.get(payment.id)||[]).sort((a,b)=>a.service_id.localeCompare(b.service_id)||a.id.localeCompare(b.id))
    const total=rows.reduce((sum,a)=>sum+Math.round(a.amount*100),0)
    const cash=Math.round(payment.amount*100),rebate=Math.max(0,total-cash)
    let running=0,assigned=0
    for(const a of rows){
      const cents=Math.round(a.amount*100),before=total?Math.round(running*rebate/total):0
      running+=cents
      const discount=total?Math.round(running*rebate/total)-before:0
      const received=cents-discount;assigned+=received
      const service=services.get(a.service_id)
      parts.push({payment,service:service?.store_id===payment.store_id?service:undefined,cash:received,discount})
    }
    if(cash>assigned)parts.push({payment,cash:cash-assigned,discount:0})
  }
  return parts
}
function monthLabel(key:string){return key?new Date(key+'-01T12:00:00').toLocaleDateString('pt-BR',{month:'long',year:'numeric'}):'Sem vínculo com serviço'}
function periodReport(services:Service[],payments:Payment[],data:DataSet,category:Category|"all"="all"){
  const parts=receiptParts(data),ids=new Set(services.map(s=>s.id)),paymentIds=new Set(payments.map(p=>p.id))
  const production=new Map<string,{month:string;gross:number;cash:number;discount:number;open:number}>()
  for(const s of services){const month=s.service_date.slice(0,7);const row=production.get(month)||{month,gross:0,cash:0,discount:0,open:0};row.gross+=Math.round(s.amount*100);row.open+=Math.round(serviceOutstanding(s.id,data)*100);production.set(month,row)}
  const cohortParts=parts.filter(p=>p.service&&ids.has(p.service.id))
  for(const p of cohortParts){const row=production.get(p.service!.service_date.slice(0,7))!;row.cash+=p.cash;row.discount+=p.discount}
  const cashParts=parts.filter(p=>paymentIds.has(p.payment.id)&&(category==="all"||(p.service&&categoryOf(p.service)===category)))
  const origins=new Map<string,{month:string;cash:number;discount:number}>()
  for(const p of cashParts){const month=p.service?.service_date.slice(0,7)||'';const row=origins.get(month)||{month,cash:0,discount:0};row.cash+=p.cash;row.discount+=p.discount;origins.set(month,row)}
  return {production:[...production.values()].sort((a,b)=>a.month.localeCompare(b.month)),origins:[...origins.values()].sort((a,b)=>a.month.localeCompare(b.month)),cohortParts,cashParts,cashTotal:cashParts.reduce((sum,p)=>sum+p.cash,0)}
}
function ReceiptDetails({parts,data}:{parts:ReceiptPart[];data:DataSet}){
  const grouped=new Map<string,{payment:Payment;parts:ReceiptPart[]}>()
  for(const part of parts){const row=grouped.get(part.payment.id)||{payment:part.payment,parts:[]};row.parts.push(part);grouped.set(part.payment.id,row)}
  return <>{[...grouped.values()].sort((a,b)=>b.payment.paid_at.localeCompare(a.payment.paid_at)||a.payment.id.localeCompare(b.payment.id)).map(({payment,parts})=><details className="period-receipt" key={payment.id}><summary><span>Recebido em {dateBR(payment.paid_at)} · {data.stores.find(s=>s.id===payment.store_id)?.name||'Lojista'}</span><b>{money(parts.reduce((sum,p)=>sum+p.cash,0)/100)}</b></summary>{parts.map((p,i)=><div className="statement-line" key={i}><span>{p.service?`${categoryLabels[categoryOf(p.service)]} · ${p.service.device} · Lançamento de ${dateBR(p.service.service_date)}`:'Sem vínculo com serviço'}<small>{p.service?.description||''}{p.discount>0?` · Desconto ${money(p.discount/100)}`:''}</small></span><b>{money(p.cash/100)}</b></div>)}</details>)}</>
}
function PeriodActivity({services,payments,data}:{services:Service[];payments:Payment[];data:DataSet}){
  const [category,setCategory]=useState<Category|"all">("all")
  const filteredServices=category==="all"?services:services.filter(s=>categoryOf(s)===category)
  const report=useMemo(()=>periodReport(filteredServices,payments,data,category),[filteredServices,payments,data,category])
  const gross=report.production.reduce((sum,r)=>sum+r.gross,0),received=report.production.reduce((sum,r)=>sum+r.cash,0),discount=report.production.reduce((sum,r)=>sum+r.discount,0)
  return <div className="period-activity"><style>{`.period-report{margin:20px 0}.period-report h2{font-size:20px;margin:0 0 8px}.period-report p{font-size:13px}.period-table-wrap{overflow-x:auto}.period-table{width:100%;border-collapse:collapse;text-align:left;font-size:13px}.period-table th,.period-table td{padding:12px 9px;border-bottom:1px solid var(--border);white-space:nowrap}.period-table th{color:var(--text-muted);font-weight:600}.period-receipt{border-bottom:1px solid var(--border);padding:12px 0}.period-receipt summary{cursor:pointer;display:flex;justify-content:space-between;gap:12px;font-size:13px}.period-receipt summary b{white-space:nowrap}.period-report .metric-grid{margin:16px 0}.period-report>details>summary{cursor:pointer;font-weight:650;padding:16px 0}`}</style>
    <SupplierReport services={services} data={data}/><CategorySummary services={services} payments={payments} data={data}/><label>Detalhar categoria<select value={category} onChange={e=>setCategory(e.target.value as Category|"all")}><option value="all">Total geral — todas as categorias</option>{Object.entries(categoryLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><section className="panel period-report"><h2>Produção pela data do lançamento</h2><p>Lançamentos da categoria e do período selecionados. O recebido inclui pagamentos em qualquer data, inclusive nos meses seguintes. Os saldos são atuais.</p>
    <div className="metric-grid"><Metric label="Total produzido / lançado" value={money(gross/100)} strong/><Metric label="Já recebido desses serviços" value={money(received/100)}/><Metric label="Descontos desses serviços" value={money(discount/100)}/><Metric label="Saldo atual desses serviços" value={money(report.production.reduce((sum,r)=>sum+r.open,0)/100)}/></div>
    {report.production.length?<div className="period-table-wrap"><table className="period-table"><thead><tr><th>Mês do serviço</th><th>Lançado</th><th>Recebido até agora</th><th>Descontos</th><th>Em aberto hoje</th></tr></thead><tbody>{report.production.map(r=><tr key={r.month}><td>{monthLabel(r.month)}</td><td>{money(r.gross/100)}</td><td>{money(r.cash/100)}</td><td>{money(r.discount/100)}</td><td>{money(r.open/100)}</td></tr>)}</tbody></table></div>:<p>Nenhum serviço lançado no período.</p>}
    <details><summary>Quando esses serviços foram pagos</summary><p>Valores referentes apenas aos serviços selecionados, mesmo que o pagamento tenha incluído outras notas.</p><ReceiptDetails parts={report.cohortParts} data={data}/>{!report.cohortParts.length&&<p>Nenhum recebimento vinculado a esses serviços.</p>}</details></section>
    <section className="panel period-report"><h2>Entradas pela data do pagamento</h2><p>Dinheiro que entrou no período selecionado, separado pelo mês de origem dos serviços. Descontos não entram no total recebido.</p><div className="payment-total"><span>Total recebido no período</span><b>{money(report.cashTotal/100)}</b></div>
    {report.origins.length?<div className="period-table-wrap"><table className="period-table"><thead><tr><th>Referente a serviços de</th><th>Dinheiro recebido</th><th>Desconto concedido</th></tr></thead><tbody>{report.origins.map(r=><tr key={r.month}><td>{monthLabel(r.month)}</td><td>{money(r.cash/100)}</td><td>{money(r.discount/100)}</td></tr>)}</tbody></table></div>:<p>Nenhum recebimento no período.</p>}
    <details><summary>Detalhar recebimentos e notas de origem</summary><ReceiptDetails parts={report.cashParts} data={data}/></details><p>As duas visões descrevem os mesmos pagamentos por critérios diferentes. Não some os totais entre elas.</p></section>
  </div>
}

// A payment amount is cash received; allocations settle principal (cash + discount).
// Keeping these distinct preserves cash reports and the original service values.
function planSettlement(storeId:string,ids:string[],amount:number,discount:number,data:DataSet){
  const cash=Math.round(amount*100),rebate=Math.round(discount*100)
  if(!Number.isFinite(amount)||!Number.isFinite(discount)||cash<=0||rebate<0) throw new Error('Valor ou desconto inválido.')
  const selected=data.services.filter(s=>ids.includes(s.id)&&s.store_id===storeId).sort((a,b)=>a.service_date.localeCompare(b.service_date)||a.id.localeCompare(b.id))
  if(new Set(ids).size!==selected.length) throw new Error('Seleção de serviços inválida. Selecione novamente.')
  const cap=selected.reduce((sum,s)=>sum+Math.round(serviceOutstanding(s.id,data)*100),0)
  if(cash+rebate>cap) throw new Error('Pagamento e desconto ultrapassam o saldo selecionado.')
  let remaining=cash+rebate
  const allocations:{service_id:string;amount:number}[]=[]
  for(const s of selected){const part=Math.min(Math.round(serviceOutstanding(s.id,data)*100),remaining);if(part>0)allocations.push({service_id:s.id,amount:part/100});remaining-=part}
  return allocations
}
function paymentDiscount(p:Payment,data:DataSet){
  const settled=data.allocations.filter(a=>a.payment_id===p.id).reduce((sum,a)=>sum+Math.round(a.amount*100),0)
  return Math.max(0,settled-Math.round(p.amount*100))/100
}
function serviceDiscount(id:string,data:DataSet){
  let cents=0
  for(const p of data.payments){
    const rebate=Math.round(paymentDiscount(p,data)*100)
    if(!rebate)continue
    const allocs=data.allocations.filter(a=>a.payment_id===p.id).sort((a,b)=>a.service_id.localeCompare(b.service_id)||a.id.localeCompare(b.id))
    const total=allocs.reduce((sum,a)=>sum+Math.round(a.amount*100),0)
    let running=0
    for(const a of allocs){const before=Math.round(running*rebate/total);running+=Math.round(a.amount*100);if(a.service_id===id)cents+=Math.round(running*rebate/total)-before}
  }
  return cents/100
}
function duplicatePayload(s:Service){return {store_id:s.store_id,service_date:s.service_date,device:s.device,description:s.description,category:categoryOf(s),supplier:s.supplier??null,supplier_cost:s.supplier_cost??null,amount:s.amount,...(s.photo_url?{photo_url:s.photo_url}:{})}}

function CategorySummary({services,payments,data}:{services:Service[];payments:Payment[];data:DataSet}){
 return <div className="metric-grid">{(Object.keys(categoryLabels) as Category[]).map(category=>{
 const selected=services.filter(s=>categoryOf(s)===category),r=periodReport(selected,payments,data,category)
 const sum=(key:'gross'|'cash'|'discount'|'open')=>r.production.reduce((n,p)=>n+p[key],0)/100
 return <section className="metric" key={category}><span>{categoryLabels[category]}</span><b>{money(sum('gross'))}</b><small>Lançado no período</small><small>Recebido desses lançamentos: {money(sum('cash'))}</small><small>Descontos: {money(sum('discount'))}</small><small>Pendente: {money(sum('open'))}</small><small>Entrou no período: {money(r.cashTotal/100)}</small></section>
 })}</div>
}

async function readRows(table:string,active=false){
 const rows:any[]=[]
 for(let i=0;;i+=500){
  let q=supabase.from(table).select('*').order('id').range(i,i+499)
  if(active) q=q.is('canceled',null)
  const {data,error}=await q
  if(error)throw error
  rows.push(...data)
  if(data.length<500)return rows
 }
}
function reason(){
 const why=prompt('Qual o motivo desta alteração?')?.trim()
 if(!why)throw Error('Alteração não realizada. O motivo é obrigatório.')
 return why
}
async function correct(table:string,row:any,values:any){
 const {error,data}=await supabase.from(table).update({...values,change_reason:reason()}).eq('id',row.id).eq('revision',row.revision).select('id')
 if(error)throw error
 if(!data.length)throw Error('O registro mudou. Atualize a página.')
}
async function cancelEntry(kind:string,target:string|null,refresh:()=>Promise<void>,batch?:string){
 try{
 const {error}=await supabase.rpc('cc_cancel',{kind,target,why:reason(),restore_batch:batch||null})
 if(error)throw error
 await refresh();return true
 }catch(e:any){alert(e.code==='23505'?'Já existe um fechamento para essa data.':e.message);return false}
}
function useIdleLock(){
 useEffect(()=>{
 if(!supabaseConfigured)return
 let last=Date.now(),blocked=false
 const check=()=>{if(Date.now()-last>=30*60000&&!blocked){blocked=true;supabase.auth.getSession().then(async r=>{if(r.data.session){await supabase.auth.signOut({scope:'local'})}blocked=false;last=Date.now()})}}
 const touch=()=>{check();last=Date.now()}
 const events=['pointerdown','keydown','scroll','visibilitychange']
 events.forEach(e=>document.addEventListener(e,touch,true))
 const id=setInterval(check,15000)
 return ()=>{clearInterval(id);events.forEach(e=>document.removeEventListener(e,touch,true))}
 },[])
}
function SupplierReport({services,data}:{services:Service[],data:DataSet}){
 const groups=new Map<string,{qty:number,cost:number,sale:number,discount:number}>()
 let missing=0
 for(const s of services){
 if(s.category!=='supplier_part')continue
 if(s.supplier_cost==null){missing++;continue}
 const key=s.supplier!.trim().toLocaleUpperCase('pt-BR')
 const g=groups.get(key)||{qty:0,cost:0,sale:0,discount:0}
 g.qty++;g.cost+=Math.round(s.supplier_cost*100);g.sale+=Math.round(s.amount*100);g.discount+=Math.round(serviceDiscount(s.id,data)*100);groups.set(key,g)
 }
 if(!groups.size&&!missing)return null
 const total=[...groups.values()].reduce((a,g)=>a+g.sale-g.cost-g.discount,0)
 return <details className="panel cc"><summary>Margem de fornecedores · {money(total/100)}</summary><p>Uso interno · vendas lançadas menos custos e descontos, inclusive vendas a prazo.</p>{[...groups].map(([name,g])=><div key={name} className="ccrow"><div><b>{name} · {g.qty} peça(s)</b><small>Venda {money(g.sale/100)} · Custo {money(g.cost/100)} · Desconto {money(g.discount/100)}</small></div><div><b>{money((g.sale-g.cost-g.discount)/100)}</b><small>Média {money((g.sale-g.cost-g.discount)/100/g.qty)}</small></div></div>)}{!!missing&&<p>{missing} sem custo informado, fora do cálculo.</p>}</details>
}
const titles:Record<string,string>={services:'Lançamentos',payments:'Recebimentos',stores:'Lojistas',daily_cash:'Caixa',closed_months:'Fechamentos',payment_allocations:'Baixas',finance_history:'Histórico'}
function Cash({data,refresh}:{data:DataSet;refresh:()=>Promise<void>}){
 const [rows,setRows]=useState<any[]>([]),[months,setMonths]=useState<any[]>([]),[history,setHistory]=useState<any[]>([])
 const [mode,modeSet]=useState('month'),[month,M]=useState(today().slice(0,7)),[start,S]=useState(today().slice(0,7)+'-01'),[end,E]=useState(today())
 const [edit,setEdit]=useState<any>(null),[busy,B]=useState(false),[ready,R]=useState(false),[error,err]=useState(''),[limit,L]=useState(30)
 const [day,D]=useState(today()),[amount,A]=useState(''),[negative,N]=useState(false),[note,T]=useState('')
 async function load(){
  if(!supabaseConfigured)return
  try{const [a,b,h]=await Promise.all([readRows('daily_cash',true),readRows('closed_months'),readRows('finance_history')])
  setRows(a.sort((x,y)=>y.day.localeCompare(x.day)));setMonths(b);setHistory(h.sort((x,y)=>y.created_at.localeCompare(x.created_at)));R(true);err('')}catch(e:any){err(e.message)}
 }
 useEffect(()=>{load()},[])
 const valid=mode==='all'||(mode==='custom'?!!start&&!!end&&start<=end:!!month)
 const match=(d:string)=>valid&&(mode==='all'||(mode==='custom'?d>=start&&d<=end:d.startsWith(mode==='year'?month.slice(0,4):month)))
 const list=rows.filter(r=>match(r.day))
 const locked=months.find(m=>m.month===month+'-01')
 const sum=(r:any[])=>r.reduce((n,x)=>n+Math.round(x.amount*100),0)/100
 const total=sum(list)
 const scoped=data.services.filter(s=>match(s.service_date))
 const missed=Array.from({length:31},(_,i)=>month+'-'+String(i+1).padStart(2,'0')).filter(d=>valid&&mode==='month'&&d<today()&&new Date(d+'T12:00:00').getMonth()+1===Number(month.slice(5))&&!list.some(x=>x.day===d))
 function open(r?:any){setEdit(r||{});D(r?.day||today());T(r?.note||'');N(r?.amount<0);A(r?moneyMaskFromNumber(Math.abs(r.amount)):'')}
 async function act(fn:()=>Promise<void>){if(busy)return;B(true);try{await fn();await load()}catch(e:any){alert(e.code==='23505'?'Já existe fechamento para essa data. Edite o registro existente.':e.message)}finally{B(false)}}
 async function save(){
  const values={day,note,amount:(negative?-1:1)*unmaskMoney(amount)}
  if(edit.id)await correct('daily_cash',edit,values)
  else {const {error}=await supabase.from('daily_cash').insert(values);if(error)throw error}
  if(!match(day)){M(day.slice(0,7));modeSet('month')}setEdit(null)
 }
 async function lock(){
 if(!confirm((locked?.locked?'Reabrir ':'Bloquear lançamentos e alterações de ')+month+'?'))return
 if(locked)await correct('closed_months',locked,{locked:!locked.locked})
 else {const {error}=await supabase.from('closed_months').insert({month:month+'-01'});if(error)throw error}
 }
 const max=Math.max(1,...list.map(r=>Math.abs(r.amount)))
 const retro=history.filter(h=>h.previous&&String(h.current_data.day||h.current_data.service_date||h.current_data.paid_at||'').slice(0,7)<new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Bahia'}).format(new Date(h.created_at)).slice(0,7)&&(h.current_data.day||h.current_data.service_date||h.current_data.paid_at)&&match(h.current_data.day||h.current_data.service_date||h.current_data.paid_at))
 const batches=new Map<string,any[]>()
 for(const h of history){const k=h.current_data.canceled||h.previous?.canceled;if(k&&!batches.has(k))batches.set(k,history.filter(x=>x.current_data.canceled===k||x.previous?.canceled===k))}
 const restored=new Set(history.filter(h=>h.previous?.canceled&&!h.current_data.canceled).map(h=>h.previous.canceled))
 if(!supabaseConfigured)return <Page>O caixa exige acesso à conta online.</Page>
 if(!ready)return <Page>{error||'Carregando caixa…'}{error&&<button onClick={load}>Tentar novamente</button>}</Page>
 return <Page><div className="cc"><Header title="Caixa diário" subtitle="Resultado do livro-caixa, separado das contas dos lojistas." action={<button className="primary" onClick={()=>open()}><Plus/>Lançar dia</button>}/>
 {error&&<p role="alert">{error}</p>}
 <div className="panel"><div className="form-grid"><label>Período<select value={mode} onChange={e=>modeSet(e.target.value)}><option value="month">Mês</option><option value="year">Ano</option><option value="custom">Personalizado</option><option value="all">Geral</option></select></label>
 {mode==='month'&&<label>Mês<input type="month" value={month} onChange={e=>M(e.target.value)}/></label>}
 {mode==='year'&&<label>Ano<select value={month.slice(0,4)} onChange={e=>M(e.target.value+'-01')}>{[...new Set([today(),month,...rows.map(r=>r.day),...data.services.map(s=>s.service_date)].map(d=>d.slice(0,4)))].sort().reverse().map(y=><option key={y}>{y}</option>)}</select></label>}
 {mode==='custom'&&<><label>De<input type="date" value={start} onChange={e=>S(e.target.value)}/></label><label>Até<input type="date" value={end} onChange={e=>E(e.target.value)}/></label></>}</div>
 {!valid&&<p>Confira as datas.</p>}
 <div className="payment-total"><span>Resultado acumulado</span><b>{money(total)}</b></div>
 <div className="metric-grid"><Metric label="Dias positivos" value={money(sum(list.filter(r=>r.amount>0)))}/><Metric label="Dias negativos" value={money(sum(list.filter(r=>r.amount<0)))}/><Metric label="Média por dia lançado" value={list.length?money(total/list.length):'—'}/><Metric label="Dias lançados" value={String(list.length)}/></div>
 {mode==='month'&&valid&&<><button className="secondary" disabled={busy} onClick={()=>act(lock)}>{locked?.locked?'Mês fechado · Reabrir':'Fechar mês'}</button><p>O bloqueio inclui as notas e os pagamentos datados neste mês. Notas antigas ainda podem receber pagamentos em meses abertos.</p></>}
 {!!missed.length&&<details><summary>{missed.length} dias sem lançamento</summary>{missed.map(d=>d.slice(-2)).join(', ')}</details>}</div>
 <section className="panel"><h2>Contas dos lojistas</h2><p>Saldo atual dos lançamentos do período, separado do caixa.</p>{Object.entries(categoryLabels).map(([k,v])=>{const items=scoped.filter(s=>categoryOf(s)===k);return <div className="ccrow" key={k}><span>{v} · {items.length}</span><b>{money(items.reduce((n,s)=>n+serviceOutstanding(s.id,data),0))}</b></div>})}
 <SupplierReport services={scoped} data={data}/></section>
 <section className="panel"><h2>Resultado por dia</h2>{!list.length&&<p>Nenhum fechamento neste período.</p>}
 {list.map(r=><div className="ccrow" key={r.id}><div className="grow"><b>{dateBR(r.day)}</b><small>{r.note}</small><div className="track"><div style={{width:Math.abs(r.amount)*100/max+'%',background:r.amount<0?'var(--danger-text)':'var(--success-text)'}}/></div></div><b style={{color:r.amount<0?'var(--danger-text)':'var(--success-text)'}}>{money(r.amount)}</b><button className="icon" aria-label="Editar dia" onClick={()=>open(r)}><Pencil/></button><button className="icon danger" aria-label="Cancelar dia" onClick={()=>confirm('Cancelar este fechamento?')&&cancelEntry('daily_cash',r.id,load)}><Trash2/></button></div>)}</section>
 {!!retro.length&&<details className="panel"><summary>{retro.length} alteração(ões) em meses anteriores no período</summary>{retro.map(h=><p key={h.id}>{titles[h.entity]} · {h.current_data.day||h.current_data.service_date||h.current_data.paid_at} · {h.reason}</p>)}</details>}
 <details className="panel"><summary>Histórico de alterações</summary><p>Desde a ativação do histórico · todos os períodos</p>
 {history.slice(0,limit).map(h=>{const a=h.current_data,b=h.previous,k=a.canceled;return <details key={h.id}><summary>{titles[h.entity]} · {k?'Cancelamento':b?.canceled?'Recuperação':b?'Alteração':'Cadastro'} · {new Date(h.created_at).toLocaleString('pt-BR',{timeZone:'America/Bahia'})}</summary>
 <p>{h.actor} · {h.reason||'Registro inicial'}</p><p>{a.name||a.device||a.day||a.paid_at||a.month} {a.description} {a.amount!=null?money(a.amount):''}</p>
 {Object.keys(a).filter(f=>!['id','user_id','created_at','revision','change_reason','canceled'].includes(f)&&a[f]!==b?.[f]&&(a[f]!=null||b?.[f]!=null)).map(f=><small key={f}>{fieldName(f)} · {b?String(b[f]??'—')+' → ':''}{String(a[f]??'—')}</small>)}
 {k&&!restored.has(k)&&<button className="secondary" onClick={()=>confirm('Recuperar todos os '+batches.get(k)?.length+' registros deste cancelamento?')&&cancelEntry('restore',null,refresh,k)}>Recuperar cancelamento</button>}</details>})}
 {limit<history.length&&<button className="secondary" onClick={()=>L(limit+30)}>Mostrar mais</button>}</details>
 <button className="secondary" disabled={busy} onClick={()=>act(exportBook)}><Download/>Excel completo · uso interno</button>
 {edit&&<Modal title={edit.id?'Editar dia':'Lançar dia'} onClose={()=>setEdit(null)}><form onSubmit={e=>{e.preventDefault();act(save)}}>
 <label>Data<input type="date" required value={day} max={today()} onChange={e=>D(e.target.value)}/></label>
 <div className="tabs">{[false,true].map(v=><button type="button" key={String(v)} className={negative===v?'active':''} onClick={()=>N(v)}>{v?'− Negativo':'+ Positivo ou zero'}</button>)}</div>
 <label>Resultado do dia (R$)<input inputMode="decimal" required placeholder="0,00" value={amount} onChange={e=>{if(e.target.value.includes('-'))N(true);A(maskMoney(e.target.value))}}/></label>
 <label>Observação opcional<textarea value={note} onChange={e=>T(e.target.value)}/></label><button className="primary" disabled={busy}>Salvar {money((negative?-1:1)*unmaskMoney(amount))}</button></form></Modal>}
 </div></Page>
}
function fieldName(k:string){return ({name:'Nome',amount:'Valor',day:'Data',note:'Observação',device:'Aparelho',description:'Descrição',supplier:'Fornecedor',supplier_cost:'Custo',service_date:'Data do lançamento',category:'Categoria',locked:'Bloqueado',month:'Mês',phone:'Telefone',paid_at:'Data do pagamento',method:'Forma de pagamento',store_id:'Lojista',service_id:'Nota',payment_id:'Pagamento',canceled:'Cancelamento',user_id:'Conta',reason:'Motivo',actor:'Autor',created_at:'Criado em',previous:'Antes',current_data:'Depois'} as Record<string,string>)[k]||k}
async function exportBook(){
 const {zipSync,strToU8}=await import('fflate')
 const files:Record<string,Uint8Array>={}
 const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main',rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
 const put=(path:string,xml:string)=>files[path]=strToU8('<?xml version="1.0" encoding="UTF-8"?>'+xml)
 const esc=(x:any)=>String(typeof x==='object'&&x?JSON.stringify(x):x??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
 const tables=Object.keys(titles)
 let sheets='',links='',types=''
 for(const [idx,t] of tables.entries()){
  const n=idx+1,rows=await readRows(t),keys=Object.keys(rows[0]||{})
  const sheet=[keys.map(fieldName),...rows.map(r=>keys.map(k=>r[k]))].map((row,i)=>'<row r="'+(i+1)+'">'+row.map(v=>typeof v==='number'?'<c><v>'+v+'</v></c>':'<c t="inlineStr"><is><t xml:space="preserve">'+esc(v)+'</t></is></c>').join('')+'</row>').join('')
  put('xl/worksheets/sheet'+n+'.xml','<worksheet xmlns="'+ns+'"><sheetData>'+sheet+'</sheetData></worksheet>')
  sheets+='<sheet name="'+titles[t]+'" sheetId="'+n+'" r:id="r'+n+'"/>'
  links+='<Relationship Id="r'+n+'" Type="'+rel+'/worksheet" Target="worksheets/sheet'+n+'.xml"/>'
  types+='<Override PartName="/xl/worksheets/sheet'+n+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
 }
 const wrap=(content:string)=>'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+content+'</Relationships>'
 put('_rels/.rels',wrap('<Relationship Id="r1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/>'))
 put('xl/_rels/workbook.xml.rels',wrap(links))
 put('xl/workbook.xml','<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><sheets>'+sheets+'</sheets></workbook>')
 put('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+types+'</Types>')
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([zipSync(files)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));a.download='Centro-Contas-interno-'+today()+'.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000)
}
