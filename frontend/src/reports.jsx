// Reports & Analytics (phase 1). Read-only views over the same weekly allocation data as the Heat Map and Planner.
// All calculations, filters and permissions live in the backend (app/services/reports.py, app/api/reports.py);
// this page renders the shared report structure and downloads the matching Excel / CSV export.
import React,{useEffect,useMemo,useRef,useState} from 'react';
import{ArrowLeft,FileSpreadsheet,FileText,ChevronRight,ChevronDown,X,Search,RotateCcw,ExternalLink,Lock,Filter,ArrowUp,ArrowDown}from'lucide-react';
import{ResponsiveContainer,Bar,XAxis,YAxis,Tooltip,CartesianGrid,Legend,Line,ComposedChart}from'recharts';
import{makeCall,Errors}from'./planner.jsx';

const pad=n=>String(n).padStart(2,'0');
const iso=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const parse=s=>new Date(s+'T00:00:00');
const addDays=(s,n)=>{const d=parse(s);d.setDate(d.getDate()+n);return iso(d)};
const fmtDate=s=>s?parse(s).toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'2-digit'}).replace(/ /g,'-'):'';
const fmtHours=v=>v==null||v===''?'':Number(v)===0?'–':Number(v).toLocaleString('en-IN',{minimumFractionDigits:Number.isInteger(+v)?0:1,maximumFractionDigits:1});
const fmtPct=v=>v==null||v===''?'':`${Math.round(v)}%`;
const PERIOD_REPORTS=['resource-allocation','project-allocation','demand-capacity'];
const STATUS_REPORTS=['resource-allocation','allocation-summary'];
const STATUS_CLASS={'Over-allocated':'rp-st over','On Bench':'rp-st bench','Fully allocated':'rp-st full','Partially allocated':'rp-st part','Partially Available':'rp-st part','Rolling off':'rp-st roll'};
const LINK_PAGE={resource:'Resources',assignment:'Allocation Planner',project:'Clients & Projects',client:'Clients & Projects'};

function presets(cw){
  const today=iso(new Date());const d=parse(today);
  const mStart=iso(new Date(d.getFullYear(),d.getMonth(),1)),mEnd=iso(new Date(d.getFullYear(),d.getMonth()+1,0));
  const q=Math.floor(d.getMonth()/3);const qStart=iso(new Date(d.getFullYear(),q*3,1)),qEnd=iso(new Date(d.getFullYear(),q*3+3,0));
  return{
    this_week:{label:'This week',start:cw,end:addDays(cw,6)},
    next4w:{label:'Next 4 weeks',start:cw,end:addDays(cw,27)},
    next30:{label:'Next 30 days',start:cw,end:addDays(today,29)},
    next60:{label:'Next 60 days',start:cw,end:addDays(today,59)},
    next90:{label:'Next 90 days',start:cw,end:addDays(today,89)},
    next12w:{label:'Next 12 weeks',start:cw,end:addDays(cw,83)},
    this_month:{label:'This month',start:mStart,end:mEnd},
    this_quarter:{label:'This quarter',start:qStart,end:qEnd},
    custom:{label:'Custom range'}};
}
const DEFAULT_PRESET={'bench-availability':'next30'};
function defaultFilters(key,cw){const p=DEFAULT_PRESET[key]||'next12w';const r=presets(cw)[p];
  return{preset:p,start:r.start,end:r.end,granularity:'week',client_ids:[],project_ids:[],resource_ids:[],roles:[],designation_ids:[],departments:[],locations:[],
    billable:'All',assignment_status:'Active',employment:'Current',allocation_status:[],group_by:'none'}}
const LS=k=>`r360_reports_${k}`;
const lsGet=(k,d)=>{try{const v=localStorage.getItem(LS(k));return v?JSON.parse(v):d}catch{return d}};
const lsSet=(k,v)=>{try{localStorage.setItem(LS(k),JSON.stringify(v))}catch{}};

