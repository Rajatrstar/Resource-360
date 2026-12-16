// Project Allocation Planner + Resource Assignment Management (PRD section 5; Resource Assignment Management requirement).
// All business rules and permissions are enforced by the backend (app/services/allocation_rules.py, app/api/planner.py);
// the UI mirrors them only for guidance. Every value shown here is loaded from the database via the API.
import React,{useEffect,useMemo,useRef,useState} from 'react';
import{ChevronRight,ChevronDown,ChevronLeft,Search,Lock,Unlock,AlertTriangle,Plus,Copy,Layers,UserMinus,X,CalendarDays,ChevronsDownUp,ChevronsUpDown,CheckCircle2,Pencil,History,ArrowUp,ArrowDown,ArrowUpDown}from'lucide-react';

// ---- date helpers (local time, ISO yyyy-mm-dd strings; never toISOString, which shifts dates in IST) ----
const pad=n=>String(n).padStart(2,'0');
const toIso=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const parse=s=>new Date(s+'T00:00:00');
const addDays=(s,n)=>{const d=parse(s);d.setDate(d.getDate()+n);return toIso(d)};
const addWeeks=(s,n)=>addDays(s,7*n);
const monday=s=>{const d=parse(s);d.setDate(d.getDate()-((d.getDay()+6)%7));return toIso(d)};
const weeksBetween=(a,b)=>Math.round((parse(monday(b))-parse(monday(a)))/(7*864e5))+1;
const fmt=(s,y)=>s?parse(s).toLocaleDateString('en-IN',{day:'2-digit',month:'short',...(y?{year:'2-digit'}:{})}):'—';
const num=v=>v==null?'':Number.isInteger(v)?String(v):Number(v).toFixed(1);
const outside=(p,a,week)=>(p.start_date&&addDays(week,6)<p.start_date)||(p.end_date&&week>p.end_date)||(a&&a.start_date&&addDays(week,6)<a.start_date)||(a&&a.end_date&&week>a.end_date);
const heatClass=p=>p===0?'h0':p<50?'h1':p<80?'h2':p<=100?'h3':'h4';
// Weekly hours rule (mirrors backend allocation_rules.prorated_hours): full-week hours x working days (Mon-Fri)
// the assignment covers that week / 5, in 0.5-hour steps. Used only for previews; the server does the real calculation.
const workDays=(week,start,end)=>[0,1,2,3,4].map(i=>addDays(week,i)).filter(d=>(!start||d>=start)&&(!end||d<=end)).length;
const prorate=(full,week,start,end)=>Math.round(full*workDays(week,start,end)/5*2)/2;
const weekPreview=(full,start,end)=>{if(!full||!start||!end||end<start)return '';const w1=monday(start),wN=monday(end);const a=prorate(full,w1,start,end),b=prorate(full,wN,start,end);
return w1===wN?`Only week ${fmt(w1)}: ${num(a)}h (${workDays(w1,start,end)} working days)`:`Full weeks ${num(full)}h · first week ${fmt(w1)}: ${num(a)}h (${workDays(w1,start,end)} days) · last week ${fmt(wN)}: ${num(b)}h (${workDays(wN,start,end)} days)`};
const CLOSED=['closed','completed','cancelled'];
const projOf=(a,extra={})=>({id:a.project_id,name:a.project,status:a.project_status,start_date:a.project_start,end_date:a.project_end,closed:CLOSED.includes((a.project_status||'').toLowerCase()),...extra});

const INACTIVE=[...CLOSED,'inactive'];
// Prefer the server's verdict (covers closed clients too); fall back to the status rule for older payloads.
const acceptsAssignments=p=>p.accepts_assignments!==undefined?p.accepts_assignments:!INACTIVE.includes((p.status||'').toLowerCase());
// Shared API caller: returns parsed JSON or throws an Error carrying status, validation errors, code and conflicts.
export function makeCall(api,token){return async function call(path,opts={}){const r=await fetch(api+path,{...opts,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(opts.headers||{})}});let b=null;try{b=await r.json()}catch{}
if(!r.ok){const d=b&&b.detail;const e=new Error(typeof d==='string'?d:(d&&d.message)||(Array.isArray(d)?d.map(x=>`${(x.loc||[]).slice(-1)[0]||''}: ${x.msg}`).join('; '):`Request failed (${r.status})`));e.status=r.status;e.errors=d&&d.errors||[];e.code=d&&d.code;e.conflicts=d&&d.conflicts||[];throw e}return b}}

