// Resources page = Resource Master Management: directory, profiles, skills, designations, employment lifecycle and a
// separate, dependency-checked Delete. Rules and permissions are enforced by the backend (app/api/resources.py).
// Current Allocation % and Availability are derived from weekly allocations and are never editable here.
import React,{useEffect,useMemo,useState} from 'react';
import{Search,Plus,Pencil,Eye,Trash2,ArrowUp,ArrowDown,ArrowUpDown,ChevronLeft,ChevronRight,X,AlertTriangle,Info,UserX,LogOut,Tags,BadgeCheck}from'lucide-react';
import{makeCall,Modal,Errors,Field,useSubmit,Toast,AuditEntry}from'./planner.jsx';

const pad=n=>String(n).padStart(2,'0');
const today=()=>{const d=new Date();return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`};
const fmt=(s)=>s?new Date(s+'T00:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'2-digit'}):'—';
const num=v=>v==null?'—':Number.isInteger(v)?String(v):Number(v).toFixed(1);
const heatClass=p=>p===0?'h0':p<50?'h1':p<80?'h2':p<=100?'h3':'h4';
const STATUS_CLASS={Active:'chip-active','On Notice':'chip-released',Inactive:'chip-muted',Separated:'chip-closed'};
const AVAIL_CLASS={Available:'chip-active','Partially Available':'chip-bill',Allocated:'chip-nonbill'};
const Chip=({v,map})=><span className={'chip '+((map||{})[v]||'chip-muted')}>{v||'—'}</span>;
const COLS=[['employee_id','EMPLOYEE ID'],['name','EMPLOYEE NAME'],['email','EMAIL'],['designation','DESIGNATION'],['department','DEPARTMENT'],['primary_skill','PRIMARY SKILL'],['skills','SKILLS'],['total_experience_years','EXP (YRS)'],['location','LOCATION'],['employment_type','TYPE'],['employment_status','STATUS'],['availability','AVAILABILITY'],['current_allocation_pct','ALLOC %']];

export default function Resources({api,token,navigate}){
const call=useMemo(()=>makeCall(api,token),[api,token]);
const [rows,setRows]=useState(null);const [meta,setMeta]=useState(null);const [skills,setSkills]=useState([]);const [desigs,setDesigs]=useState([]);const [err,setErr]=useState(null);
const [q,setQ]=useState('');const [qd,setQd]=useState('');const [f,setF]=useState({designation_id:'',department:'',location:'',employment_type:'',status:'',availability:''});
const [skillSel,setSkillSel]=useState([]);const [skillMatch,setSkillMatch]=useState('any');const [minProf,setMinProf]=useState('');const [skillCat,setSkillCat]=useState('');const [minYears,setMinYears]=useState('');
const [sort,setSort]=useState({key:'name',order:'asc'});const [page,setPage]=useState(1);const [pageSize,setPageSize]=useState(25);const [modal,setModal]=useState(null);const [toast,setToast]=useState(null);
useEffect(()=>{const t=setTimeout(()=>setQd(q),300);return()=>clearTimeout(t)},[q]);
async function loadMasters(){const [m,s,d]=await Promise.all([call('/api/resource-master/meta'),call('/api/skills'),call('/api/designations')]);setMeta(m);setSkills(s);setDesigs(d)}
async function load(){const ps=new URLSearchParams({q:qd});Object.entries(f).forEach(([k,v])=>v&&ps.set(k,v));if(skillSel.length){ps.set('skill_ids',skillSel.join(','));ps.set('skill_match',skillMatch)}
if(minProf)ps.set('min_proficiency',minProf);if(skillCat)ps.set('skill_category',skillCat);if(minYears!=='')ps.set('min_years',minYears);try{setRows(await call('/api/resources?'+ps));setErr(null)}catch(e){setErr(e)}}
useEffect(()=>{loadMasters().catch(setErr)},[call]);useEffect(()=>{load();setPage(1)},[call,qd,f,skillSel,skillMatch,minProf,skillCat,minYears]);
function done(msg,warnings=[]){setModal(null);setToast({type:warnings.length?'warn':'success',msg,list:warnings});setTimeout(()=>setToast(null),warnings.length?9000:5000);load();loadMasters()}
const sorted=useMemo(()=>{if(!rows)return[];const k=sort.key;const val=r=>k==='skills'?r.skills.length:r[k]==null?'':typeof r[k]==='string'?r[k].toLowerCase():r[k];
return [...rows].sort((a,b)=>{const x=val(a),y=val(b);const c=x<y?-1:x>y?1:0;return sort.order==='asc'?c:-c})},[rows,sort]);
const pages=Math.max(1,Math.ceil(sorted.length/pageSize));const shown=sorted.slice((page-1)*pageSize,page*pageSize);
const setFilter=(k,v)=>setF(x=>({...x,[k]:v}));const anyFilter=q||Object.values(f).some(Boolean)||skillSel.length||minProf||skillCat||minYears!=='';
if(err&&!rows)return <div className="panel"><p className="error">{err.message}</p></div>;
if(!rows||!meta)return <div className="panel planner-empty">Loading employees…</div>;
const ic=k=>sort.key!==k?<ArrowUpDown size={11}/>:sort.order==='asc'?<ArrowUp size={11}/>:<ArrowDown size={11}/>;
const counts=st=>rows.filter(r=>r.employment_status===st).length;
return <>
<div className="info-bar"><Info size={15}/><span><b>Edit, Deactivate, Separate and Delete are separate actions.</b> Deactivate and Separate keep the profile and all history. Delete is only possible for a profile with no assignments, allocations or utilization, and only with explicit Delete permission. Allocation % and availability are calculated from weekly allocations.</span></div>
<section className="filters"><div className="search"><Search size={16}/><input placeholder="Search name, employee ID, email, designation, skill…" value={q} onChange={e=>setQ(e.target.value)}/></div>
<select className="select" value={f.designation_id} onChange={e=>setFilter('designation_id',e.target.value)} aria-label="Designation"><option value="">All designations</option>{desigs.map(d=><option key={d.id} value={d.id}>{d.name}{d.active?'':' (inactive)'}</option>)}</select>
<select className="select" value={f.department} onChange={e=>setFilter('department',e.target.value)} aria-label="Department"><option value="">All departments</option>{meta.departments.map(x=><option key={x}>{x}</option>)}</select>
<select className="select" value={f.location} onChange={e=>setFilter('location',e.target.value)} aria-label="Location"><option value="">All locations</option>{meta.locations.map(x=><option key={x}>{x}</option>)}</select>
<select className="select" value={f.employment_type} onChange={e=>setFilter('employment_type',e.target.value)} aria-label="Employment type"><option value="">All types</option>{meta.employment_types.map(x=><option key={x}>{x}</option>)}</select>
<select className="select" value={f.status} onChange={e=>setFilter('status',e.target.value)} aria-label="Employment status"><option value="">All statuses</option>{meta.employment_statuses.map(x=><option key={x}>{x}</option>)}</select>
<select className="select" value={f.availability} onChange={e=>setFilter('availability',e.target.value)} aria-label="Availability"><option value="">Any availability</option>{meta.availability_values.map(x=><option key={x}>{x}</option>)}</select></section>
<section className="filters skill-filters"><span className="muted">Skills:</span>{skillSel.map(id=>{const s=skills.find(x=>x.id===id);return <span key={id} className="chip chip-bill tag">{s?s.name:id}<button onClick={()=>setSkillSel(v=>v.filter(x=>x!==id))} aria-label="Remove skill filter"><X size={11}/></button></span>})}
<select className="select" value="" onChange={e=>e.target.value&&setSkillSel(v=>[...v,Number(e.target.value)])} aria-label="Add skill filter"><option value="">+ skill…</option>{skills.filter(s=>!skillSel.includes(s.id)).map(s=><option key={s.id} value={s.id}>{s.name}{s.category?` (${s.category})`:''}</option>)}</select>
{skillSel.length>1&&<select className="select" value={skillMatch} onChange={e=>setSkillMatch(e.target.value)} aria-label="Match"><option value="any">Any of these</option><option value="all">All of these</option></select>}
<select className="select" value={minProf} onChange={e=>setMinProf(e.target.value)} aria-label="Minimum proficiency"><option value="">Any proficiency</option>{meta.proficiency_levels.map(x=><option key={x} value={x}>{x}+</option>)}</select>
<select className="select" value={skillCat} onChange={e=>setSkillCat(e.target.value)} aria-label="Skill category"><option value="">Any category</option>{meta.skill_categories.map(x=><option key={x}>{x}</option>)}</select>
<input className="select num-in" type="number" min="0" step="0.5" placeholder="Min yrs" value={minYears} onChange={e=>setMinYears(e.target.value)} aria-label="Minimum years with skill"/>
{anyFilter&&<button className="link-btn" onClick={()=>{setQ('');setF({designation_id:'',department:'',location:'',employment_type:'',status:'',availability:''});setSkillSel([]);setMinProf('');setSkillCat('');setMinYears('')}}>Clear filters</button>}
<span className="spacer"/>{meta.can_manage_masters&&<><button className="secondary" onClick={()=>setModal({type:'skills'})}><Tags size={15}/> Skill master</button><button className="secondary" onClick={()=>setModal({type:'designations'})}><BadgeCheck size={15}/> Designations</button></>}
{meta.can_create&&<button className="primary" onClick={()=>setModal({type:'form'})}><Plus size={15}/> Add employee</button>}</section>
<section className="heatmap-card" style={{marginTop:14}}><div className="table-head"><div><h2>Resource Directory</h2><p>{sorted.length} of {rows.length===sorted.length&&!anyFilter?rows.length:'matching'} employees · Active {counts('Active')} · On Notice {counts('On Notice')} · Inactive {counts('Inactive')} · Separated {counts('Separated')} · allocation for the current week</p></div></div>
<div className="table-wrap plan-wrap"><table className="plan-table dir list"><thead><tr>{COLS.map(([k,l],i)=><th key={k} className={'sortable'+(i===1?' sticky pc-name':'')} onClick={()=>setSort(s=>({key:k,order:s.key===k&&s.order==='asc'?'desc':'asc'}))}>{l} {ic(k)}</th>)}<th className="pc-act">ACTIONS</th></tr></thead>
<tbody>{shown.map(r=><tr key={r.id} className={'r-assign'+(['Inactive','Separated'].includes(r.employment_status)?' closed-row':'')}>
<td>{r.employee_id||<span className="muted" title="Imported profile without an employee ID — add it via Edit">—</span>}</td><td className="sticky pc-name"><b title={r.name}>{r.name}</b></td><td className="ellip">{r.email||'—'}</td><td className="ellip">{r.designation||<span className="muted">—</span>}</td><td className="ellip">{r.department||'—'}</td>
<td>{r.primary_skill||'—'}</td><td className="ellip wide" title={r.skills.map(s=>`${s.name}${s.proficiency?` (${s.proficiency})`:''}`).join(', ')}>{r.skills.length?r.skills.map(s=>s.name).join(', '):<span className="muted">—</span>}</td>
<td className="num">{num(r.total_experience_years)}</td><td>{r.location||'—'}</td><td>{r.employment_type||'—'}</td><td><Chip v={r.employment_status} map={STATUS_CLASS}/></td><td><Chip v={r.availability} map={AVAIL_CLASS}/></td>
<td><span className={'heat mini-heat '+heatClass(r.current_allocation_pct)} title={`${num(r.current_planned_hours)}h planned this week`}>{Math.round(r.current_allocation_pct)}%</span></td>
<td className="pc-act"><div className="acts on"><button className="mini icon" title="View profile" onClick={()=>setModal({type:'view',id:r.id})}><Eye size={13}/></button>{r.can_edit&&<button className="mini icon" title="Edit profile" onClick={()=>setModal({type:'form',id:r.id})}><Pencil size={13}/></button>}
{r.can_delete&&<button className="mini icon danger-btn" title="Delete profile (dependency-checked)" onClick={()=>setModal({type:'delete',id:r.id})}><Trash2 size={13}/></button>}</div></td></tr>)}</tbody></table>{!sorted.length&&<div className="empty">No employees match these filters.</div>}</div>
<div className="table-foot"><span>{sorted.length} employee{sorted.length===1?'':'s'}</span><span className="pager"><select className="select sm" value={pageSize} onChange={e=>{setPageSize(Number(e.target.value));setPage(1)}} aria-label="Page size">{[10,25,50,100].map(n=><option key={n} value={n}>{n} / page</option>)}</select>
<button className="icon-btn" disabled={page<=1} onClick={()=>setPage(page-1)} aria-label="Previous page"><ChevronLeft size={15}/></button>Page {page} of {pages}<button className="icon-btn" disabled={page>=pages} onClick={()=>setPage(page+1)} aria-label="Next page"><ChevronRight size={15}/></button></span></div></section>
{modal&&modal.type==='form'&&<EmployeeForm id={modal.id} meta={meta} desigs={desigs} people={rows} call={call} done={done} close={()=>setModal(null)}/>}
{modal&&modal.type==='view'&&<ViewEmployee id={modal.id} meta={meta} skills={skills} call={call} done={done} close={()=>setModal(null)} open={m=>setModal(m)} navigate={navigate}/>}
{modal&&modal.type==='delete'&&<DeleteEmployee id={modal.id} call={call} done={done} close={()=>setModal(null)} open={m=>setModal(m)}/>}
{modal&&modal.type==='deactivate'&&<DeactivateEmployee id={modal.id} meta={meta} call={call} done={done} close={()=>setModal(null)}/>}
{modal&&modal.type==='separate'&&<SeparateEmployee id={modal.id} meta={meta} call={call} done={done} close={()=>setModal(null)}/>}
{modal&&modal.type==='skills'&&<MasterList kind="skills" meta={meta} call={call} close={()=>{setModal(null);loadMasters()}}/>}
{modal&&modal.type==='designations'&&<MasterList kind="designations" meta={meta} call={call} close={()=>{setModal(null);loadMasters()}}/>}
{toast&&<Toast t={toast} close={()=>setToast(null)}/>}</>}

function useLoad(call,path){const [d,setD]=useState(null);const [e,setE]=useState(null);const load=()=>{setE(null);return call(path).then(setD).catch(setE)};useEffect(()=>{if(path)load()},[path]);return[d,e,load]}
const Stale=({err,reload})=>err&&err.status===409&&!err.code?<div className="form-error"><AlertTriangle size={15}/><div><b>{err.message}</b><div><button className="link-btn" onClick={reload}>Load the latest version</button></div></div></div>:null;

// ---------- add / edit ----------
const KEYS=['employee_id','first_name','last_name','email','contact_number','date_of_joining','date_of_exit','location','department','business_unit','employment_type','employment_status','designation_id','job_family','employee_category','total_experience_years','relevant_experience_years','certifications','education','reporting_manager_id','delivery_manager_id','resource_manager_id','comments'];
const NUMERIC=['designation_id','reporting_manager_id','delivery_manager_id','resource_manager_id','total_experience_years','relevant_experience_years'];
const clean=(k,v)=>v===''||v==null?null:NUMERIC.includes(k)?Number(v):v;
function EmployeeForm({id,meta,desigs,people,call,done,close}){const [orig,loadErr,reload]=useLoad(call,id?`/api/resources/${id}`:null);const [f,setF]=useState(id?null:{employee_id:'',first_name:'',last_name:'',email:'',contact_number:'',date_of_joining:'',location:'',department:'',business_unit:'',employment_type:'Employee',designation_id:'',job_family:'',employee_category:'',total_experience_years:'',relevant_experience_years:'',certifications:'',education:'',reporting_manager_id:'',delivery_manager_id:'',resource_manager_id:'',comments:''});
const [desigEff,setDesigEff]=useState(today());const [reason,setReason]=useState('');
useEffect(()=>{if(!orig)return;const x=Object.fromEntries(KEYS.map(k=>[k,orig[k]??'']));if(!orig.first_name&&!orig.last_name&&orig.name){const parts=orig.name.trim().split(/\s+/);x.first_name=parts.length>1?parts.slice(0,-1).join(' '):parts[0];x.last_name=parts.length>1?parts[parts.length-1]:''}setF(x)},[orig]);
const set=(k,v)=>setF(x=>({...x,[k]:v}));
const [busy,err,submit]=useSubmit(async()=>{if(id){const b={version:orig.version};KEYS.forEach(k=>{const nv=clean(k,f[k]);if(nv!==(orig[k]??null))b[k]=nv});if('designation_id' in b)b.designation_effective_date=desigEff;if(reason)b.reason=reason;
const r=await call(`/api/resources/${id}`,{method:'PUT',body:JSON.stringify(b)});done(r.status==='unchanged'?'No changes to save.':`Profile of ${f.first_name} ${f.last_name} saved.`,r.warnings||[])}
else{const b=Object.fromEntries(KEYS.filter(k=>!['employment_status','date_of_exit'].includes(k)).map(k=>[k,clean(k,f[k])]));const r=await call('/api/resources',{method:'POST',body:JSON.stringify(b)});done(`${r.name} (${r.employee_id}) added. They can now be assigned to projects.`)}});
if(!f)return <Modal title="Edit employee" close={close}>{loadErr?<Errors err={loadErr}/>:<p className="muted">Loading…</p>}</Modal>;
const legacy=id&&!orig.employee_id;const missing=[!(f.employee_id||'').trim()&&!legacy&&'employee ID',!(f.first_name||'').trim()&&'first name',!(f.last_name||'').trim()&&'last name',!(f.email||'').trim()&&!(id&&!orig.email)&&'email'].filter(Boolean);
const others=people.filter(p=>p.id!==id);const statusOpts=id?[...new Set([orig.employment_status,...(['Active','On Notice','Inactive'].includes(orig.employment_status)?['Active','On Notice']:[])])]:['Active'];
const pick=(k)=><select value={f[k]??''} onChange={e=>set(k,e.target.value)}><option value="">Not assigned</option>{others.map(p=><option key={p.id} value={p.id}>{p.name}{p.employee_id?` (${p.employee_id})`:''}</option>)}</select>;
const dl=(id_,vals)=><datalist id={id_}>{vals.map(v=><option key={v} value={v}/>)}</datalist>;
return <Modal title={id?'Edit employee':'Add employee'} sub={id?`${orig.name} · version ${orig.version}${legacy?' · imported profile: add employee ID and email when known':''}`:'Create an employee profile in the Resource Master (no login account and no assignment are created)'} close={close} wide footer={<><span className="muted foot-note">{missing.length?`Required: ${missing.join(', ')}`:''}</span><button className="secondary" onClick={close}>Cancel</button><button className="primary" disabled={busy||missing.length>0} onClick={submit}>{busy?'Saving…':id?'Save':'Add employee'}</button></>}>
<h4 className="sub-h first">Employee information</h4>
<div className="grid3"><Field label="Employee ID" req={!legacy}><input value={f.employee_id||''} onChange={e=>set('employee_id',e.target.value)} maxLength={80}/></Field><Field label="First name" req><input value={f.first_name||''} onChange={e=>set('first_name',e.target.value)} maxLength={100}/></Field><Field label="Last name" req><input value={f.last_name||''} onChange={e=>set('last_name',e.target.value)} maxLength={100}/></Field></div>
<div className="grid3"><Field label="Official email" req={!(id&&!orig.email)}><input type="email" value={f.email||''} onChange={e=>set('email',e.target.value)} maxLength={255}/></Field><Field label="Contact number"><input value={f.contact_number||''} onChange={e=>set('contact_number',e.target.value)} maxLength={40}/></Field><Field label="Date of joining"><input type="date" value={f.date_of_joining||''} onChange={e=>set('date_of_joining',e.target.value)}/></Field></div>
<div className="grid3"><Field label="Location"><input list="loc-opts" value={f.location||''} onChange={e=>set('location',e.target.value)}/>{dl('loc-opts',meta.locations)}</Field><Field label="Department"><input list="dept-opts" value={f.department||''} onChange={e=>set('department',e.target.value)}/>{dl('dept-opts',meta.departments)}</Field><Field label="Business unit"><input list="bu-opts" value={f.business_unit||''} onChange={e=>set('business_unit',e.target.value)}/>{dl('bu-opts',meta.business_units)}</Field></div>
<div className="grid3"><Field label="Employment type"><select value={f.employment_type||''} onChange={e=>set('employment_type',e.target.value)}><option value="">Not set</option>{meta.employment_types.map(x=><option key={x}>{x}</option>)}</select></Field>
<Field label="Employment status" hint={id?'Use Deactivate / Separate in the profile for those changes':'New employees start Active'}><select value={f.employment_status||'Active'} onChange={e=>set('employment_status',e.target.value)} disabled={!id||orig.employment_status==='Separated'}>{statusOpts.map(x=><option key={x}>{x}</option>)}</select></Field>
{id&&f.employment_status==='On Notice'?<Field label="Planned date of exit"><input type="date" value={f.date_of_exit||''} onChange={e=>set('date_of_exit',e.target.value)}/></Field>:<span/>}</div>
<h4 className="sub-h">Professional information</h4>
<div className="grid3"><Field label="Designation" hint="Separate from project assignment roles"><select value={f.designation_id??''} onChange={e=>set('designation_id',e.target.value)}><option value="">Not set</option>{desigs.filter(d=>d.active||String(d.id)===String(f.designation_id)).map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
{id&&String(f.designation_id??'')!==String(orig.designation_id??'')?<Field label="Designation effective from" hint="Earlier periods keep the previous designation"><input type="date" value={desigEff} onChange={e=>setDesigEff(e.target.value)}/></Field>:<span/>}
<Field label="Job family"><select value={f.job_family||''} onChange={e=>set('job_family',e.target.value)}><option value="">Not set</option>{meta.job_families.map(x=><option key={x}>{x}</option>)}</select></Field></div>
<div className="grid3"><Field label="Total experience (years)"><input type="number" min="0" max="60" step="0.5" value={f.total_experience_years??''} onChange={e=>set('total_experience_years',e.target.value)}/></Field><Field label="Relevant experience (years)"><input type="number" min="0" max="60" step="0.5" value={f.relevant_experience_years??''} onChange={e=>set('relevant_experience_years',e.target.value)}/></Field><Field label="Employee category"><input list="cat-opts" value={f.employee_category||''} onChange={e=>set('employee_category',e.target.value)}/>{dl('cat-opts',meta.employee_categories)}</Field></div>
<div className="grid2"><Field label="Certifications"><textarea rows="2" value={f.certifications||''} onChange={e=>set('certifications',e.target.value)}/></Field><Field label="Education"><textarea rows="2" value={f.education||''} onChange={e=>set('education',e.target.value)}/></Field></div>
<p className="note">Skills are managed from the employee's profile (View) once the profile is saved.</p>
<h4 className="sub-h">Organization</h4>
<div className="grid3"><Field label="Reporting manager">{pick('reporting_manager_id')}</Field><Field label="Delivery manager">{pick('delivery_manager_id')}</Field><Field label="Resource manager">{pick('resource_manager_id')}</Field></div>
<Field label="Comments"><textarea rows="2" value={f.comments||''} onChange={e=>set('comments',e.target.value)}/></Field>
{id&&<Field label="Reason for change (audit)"><input value={reason} onChange={e=>setReason(e.target.value)} maxLength={500} placeholder="e.g. Promotion effective 1 Nov"/></Field>}
<Stale err={err} reload={reload}/>{!(err&&err.status===409&&!err.code)&&<Errors err={err}/>}</Modal>}

// ---------- profile ----------
function ViewEmployee({id,meta,skills,call,done,close,open,navigate}){const [d,e,reload]=useLoad(call,`/api/resources/${id}`);const [hist,setHist]=useState(null);const [toast,setToast]=useState(null);
const loadHist=()=>call(`/api/audit?entity=resource&entity_id=${id}&page_size=50`).then(r=>setHist(r.items)).catch(()=>setHist(false));useEffect(()=>{loadHist()},[id]);
const refresh=(msg)=>{reload();loadHist();if(msg){setToast({type:'success',msg,list:[]});setTimeout(()=>setToast(null),4000)}};
if(!d)return <Modal title="Employee profile" close={close}>{e?<Errors err={e}/>:<p className="muted">Loading…</p>}</Modal>;
const editable=d.can_edit;const st=d.employment_status;
return <Modal title={d.name} sub={`${d.employee_id||'No employee ID'} · ${d.designation||'No designation'} · ${st}`} close={close} wide footer={<>{editable&&['Active','On Notice'].includes(st)&&<><button className="secondary" onClick={()=>open({type:'deactivate',id})}><UserX size={14}/> Deactivate</button><button className="secondary" onClick={()=>open({type:'separate',id})}><LogOut size={14}/> Separate</button></>}
{editable&&<button className="secondary" onClick={()=>open({type:'form',id})}><Pencil size={14}/> Edit</button>}{d.can_delete&&<button className="secondary danger-btn" onClick={()=>open({type:'delete',id})}><Trash2 size={14}/> Delete…</button>}<button className="primary" onClick={close}>Close</button></>}>
<div className="kv"><span>Status</span><b><Chip v={st} map={STATUS_CLASS}/>{d.status_reason?` · ${d.status_reason}`:''}{d.status_effective_date?` · from ${fmt(d.status_effective_date)}`:''}</b>
<span>Email / contact</span><b>{d.email||'—'} · {d.contact_number||'—'}</b><span>Joined / exit</span><b>{fmt(d.date_of_joining)} / {d.date_of_exit?fmt(d.date_of_exit):'—'}</b>
<span>Location / department</span><b>{d.location||'—'} · {d.department||'—'}{d.business_unit?` · ${d.business_unit}`:''}</b><span>Employment type / category</span><b>{d.employment_type||'—'} · {d.employee_category||'—'}</b>
<span>Designation / job family</span><b>{d.designation||'—'} · {d.job_family||'—'}</b><span>Experience</span><b>{num(d.total_experience_years)} yrs total · {num(d.relevant_experience_years)} relevant</b>
<span>Managers</span><b>Reporting: {d.reporting_manager||'—'} · Delivery: {d.delivery_manager||'—'} · Resource: {d.resource_manager||'—'}</b>
<span>This week</span><b><Chip v={d.availability} map={AVAIL_CLASS}/> {Math.round(d.current_allocation_pct)}% allocated ({num(d.current_planned_hours)}h) — derived from weekly allocations</b>
{d.certifications&&<><span>Certifications</span><b>{d.certifications}</b></>}{d.education&&<><span>Education</span><b>{d.education}</b></>}{d.imported_role&&<><span>Imported role</span><b>{d.imported_role} <span className="muted">(from the Excel assignment row — not the designation)</span></b></>}</div>
<SkillsEditor d={d} meta={meta} skills={skills} call={call} editable={editable&&st!=='Separated'} refresh={refresh}/>
<h4 className="sub-h">Project assignments ({d.assignments.length})</h4>{d.assignments.length?<table className="sub-table"><thead><tr><th>PROJECT</th><th>ROLE</th><th>STATUS</th><th>DATES</th><th className="pc-num">FUTURE HRS</th><th className="pc-num">TOTAL HRS</th></tr></thead><tbody>{d.assignments.map(a=><tr key={a.id}><td>{a.project}</td><td>{a.role||'—'}</td><td>{a.active?<span className="chip chip-active">Active</span>:<span className="chip chip-muted">{a.lifecycle_status}</span>}</td><td className="num">{fmt(a.start_date)} – {fmt(a.end_date)}</td><td className="num">{num(a.future_hours)}</td><td className="num">{num(a.total_hours)}</td></tr>)}</tbody></table>:<p className="muted">No project assignments.</p>}
{navigate&&<button className="link-btn" onClick={()=>{close();navigate('Allocation Planner')}}>Manage assignments in the Allocation Planner →</button>}
{d.designation_history.length>0&&<><h4 className="sub-h">Designation history</h4><table className="sub-table"><tbody>{d.designation_history.map((x,i)=><tr key={i}><td>{x.designation}</td><td className="num">{fmt(x.effective_from)} – {x.effective_to?fmt(x.effective_to):'present'}</td></tr>)}</tbody></table></>}
<h4 className="sub-h">History</h4>{hist===false?<p className="muted">Audit history is not available for your role.</p>:!hist?<p className="muted">Loading…</p>:hist.length?<ol className="history">{hist.map(r=><AuditEntry key={r.id} r={r}/>)}</ol>:<p className="muted">No changes recorded yet (imported profiles start without history).</p>}
{toast&&<Toast t={toast} close={()=>setToast(null)}/>}</Modal>}

function SkillsEditor({d,meta,skills,call,editable,refresh}){const [add,setAdd]=useState({skill_id:'',proficiency:'',years_experience:'',last_used:'',is_primary:false,certification:''});const [err,setErr]=useState(null);const [busy,setBusy]=useState(false);
const run=async(fn,msg)=>{setBusy(true);setErr(null);try{await fn();refresh(msg)}catch(e){setErr(e)}finally{setBusy(false)}};
const have=new Set(d.skills.map(s=>s.skill_id));const avail=skills.filter(s=>s.active&&!have.has(s.id));
const addSkill=()=>run(()=>call(`/api/resources/${d.id}/skills`,{method:'POST',body:JSON.stringify({skills:[{skill_id:Number(add.skill_id),proficiency:add.proficiency||null,years_experience:add.years_experience===''?null:Number(add.years_experience),last_used:add.last_used||null,is_primary:add.is_primary,certification:add.certification||null}]})}).then(()=>setAdd({skill_id:'',proficiency:'',years_experience:'',last_used:'',is_primary:false,certification:''})),'Skill added.');
const upd=(s,patch)=>run(()=>call(`/api/resources/${d.id}/skills/${s.skill_id}`,{method:'PUT',body:JSON.stringify(patch)}),'Skill updated.');
const rem=s=>{if(window.confirm(`Remove ${s.name} from ${d.name}'s profile?\n\nOnly this employee's skill link is removed; the skill stays in the Skill Master.`))run(()=>call(`/api/resources/${d.id}/skills/${s.skill_id}`,{method:'DELETE'}),'Skill removed from this profile.')};
return <><h4 className="sub-h">Skills ({d.skills.length})</h4>
{d.skills.length?<table className="sub-table"><thead><tr><th>SKILL</th><th>CATEGORY</th><th>PROFICIENCY</th><th className="pc-num">YEARS</th><th>LAST USED</th><th>PRIMARY</th><th>CERTIFICATION</th>{editable&&<th/>}</tr></thead><tbody>{d.skills.map(s=><tr key={s.skill_id}><td><b>{s.name}</b>{!s.skill_active&&<span className="muted"> (inactive)</span>}</td><td>{s.category||'—'}</td>
<td>{editable?<select value={s.proficiency||''} disabled={busy} onChange={e=>upd(s,{proficiency:e.target.value||null})}><option value="">—</option>{meta.proficiency_levels.map(x=><option key={x}>{x}</option>)}</select>:s.proficiency||'—'}</td>
<td className="num">{editable?<input className="tiny" type="number" min="0" step="0.5" defaultValue={s.years_experience??''} disabled={busy} onBlur={e=>{const v=e.target.value===''?null:Number(e.target.value);if(v!==s.years_experience)upd(s,{years_experience:v})}}/>:num(s.years_experience)}</td>
<td>{fmt(s.last_used)}</td><td>{s.is_primary?<span className="chip chip-active">Primary</span>:editable?<button className="link-btn inline" disabled={busy} onClick={()=>upd(s,{is_primary:true})}>Make primary</button>:''}</td><td>{s.certification||'—'}</td>
{editable&&<td><button className="mini icon" title="Remove skill from profile" disabled={busy} onClick={()=>rem(s)}><X size={12}/></button></td>}</tr>)}</tbody></table>:<p className="muted">No skills recorded.</p>}
{editable&&<div className="skill-add"><select value={add.skill_id} onChange={e=>setAdd(a=>({...a,skill_id:e.target.value}))} aria-label="Skill"><option value="">Add a skill…</option>{avail.map(s=><option key={s.id} value={s.id}>{s.name}{s.category?` (${s.category})`:''}</option>)}</select>
<select value={add.proficiency} onChange={e=>setAdd(a=>({...a,proficiency:e.target.value}))} aria-label="Proficiency"><option value="">Proficiency</option>{meta.proficiency_levels.map(x=><option key={x}>{x}</option>)}</select>
<input type="number" min="0" step="0.5" placeholder="Years" value={add.years_experience} onChange={e=>setAdd(a=>({...a,years_experience:e.target.value}))} aria-label="Years"/>
<input type="date" value={add.last_used} onChange={e=>setAdd(a=>({...a,last_used:e.target.value}))} aria-label="Last used" title="Last used"/>
<input placeholder="Certification" value={add.certification} onChange={e=>setAdd(a=>({...a,certification:e.target.value}))} aria-label="Certification"/>
<label className="check"><input type="checkbox" checked={add.is_primary} onChange={e=>setAdd(a=>({...a,is_primary:e.target.checked}))}/> Primary</label>
<button className="primary" disabled={busy||!add.skill_id} onClick={addSkill}><Plus size={13}/> Add</button></div>}
{editable&&!avail.length&&<p className="muted">No more active skills in the Skill Master. Add new skills via “Skill master”.</p>}<Errors err={err}/></>}

// ---------- lifecycle ----------
function DeactivateEmployee({id,meta,call,done,close}){const [d]=useLoad(call,`/api/resources/${id}`);const [reason,setReason]=useState('');const [eff,setEff]=useState(today());const [comments,setComments]=useState('');
const [busy,err,submit]=useSubmit(async()=>{const r=await call(`/api/resources/${id}/deactivate`,{method:'POST',body:JSON.stringify({version:d.version,reason,effective_date:eff,comments:comments||null})});done(`${d.name} is now Inactive (profile and history kept).`,r.warnings||[])});
if(!d)return <Modal title="Deactivate employee" close={close}><p className="muted">Loading…</p></Modal>;
const active=d.assignments.filter(a=>a.active);
return <Modal title="Deactivate employee" sub={`${d.name} · status becomes Inactive — this is not a deletion`} close={close} footer={<><button className="secondary" onClick={close}>Cancel</button><button className="primary danger" disabled={busy||!reason} onClick={submit}>{busy?'Saving…':'Deactivate'}</button></>}>
<p className="note">Inactive employees keep their profile, assignments and history, and cannot be given new assignments. Reactivate later via Edit.</p>
{active.length>0&&<div className="form-error warn-box"><AlertTriangle size={15}/><div><b>{active.length} active assignment(s) will remain.</b> Release them in the Allocation Planner if the employee will not continue on them.<ul>{active.map(a=><li key={a.id}>{a.project} · {a.role||'No role'} · {num(a.future_hours)}h planned ahead</li>)}</ul></div></div>}
<div className="grid2"><Field label="Reason" req><select value={reason} onChange={e=>setReason(e.target.value)}><option value="">Select…</option>{meta.status_reasons.map(x=><option key={x}>{x}</option>)}</select></Field><Field label="Effective date"><input type="date" value={eff} onChange={e=>setEff(e.target.value)}/></Field></div>
<Field label="Comments"><textarea rows="2" value={comments} onChange={e=>setComments(e.target.value)}/></Field><Errors err={err}/></Modal>}

function SeparateEmployee({id,meta,call,done,close}){const [d]=useLoad(call,`/api/resources/${id}`);const [exit,setExit]=useState('');const [reason,setReason]=useState('');const [comments,setComments]=useState('');const [release,setRelease]=useState(false);const [confirm,setConfirm]=useState(false);
useEffect(()=>{if(d)setExit(d.date_of_exit||today())},[d]);
const [busy,err,submit]=useSubmit(async()=>{const r=await call(`/api/resources/${id}/separate`,{method:'POST',body:JSON.stringify({version:d.version,date_of_exit:exit,reason,comments:comments||null,release_assignments:release})});
done(`${d.name} separated effective ${fmt(exit)}. ${r.assignments_released} assignment(s) released (${num(r.hours_released)}h); history kept.`)});
if(!d)return <Modal title="Separate employee" close={close}><p className="muted">Loading…</p></Modal>;
const active=d.assignments.filter(a=>a.active);
return <Modal title={confirm?'Confirm separation':'Separate employee'} sub={`${d.name} · records the exit — this is not a deletion`} close={close} wide footer={confirm?<><button className="secondary" onClick={()=>setConfirm(false)}>Back</button><button className="primary danger" disabled={busy} onClick={submit}>{busy?'Saving…':'Yes, separate employee'}</button></>:<><button className="secondary" onClick={close}>Cancel</button><button className="primary danger" disabled={!exit||!reason||(active.length>0&&!release)} onClick={()=>setConfirm(true)}>Continue</button></>}>
{!confirm?<><div className="grid2"><Field label="Date of exit (last working day)" req><input type="date" value={exit} onChange={e=>setExit(e.target.value)}/></Field><Field label="Reason" req><select value={reason} onChange={e=>setReason(e.target.value)}><option value="">Select…</option>{meta.status_reasons.map(x=><option key={x}>{x}</option>)}</select></Field></div>
<Field label="Comments"><textarea rows="2" value={comments} onChange={e=>setComments(e.target.value)}/></Field>
{active.length>0&&<div className="form-error warn-box"><AlertTriangle size={15}/><div><b>{active.length} active assignment(s) must be resolved</b><ul>{active.map(a=><li key={a.id}>{a.project} · {a.role||'No role'} · {num(a.future_hours)}h planned from this week</li>)}</ul>
<label className="check"><input type="checkbox" checked={release} onChange={e=>setRelease(e.target.checked)}/> Release them from the day after the exit date (never earlier than this week) through the standard release workflow</label></div></div>}</>
:<div className="confirm-box"><AlertTriangle size={18}/><div><p><b>{d.name}</b> will be marked <b>Separated</b> with exit date <b>{fmt(exit)}</b> ({reason}).</p><ul>{active.length>0&&<li>{active.length} assignment(s) will be released; their earlier weeks are kept.</li>}<li>The profile, skills, assignments, allocations, utilization and audit history are all kept.</li><li>The employee cannot receive new assignments and the profile becomes read-only.</li></ul></div></div>}<Errors err={err}/></Modal>}

// ---------- delete (controlled) ----------
function DeleteEmployee({id,call,done,close,open}){const [d,e]=useLoad(call,`/api/resources/${id}`);const [reason,setReason]=useState('');const [typed,setTyped]=useState('');
const [busy,err,submit]=useSubmit(async()=>{await call(`/api/resources/${id}?version=${d.version}&reason=${encodeURIComponent(reason)}`,{method:'DELETE'});done(`Profile of ${d.name} permanently deleted. The deletion is recorded in Audit History.`)});
if(!d)return <Modal title="Delete employee" close={close}>{e?<Errors err={e}/>:<p className="muted">Loading…</p>}</Modal>;
const dep=d.dependencies;const key=d.employee_id||d.name;
return <Modal title="Delete employee profile" sub={`${d.name} · ${d.employee_id||'no employee ID'} · ${d.designation||'no designation'} · ${d.employment_status}`} close={close} wide footer={dep.eligible?<><button className="secondary" onClick={close}>Cancel</button><button className="primary danger" disabled={busy||!reason.trim()||typed!==key} onClick={submit}>{busy?'Deleting…':'Delete permanently'}</button></>:<><button className="secondary" onClick={close}>Close</button>{['Active','On Notice'].includes(d.employment_status)&&<><button className="secondary" onClick={()=>open({type:'deactivate',id})}>Deactivate instead</button><button className="primary" onClick={()=>open({type:'separate',id})}>Separate instead</button></>}</>}>
<table className="sub-table dep"><tbody>{[['Active project assignments',dep.active_assignments],['Historical project assignments',dep.historical_assignments],['Weekly planned allocation records',dep.planned_allocation_records],['Actual utilization records',dep.actual_utilization_records],['Timesheet records',dep.timesheet_records],['Approval records',dep.approval_records],['Manager of other employees',dep.manager_of],['Skills on profile (removed with it)',dep.skills],['Profile audit records (always kept)',dep.profile_audit_records]].map(([l,v])=><tr key={l}><td>{l}</td><td className={'num'+(v&&!l.includes('removed')&&!l.includes('kept')?' red':'')}><b>{v}</b></td></tr>)}</tbody></table>
<p className="muted small">{dep.note}</p>
{dep.eligible?<><div className="confirm-box"><AlertTriangle size={18}/><div><p><b>Eligible for deletion.</b> This profile has no business history. Deleting removes the profile, its skill links and designation history permanently; a full snapshot is kept in Audit History.</p></div></div>
<Field label="Reason for deletion" req><input value={reason} onChange={e=>setReason(e.target.value)} maxLength={500} placeholder="e.g. Duplicate profile created by mistake"/></Field>
<Field label={`Type ${key} to confirm`} req><input value={typed} onChange={e=>setTyped(e.target.value)}/></Field></>
:<div className="form-error"><AlertTriangle size={15}/><div><b>Deletion is blocked.</b><ul>{dep.blocking_reasons.map((x,i)=><li key={i}>{x}</li>)}</ul>{dep.recommendation}</div></div>}<Errors err={err}/></Modal>}

// ---------- Skill / Designation masters ----------
function MasterList({kind,meta,call,close}){const isSkill=kind==='skills';const [view,setView]=useState('skills');const [mq,setMq]=useState('');const [rows,setRows]=useState(null);const [err,setErr]=useState(null);const [form,setForm]=useState({name:'',category:'',description:'',job_family:'',level:''});const [edit,setEdit]=useState(null);const [busy,setBusy]=useState(false);
const load=()=>call(`/api/${kind}`).then(setRows).catch(setErr);useEffect(()=>{load()},[]);
const run=async fn=>{setBusy(true);setErr(null);try{await fn();await load()}catch(e){setErr(e)}finally{setBusy(false)}};
const body=x=>isSkill?{name:x.name.trim(),category:x.category||null,description:x.description||null}:{name:x.name.trim(),job_family:x.job_family||null,level:x.level||null,description:x.description||null};
const create=()=>run(()=>call(`/api/${kind}`,{method:'POST',body:JSON.stringify(body(form))}).then(()=>setForm({name:'',category:'',description:'',job_family:'',level:''})));
const save=()=>run(()=>call(`/api/${kind}/${edit.id}`,{method:'PUT',body:JSON.stringify(body(edit))}).then(()=>setEdit(null)));
const deactivate=r=>{if(window.confirm(`Deactivate "${r.name}"?\n\n${r.employees} employee(s) keep it; it can no longer be newly assigned. Nothing is deleted.`))run(()=>call(`/api/${kind}/${r.id}/deactivate`,{method:'POST'}))};
const reactivate=r=>run(()=>call(`/api/${kind}/${r.id}`,{method:'PUT',body:JSON.stringify({active:true})}));
const opts=isSkill?meta.skill_categories:meta.job_families;const key=isSkill?'category':'job_family';
const shown=rows&&mq.trim()?rows.filter(r=>(r.name||'').toLowerCase().includes(mq.trim().toLowerCase())):rows;
return <Modal title={isSkill?'Skill master':'Designation master'} sub={`Configurable ${isSkill?'skills':'designations'} · deactivate instead of delete`} close={close} wide footer={<button className="primary" onClick={close}>Done</button>}>
{isSkill&&<div className="skill-add"><div className="segmented" role="group" aria-label="Skill master view">{[['skills','Skills'],['employees','Employee skill sets']].map(([k,l])=><button key={k} className={view===k?'seg active':'seg'} aria-pressed={view===k} onClick={()=>setView(k)}>{l}</button>)}</div></div>}
{view==='employees'?<EmployeeSkillSets call={call}/>:<>
<div className="skill-add"><input placeholder={isSkill?'New skill name':'New designation name'} value={form.name} onChange={e=>setForm(f=>({...f,name:e.target.value}))} maxLength={120}/>
<select value={form[key]} onChange={e=>setForm(f=>({...f,[key]:e.target.value}))}><option value="">{isSkill?'Category':'Job family'}</option>{opts.map(x=><option key={x}>{x}</option>)}</select>
{!isSkill&&<input placeholder="Level (e.g. L3)" value={form.level} onChange={e=>setForm(f=>({...f,level:e.target.value}))} maxLength={40}/>}
<input placeholder="Description" value={form.description} onChange={e=>setForm(f=>({...f,description:e.target.value}))}/><button className="primary" disabled={busy||!form.name.trim()} onClick={create}><Plus size={13}/> Add</button></div>
{rows&&rows.length>10&&<div className="skill-add"><input placeholder={isSkill?'Search skills…':'Search designations…'} value={mq} onChange={e=>setMq(e.target.value)} aria-label="Search"/><span className="muted small">{shown.length} of {rows.length}</span></div>}
<Errors err={err}/>{!rows?<p className="muted">Loading…</p>:<table className="sub-table"><thead><tr><th>NAME</th><th>{isSkill?'CATEGORY':'JOB FAMILY'}</th>{!isSkill&&<th>LEVEL</th>}<th>DESCRIPTION</th><th className="pc-num">EMPLOYEES</th><th>STATUS</th><th/></tr></thead><tbody>{shown.map(r=>edit&&edit.id===r.id?
<tr key={r.id}><td><input value={edit.name} onChange={e=>setEdit(x=>({...x,name:e.target.value}))}/></td><td><select value={edit[key]||''} onChange={e=>setEdit(x=>({...x,[key]:e.target.value}))}><option value="">—</option>{opts.map(x=><option key={x}>{x}</option>)}</select></td>{!isSkill&&<td><input className="tiny" value={edit.level||''} onChange={e=>setEdit(x=>({...x,level:e.target.value}))}/></td>}<td><input value={edit.description||''} onChange={e=>setEdit(x=>({...x,description:e.target.value}))}/></td><td className="num">{r.employees}</td><td/><td><button className="link-btn inline" disabled={busy} onClick={save}>Save</button> <button className="link-btn inline" onClick={()=>setEdit(null)}>Cancel</button></td></tr>
:<tr key={r.id} className={r.active?'':'closed-row'}><td><b>{r.name}</b></td><td>{r[key]||'—'}</td>{!isSkill&&<td>{r.level||'—'}</td>}<td className="ellip wide">{r.description||'—'}</td><td className="num">{r.employees}</td><td>{r.active?<span className="chip chip-active">Active</span>:<span className="chip chip-muted">Inactive</span>}</td>
<td><button className="link-btn inline" onClick={()=>setEdit({...r})}>Edit</button> {r.active?<button className="link-btn inline" onClick={()=>deactivate(r)}>Deactivate</button>:<button className="link-btn inline" onClick={()=>reactivate(r)}>Reactivate</button>}</td></tr>)}</tbody></table>}
{rows&&!rows.length&&<p className="muted">None yet — add the first one above.</p>}</>}</Modal>}

// Every employee's skill set, read from the employee-skill links (resource_skills). Search matches name, ID or skill.
function EmployeeSkillSets({call}){const [rows,setRows]=useState(null);const [err,setErr]=useState(null);const [q,setQ]=useState('');const [all,setAll]=useState(false);
useEffect(()=>{call('/api/resources').then(setRows).catch(setErr)},[]);
const t=q.trim().toLowerCase();
const list=(rows||[]).filter(r=>(all||r.skills.length)&&(!t||[r.name,r.employee_id,...r.skills.map(s=>s.name)].some(x=>(x||'').toLowerCase().includes(t))));
const withSkills=(rows||[]).filter(r=>r.skills.length).length;
return <><div className="skill-add"><input placeholder="Search employee, ID or skill…" value={q} onChange={e=>setQ(e.target.value)} aria-label="Search employee skill sets"/>
<label className="muted small"><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/> Include employees with no skills</label>
{rows&&<span className="muted small">{list.length} shown · {withSkills} of {rows.length} employees have skills recorded</span>}</div>
<Errors err={err}/>{!rows?<p className="muted">Loading…</p>:<table className="sub-table"><thead><tr><th>EMPLOYEE ID</th><th>EMPLOYEE NAME</th><th>DESIGNATION</th><th className="pc-num">NO. OF SKILLS</th><th>SKILL SET</th></tr></thead>
<tbody>{list.map(r=><tr key={r.id} className={r.employment_status==='Separated'?'closed-row':''}><td>{r.employee_id||'—'}</td><td><b>{r.name}</b></td><td>{r.designation||'—'}</td><td className="num">{r.skills.length}</td>
<td className="skill-set">{r.skills.length?r.skills.map(s=><span key={s.skill_id} className={'chip '+(s.is_primary?'chip-active':t&&(s.name||'').toLowerCase().includes(t)?'chip-bill':'chip-muted')}>{s.name}</span>):<span className="muted">—</span>}</td></tr>)}</tbody></table>}
{rows&&!list.length&&<p className="muted">No employees match.</p>}</>}