function toQuery(f,key){
  const ps=new URLSearchParams({start:f.start,end:f.end});
  if(PERIOD_REPORTS.includes(key))ps.set('granularity',f.granularity);
  [['client_ids',','],['project_ids',','],['resource_ids',','],['designation_ids',','],['roles','|'],['departments','|'],['locations','|']].forEach(([k,sep])=>{if(f[k].length)ps.set(k,f[k].join(sep))});
  if(STATUS_REPORTS.includes(key)&&f.allocation_status.length)ps.set('allocation_status',f.allocation_status.join('|'));
  ps.set('billable',f.billable);ps.set('assignment_status',f.assignment_status);ps.set('employment',f.employment);
  if(key==='demand-capacity')ps.set('group_by',f.group_by);
  return ps.toString();
}

// Complete data export: every Client, Project, Resource, Assignment and weekly allocation record in one workbook.
// Organization-wide roles only (the backend enforces this; portfolio-scoped users never see the button).
function CompleteExport({api,token}){
  const [busy,setBusy]=useState(false);const [msg,setMsg]=useState(null);
  async function run(){setBusy(true);setMsg(null);const t0=Date.now();try{
    const r=await fetch(`${api}/api/exports/resource360/complete`,{headers:{Authorization:`Bearer ${token}`}});
    if(!r.ok){let d=null;try{d=await r.json()}catch{}throw new Error((d&&typeof d.detail==='string'&&d.detail)||`Export failed (${r.status})`)}
    const blob=await r.blob();const cd=r.headers.get('Content-Disposition')||'';const name=(cd.match(/filename="([^"]+)"/)||[])[1]||'Resource360_Complete_Data_Export.xlsx';
    const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);
    setMsg({ok:true,text:`Downloaded ${name} (${(blob.size/1024).toFixed(0)} KB, ${((Date.now()-t0)/1000).toFixed(1)}s).`})
  }catch(e){setMsg({ok:false,text:e.message})}finally{setBusy(false)}}
  return <div className="rp-export"><div><b>Complete data export</b><span className="muted">All clients, projects, resources, assignments and every weekly allocation (past and future), plus master data, in one Excel workbook. Not limited by any filter.</span></div>
    <button className="primary" disabled={busy} onClick={run}><FileSpreadsheet size={15}/> {busy?'Preparing export…':'Export Complete Data'}</button>
    {msg&&<span className={msg.ok?'rp-export-ok':'rp-export-err'} role="status">{msg.text}</span>}</div>}

export default function Reports({api,token,navigate}){
  const call=useMemo(()=>makeCall(api,token),[api,token]);
  const [cat,setCat]=useState(null);const [err,setErr]=useState(null);const [open,setOpen]=useState(null);
  useEffect(()=>{call('/api/reports/catalog').then(setCat).catch(setErr)},[call]);
  if(err)return <div className="panel rp-pad"><Errors err={err}/></div>;
  if(!cat)return <div className="panel rp-pad muted">Loading reports…</div>;
  if(open)return <ReportView key={open} rkey={open} cat={cat} call={call} api={api} token={token} navigate={navigate} back={()=>setOpen(null)}/>;
  const groups=[...new Set(cat.reports.map(r=>r.category))];
  const last=lsGet('last_run',{});
  return <div className="rp">
    <div className="rp-intro"><p className="muted">Standard resource, project and capacity reports, calculated from the same weekly allocation data as the Heat Map and Allocation Planner. Every report can be filtered and downloaded as Excel or CSV.</p>
      {cat.scoped&&<p className="rp-scope"><Lock size={13}/> Reports are limited to your project portfolio.</p>}
      {!cat.scoped&&<CompleteExport api={api} token={token}/>}</div>
    {groups.map(g=><section key={g} className="rp-group"><h3>{g} Reports</h3><div className="rp-cards">
      {cat.reports.filter(r=>r.category===g).map(r=><button key={r.key} className={'rp-card'+(r.available?'':' disabled')} disabled={!r.available} onClick={()=>setOpen(r.key)}>
        <div className="rp-card-top"><span className="rp-code">{r.code}</span>{!r.available&&<span className="rp-soon">Phase 2</span>}</div>
        <b>{r.title}</b><p>{r.description}</p>
        <small>{r.available?(last[r.key]?`Last run ${new Date(last[r.key]).toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'})}`:'Not run yet'):'Planned for phase 2'}</small>
        {r.available&&<ChevronRight size={16} className="rp-card-go"/>}
      </button>)}</div></section>)}
  </div>;
}