export default function Planner({api,token,navigate}){
const [start,setStart]=useState(monday(toIso(new Date())));const [nWeeks,setNWeeks]=useState(12);
const [view,setView]=useState('client');const [status,setStatus]=useState('Active');
const [q,setQ]=useState('');const [qd,setQd]=useState('');const [clientF,setClientF]=useState('');const [projectF,setProjectF]=useState('');const [resourceF,setResourceF]=useState('');const [billF,setBillF]=useState('');const [onlyHours,setOnlyHours]=useState(false);
const [pstatF,setPstatF]=useState('');const [roleF,setRoleF]=useState('');const [roles,setRoles]=useState([]);
const [sort,setSort]=useState({key:'client',order:'asc'});const [gsort,setGsort]=useState('name');const [page,setPage]=useState(1);const [pageSize,setPageSize]=useState(25);
const [data,setData]=useState(null);const [list,setList]=useState(null);const [clients,setClients]=useState([]);const [projects,setProjects]=useState([]);const [people,setPeople]=useState([]);
const [open,setOpen]=useState(null);const [unlockPast,setUnlockPast]=useState(false);const [toast,setToast]=useState(null);const [modal,setModal]=useState(null);const [loading,setLoading]=useState(false);const toastTimer=useRef();

const call=useMemo(()=>makeCall(api,token),[api,token]);
// Planning horizon (single source of truth: GET /api/planning-horizon). Week navigation stays inside it.
const [hz,setHz]=useState(null);useEffect(()=>{call('/api/planning-horizon').then(setHz).catch(()=>{})},[call]);
const lastStart=hz?addWeeks(hz.last_week,-(Math.min(nWeeks,hz.week_count)-1)):null;
const go=s=>{let w=monday(s);if(hz){if(w>lastStart)w=lastStart;if(w<hz.first_week)w=hz.first_week}setStart(w)};
useEffect(()=>{if(hz)go(start)},[hz,nWeeks]);
function notify(type,msg,list=[]){clearTimeout(toastTimer.current);setToast({type,msg,list});toastTimer.current=setTimeout(()=>setToast(null),type==='error'?12000:list.length?9000:4500)}

useEffect(()=>{Promise.all([call('/api/clients'),call('/api/projects'),call('/api/resources'),call('/api/assignment-roles')]).then(([c,p,r,ro])=>{setClients(c);setProjects(p);setPeople(r);setRoles(ro)}).catch(e=>notify('error',e.message))},[]);
useEffect(()=>{const t=setTimeout(()=>setQd(q),300);return()=>clearTimeout(t)},[q]);
useEffect(()=>{setPage(1)},[qd,clientF,projectF,resourceF,billF,pstatF,roleF,onlyHours,status,view,sort,gsort,pageSize]);
async function loadPlanner(quiet){if(!quiet)setLoading(true);try{const d=await call(`/api/planner?start=${start}&weeks=${nWeeks}&status=${status}`);setData(d);setOpen(o=>o||Object.fromEntries(d.clients.map(c=>['c'+c.id,true])))}catch(e){notify('error',e.message)}finally{setLoading(false)}}
async function loadList(quiet){if(!quiet)setLoading(true);const ps=new URLSearchParams({start,weeks:nWeeks,status,q:qd,sort:sort.key,order:sort.order,page,page_size:pageSize,only_with_hours:onlyHours});
if(clientF)ps.set('client_id',clientF);if(projectF)ps.set('project_id',projectF);if(resourceF)ps.set('resource_id',resourceF);if(billF)ps.set('billable',billF);if(pstatF)ps.set('project_status',pstatF);if(roleF)ps.set('role',roleF);
try{setList(await call('/api/assignments?'+ps))}catch(e){notify('error',e.message)}finally{setLoading(false)}}
const reload=quiet=>view==='list'?loadList(quiet):loadPlanner(quiet);
useEffect(()=>{if(view!=='list')loadPlanner()},[start,nWeeks,status,view]);
useEffect(()=>{if(view==='list')loadList()},[view,start,nWeeks,status,qd,clientF,projectF,resourceF,billF,pstatF,roleF,onlyHours,sort,page,pageSize]);

// Apply a saved cell change locally to the grouped grid (all totals are additive) instead of reloading.
function patch(aId,wi,newH){setData(d=>{let rid=null,delta=0;const cl=d.clients.map(c=>{let cd=0;const ps=c.projects.map(p=>{const i=p.assignments.findIndex(a=>a.id===aId);if(i<0)return p;const a=p.assignments[i];delta=newH-a.hours[wi];cd=delta;rid=a.resource_id;
const hours=a.hours.slice();hours[wi]=newH;const as=p.assignments.slice();as[i]={...a,hours,window_total:a.window_total+delta,lifetime_total:a.lifetime_total+delta};const weekly=p.weekly.slice();weekly[wi]+=delta;
return{...p,assignments:as,weekly,window_total:p.window_total+delta,lifetime_total:p.lifetime_total+delta}});if(!cd)return c;const weekly=c.weekly.slice();weekly[wi]+=cd;return{...c,projects:ps,weekly,window_total:c.window_total+cd}});
const pt={...d.person_week_totals};if(rid!=null){const arr=pt[rid].slice();arr[wi]+=delta;pt[rid]=arr}return{...d,clients:cl,person_week_totals:pt}})}
async function saveCell(a,p,wi,week,hours,prev){const meta=view==='list'?list:data;try{const r=await call('/api/allocations',{method:'PUT',body:JSON.stringify({assignment_id:a.id,week_start:week,hours,expected_hours:prev,override_past:week<meta.current_week&&unlockPast})});
if(view==='list')loadList(true);else patch(a.id,wi,hours);if(r.warnings&&r.warnings.length)notify('warn','Saved with warnings',r.warnings);return true}catch(e){notify('error',e.message,e.errors.map(x=>x.error));if(e.status===409)reload(true);return false}}
function done(msg,warnings=[]){setModal(null);notify(warnings.length?'warn':'success',msg,warnings);reload(true)}

const meta=view==='list'?list:data;
const s=qd.trim().toLowerCase();const anyFilter=!!(s||clientF||projectF||resourceF||billF||pstatF||roleF||onlyHours);
const pstatOk=p=>!pstatF||(pstatF==='Not set'?!p.status:p.status===pstatF);
const match=(a,p,c)=>(!clientF||String(c.id)===clientF)&&(!projectF||String(p.id)===projectF)&&pstatOk(p)&&(!roleF||a.role===roleF)&&(!resourceF||String(a.resource_id)===resourceF)&&(!billF||(billF==='Not set'?!a.billable:a.billable===billF))&&(!onlyHours||a.window_total>0)&&(!s||`${c.name} ${p.name} ${a.resource} ${a.role||''}`.toLowerCase().includes(s));
const cmp=(x,y)=>gsort==='total'?y.lifetime_total-x.lifetime_total:gsort==='window'?y.window_total-x.window_total:x.name.localeCompare(y.name);
const tree=useMemo(()=>{if(!data)return[];return data.clients.map(c=>{const ps=c.projects.map(p=>{const as=p.assignments.filter(a=>match(a,p,c)).sort((x,y)=>gsort==='name'?x.resource.localeCompare(y.resource):gsort==='total'?y.lifetime_total-x.lifetime_total:y.window_total-x.window_total);
const keep=as.length||(!anyFilter)||((!s||`${c.name} ${p.name}`.toLowerCase().includes(s))&&!resourceF&&!billF&&!roleF&&!onlyHours&&pstatOk(p)&&(!projectF||String(p.id)===projectF)&&(!clientF||String(c.id)===clientF));return keep?{...p,assignments:as,lifetime_total:as.reduce((n,a)=>n+a.lifetime_total,0),window_total:as.reduce((n,a)=>n+a.window_total,0),weekly:data.weeks.map((_,i)=>as.reduce((n,a)=>n+a.hours[i],0))}:null}).filter(Boolean).sort(cmp);
return{...c,projects:ps,lifetime_total:ps.reduce((n,p)=>n+p.lifetime_total,0),window_total:ps.reduce((n,p)=>n+p.window_total,0),weekly:data.weeks.map((_,i)=>ps.reduce((n,p)=>n+p.weekly[i],0))}}).filter(c=>c.projects.length).sort(cmp)},[data,s,clientF,projectF,resourceF,billF,pstatF,roleF,onlyHours,gsort,anyFilter]);
const byPerson=useMemo(()=>{if(!data)return[];const m=new Map();data.clients.forEach(c=>c.projects.forEach(p=>p.assignments.forEach(a=>{if(!match(a,p,c))return;if(!m.has(a.resource_id))m.set(a.resource_id,{id:a.resource_id,name:a.resource,capacity:a.capacity,rows:[]});m.get(a.resource_id).rows.push({a,p,c})})));
return[...m.values()].map(g=>({...g,lifetime_total:g.rows.reduce((n,r)=>n+r.a.lifetime_total,0),window_total:g.rows.reduce((n,r)=>n+r.a.window_total,0)})).sort(cmp)},[data,s,clientF,projectF,resourceF,billF,pstatF,roleF,onlyHours,gsort]);
const groups=view==='client'?tree:byPerson;const gPages=Math.max(1,Math.ceil(groups.length/pageSize));const shown=groups.slice((page-1)*pageSize,page*pageSize);
const isOpen=k=>!!s||!!(open&&open[k]);const toggle=k=>setOpen(o=>({...(o||{}),[k]:!(o&&o[k])}));
const setAll=v=>setOpen(Object.fromEntries((view==='resource'?byPerson.map(g=>['r'+g.id,v]):(data?data.clients:[]).flatMap(c=>[['c'+c.id,v],...c.projects.map(p=>['p'+p.id,v])]))));
const allAssignments=useMemo(()=>view==='list'?(list?list.items.map(a=>({...a,projectObj:projOf(a,{can_edit:a.can_edit})})):[]):data?data.clients.flatMap(c=>c.projects.flatMap(p=>p.assignments.map(a=>({...a,projectObj:p})))):[],[data,list,view]);
const projOptions=clientF?projects.filter(p=>String(p.client_id)===clientF):[];
const sortBy=k=>setSort(x=>({key:k,order:x.key===k&&x.order==='asc'?'desc':'asc'}));

if(!meta)return <div className="panel planner-empty">{loading?'Loading allocation plan…':'No data.'}{toast&&<Toast t={toast} close={()=>setToast(null)}/>}</div>;
const cw=meta.current_week;const weeks=meta.weeks;const ctx={cw,weeks,meta,unlockPast,onSave:saveCell,notify,act:(type,a,p)=>setModal({type,a,p})};
const editableAny=view==='list'?meta.can_edit_role:data.clients.some(c=>c.projects.some(p=>p.can_edit));
return <>
{!meta.can_edit_role&&<div className="info-bar"><Lock size={15}/><span><b>View only.</b> You're signed in as <b>{meta.role}</b>. Assignments can be changed by Super Administrators, Resource Managers and Delivery Managers (within their portfolio).</span></div>}
{meta.can_edit_role&&!editableAny&&view!=='list'&&<div className="info-bar"><Lock size={15}/><span><b>No portfolio assigned.</b> As a Delivery Manager you can edit only the clients or projects assigned to you, and none are assigned yet. Ask an administrator.</span></div>}
<section className="filters"><div className="search"><Search size={16}/><input placeholder="Search client, project, employee or role…" value={q} onChange={e=>setQ(e.target.value)}/></div>
<select className="select" value={clientF} onChange={e=>{setClientF(e.target.value);setProjectF('')}} aria-label="Client"><option value="">All clients</option>{clients.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>
<select className="select" value={projectF} onChange={e=>setProjectF(e.target.value)} aria-label="Project" disabled={!clientF} title={clientF?undefined:'Select a client first'}><option value="">{clientF?'All projects':'Select a client first'}</option>{projOptions.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>
<select className="select" value={resourceF} onChange={e=>setResourceF(e.target.value)} aria-label="Employee"><option value="">All employees</option>{people.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select>
<select className="select" value={pstatF} onChange={e=>setPstatF(e.target.value)} aria-label="Project status"><option value="">All project statuses</option>{[...new Set(projects.map(p=>p.status).filter(Boolean))].sort().map(x=><option key={x}>{x}</option>)}<option>Not set</option></select>
<select className="select" value={roleF} onChange={e=>setRoleF(e.target.value)} aria-label="Role"><option value="">All roles</option>{roles.map(r=><option key={r}>{r}</option>)}</select>
<select className="select" value={billF} onChange={e=>setBillF(e.target.value)} aria-label="Billing"><option value="">All billing</option><option>Billable</option><option>Non-Billable</option><option>Not set</option></select>
<select className="select" value={status} onChange={e=>setStatus(e.target.value)} aria-label="Assignment status"><option value="Active">Active assignments</option><option value="Released">Released</option><option value="Cancelled">Cancelled</option><option value="All">All statuses</option></select>
{anyFilter&&<button className="link-btn" onClick={()=>{setQ('');setClientF('');setProjectF('');setResourceF('');setBillF('');setPstatF('');setRoleF('');setOnlyHours(false)}}>Clear filters</button>}</section>
<section className="toolbar planner-toolbar"><div className="toolbar-left"><div className="segmented" role="group" aria-label="Group by">{[['client','By client → project'],['resource','By resource'],['list','Flat list']].map(([k,l])=><button key={k} className={view===k?'seg active':'seg'} aria-pressed={view===k} onClick={()=>setView(k)}>{l}</button>)}</div>
{view!=='list'&&<><select className="select" value={gsort} onChange={e=>setGsort(e.target.value)} aria-label="Sort"><option value="name">Sort: name A–Z</option><option value="total">Sort: total hours</option><option value="window">Sort: hours in range</option></select>
<button className="secondary" onClick={()=>setAll(true)} title="Expand all"><ChevronsUpDown size={15}/></button><button className="secondary" onClick={()=>setAll(false)} title="Collapse all"><ChevronsDownUp size={15}/></button></>}
<label className="check slim"><input type="checkbox" checked={onlyHours} onChange={e=>setOnlyHours(e.target.checked)}/> Only with hours in range</label></div>
<div className="toolbar-right">{meta.can_override_past&&<button className={unlockPast?'secondary danger-on':'secondary'} onClick={()=>{if(unlockPast)setUnlockPast(false);else if(window.confirm('Unlock past weeks for editing?\n\nOnly Resource Managers and Super Administrators can edit past weeks, and every change is recorded in the audit log.'))setUnlockPast(true)}}>{unlockPast?<Unlock size={15}/>:<Lock size={15}/>}{unlockPast?'Past weeks unlocked':'Past weeks locked'}</button>}
<div className="week-nav"><button className="icon-btn" onClick={()=>go(addWeeks(start,-4))} disabled={!!hz&&start<=hz.first_week} aria-label="Back 4 weeks"><ChevronLeft size={16}/></button><button className="link-btn" onClick={()=>go(toIso(new Date()))}>This week</button><button className="icon-btn" onClick={()=>go(addWeeks(start,4))} disabled={!!hz&&start>=lastStart} aria-label="Forward 4 weeks" title={hz?`Planning horizon ends ${hz.end_date}`:undefined}><ChevronRight size={16}/></button></div>
<div className="week-picker" title="Date range: first week"><CalendarDays size={16}/><input type="date" value={start} min={hz?.first_week} max={hz?.end_date} onChange={e=>e.target.value&&go(e.target.value)}/></div>
<select className="select" value={nWeeks} onChange={e=>setNWeeks(Number(e.target.value))} aria-label="Weeks in range">{[4,8,12,16,26].map(n=><option key={n} value={n}>{n} weeks</option>)}</select>
{meta.can_edit_role&&<button className="primary" onClick={()=>setModal({type:'add',prefill:{client_id:clientF,project_id:projectF}})}><Plus size={15}/> Add assignment</button>}</div></section>
<section className="heatmap-card"><div className="table-head"><div><h2>{view==='list'?'Resource Assignments':'Project Allocation Plan'}</h2><p>{view==='client'?'Client → Project → Resource → weekly hours':view==='resource'?'Resource → assignments, with each person\'s aggregate across all projects':'One row per assignment · click a column to sort'} · {fmt(weeks[0],true)} – {fmt(addDays(weeks[weeks.length-1],6),true)} · type hours and press Enter or Tab to save</p></div>
<div className="legend"><span><i className="lg-over"/>Person over 40h that week</span><span><i className="lg-out"/>Outside project/assignment dates</span><span><i className="lg-past"/>Past week (locked)</span><span><i className="lg-now"/>Current week</span></div></div>
<div className="table-wrap plan-wrap">
{view==='list'?<ListTable list={list} ctx={ctx} sort={sort} sortBy={sortBy}/>:
<table className="plan-table"><thead><tr><th className="sticky pc-name">{view==='client'?'CLIENT / PROJECT / RESOURCE':'RESOURCE / PROJECT'}</th><th className="pc-bill">BILLING</th><th className="pc-num">ALLOCATION %</th><th className="pc-dates">START – END</th><th className="pc-num">TOTAL HRS</th><th className="pc-num">IN RANGE</th>
{weeks.map(w=><th key={w} className={'wk'+(w===cw?' now':w<cw?' past':'')}>{fmt(w)}{w===cw&&<small>This week</small>}</th>)}<th className="pc-act"/></tr></thead>
<tbody>{view==='client'?shown.map(c=><ClientGroup key={c.id} c={c} ctx={ctx} isOpen={isOpen} toggle={toggle} canEditRole={data.can_edit_role} addTo={p=>setModal({type:'add',prefill:{client_id:String(c.id),project_id:String(p.id)}})}/>)
:shown.map(g=><PersonGroup key={g.id} g={g} ctx={ctx} isOpen={isOpen} toggle={toggle}/>)}</tbody></table>}
{(view==='list'?!list.items.length:!shown.length)&&<div className="empty">No assignments match these filters.</div>}</div>
<div className="table-foot">{view==='list'?<span>{list.total} assignment{list.total===1?'':'s'}</span>:<span>{groups.length} {view==='client'?'client':'resource'}{groups.length===1?'':'s'} · {groups.reduce((n,g)=>n+(view==='client'?g.projects.reduce((m,p)=>m+p.assignments.length,0):g.rows.length),0)} assignments</span>}
<Pager page={page} pages={view==='list'?list.pages:gPages} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} unit={view==='list'?'rows':view==='client'?'clients':'people'}/></div></section>
{modal&&modal.type==='add'&&<AddModal prefill={modal.prefill} clients={clients} projects={projects} people={people} roles={roles} cw={cw} call={call} done={done} close={()=>setModal(null)} navigate={navigate}/>}
{modal&&modal.type==='edit'&&<EditModal a={modal.a} roles={roles} cw={cw} unlockPast={unlockPast} call={call} done={done} close={()=>setModal(null)}/>}
{modal&&modal.type==='release'&&<ReleaseModal a={modal.a} cw={cw} unlockPast={unlockPast} call={call} done={done} close={()=>setModal(null)}/>}
{modal&&modal.type==='history'&&<HistoryModal a={modal.a} call={call} close={()=>setModal(null)}/>}
{modal&&modal.type==='bulk'&&<BulkModal a={modal.a} p={modal.p} meta={meta} unlockPast={unlockPast} call={call} done={done} close={()=>setModal(null)}/>}
{modal&&modal.type==='copy'&&<CopyModal a={modal.a} p={modal.p} meta={meta} all={allAssignments} unlockPast={unlockPast} call={call} done={done} close={()=>setModal(null)}/>}
{toast&&<Toast t={toast} close={()=>setToast(null)}/>}{loading&&<div className="loading">Refreshing plan…</div>}</>}

// ---------- grouped views ----------
function ClientGroup({c,ctx,isOpen,toggle,canEditRole,addTo}){const ck='c'+c.id;return <>
<tr className="r-client" onClick={()=>toggle(ck)}><td className="sticky pc-name"><span className="tw">{isOpen(ck)?<ChevronDown size={15}/>:<ChevronRight size={15}/>}</span><b>{c.name}</b><small>{c.projects.length} project{c.projects.length===1?'':'s'}</small></td><td/><td/><td/><td className="num">{num(c.lifetime_total)}</td><td className="num">{num(c.window_total)}</td>
{c.weekly.map((h,i)=><td key={i} className={'tot'+(ctx.weeks[i]===ctx.cw?' now':'')}>{h?num(h):''}</td>)}<td/></tr>
{isOpen(ck)&&c.projects.map(p=>{const pk='p'+p.id;return <React.Fragment key={p.id}>
<tr className="r-project" onClick={()=>toggle(pk)}><td className="sticky pc-name"><span className="tw ind1">{isOpen(pk)?<ChevronDown size={14}/>:<ChevronRight size={14}/>}</span><b title={p.name}>{p.name}</b><small>{p.status&&<span className={'chip '+(p.closed?'chip-closed':p.status==='Active'?'chip-active':'chip-muted')}>{p.status}</span>}{p.assignments.length} assignment{p.assignments.length===1?'':'s'}{!p.can_edit&&canEditRole&&<> · <Lock size={10}/> not in your portfolio</>}</small></td>
<td/><td/><td className="pc-dates">{p.start_date||p.end_date?<>{fmt(p.start_date,true)} – {fmt(p.end_date,true)}</>:<span className="muted">No dates</span>}</td><td className="num">{num(p.lifetime_total)}</td><td className="num">{num(p.window_total)}</td>
{p.weekly.map((h,i)=><td key={i} className={'tot'+(ctx.weeks[i]===ctx.cw?' now':'')+(outside(p,null,ctx.weeks[i])?' out':'')}>{h?num(h):''}</td>)}
<td className="pc-act" onClick={e=>e.stopPropagation()}>{p.can_edit&&acceptsAssignments(p)&&<button className="mini" onClick={()=>addTo(p)}><Plus size={13}/> Assign</button>}</td></tr>
{isOpen(pk)&&p.assignments.map(a=><tr key={a.id} className={'r-assign'+(a.lifecycle_status!=='Active'?' inactive':'')}><td className="sticky pc-name"><b title={a.resource}>{a.resource}</b><small title={a.role||''}>{a.role||'No role'}<LifeChip a={a}/></small></td><RowCells a={a} p={p} ctx={ctx}/></tr>)}
{isOpen(pk)&&!p.assignments.length&&<tr className="r-assign"><td className="sticky pc-name muted">No assignments</td><td colSpan={ctx.weeks.length+6}/></tr>}</React.Fragment>})}</>}

function PersonGroup({g,ctx,isOpen,toggle}){const k='r'+g.id;const tot=(ctx.meta.person_week_totals[g.id]||[]);return <>
<tr className="r-client" onClick={()=>toggle(k)}><td className="sticky pc-name"><span className="tw">{isOpen(k)?<ChevronDown size={15}/>:<ChevronRight size={15}/>}</span><b>{g.name}</b><small>{g.rows.length} assignment{g.rows.length===1?'':'s'} · all projects</small></td><td/><td/><td/><td className="num">{num(g.lifetime_total)}</td><td className="num">{num(g.window_total)}</td>
{ctx.weeks.map((w,i)=>{const t=tot[i]||0;const pct=Math.round(t/g.capacity*100);return <td key={w} className={'tot'+(w===ctx.cw?' now':'')} title={`${num(t)}h across all projects = ${pct}% of ${g.capacity}h`}>{t?<span className={'heat mini-heat '+heatClass(pct)}>{pct}%</span>:<span className="muted">0%</span>}</td>})}<td/></tr>
{isOpen(k)&&g.rows.map(({a,p,c})=><tr key={a.id} className={'r-assign'+(a.lifecycle_status!=='Active'?' inactive':'')}><td className="sticky pc-name"><b title={`${c.name} · ${p.name}`}>{p.name}</b><small title={a.role||''}>{c.name} · {a.role||'No role'}<LifeChip a={a}/></small></td><RowCells a={a} p={p} ctx={ctx}/></tr>)}</>}

function RowCells({a,p,ctx}){return <><td><span className={'chip '+(a.billable==='Billable'?'chip-bill':a.billable?'chip-nonbill':'chip-muted')}>{a.billable||'Not set'}</span></td>
<td className="num" title={a.commitments&&a.commitments.length>1?a.commitments.map(x=>`${x.pct==null?'—':x.pct+'%'} ${x.from?'from '+fmt(x.from,true):''}${x.to?' to '+fmt(x.to,true):''}`).join('\n'):''}>{a.commitment_pct==null?<span className="muted">—</span>:`${num(a.commitment_pct)}%`}</td>
<td className="pc-dates">{a.start_date||a.end_date?<>{fmt(a.start_date,true)} – {fmt(a.end_date,true)}</>:<span className="muted" title="Assignment dates not set (imported); project dates apply">—</span>}</td>
<td className="num">{num(a.lifetime_total)}</td><td className="num">{num(a.window_total)}</td>
{ctx.weeks.map((w,i)=><Cell key={w} a={a} p={p} wi={i} week={w} ctx={ctx}/>)}<td className="pc-act"><Actions a={a} p={p} ctx={ctx}/></td></>}

function LifeChip({a}){if(a.release_scheduled)return <span className="chip life chip-released" title={`${a.release_reason||''} · release effective ${fmt(a.release_date,true)}`}>Releases {fmt(a.release_date)}</span>;
return a.lifecycle_status&&a.lifecycle_status!=='Active'?<span className={'chip life '+(a.lifecycle_status==='Released'?'chip-released':'chip-cancelled')} title={a.release_reason?`${a.release_reason}${a.release_date?' · from '+fmt(a.release_date,true):''}`:''}>{a.lifecycle_status}</span>:null}

function Actions({a,p,ctx}){const can=p.can_edit&&a.lifecycle_status==='Active';return <div className="acts">
{can&&<><button className="mini icon" title="Edit assignment" onClick={()=>ctx.act('edit',a,p)}><Pencil size={13}/></button><button className="mini icon" title="Set hours for multiple weeks" onClick={()=>ctx.act('bulk',a,p)}><Layers size={13}/></button><button className="mini icon" title="Copy allocation pattern" onClick={()=>ctx.act('copy',a,p)}><Copy size={13}/></button><button className="mini icon" title="Release assignment" onClick={()=>ctx.act('release',a,p)}><UserMinus size={13}/></button></>}
{ctx.meta.can_view_audit&&<button className="mini icon" title="Assignment history (audit)" onClick={()=>ctx.act('history',a,p)}><History size={13}/></button>}</div>}

// ---------- flat list view (server-side search, sort, pagination) ----------
const LIST_COLS=[['resource','EMPLOYEE'],['client','CLIENT'],['project','PROJECT'],['project_status','STATUS'],['project_start','PROJ. START'],['project_end','PROJ. END'],['role','ROLE'],['billable','BILLING'],['commitment','ALLOCATION %'],['total','TOTAL HRS'],['window_total','IN RANGE']];
function ListTable({list,ctx,sort,sortBy}){const ic=k=>sort.key!==k?<ArrowUpDown size={11}/>:sort.order==='asc'?<ArrowUp size={11}/>:<ArrowDown size={11}/>;
return <table className="plan-table list"><thead><tr>{LIST_COLS.map(([k,l],i)=><th key={k} className={'sortable'+(i===0?' sticky pc-name':'')} onClick={()=>sortBy(k)} aria-sort={sort.key===k?(sort.order==='asc'?'ascending':'descending'):'none'}>{l} {ic(k)}</th>)}
{ctx.weeks.map(w=><th key={w} className={'wk'+(w===ctx.cw?' now':w<ctx.cw?' past':'')}>{fmt(w)}{w===ctx.cw&&<small>This week</small>}</th>)}<th className="pc-act"/></tr></thead>
<tbody>{list.items.map(a=>{const p=projOf(a,{can_edit:!!a.can_edit_project});return <tr key={a.id} className={'r-assign'+(a.lifecycle_status!=='Active'?' inactive':'')}>
<td className="sticky pc-name"><b title={a.resource}>{a.resource}</b><small>{a.start_date||a.end_date?`${fmt(a.start_date,true)} – ${fmt(a.end_date,true)}`:'Dates not set'}<LifeChip a={a}/></small></td>
<td className="ellip" title={a.client}>{a.client}</td><td className="ellip wide" title={a.project}>{a.project}</td><td>{a.project_status?<span className={'chip '+(a.project_status==='Active'?'chip-active':'chip-muted')}>{a.project_status}</span>:<span className="muted">—</span>}</td>
<td className="num">{fmt(a.project_start,true)}</td><td className="num">{fmt(a.project_end,true)}</td><td className="ellip" title={a.role||''}>{a.role||'—'}</td>
<td><span className={'chip '+(a.billable==='Billable'?'chip-bill':a.billable?'chip-nonbill':'chip-muted')}>{a.billable||'Not set'}</span></td><td className="num">{a.commitment_pct==null?'—':`${num(a.commitment_pct)}%`}</td>
<td className="num">{num(a.lifetime_total)}</td><td className="num">{num(a.window_total)}</td>
{ctx.weeks.map((w,i)=><Cell key={w} a={a} p={p} wi={i} week={w} ctx={ctx}/>)}<td className="pc-act"><Actions a={a} p={p} ctx={ctx}/></td></tr>})}</tbody></table>}

function Pager({page,pages,setPage,pageSize,setPageSize,unit}){return <span className="pager"><select className="select sm" value={pageSize} onChange={e=>setPageSize(Number(e.target.value))} aria-label="Page size">{[10,25,50,100].map(n=><option key={n} value={n}>{n} {unit} / page</option>)}</select>
<button className="icon-btn" disabled={page<=1} onClick={()=>setPage(page-1)} aria-label="Previous page"><ChevronLeft size={15}/></button><span>Page {page} of {pages}</span><button className="icon-btn" disabled={page>=pages} onClick={()=>setPage(page+1)} aria-label="Next page"><ChevronRight size={15}/></button></span>}

// ---------- editable weekly cell ----------
function Cell({a,p,wi,week,ctx}){const v=a.hours[wi];const show=x=>x?num(x):'';const [draft,setDraft]=useState(show(v));const [busy,setBusy]=useState(false);const focused=useRef(false);const esc=useRef(false);const m=ctx.meta;
useEffect(()=>{if(!focused.current)setDraft(show(v))},[v]);
const past=week<ctx.cw;const out=outside(p,a,week);const total=((m.person_week_totals||{})[a.resource_id]||[])[wi]||0;const over=total>a.capacity;
const beforeRelease=a.lifecycle_status==='Released'&&a.release_date&&week<a.release_date;
let lock=null;if(!m.can_edit_role)lock='View only';else if(!p.can_edit)lock='Not in your portfolio';else if(a.lifecycle_status!=='Active'&&!beforeRelease)lock=a.lifecycle_status==='Released'?`Released from ${fmt(a.release_date,true)}`:`Assignment is ${a.lifecycle_status}`;else if(past&&!ctx.unlockPast)lock='Past week is locked'+(m.can_override_past?' (use "Past weeks locked" to unlock)':'');else if(p.closed&&!v)lock=`Project is ${p.status}`;else if(out&&!v)lock='Outside the project/assignment dates';
const tip=[`${a.resource} · ${p.name} · week of ${fmt(week,true)}`,`${v||0}h on this assignment · ${num(total)}h across all projects (${Math.round(total/a.capacity*100)}%)`,over?`Over capacity by ${num(total-a.capacity)}h`:null,out?`Outside dates${v?' – can only be reduced to 0':''}`:null,lock].filter(Boolean).join('\n');
async function commit(){if(esc.current){esc.current=false;return}const t=draft.trim();const nv=t===''?0:Number(t);if(!Number.isFinite(nv)){ctx.notify('error',`"${t}" is not a number of hours`);setDraft(show(v));return}
if(nv<0){ctx.notify('error','Hours cannot be negative');setDraft(show(v));return}if(nv===v){setDraft(show(v));return}setBusy(true);const ok=await ctx.onSave(a,p,wi,week,nv,v);setBusy(false);if(!ok)setDraft(show(v))}
return <td className={'pcell'+(week===ctx.cw?' now':'')+(past?' past':'')+(out?' out':'')+(over&&v?' over':'')+(v?' has':'')+(lock?' locked':'')} title={tip}>
<input value={draft} disabled={!!lock||busy} inputMode="decimal" aria-label={`${a.resource}, ${p.name}, week of ${fmt(week,true)}, hours`} onChange={e=>setDraft(e.target.value)}
onFocus={e=>{focused.current=true;e.target.select()}} onBlur={()=>{focused.current=false;commit()}} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();if(e.key==='Escape'){esc.current=true;setDraft(show(v));e.currentTarget.blur()}}}/></td>}

// ---------- dialogs ----------
function Modal({title,sub,close,children,footer,wide}){useEffect(()=>{const k=e=>e.key==='Escape'&&close();window.addEventListener('keydown',k);return()=>window.removeEventListener('keydown',k)},[]);
return <div className="modal-bg" onMouseDown={e=>e.target===e.currentTarget&&close()}><div className={'modal'+(wide?' wide':'')} role="dialog" aria-modal="true" aria-label={title}><div className="modal-head"><div><h3>{title}</h3>{sub&&<p>{sub}</p>}</div><button className="icon-btn" onClick={close} aria-label="Close"><X size={16}/></button></div><div className="modal-body">{children}</div>{footer&&<div className="modal-foot">{footer}</div>}</div></div>}
function Errors({err}){if(!err)return null;return <div className="form-error"><AlertTriangle size={15}/><div><b>{err.message}</b>{err.errors&&err.errors.length>0&&<ul>{err.errors.slice(0,8).map((x,i)=><li key={i}>{x.week?`Week of ${fmt(x.week,true)}: `:''}{x.error}</li>)}{err.errors.length>8&&<li>…and {err.errors.length-8} more</li>}</ul>}</div></div>}
function useSubmit(fn){const [busy,setBusy]=useState(false);const [err,setErr]=useState(null);return[busy,err,async()=>{setBusy(true);setErr(null);try{await fn()}catch(e){setErr(e)}finally{setBusy(false)}},setErr]}
const defaultHours=a=>a.commitment_pct!=null?Math.round(a.commitment_pct/100*(a.capacity||40)*2)/2:(a.capacity||40);
const Field=({label,req,hint,children})=><label className="field"><span>{label}{req&&<em className="req" aria-hidden="true"> *</em>}</span>{children}{hint&&<small>{hint}</small>}</label>;
const firstEditable=(meta,unlockPast)=>unlockPast?meta.weeks[0]:(meta.weeks[0]>meta.current_week?meta.weeks[0]:meta.current_week);
const useDetail=(call,id)=>{const [d,setD]=useState(null);const [e,setE]=useState(null);const load=()=>call(`/api/assignments/${id}`).then(setD).catch(setE);useEffect(()=>{load()},[id]);return[d,e,load]};

const RoleOptions=({roles})=><datalist id="role-options">{roles.map(r=><option key={r} value={r}/>)}</datalist>;
function OverlapConfirm({err,checked,set}){if(!err||err.code!=='overlap')return null;return <div className="form-error warn-box"><AlertTriangle size={15}/><div><b>Overlapping assignment on this project</b><ul>{err.conflicts.map(c=><li key={c.id}>#{c.id} · {c.role||'No role'} · {c.start_date?fmt(c.start_date,true):'no start'} – {c.end_date?fmt(c.end_date,true):'open-ended'}{c.status&&c.status!=='Active'?` (${c.status})`:''}</li>)}</ul>
<label className="check"><input type="checkbox" checked={checked} onChange={e=>set(e.target.checked)}/> This is intentional (for example, a second role) — save anyway</label></div></div>}

function AddModal({prefill,clients,projects,people,roles,cw,call,done,close,navigate}){const [clientId,setClientId]=useState(prefill.client_id||'');const [projectId,setProjectId]=useState(prefill.project_id||'');const [find,setFind]=useState('');const [rid,setRid]=useState('');
const [role,setRole]=useState('');const [bill,setBill]=useState('');const [pct,setPct]=useState('');const [startD,setStartD]=useState('');const [endD,setEndD]=useState('');const [hrs,setHrs]=useState('');const [comments,setComments]=useState('');const [confirmOverlap,setConfirmOverlap]=useState(false);
const projList=clientId?projects.filter(p=>String(p.client_id)===clientId&&acceptsAssignments(p)):[];const proj=projects.find(p=>String(p.id)===projectId);
useEffect(()=>{if(proj){const s0=proj.start_date&&proj.start_date>cw?proj.start_date:cw;setStartD(v=>v||s0);setEndD(v=>v||proj.end_date||addWeeks(s0,12));if(!clientId)setClientId(String(proj.client_id))}},[projectId]);
const list=people.filter(x=>x.assignable!==false&&(x.name+' '+(x.employee_id||'')+' '+(x.designation||x.role||'')).toLowerCase().includes(find.toLowerCase()));   // Inactive / Separated employees cannot be assigned
const missing=[!projectId&&'project',!rid&&'employee',!role.trim()&&'role',!bill&&'billing',!startD&&'start date',!endD&&'end date'].filter(Boolean);
const [busy,err,submit]=useSubmit(async()=>{const r=await call('/api/assignments',{method:'POST',body:JSON.stringify({client_id:clientId?Number(clientId):null,project_id:Number(projectId),resource_id:Number(rid),role_name:role.trim(),billable_classification:bill,commitment_pct:pct===''?null:Number(pct),start_date:startD,end_date:endD,weekly_hours:hrs===''?null:Number(hrs),comments:comments||null,confirm_overlap:confirmOverlap})});
done(`${r.resource} assigned to ${r.project} as ${r.role}${r.weeks_filled?` · ${r.weeks_filled} week${r.weeks_filled===1?'':'s'} planned at ${num(r.full_week_hours)}h per full week${r.prorated_weeks?` (${r.prorated_weeks} partial week${r.prorated_weeks===1?'':'s'} pro-rated)`:''}`:''}${r.past_weeks_skipped?` (${r.past_weeks_skipped} past week${r.past_weeks_skipped===1?'':'s'} not filled — past weeks are locked)`:''}.`,r.warnings)});
return <Modal title="Add assignment" sub="Assign an employee from the Resource Master to a project" close={close} wide footer={<><span className="muted foot-note">{missing.length?`Required: ${missing.join(', ')}`:''}</span><button className="secondary" onClick={close}>Cancel</button><button className="primary" disabled={busy||missing.length>0} onClick={submit}>{busy?'Saving…':'Add assignment'}</button></>}>
<div className="grid2"><Field label="Client" req><select value={clientId} onChange={e=>{setClientId(e.target.value);setProjectId('')}}><option value="">Select client…</option>{clients.filter(c=>c.status!=='Closed').map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
<Field label="Project" req hint={proj?`${proj.status||'No status'} · ${fmt(proj.start_date,true)} – ${fmt(proj.end_date,true)}`:clientId?'Inactive and closed projects are not listed':'Select a client first'}><select value={projectId} onChange={e=>setProjectId(e.target.value)} disabled={!clientId}><option value="">{clientId?(projList.length?'Select project…':'No open projects for this client'):'Select a client first'}</option>{projList.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></Field></div>
<Field label="Employee (Resource Master)" req><input placeholder="Filter by name or role…" value={find} onChange={e=>setFind(e.target.value)}/>{list.length?<select size="5" value={rid} onChange={e=>{setRid(e.target.value);const x=people.find(y=>String(y.id)===e.target.value);if(x&&!role)setRole(x.role||'')}}>{list.map(x=><option key={x.id} value={x.id}>{x.name}{x.role?` — ${x.role}`:''}</option>)}</select>
:<div className="empty-pick">No employee matches “{find}” in the Resource Master.</div>}
<small>Not listed? Employee profiles are created and maintained separately in Resource Master Management — assignments never create an employee. {navigate&&<button type="button" className="link-btn inline" onClick={()=>{close();navigate('Resources')}}>Open Resource Directory →</button>}</small></Field>
<div className="grid2"><Field label="Role on this project" req hint="Pick an existing role or type a new one"><input list="role-options" value={role} onChange={e=>setRole(e.target.value)} maxLength={150}/><RoleOptions roles={roles}/></Field><Field label="Billable / Non-Billable" req><select value={bill} onChange={e=>setBill(e.target.value)}><option value="">Select…</option><option>Billable</option><option>Non-Billable</option></select></Field></div>
<div className="grid3"><Field label="Assignment start" req><input type="date" value={startD} onChange={e=>setStartD(e.target.value)}/></Field><Field label="Assignment end" req><input type="date" value={endD} onChange={e=>setEndD(e.target.value)}/></Field>
<Field label="Allocation %" hint="SoW commitment; separate from weekly hours"><input type="number" min="0" max="100" step="1" value={pct} onChange={e=>setPct(e.target.value)}/></Field></div>
<Field label="Weekly planned hours (full week)" hint={`${hrs===''&&pct!==''?`Empty = calculated from ${pct}% → ${num(Math.round(Number(pct)/100*40*2)/2)}h per full week. `:hrs===''?'Empty with no Allocation % = plan later. ':''}Weeks the assignment only partly covers are pro-rated by working days (Mon–Fri). Enter 0 to plan later.${weekPreview(hrs!==''?Number(hrs):pct!==''?Math.round(Number(pct)/100*40*2)/2:0,startD,endD)?' · '+weekPreview(hrs!==''?Number(hrs):pct!==''?Math.round(Number(pct)/100*40*2)/2:0,startD,endD):''}`}><input type="number" min="0" max="80" step="0.5" placeholder={pct!==''?`${num(Math.round(Number(pct)/100*40*2)/2)} (from ${pct}%)`:'Plan later'} value={hrs} onChange={e=>setHrs(e.target.value)}/></Field>
<Field label="Comments / reason"><textarea rows="2" value={comments} onChange={e=>setComments(e.target.value)} maxLength={2000}/></Field>{err&&err.code==='overlap'?<OverlapConfirm err={err} checked={confirmOverlap} set={setConfirmOverlap}/>:<Errors err={err}/>}</Modal>}

function EditModal({a,roles,cw,unlockPast,call,done,close}){const [d,loadErr,reloadD]=useDetail(call,a.id);const [f,setF]=useState(null);const [confirmOverlap,setConfirmOverlap]=useState(false);
useEffect(()=>{if(d)setF({role:d.role||'',bill:d.billable||'',pct:d.commitment_pct==null?'':String(d.commitment_pct),pctFrom:cw,recalc:false,startD:d.start_date||'',endD:d.end_date||'',hrs:'',hrsFrom:cw,comments:d.comments||'',reason:''})},[d]);
const set=(k,v)=>setF(x=>({...x,[k]:v}));
const [busy,err,submit,setErr]=useSubmit(async()=>{const b={version:d.version,override_past:unlockPast,confirm_overlap:confirmOverlap};if(f.role.trim()!==(d.role||''))b.role_name=f.role.trim();if(f.bill&&f.bill!==(d.billable||''))b.billable_classification=f.bill;
const pctChanged=f.pct!==(d.commitment_pct==null?'':String(d.commitment_pct));
// Weekly hours follow the Allocation %: send the % (even if unchanged) whenever recalculation is ticked.
if(pctChanged||(f.recalc&&f.pct!=='')){b.commitment_pct=f.pct===''?null:Number(f.pct);b.commitment_effective_from=f.pctFrom;b.recalculate_hours=!!f.recalc}
if((f.startD||null)!==d.start_date)b.start_date=f.startD||null;if((f.endD||null)!==d.end_date)b.end_date=f.endD||null;if(f.hrs!==''){b.weekly_hours=Number(f.hrs);b.weekly_effective_from=f.hrsFrom}
if(f.comments!==(d.comments||''))b.comments=f.comments||null;if(f.reason)b.reason=f.reason;
const r=await call(`/api/assignments/${a.id}`,{method:'PUT',body:JSON.stringify(b)});done(r.status==='unchanged'?'No changes to save.':`Assignment updated (version ${r.version})${r.weeks_changed?` · ${r.weeks_changed} week${r.weeks_changed===1?'':'s'} changed`:''}.`,r.warnings)});
if(!d||!f)return <Modal title="Edit assignment" close={close}>{loadErr?<Errors err={loadErr}/>:<p className="muted">Loading…</p>}</Modal>;
return <Modal title="Edit assignment" sub={`${d.resource} · ${d.project} · version ${d.version}`} close={close} wide footer={<><button className="secondary" onClick={close}>Cancel</button><button className="primary" disabled={busy||!f.role.trim()} onClick={submit}>{busy?'Saving…':'Save changes'}</button></>}>
<div className="grid2"><Field label="Role" req><input list="role-options" value={f.role} onChange={e=>set('role',e.target.value)} maxLength={150}/><RoleOptions roles={roles||[]}/></Field><Field label="Billable / Non-Billable"><select value={f.bill} onChange={e=>set('bill',e.target.value)}>{!d.billable&&<option value="">Not set</option>}<option>Billable</option><option>Non-Billable</option></select></Field></div>
<div className="grid2"><Field label="Allocation %" hint={d.commitments.length?`History: ${d.commitments.map(c=>`${c.pct==null?'—':c.pct+'%'}${c.from?' from '+fmt(c.from,true):''}`).join(' → ')}`:''}><input type="number" min="0" max="100" step="1" value={f.pct} onChange={e=>setF(x=>({...x,pct:e.target.value,recalc:true}))}/></Field>
<Field label="…effective from" hint="Earlier periods keep their old percentage"><input type="date" value={f.pctFrom} onChange={e=>set('pctFrom',e.target.value)}/></Field></div>
{f.pct!==''&&<label className="check"><input type="checkbox" checked={!!f.recalc} onChange={e=>set('recalc',e.target.checked)}/> Recalculate weekly hours from {fmt(f.pctFrom,true)} to the assignment end using the Allocation % (40h × {f.pct}% = {num(Math.round(40*Number(f.pct)/100*2)/2)}h per full week; partial weeks pro-rated by working days)</label>}
<div className="grid2"><Field label="Assignment start" hint={`Project: ${fmt(d.project_start,true)} – ${fmt(d.project_end,true)}`}><input type="date" value={f.startD} onChange={e=>set('startD',e.target.value)}/></Field><Field label="Assignment end" hint="Shortening clears future weeks after the new end; past weeks are never changed"><input type="date" value={f.endD} onChange={e=>set('endD',e.target.value)}/></Field></div>
<div className="grid2"><Field label="Set weekly hours (optional, full week)" hint="Applies from the date on the right to the assignment end; a partial last week is pro-rated by working days"><input type="number" min="0" max="80" step="0.5" placeholder="No change" value={f.hrs} onChange={e=>set('hrs',e.target.value)}/></Field><Field label="…from week"><input type="date" value={f.hrsFrom} onChange={e=>set('hrsFrom',e.target.value)}/></Field></div>
<Field label="Comments"><textarea rows="2" value={f.comments} onChange={e=>set('comments',e.target.value)} maxLength={2000}/></Field>
<Field label="Reason for change (audit)"><input value={f.reason} onChange={e=>set('reason',e.target.value)} maxLength={500} placeholder="e.g. Client change request CR-12"/></Field>
{err&&err.code==='overlap'&&<OverlapConfirm err={err} checked={confirmOverlap} set={setConfirmOverlap}/>}
{err&&err.status===409&&err.code!=='overlap'&&<div className="form-error"><AlertTriangle size={15}/><div><b>{err.message}</b><div><button className="link-btn" onClick={()=>{setErr(null);reloadD()}}>Load the latest version</button> (your edits in this form will be reset)</div></div></div>}{err&&err.status!==409&&<Errors err={err}/>}</Modal>}

function ReleaseModal({a,cw,unlockPast,call,done,close}){const [d,loadErr]=useDetail(call,a.id);const [eff,setEff]=useState(addWeeks(cw,1));const [reason,setReason]=useState('');const [comments,setComments]=useState('');const [confirm,setConfirm]=useState(false);
const removed=d?d.allocations.filter(x=>x.week_start>=eff):[];const kept=d?d.allocations.filter(x=>x.week_start<eff&&x.hours>0):[];const outcome=kept.length||(d&&d.start_date&&d.start_date<eff)?'Released':'Cancelled';
const [busy,err,submit]=useSubmit(async()=>{const r=await call(`/api/assignments/${a.id}/release`,{method:'POST',body:JSON.stringify({version:d.version,effective_date:eff,reason,comments:comments||null,override_past:unlockPast})});
done(`${d.resource} ${r.status.toLowerCase()} from ${d.project} effective ${fmt(eff,true)}: ${num(r.released_hours)}h removed from ${r.released_weeks} week${r.released_weeks===1?'':'s'}; ${r.historical_weeks_kept} earlier week${r.historical_weeks_kept===1?'':'s'} kept.`)});
if(!d)return <Modal title="Release assignment" close={close}>{loadErr?<Errors err={loadErr}/>:<p className="muted">Loading…</p>}</Modal>;
return <Modal title={confirm?'Confirm release':'Release assignment'} sub={`${d.resource} · ${d.project} · ${d.role||'No role'}`} close={close} footer={confirm?<><button className="secondary" onClick={()=>setConfirm(false)}>Back</button><button className="primary danger" disabled={busy} onClick={submit}>{busy?'Releasing…':`Yes, ${outcome==='Released'?'release':'cancel'} assignment`}</button></>:<><button className="secondary" onClick={close}>Cancel</button><button className="primary danger" disabled={!eff||!reason} onClick={()=>setConfirm(true)}>Continue</button></>}>
{!confirm?<><Field label="Effective release date" req hint="First day the employee is no longer on this assignment. Weeks starting on or after it are released."><input type="date" value={eff} onChange={e=>setEff(e.target.value)}/></Field>
<Field label="Release reason" req><select value={reason} onChange={e=>setReason(e.target.value)}><option value="">Select…</option>{d.release_reasons.map(r=><option key={r}>{r}</option>)}</select></Field>
<Field label="Comments"><textarea rows="2" value={comments} onChange={e=>setComments(e.target.value)} maxLength={2000}/></Field></>
:<div className="confirm-box"><AlertTriangle size={18}/><div><p>This will mark the assignment <b>{outcome}</b> effective <b>{fmt(eff,true)}</b> ({reason}).</p><ul><li><b>{num(removed.reduce((n,x)=>n+x.hours,0))}h</b> across <b>{removed.length}</b> week{removed.length===1?'':'s'} from {fmt(eff,true)} onward will be released.</li><li><b>{kept.length}</b> earlier week{kept.length===1?'':'s'} of history ({num(kept.reduce((n,x)=>n+x.hours,0))}h) are kept unchanged.</li><li>The assignment record, the employee's Resource Master profile and the audit history are preserved.</li></ul></div></div>}<Errors err={err}/></Modal>}

export const ACTION_LABEL={export:'Report exported',create:'Created',update:'Updated',close:'Closed',release:'Released',skill_add:'Skill added',skill_update:'Skill updated',skill_remove:'Skill removed',designation_change:'Designation changed',deactivate:'Deactivated',reactivate:'Reactivated',separate:'Separated',delete:'Deleted',upsert:'Weekly hours',bulk_set:'Bulk weekly update',copy_pattern:'Pattern copied',weekly_update:'Weekly hours'};
const HIDDEN_AUDIT_KEYS=['weeks','override_past','assignment_id','context'];
const showVal=v=>v==null||v===''?'—':typeof v==='object'?Object.entries(v).filter(([k])=>k!=='weeks').map(([k,x])=>`${k}: ${x==null?'—':x}`).join(', ')||'—':String(v);
// One audit entry: action, user, timestamp, effective date, reason, before/after values and changed weeks (PRD 9, AC12).
export function AuditEntry({r,showContext}){const keys=[...new Set([...Object.keys(r.before||{}),...Object.keys(r.after||{})])].filter(k=>!HIDDEN_AUDIT_KEYS.includes(k));const wk=(r.after&&r.after.weeks)||[];return <li>
<div className="h-head"><b>{ACTION_LABEL[r.action]||r.action}{showContext&&<span className="h-ctx"> · {r.entity_type==='resource'?<>Employee {r.resource||r.name}{r.code?` (${r.code})`:''}</>:r.entity_type==='report'?<>{r.name}</>:r.entity_type==='skill'?<>Skill {r.name}</>:r.entity_type==='designation'?<>Designation {r.name}</>:r.entity_type==='client'?<>Client {r.client}{r.code?` (${r.code})`:''}</>:r.entity_type==='project'?<>Project {r.project}{r.code?` (${r.code})`:''} · {r.client}</>:<>#{r.assignment_id} {r.resource} · {r.client} / {r.project}{r.role?` · ${r.role}`:''}</>}</span>}</b><span>{r.changed_by||'system'} · {r.timestamp?new Date(r.timestamp+(r.timestamp.endsWith('Z')?'':'Z')).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'}):''}</span></div>
{(r.effective_date||r.reason)&&<div className="h-meta">{r.effective_date&&<>Effective {fmt(r.effective_date,true)}</>}{r.effective_date&&r.reason&&' · '}{r.reason}</div>}
{keys.length>0&&<table className="h-diff"><tbody>{keys.map(k=><tr key={k}><td>{k.replace(/_/g,' ')}</td><td className="muted">{showVal(r.before&&r.before[k])}</td><td>→ {showVal(r.after&&r.after[k])}</td></tr>)}</tbody></table>}
{wk.length>0&&<div className="h-weeks">{wk.length} week{wk.length===1?'':'s'} changed: {wk.slice(0,6).map((w,i)=>{const b=(r.before&&r.before.weeks||[]).find(x=>x.week===w.week);return <span key={i}>{fmt(w.week)} {b?num(b.hours):0}→{num(w.hours)}h</span>})}{wk.length>6&&<span>…</span>}{r.before&&r.before.override_past&&<span className="chip chip-closed">past week override</span>}</div>}</li>}
function HistoryModal({a,call,close}){const [rows,setRows]=useState(null);const [err,setErr]=useState(null);useEffect(()=>{call(`/api/assignments/${a.id}/history`).then(setRows).catch(setErr)},[]);
return <Modal title="Assignment history" sub={`${a.resource} · ${a.project||(a.projectObj&&a.projectObj.name)||''} · assignment #${a.id}`} close={close} wide>{err&&<Errors err={err}/>}{!rows&&!err&&<p className="muted">Loading…</p>}{rows&&!rows.length&&<p className="muted">No changes recorded for this assignment yet (imported records start without history).</p>}
{rows&&rows.length>0&&<ol className="history">{rows.map(r=><AuditEntry key={r.id} r={r}/>)}</ol>}</Modal>}

function BulkModal({a,p,meta,unlockPast,call,done,close}){const f0=firstEditable(meta,unlockPast);const endWk=a.end_date?monday(a.end_date):p.end_date?monday(p.end_date):null;
const [from,setFrom]=useState(f0);const [to,setTo]=useState(endWk&&endWk>=f0&&endWk<addWeeks(f0,52)?endWk:addWeeks(f0,11));const [hours,setHours]=useState(String(defaultHours(a)));const [skip,setSkip]=useState(false);
const n=from&&to&&to>=from?weeksBetween(from,to):0;
const [busy,err,submit]=useSubmit(async()=>{const r=await call('/api/allocations/bulk',{method:'POST',body:JSON.stringify({assignment_id:a.id,from_week:monday(from),to_week:monday(to),hours:Number(hours),skip_existing:skip,override_past:unlockPast})});
done(`Weekly hours saved for ${a.resource}: ${r.changed} week${r.changed===1?'':'s'} changed${r.prorated_weeks?`, ${r.prorated_weeks} partial week${r.prorated_weeks===1?'':'s'} pro-rated`:''}${r.skipped?`, ${r.skipped} skipped (already had hours)`:''}.`,r.warnings)});
return <Modal title="Set hours for multiple weeks" sub={`${a.resource} · ${p.name} · ${a.role||'No role'}`} close={close} footer={<><button className="secondary" onClick={close}>Cancel</button><button className="primary" disabled={busy||!n||hours===''||Number(hours)<0} onClick={submit}>{busy?'Saving…':`Set ${hours||0}h for ${n} week${n===1?'':'s'}`}</button></>}>
<div className="grid2"><Field label="From week" hint={from?`Week of ${fmt(monday(from),true)}`:''}><input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></Field><Field label="To week (inclusive)" hint={to?`Week of ${fmt(monday(to),true)}`:''}><input type="date" value={to} onChange={e=>setTo(e.target.value)}/></Field></div>
<Field label="Hours per full week" hint={`0–80 in 0.5 steps · 0 clears the weeks${a.commitment_pct!=null?` · allocation ${num(a.commitment_pct)}% = ${defaultHours(a)}h`:''} · weeks the assignment/project dates only partly cover are pro-rated by working days${(a.start_date||p.start_date)?` (starts ${fmt(a.start_date&&(!p.start_date||a.start_date>p.start_date)?a.start_date:p.start_date,true)})`:''}${(a.end_date||p.end_date)?` (ends ${fmt(a.end_date&&(!p.end_date||a.end_date<p.end_date)?a.end_date:p.end_date,true)})`:''}`}><input type="number" min="0" max="80" step="0.5" value={hours} onChange={e=>setHours(e.target.value)}/></Field>
<label className="check"><input type="checkbox" checked={skip} onChange={e=>setSkip(e.target.checked)}/> Skip weeks that already have hours</label>
<p className="note">All weeks are checked first. If any week breaks a rule (past week, outside the project or assignment dates), nothing is saved.</p><Errors err={err}/></Modal>}

function CopyModal({a,p,meta,all,unlockPast,call,done,close}){const [sf,setSf]=useState(meta.weeks[0]);const [st,setSt]=useState(addWeeks(meta.weeks[0],3));const [target,setTarget]=useState(String(a.id));const [tf,setTf]=useState(addWeeks(meta.weeks[0],4));const [overwrite,setOverwrite]=useState(true);
const n=sf&&st&&st>=sf?weeksBetween(sf,st):0;const targets=all.filter(x=>x.projectObj&&x.projectObj.can_edit&&x.lifecycle_status==='Active');const tgt=all.find(x=>String(x.id)===target);
const [busy,err,submit]=useSubmit(async()=>{const r=await call('/api/allocations/copy',{method:'POST',body:JSON.stringify({source_assignment_id:a.id,source_from:monday(sf),source_to:monday(st),target_assignment_id:Number(target),target_from:monday(tf),overwrite,override_past:unlockPast})});
done(`Pattern copied to ${tgt?tgt.resource+' · '+tgt.projectObj.name:'target'}: ${r.changed} week${r.changed===1?'':'s'} changed${r.skipped?`, ${r.skipped} skipped`:''}.`,r.warnings)});
return <Modal title="Copy allocation pattern" sub={`From ${a.resource} · ${p.name}`} close={close} footer={<><button className="secondary" onClick={close}>Cancel</button><button className="primary" disabled={busy||!n} onClick={submit}>{busy?'Copying…':`Copy ${n} week${n===1?'':'s'}`}</button></>}>
<div className="grid2"><Field label="Copy weeks from" hint={sf?`Week of ${fmt(monday(sf),true)}`:''}><input type="date" value={sf} onChange={e=>setSf(e.target.value)}/></Field><Field label="to (inclusive)" hint={st?`Week of ${fmt(monday(st),true)}`:''}><input type="date" value={st} onChange={e=>setSt(e.target.value)}/></Field></div>
<Field label="Paste into"><select value={target} onChange={e=>setTarget(e.target.value)}>{targets.map(x=><option key={x.id} value={x.id}>{x.resource} · {x.projectObj.name} ({x.role||'No role'}){x.id===a.id?' — same row':''}</option>)}</select></Field>
<Field label="Starting week" hint={tf&&n?`Fills week of ${fmt(monday(tf),true)} to week of ${fmt(addWeeks(monday(tf),n-1),true)}`:''}><input type="date" value={tf} onChange={e=>setTf(e.target.value)}/></Field>
<label className="check"><input type="checkbox" checked={overwrite} onChange={e=>setOverwrite(e.target.checked)}/> Overwrite weeks that already have hours (empty source weeks clear the target week)</label>
<p className="note">The exact week-by-week pattern is copied, including empty weeks. All target weeks are validated first; if any fails, nothing is saved.</p><Errors err={err}/></Modal>}

function Toast({t,close}){return <div className={'ptoast '+t.type} role="status"><div className="ptoast-icon">{t.type==='success'?<CheckCircle2 size={17}/>:<AlertTriangle size={17}/>}</div><div><b>{t.msg}</b>{t.list&&t.list.length>0&&<ul>{t.list.slice(0,5).map((x,i)=><li key={i}>{x}</li>)}{t.list.length>5&&<li>…and {t.list.length-5} more</li>}</ul>}</div><button className="icon-btn" onClick={close} aria-label="Dismiss"><X size={14}/></button></div>}

export{Modal,Errors,Field,useSubmit,Toast,LifeChip};