function ReportView({rkey,cat,call,api,token,navigate,back}){
  const info=cat.reports.find(r=>r.key===rkey);const cw=cat.current_week;
  const [f,setF]=useState(()=>{const d=defaultFilters(rkey,cw);const saved=lsGet('filters_'+rkey,null);
    if(!saved)return d;const m={...d,...saved};if(m.preset!=='custom'){const p=presets(cw)[m.preset];if(p&&p.start){m.start=p.start;m.end=p.end}}return m});
  const [meta,setMeta]=useState(null);const [data,setData]=useState(null);const [loading,setLoading]=useState(false);const [err,setErr]=useState(null);
  const [collapsed,setCollapsed]=useState({});const [sort,setSort]=useState(null);const [limit,setLimit]=useState(200);const [busy,setBusy]=useState('');const [showFilters,setShowFilters]=useState(true);
  useEffect(()=>{call('/api/reports/meta').then(setMeta).catch(setErr)},[call]);
  useEffect(()=>{lsSet('filters_'+rkey,f);let live=true;setLoading(true);
    call(`/api/reports/${rkey}?${toQuery(f,rkey)}`).then(d=>{if(!live)return;setData(d);setErr(null);setCollapsed({});setLimit(200);
      const l=lsGet('last_run',{});l[rkey]=Date.now();lsSet('last_run',l)}).catch(e=>live&&setErr(e)).finally(()=>live&&setLoading(false));
    return()=>{live=false}},[call,rkey,JSON.stringify(f)]);
  const set=(k,v)=>setF(x=>({...x,[k]:v}));
  const reset=()=>setF(defaultFilters(rkey,cw));
  async function download(fmt){setBusy(fmt);try{
    const r=await fetch(`${api}/api/reports/${rkey}/export?format=${fmt}&${toQuery(f,rkey)}`,{headers:{Authorization:`Bearer ${token}`}});
    if(!r.ok){let m='Export failed';try{const b=await r.json();m=typeof b.detail==='string'?b.detail:m}catch{}throw new Error(m)}
    const blob=await r.blob();const cd=r.headers.get('Content-Disposition')||'';const name=(cd.match(/filename="([^"]+)"/)||[])[1]||`report.${fmt}`;
    const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }catch(e){setErr({message:e.message,errors:[]})}finally{setBusy('')}}

  return <div className="rp">
    <div className="rp-head panel">
      <button className="secondary rp-back" onClick={back}><ArrowLeft size={15}/> All reports</button>
      <div className="rp-title"><span className="rp-code">{info.code}</span><div><h2>{info.title}</h2><p className="muted">{info.description}</p></div></div>
      <div className="rp-actions">
        <button className="secondary" onClick={()=>setShowFilters(s=>!s)}><Filter size={15}/> {showFilters?'Hide filters':'Show filters'}</button>
        <button className="primary" disabled={!!busy||!data} onClick={()=>download('xlsx')}><FileSpreadsheet size={15}/> {busy==='xlsx'?'Preparing…':'Excel'}</button>
        <button className="secondary" disabled={!!busy||!data} onClick={()=>download('csv')}><FileText size={15}/> {busy==='csv'?'Preparing…':'CSV'}</button>
      </div>
    </div>
    {showFilters&&<FilterBar f={f} set={set} setF={setF} meta={meta} rkey={rkey} cw={cw} reset={reset}/>}
    <Chips f={f} set={set} meta={meta} rkey={rkey} reset={reset}/>
    {err&&<div className="panel rp-pad"><Errors err={err}/></div>}
    {data&&<>
      {data.scoped&&<p className="rp-scope"><Lock size={13}/> Showing your project portfolio only. Resource totals include only hours on those projects.</p>}
      <section className="rp-tiles">{data.tiles.map(t=><div key={t.label} className={'rp-tile '+(t.tone||'')}><small>{t.label}</small><b>{t.fmt==='pct'?fmtPct(t.value):t.fmt==='hours'?fmtHours(t.value)+'h':t.value}</b></div>)}</section>
      {data.chart&&<DemandChart data={data.chart.data}/>}
      <Grid data={data} collapsed={collapsed} setCollapsed={setCollapsed} sort={sort} setSort={setSort} limit={limit} setLimit={setLimit} navigate={navigate} loading={loading} reset={reset}/>
      {data.notes&&<div className="rp-notes">{data.notes.map(n=><p key={n}>{n}</p>)}<p>Period {fmtDate(data.period_start)} to {fmtDate(data.period_end)} · current week {fmtDate(data.current_week)} · generated {fmtDate(data.generated_at)}</p></div>}
    </>}
    {!data&&!err&&<div className="panel rp-pad muted">Loading report…</div>}
  </div>;
}

function FilterBar({f,set,setF,meta,rkey,cw,reset}){
  const P=presets(cw);
  const projOpts=meta?meta.projects.filter(p=>!f.client_ids.length||f.client_ids.includes(p.client_id)).map(p=>({v:p.id,l:p.name,s:p.client})):[];
  return <div className="panel rp-filters">
    <div className="rp-frow">
      <label className="rp-f"><span>Period</span><select value={f.preset} onChange={e=>{const k=e.target.value;const p=P[k];setF(x=>({...x,preset:k,...(p.start?{start:p.start,end:p.end}:{})}))}}>
        {Object.entries(P).map(([k,p])=><option key={k} value={k}>{p.label}</option>)}</select></label>
      <label className="rp-f"><span>From</span><input type="date" value={f.start} onChange={e=>e.target.value&&setF(x=>({...x,preset:'custom',start:e.target.value}))}/></label>
      <label className="rp-f"><span>To</span><input type="date" value={f.end} min={f.start} onChange={e=>e.target.value&&setF(x=>({...x,preset:'custom',end:e.target.value}))}/></label>
      {PERIOD_REPORTS.includes(rkey)&&<div className="rp-f"><span>View by</span><div className="rp-seg">{[['week','Weekly'],['month','Monthly']].map(([v,l])=><button key={v} className={f.granularity===v?'on':''} onClick={()=>set('granularity',v)}>{l}</button>)}</div></div>}
      {rkey==='demand-capacity'&&<label className="rp-f"><span>Split by</span><select value={f.group_by} onChange={e=>set('group_by',e.target.value)}><option value="none">None</option><option value="department">Department</option><option value="designation">Designation</option></select></label>}
      <button className="secondary rp-reset" onClick={reset}><RotateCcw size={14}/> Reset filters</button>
    </div>
    <div className="rp-frow">
      <Multi label="Clients" opts={meta?meta.clients.map(c=>({v:c.id,l:c.name})):[]} value={f.client_ids} onChange={v=>setF(x=>({...x,client_ids:v,project_ids:[]}))}/>
      <Multi label="Projects" opts={projOpts} value={f.project_ids} onChange={v=>set('project_ids',v)}/>
      <Multi label="Resources" opts={meta?meta.resources.map(r=>({v:r.id,l:r.name,s:r.status!=='Active'?r.status:''})):[]} value={f.resource_ids} onChange={v=>set('resource_ids',v)}/>
      <Multi label="Roles" opts={meta?meta.roles.map(r=>({v:r,l:r})):[]} value={f.roles} onChange={v=>set('roles',v)}/>
      <Multi label="Designations" opts={meta?meta.designations.map(d=>({v:d.id,l:d.name})):[]} value={f.designation_ids} onChange={v=>set('designation_ids',v)}/>
      <Multi label="Departments" opts={meta?meta.departments.map(d=>({v:d,l:d})):[]} value={f.departments} onChange={v=>set('departments',v)}/>
      <Multi label="Locations" opts={meta?meta.locations.map(d=>({v:d,l:d})):[]} value={f.locations} onChange={v=>set('locations',v)}/>
      {STATUS_REPORTS.includes(rkey)&&<Multi label="Allocation status" opts={(meta?meta.allocation_statuses:[]).map(s=>({v:s,l:s}))} value={f.allocation_status} onChange={v=>set('allocation_status',v)}/>}
      <label className="rp-f sm"><span>Billable</span><select value={f.billable} onChange={e=>set('billable',e.target.value)}>{['All','Billable','Non-Billable'].map(x=><option key={x}>{x}</option>)}</select></label>
      <label className="rp-f sm"><span>Assignments</span><select value={f.assignment_status} onChange={e=>set('assignment_status',e.target.value)}>{['Active','Released','Cancelled','All'].map(x=><option key={x}>{x}</option>)}</select></label>
      <label className="rp-f sm"><span>Employees</span><select value={f.employment} onChange={e=>set('employment',e.target.value)}><option value="Current">Active & On Notice</option><option value="Separated">Separated</option><option value="All">All</option></select></label>
    </div>
  </div>;
}

function Multi({label,opts,value,onChange}){
  const [open,setOpen]=useState(false);const [q,setQ]=useState('');const ref=useRef(null);
  useEffect(()=>{if(!open)return;const h=e=>{if(ref.current&&!ref.current.contains(e.target))setOpen(false)};const k=e=>{if(e.key==='Escape')setOpen(false)};
    document.addEventListener('mousedown',h);document.addEventListener('keydown',k);return()=>{document.removeEventListener('mousedown',h);document.removeEventListener('keydown',k)}},[open]);
  const shown=opts.filter(o=>!q||(o.l+' '+(o.s||'')).toLowerCase().includes(q.toLowerCase()));
  const toggle=v=>onChange(value.includes(v)?value.filter(x=>x!==v):[...value,v]);
  return <div className="rp-f rp-multi" ref={ref}><span>{label}</span>
    <button type="button" className={'rp-mbtn'+(value.length?' has':'')} onClick={()=>setOpen(o=>!o)} aria-expanded={open}>{value.length?`${value.length} selected`:'All'}<ChevronDown size={14}/></button>
    {open&&<div className="rp-mpanel">
      <div className="rp-msearch"><Search size={13}/><input autoFocus placeholder={`Search ${label.toLowerCase()}`} value={q} onChange={e=>setQ(e.target.value)}/></div>
      <div className="rp-mlist">{shown.length?shown.map(o=><label key={o.v}><input type="checkbox" checked={value.includes(o.v)} onChange={()=>toggle(o.v)}/><span>{o.l}{o.s&&<small> · {o.s}</small>}</span></label>):<p className="muted">No matches</p>}</div>
      <div className="rp-mfoot"><button type="button" onClick={()=>onChange([])}>Clear</button><button type="button" onClick={()=>onChange([...new Set([...value,...shown.map(o=>o.v)])])}>Select shown</button></div>
    </div>}
  </div>;
}

function Chips({f,set,meta,rkey,reset}){
  if(!meta)return null;
  const name=(list,id,k='name')=>(list.find(x=>x.id===id)||{})[k]||id;
  const chips=[];
  f.client_ids.forEach(id=>chips.push([`Client: ${name(meta.clients,id)}`,()=>set('client_ids',f.client_ids.filter(x=>x!==id))]));
  f.project_ids.forEach(id=>chips.push([`Project: ${name(meta.projects,id)}`,()=>set('project_ids',f.project_ids.filter(x=>x!==id))]));
  f.resource_ids.forEach(id=>chips.push([`Resource: ${name(meta.resources,id)}`,()=>set('resource_ids',f.resource_ids.filter(x=>x!==id))]));
  f.designation_ids.forEach(id=>chips.push([`Designation: ${name(meta.designations,id)}`,()=>set('designation_ids',f.designation_ids.filter(x=>x!==id))]));
  [['roles','Role'],['departments','Department'],['locations','Location']].forEach(([k,l])=>f[k].forEach(v=>chips.push([`${l}: ${v}`,()=>set(k,f[k].filter(x=>x!==v))])));
  if(STATUS_REPORTS.includes(rkey))f.allocation_status.forEach(v=>chips.push([v,()=>set('allocation_status',f.allocation_status.filter(x=>x!==v))]));
  if(f.billable!=='All')chips.push([f.billable,()=>set('billable','All')]);
  if(f.assignment_status!=='Active')chips.push([`Assignments: ${f.assignment_status}`,()=>set('assignment_status','Active')]);
  if(f.employment!=='Current')chips.push([`Employees: ${f.employment}`,()=>set('employment','Current')]);
  if(!chips.length)return null;
  return <div className="rp-chips">{chips.map(([l,rm])=><span key={l} className="rp-chip">{l}<button aria-label={`Remove ${l}`} onClick={rm}><X size={12}/></button></span>)}<button className="rp-clear" onClick={reset}>Clear all</button></div>;
}

function DemandChart({data}){
  return <div className="panel rp-chart"><h4>Capacity vs Planned Demand</h4>
    <ResponsiveContainer width="100%" height={260}><ComposedChart data={data} margin={{top:8,right:12,left:0,bottom:0}}>
      <CartesianGrid strokeDasharray="3 3" stroke="#e6ebf2" vertical={false}/>
      <XAxis dataKey="label" tick={{fontSize:11}}/><YAxis tick={{fontSize:11}}/>
      <Tooltip formatter={v=>fmtHours(v)+'h'}/><Legend wrapperStyle={{fontSize:12}}/>
      <Bar dataKey="planned" name="Planned demand" stackId="a" fill="#5278d0"/>
      <Bar dataKey="available" name="Available" stackId="a" fill="#cfdcf5"/>
      <Bar dataKey="over" name="Over capacity" fill="#d9534f"/>
      <Line dataKey="capacity" name="Capacity" stroke="#17243a" strokeWidth={2} dot={false}/>
    </ComposedChart></ResponsiveContainer></div>;
}

function cellText(c,v){
  if(v==null||v==='')return '';
  if(c.type==='hours')return fmtHours(v);
  if(c.type==='pct')return fmtPct(v);
  if(c.type==='date')return fmtDate(v);
  return String(v);
}

function Grid({data,collapsed,setCollapsed,sort,setSort,limit,setLimit,navigate,loading,reset}){
  const cols=data.columns,periods=data.periods||[];
  const capIdx=cols.findIndex(c=>c.key==='capacity');
  const sortRows=rows=>{if(!sort)return rows;const c=cols.find(x=>x.key===sort.key);if(!c)return rows;
    const val=r=>{const v=r.cells[sort.key];return v==null||v===''?null:typeof v==='string'&&c.type!=='date'?v.toLowerCase():v};
    return [...rows].sort((a,b)=>{const x=val(a),y=val(b);if(x===y)return 0;if(x==null)return 1;if(y==null)return -1;return(x<y?-1:1)*(sort.dir==='asc'?1:-1)}).map(r=>r.children?{...r,children:sortRows(r.children)}:r)};
  const rows=useMemo(()=>sortRows(data.rows),[data,sort]);
  const anyKids=data.rows.some(r=>r.children&&r.children.length);
  const flat=[];const walk=(list,lvl,path)=>list.forEach((r,i)=>{const id=path+'.'+i;flat.push({r,lvl,id});if(r.children&&r.children.length&&!collapsed[id])walk(r.children,lvl+1,id)});
  walk(rows.slice(0,limit),0,'r');
  const allIds=[];const collect=(list,path)=>list.forEach((r,i)=>{const id=path+'.'+i;if(r.children&&r.children.length){allIds.push(id);collect(r.children,id)}});collect(rows,'r');
  const clickSort=k=>setSort(s=>s&&s.key===k?(s.dir==='asc'?{key:k,dir:'desc'}:null):{key:k,dir:'asc'});
  if(!data.rows.length)return <div className="panel rp-empty"><p>No data for the selected filters.</p><button className="secondary" onClick={reset}><RotateCcw size={14}/> Reset filters</button></div>;
  return <div className={'panel rp-gridwrap'+(loading?' loading':'')}>
    <div className="rp-gridbar"><span className="muted">{data.rows.length} {anyKids?'groups':'rows'}{periods.length?` · ${periods.length} ${data.granularity==='month'?'months':'weeks'}`:''}</span>
      {anyKids&&<span><button className="rp-link" onClick={()=>setCollapsed({})}>Expand all</button> · <button className="rp-link" onClick={()=>setCollapsed(Object.fromEntries(allIds.map(i=>[i,true])))}>Collapse all</button></span>}</div>
    <div className="rp-scroll"><table className="rp-table">
      <thead><tr>{cols.map((c,i)=><th key={c.key} className={(i===0?'sticky ':'')+'t-'+c.type} onClick={()=>clickSort(c.key)} title="Sort">{c.label}{sort&&sort.key===c.key&&(sort.dir==='asc'?<ArrowUp size={11}/>:<ArrowDown size={11}/>)}</th>)}
        {periods.map(p=><th key={p.key} className={'t-per'+(p.current?' cur':'')+(p.past?' past':'')}>{p.label}</th>)}</tr></thead>
      <tbody>{flat.map(({r,lvl,id})=>{const group=r.children&&r.children.length;const cap=capIdx>=0?r.cells.capacity:null;
        return <tr key={id} className={`lv${lvl}`+(group?' grp':'')+(r.flag?' f-'+r.flag:'')}>
          {cols.map((c,i)=>{const v=r.cells[c.key];
            if(i===0)return <td key={c.key} className="sticky first" style={{paddingLeft:10+lvl*18}}>
              {group?<button className="rp-tog" aria-label={collapsed[id]?'Expand':'Collapse'} onClick={()=>setCollapsed(s=>({...s,[id]:!s[id]}))}>{collapsed[id]?<ChevronRight size={14}/>:<ChevronDown size={14}/>}</button>:<span className="rp-tog-sp"/>}
              <span className="rp-name">{cellText(c,v)||(lvl?'':'—')}</span>
              {r.link&&LINK_PAGE[r.kind]&&<button className="rp-open" title={`Open in ${LINK_PAGE[r.kind]}`} onClick={()=>navigate(LINK_PAGE[r.kind])}><ExternalLink size={12}/></button>}</td>;
            if(c.type==='status')return <td key={c.key}>{v&&<span className={STATUS_CLASS[v]||'rp-st'}>{v}</span>}</td>;
            return <td key={c.key} className={'t-'+c.type}>{cellText(c,v)}</td>})}
          {periods.map((p,k)=>{const v=r.periods?r.periods[k]:null;const over=lvl===0&&data.granularity==='week'&&cap&&v>cap+1e-9;
            return <td key={p.key} className={'t-per'+(p.past?' past':'')+(p.current?' cur':'')+(over?' over':'')}>{fmtHours(v)}</td>})}
        </tr>})}</tbody>
      {data.totals&&<tfoot><tr>{cols.map((c,i)=><td key={c.key} className={(i===0?'sticky first ':'')+'t-'+c.type}>{i===0?'TOTAL':c.sum||c.ratio?cellText(c,data.totals.cells[c.key]):''}</td>)}
        {periods.map((p,k)=><td key={p.key} className="t-per">{fmtHours(data.totals.periods[k])}</td>)}</tr></tfoot>}
    </table></div>
    {rows.length>limit&&<div className="rp-more"><button className="secondary" onClick={()=>setLimit(l=>l+200)}>Show more ({rows.length-limit} remaining)</button></div>}
  </div>;
}
