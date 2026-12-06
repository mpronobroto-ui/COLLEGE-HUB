(() => {
const currentUser=window.COLLEGE_HUB_USER;
const canManage=currentUser?.role==='department';
const isCollegeAdmin=currentUser?.accountType==='college_admin';
const sample={profile:{college:'Your College',course:'',semester:'',year:'',student:''},events:[],resources:[],papers:[],suggestions:[],updates:[]};
let data={profile:{college:'Your College',course:'',semester:'',year:'',student:''},events:[],resources:[],papers:[],suggestions:[],updates:[]};
let activePage='dashboard';let modalMode='';let editingId=null;let currentFile=null;let saveQueue=Promise.resolve();
function clone(v){return JSON.parse(JSON.stringify(v))}
function save(){if(!canManage){toast('Student accounts have read-only access.');return Promise.resolve(false)}renderAll();const snapshot=clone(data);saveQueue=saveQueue.then(async()=>{const response=await fetch('/api/data',{method:'PUT',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:snapshot})});const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'Could not save department content.');return true;}).catch(error=>{toast(error.message||'Could not save department content.');return false;});return saveQueue;}
const $=s=>document.querySelector(s);const $$=s=>Array.from(document.querySelectorAll(s));const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function toast(msg){const t=$('#toast');t.textContent=msg;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),2300)}
function go(page){activePage=page;$$('.section').forEach(s=>s.classList.toggle('active',s.id==='page-'+page));$$('#nav button').forEach(b=>b.classList.toggle('active',b.dataset.page===page));$('#crumb').textContent=({dashboard:'Dashboard',calendar:'Semester calendar',attendance:'Attendance',notes:'Notes & materials',papers:'CA previous papers',insights:'Suggestion insights',updates:'College updates',sahayak:'CampusSahayak AI',settings:'Settings'})[page]||page;$('#sidebar').classList.remove('open');}
function dateObj(s){if(!s)return null;const d=new Date(s+'T12:00:00');return isNaN(d)?null:d}function fmt(s){const d=dateObj(s);return d?d.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}):'Date not set'}
function suggestionsSorted(){return CollegeHubMatcher.rankSuggestions(data.suggestions,data.papers)}
function chart(items,target){const el=$(target);if(!items.length){el.innerHTML='<div class="empty" style="width:100%;align-self:center">Add suggestions to see a match graph.</div>';return}el.innerHTML=items.slice(0,7).map(s=>`<div class="bar-wrap"><div class="bar" style="height:${Math.max(4,s.analysis.score)}%"><em>${s.analysis.score}%</em></div><div class="bar-label" title="${esc(s.topic)}">${esc(s.topic.length>13?s.topic.slice(0,12)+'…':s.topic)}</div></div>`).join('')}
function empty(msg,title){return `<div class="empty"><b>${title||'Nothing here yet'}</b>${msg}</div>`}
function card(r,type){const isPaper=type==='paper';const icon=isPaper?'PDF':'DOC';const tags=esc(r.tags||'No keywords added');const manageActions=canManage?`<button class="text-link" data-edit="${esc(r.id)}" data-type="${type}">Edit</button><button class="text-link" data-delete="${esc(r.id)}" data-type="${type}">Delete</button>`:'';return `<article class="resource-card"><div class="resource-top"><div class="file-icon">${icon}</div><span class="tag ${isPaper?'amber':'blue'}">${isPaper?'CA paper':'Study material'}</span></div><div><h3>${esc(r.title)}</h3><div class="resource-meta">${esc(r.subject)} · ${esc(isPaper?(r.ca||'Previous paper'):fmt(r.date))}</div></div><p>${esc(r.description||'No description provided.')}</p><div class="resource-meta">Keywords: ${tags}</div><div class="resource-foot"><span class="subject-pill">${esc(r.fileName|| (r.url?'Web link':'Details only'))}</span><div style="display:flex;gap:4px;flex-wrap:wrap"><button class="text-link" data-file="${esc(r.id)}" data-type="${type}">Open</button>${manageActions}</div></div></article>`}
function renderStats(){$('#statEvents').textContent=data.events.length;$('#statResources').textContent=data.resources.length;$('#statPapers').textContent=data.papers.length;$('#statUpdates').textContent=data.updates.length;const deptNames={CSE:'Computer Science & Engineering',AIML:'CSE · AI & ML',IT:'Information Technology',ECE:'Electronics & Communication',EE:'Electrical Engineering',EEE:'Electrical & Electronics',ME:'Mechanical Engineering',CE:'Civil Engineering',BSH:'Basic Science & Humanities',OTHER:'Other'};const deptLabel=currentUser.departmentName||deptNames[currentUser.department]||currentUser.department;$('#sideCourse').textContent=currentUser.role==='student'?(currentUser.programme||deptLabel):deptLabel;$('#sideSemester').textContent=currentUser.role==='student'?`${currentUser.semester} · ${currentUser.department}`:`Teacher workspace · ${currentUser.section&&currentUser.section!=='*'?'Section '+currentUser.section:'assigned sections'}`;$('#spaceLabel').textContent=currentUser.role==='student'?'STUDENT ACADEMIC SPACE':'DEPARTMENT WORKSPACE';$('#navLabel').textContent=currentUser.role==='student'?'My department':'Manage department';$('#welcomeTitle').textContent=currentUser.role==='student'?`Welcome, ${currentUser.name}.`:`${deptLabel} Hub`;$('#welcomeSub').textContent=currentUser.role==='student'?`${currentUser.programme||deptLabel} · ${currentUser.department} · ${currentUser.semester} · ${data.profile.college}`:`Publish notes, CA papers, semester dates and announcements for ${deptLabel}.`;$('#avatar').textContent=(currentUser.name||'U').trim().charAt(0).toUpperCase();$('#topUserName').textContent=currentUser.name;$('#topUserRole').textContent=currentUser.role==='student'?`Student · ${currentUser.programme||currentUser.department}`:isCollegeAdmin?`College administrator · ${currentUser.department}`:`Teacher / staff · ${currentUser.department}`;$('#accountDetails').textContent=`${currentUser.name} · Login ID: ${currentUser.username} · ${currentUser.role==='student'?'Student':'Teacher / staff'} · ${currentUser.collegeName||'College'} · ${currentUser.departmentName||currentUser.department}${currentUser.programme?' · '+currentUser.programme:''}${currentUser.semester?' · '+currentUser.semester:''}${currentUser.section?' · Section '+currentUser.section:''}`;}
function renderDashboard(){const today=new Date().toISOString().slice(0,10);const ev=[...data.events].filter(e=>!e.date||e.date>=today).sort((a,b)=>(a.date||'').localeCompare(b.date||'')).slice(0,4);$('#dashboardEvents').innerHTML=ev.length?ev.map(e=>{const d=dateObj(e.date);return `<div class="event-row"><div class="date-box"><b>${d?d.getDate():'—'}</b><small>${d?d.toLocaleDateString('en-IN',{month:'short'}):'DATE'}</small></div><div><div class="event-title">${esc(e.title)}</div><div class="event-meta">${esc(e.type)} · ${esc(e.subject||'General')}</div></div><span class="tag">${fmt(e.date)}</span></div>`}).join(''):empty('Add your official CA dates, deadlines and semester milestones.','No dates saved yet');
const rec=[...data.resources].sort((a,b)=>(b.date||'').localeCompare(a.date||'')).slice(0,3);$('#recentResources').innerHTML=rec.length?rec.map(r=>`<div class="resource-mini"><div class="file-icon">DOC</div><div><div class="resource-name">${esc(r.title)}</div><div class="resource-meta">${esc(r.subject)} · ${fmt(r.date)}</div></div><button class="text-link" data-file="${esc(r.id)}" data-type="resource">Open</button></div>`).join(''):empty('Add your first class note or study link.');chart(suggestionsSorted(), '#dashboardChart');
const upd=[...data.updates].sort((a,b)=>(b.date||'').localeCompare(a.date||'')).slice(0,3);$('#dashboardUpdates').innerHTML=upd.length?upd.map(u=>`<div class="announcement"><div class="announcement-dot"></div><div><strong>${esc(u.title)}</strong><p>${esc(u.message)}</p><p>${fmt(u.date)}</p></div></div>`).join(''):empty('Save an announcement from your college.');}
function renderEvents(){const f=$('#eventFilter').value, q=$('#eventSearch').value.toLowerCase();const arr=[...data.events].filter(e=>(f==='all'||e.type===f)&&[e.title,e.subject,e.details,e.type].join(' ').toLowerCase().includes(q)).sort((a,b)=>(a.date||'').localeCompare(b.date||''));$('#eventsTable').innerHTML=arr.length?arr.map(e=>`<tr><td>${fmt(e.date)}</td><td><b>${esc(e.title)}</b></td><td><span class="tag blue">${esc(e.type)}</span></td><td>${esc(e.subject||e.details||'—')}</td><td><button class="text-link" data-edit="${esc(e.id)}" data-type="event">Edit</button><button class="text-link" data-delete="${esc(e.id)}" data-type="event">Delete</button></td></tr>`).join(''):`<tr><td colspan="5">${empty('Add dates from your official timetable or department notice.','No calendar entries')}</td></tr>`}
function populateSubjectFilter(selector,items){const el=$(selector),selected=el.value;const subjects=[...new Map(items.map(item=>String(item.subject||'').trim()).filter(Boolean).map(subject=>[subject.toLocaleLowerCase(),subject])).values()].sort((a,b)=>a.localeCompare(b,undefined,{sensitivity:'base'}));el.innerHTML='<option value="all">All subjects</option>'+subjects.map(subject=>`<option value="${esc(subject)}">${esc(subject)}</option>`).join('');el.value=subjects.find(subject=>subject.toLocaleLowerCase()===String(selected).toLocaleLowerCase())||'all'}
function fillSubjects(){populateSubjectFilter('#notesSubject',data.resources);populateSubjectFilter('#papersSubject',data.papers)}
function renderNotes(){const q=$('#notesSearch').value.toLowerCase(),s=$('#notesSubject').value.toLocaleLowerCase();const arr=data.resources.filter(r=>(s==='all'||String(r.subject||'').trim().toLocaleLowerCase()===s)&&[r.title,r.subject,r.description,r.tags].join(' ').toLowerCase().includes(q));$('#notesGrid').innerHTML=arr.length?arr.map(r=>card(r,'resource')).join(''):empty('Try another search or add a new study resource.','No study resources found')}
function renderPapers(){const q=$('#papersSearch').value.toLowerCase(),s=$('#papersSubject').value.toLocaleLowerCase();const arr=data.papers.filter(r=>(s==='all'||String(r.subject||'').trim().toLocaleLowerCase()===s)&&[r.title,r.subject,r.description,r.tags,r.ca,r.year].join(' ').toLowerCase().includes(q));$('#papersGrid').innerHTML=arr.length?arr.map(r=>card(r,'paper')).join(''):empty('Add a previous CA paper record and attach its PDF or a link.','No CA papers found')}
function renderInsights(){
 const arr=suggestionsSorted();
 chart(arr,'#insightsChart');
 const frequency=CollegeHubMatcher.topicFrequency(data.papers,10);
 $('#topicFrequency').innerHTML=frequency.length?frequency.map((item,i)=>`<div class="resource-mini"><div class="file-icon">${i+1}</div><div><div class="resource-name">${esc(item.term)}</div><div class="resource-meta">Found in ${item.count} saved paper${item.count===1?'':'s'}</div></div><span class="tag blue">${item.count}</span></div>`).join(''):empty('Add CA paper titles and topic tags to build a real frequency view.','No topic patterns yet');
 $('#matchList').innerHTML=arr.length?arr.map(s=>{
  const a=s.analysis;
  const evidence=a.evidence.slice(0,4).map(p=>`<li><b>${esc(p.title)}</b> <span class="resource-meta">${esc([p.ca,p.year].filter(Boolean).join(' · '))}</span><div class="resource-meta">Matched: ${esc(p.matchedTerms.join(', '))}</div></li>`).join('');
  const matchTags=a.matchedTerms.map(t=>`<span class="tag green">${esc(t)}</span>`).join('');
  const missingTags=a.missingTerms.map(t=>`<span class="tag amber">${esc(t)}</span>`).join('');
  return `<div class="match-card"><div class="match-top"><div><div class="match-title">${esc(s.topic)}</div><div class="resource-meta">${esc(s.subject||'All subjects')} · ${a.evidence.length} matching / ${a.papersConsidered} relevant papers</div></div><div class="match-score">${a.score}%</div></div><div class="track"><span style="width:${a.score}%"></span></div><div class="match-detail">Keyword coverage: ${a.coveragePct}% · Paper frequency: ${a.paperCoveragePct}%</div><div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:9px">${matchTags||'<span class="resource-meta">No matching terms</span>'}${missingTags}</div>${a.evidence.length?`<details style="margin-top:10px"><summary class="text-link" style="cursor:pointer">View supporting CA papers (${a.evidence.length})</summary><ul style="margin:8px 0 0;padding-left:18px;display:grid;gap:8px;font-size:11px">${evidence}</ul></details>`:'<div class="match-detail" style="margin-top:8px">No saved paper currently supports this suggestion. Add papers or check its subject.</div>'}<div class="match-detail" style="margin-top:9px"><button class="text-link" data-edit="${esc(s.id)}" data-type="suggestion">Edit</button><button class="text-link" data-delete="${esc(s.id)}" data-type="suggestion">Delete</button></div></div>`;
 }).join(''):empty('Add a topic suggested by your teacher or class group.','No suggestions added');
}
function renderUpdates(){const arr=[...data.updates].sort((a,b)=>(b.date||'').localeCompare(a.date||''));$('#updatesGrid').innerHTML=arr.length?arr.map(u=>`<article class="notice-card"><div class="notice-icon">◉</div><div style="min-width:0;flex:1"><div style="display:flex;justify-content:space-between;gap:8px"><h3>${esc(u.title)}</h3><span class="tag">${esc(u.category)}</span></div><p>${esc(u.message)}</p><div class="resource-meta">${fmt(u.date)}</div><div style="margin-top:5px"><button class="text-link" data-edit="${esc(u.id)}" data-type="update">Edit</button><button class="text-link" data-delete="${esc(u.id)}" data-type="update">Delete</button></div></div></article>`).join(''):empty('Save official announcements and department messages here.','No updates saved')}
function renderProfile(){const f=$('#profileForm');if(!f)return;Object.entries(data.profile).forEach(([k,v])=>{if(f.elements[k])f.elements[k].value=v||''})}
function renderAll(){renderStats();renderDashboard();renderEvents();fillSubjects();renderNotes();renderPapers();renderInsights();renderUpdates();renderProfile()}

let attendanceRoster=[];
let attendanceSessions=[];
let attendanceLoadedSemester='';
let attendanceLoadedProgrammeId='';
let attendanceLoadedSection='';
let attendanceProgrammes=[];
function attendanceStatusLabel(status){return ({present:'Present',absent:'Absent',late:'Late',excused:'Excused'})[status]||'Unmarked'}
async function attendanceRequest(url,options={}){
 const response=await fetch(url,{credentials:'same-origin',...options,headers:{...(options.body?{'Content-Type':'application/json'}:{}),...(options.headers||{})}});
 const result=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(result.error||'Attendance request failed.');
 return result;
}
function selectedAttendanceProgramme(){return attendanceProgrammes.find(item=>item.id===$('#attendanceProgramme').value)||null}
function fillAttendanceSemesters(preferred=''){
 const programme=selectedAttendanceProgramme();
 const select=$('#attendanceSemester');
 if(!programme){select.innerHTML='<option value="">Select a course first</option>';return}
 const options=Array.from({length:programme.semesterCount},(_,index)=>`<option value="Semester ${index+1}">Semester ${index+1}</option>`).join('');
 select.innerHTML=options;
 if(preferred&&Array.from(select.options).some(option=>option.value===preferred))select.value=preferred;
 fillAttendanceSections();
}
function fillAttendanceSections(preferred=''){
 const programme=selectedAttendanceProgramme();const select=$('#attendanceSection');
 if(!programme){select.innerHTML='<option value="">Select a course first</option>';return}
 let sections=programme.sections||['A'];
 if(currentUser.section&&currentUser.section!=='*')sections=sections.filter(value=>value===currentUser.section);
 select.innerHTML=sections.map(section=>`<option value="${esc(section)}">Section ${esc(section)}</option>`).join('')||'<option value="">No assigned section</option>';
 if(preferred&&sections.includes(preferred))select.value=preferred;
}
function renderProgrammeList(){
 const target=$('#attendanceProgrammeList');
 if(!attendanceProgrammes.length){target.innerHTML=empty('Add a course or programme above. Each course can have its own semester count.','No courses configured');return}
 target.innerHTML=`<div class="programme-list-heading"><b>Configured courses</b><small>${attendanceProgrammes.length} course${attendanceProgrammes.length===1?'':'s'} in this department</small></div>${attendanceProgrammes.map(programme=>`<div class="programme-item" data-programme-row="${esc(programme.id)}"><div class="programme-item-fields"><div class="form-field"><label>Course / programme</label><input class="field" data-programme-name maxlength="120" value="${esc(programme.name)}" /></div><div class="form-field"><label>Code</label><input class="field" data-programme-code maxlength="30" value="${esc(programme.code||'')}" /></div><div class="form-field"><label>Semesters</label><input class="field" data-programme-count type="number" min="1" max="20" step="1" value="${esc(programme.semesterCount)}" /></div><div class="form-field"><label>Sections (comma separated)</label><input class="field" data-programme-sections maxlength="300" value="${esc((programme.sections||['A']).join(', '))}" /></div></div><div class="programme-item-actions"><button class="btn secondary small" type="button" data-programme-save>Save changes</button><button class="text-link danger-link" type="button" data-programme-delete>Delete</button>${programme.legacy?'<small class="resource-meta">Migrated legacy course — rename and configure it</small>':''}</div></div>`).join('')}`;
}
async function refreshAttendanceProgrammes(preferredId=''){
 const result=await attendanceRequest('/api/attendance/programmes');
 attendanceProgrammes=result.programmes||[];
 renderProgrammeList();
 const select=$('#attendanceProgramme');
 select.innerHTML=attendanceProgrammes.length?attendanceProgrammes.map(programme=>`<option value="${esc(programme.id)}">${esc(programme.name)} · ${programme.semesterCount} semester${programme.semesterCount===1?'':'s'}</option>`).join(''):'<option value="">Add a course first</option>';
 const choice=attendanceProgrammes.find(item=>item.id===preferredId)||attendanceProgrammes[0];
 if(choice){select.value=choice.id;fillAttendanceSemesters($('#attendanceSemester').value)}else fillAttendanceSemesters();
}
function renderAttendanceRoster(defaultEntries=[]){
 const area=$('#attendanceRosterArea');
 if(!attendanceRoster.length){area.innerHTML=empty('Create student accounts for this course and semester, then load the list again.','No students registered');$('#attendanceSaveBtn').disabled=true;return}
 const existing=new Map(defaultEntries.map(entry=>[entry.studentId,entry.status]));
 area.innerHTML=`<div class="attendance-roster-head"><div><b>${attendanceRoster.length} student${attendanceRoster.length===1?'':'s'} found</b><small>Mark every student before saving. Unmarked entries cannot be submitted.</small></div><div class="attendance-bulk"><button class="text-link" type="button" data-attendance-bulk="present">Mark all present</button><button class="text-link" type="button" data-attendance-bulk="absent">Mark all absent</button></div></div><div class="table-wrap"><table class="data-table attendance-table"><thead><tr><th>Student</th><th>Unique Login ID</th><th>Attendance status</th></tr></thead><tbody>${attendanceRoster.map(student=>{const status=existing.get(student.id)||'';return `<tr><td><b>${esc(student.name)}</b></td><td>${esc(student.loginId)}</td><td><select class="field attendance-status-select" data-attendance-student="${esc(student.id)}" aria-label="Attendance status for ${esc(student.name)}"><option value="">Select status</option><option value="present" ${status==='present'?'selected':''}>Present</option><option value="absent" ${status==='absent'?'selected':''}>Absent</option><option value="late" ${status==='late'?'selected':''}>Late</option><option value="excused" ${status==='excused'?'selected':''}>Excused</option></select></td></tr>`}).join('')}</tbody></table></div>`;
 $('#attendanceSaveBtn').disabled=false;
}
function renderAttendanceHistory(){
 const target=$('#attendanceHistory');
 const semester=$('#attendanceSemester').value;
 const programmeId=$('#attendanceProgramme').value;
 const section=$('#attendanceSection').value;const sessions=attendanceSessions.filter(session=>session.semester===semester&&session.programmeId===programmeId&&String(session.section||'A')===section);
 $('#attendanceHistoryPanel').hidden=false;
 $('#attendanceHistorySubtitle').textContent=`${sessions.length} saved class session${sessions.length===1?'':'s'} for ${selectedAttendanceProgramme()?.name||'this course'}, ${semester}.`;
 if(!sessions.length){target.innerHTML=empty('Saved attendance sessions will appear here.','No attendance recorded yet');return}
 target.innerHTML=`<div class="table-wrap"><table class="data-table attendance-table"><thead><tr><th>Date</th><th>Subject</th><th>Period</th><th>Students marked</th><th>Present</th><th>Absent</th><th>Actions</th></tr></thead><tbody>${sessions.map(session=>{const entries=session.entries||[];const count=status=>entries.filter(entry=>entry.status===status).length;return `<tr><td>${fmt(session.date)}</td><td><b>${esc(session.subject)}</b>${session.topic?`<div class="resource-meta">${esc(session.topic)}</div>`:''}</td><td>${esc(session.period||'—')}</td><td>${entries.length}</td><td><span class="tag green">${count('present')+count('late')}</span></td><td><span class="tag amber">${count('absent')}</span></td><td><button class="text-link danger-link" type="button" data-attendance-delete="${esc(session.id)}">Delete</button></td></tr>`}).join('')}</tbody></table></div>`;
}
async function loadStaffAttendance(){
 const semester=$('#attendanceSemester').value;
 const programmeId=$('#attendanceProgramme').value;
 const section=$('#attendanceSection').value;
 if(!programmeId||!semester||!section){$('#attendanceStatus').textContent='Select a course, semester and section first.';return}
 $('#attendanceStatus').textContent='Loading student list…';
 try{
  const query=new URLSearchParams({programmeId,semester,section});
  const result=await attendanceRequest('/api/attendance?'+query.toString());
  attendanceRoster=result.students||[];attendanceSessions=result.sessions||[];attendanceLoadedSemester=semester;attendanceLoadedProgrammeId=programmeId;attendanceLoadedSection=section;
  renderAttendanceRoster();renderAttendanceHistory();
  $('#attendanceStatus').textContent=attendanceRoster.length?`${attendanceRoster.length} student accounts loaded for ${result.programme?.name||'this course'}, ${semester}, Section ${section}.`:'No students found for this course, semester and section.';
 }catch(error){$('#attendanceStatus').textContent=error.message;attendanceRoster=[];renderAttendanceRoster()}
}
async function renderStudentAttendance(){
 const summaryEl=$('#attendanceStudentSummary'),recordsEl=$('#attendanceStudentRecords');
 summaryEl.innerHTML='<div class="panel">Loading your attendance…</div>';
 try{
  const result=await attendanceRequest('/api/attendance');
  $('#attendanceStudentContext').innerHTML=`<b>${esc(result.programme||currentUser.programme||'Programme not assigned')}</b><div class="resource-meta">${esc(currentUser.department)} · ${esc(result.semester||currentUser.semester||'Semester not assigned')} · Section ${esc(currentUser.section||'A')}</div>`;
  const summary=result.summary||{total:0,attended:0,absent:0,excused:0,percentage:null};
  const stats=[['Attendance percentage',summary.percentage===null?'—':summary.percentage+'%'],['Classes counted',summary.total],['Present / late',summary.attended],['Absent',summary.absent],['Excused',summary.excused]];
  summaryEl.innerHTML=stats.map((item,index)=>`<div class="stat attendance-stat"><div><div class="stat-label">${item[0]}</div><div class="stat-value">${item[1]}</div><div class="stat-note">${index===0?'Excused sessions are excluded from the percentage':index===1?'Present, late and absent sessions':''}</div></div><div class="stat-icon ${index===0?'soft-teal':'soft-blue'}">${index===0?'％':'✓'}</div></div>`).join('');
  const sessions=result.sessions||[];
  recordsEl.innerHTML=sessions.length?`<div class="table-wrap"><table class="data-table attendance-table"><thead><tr><th>Date</th><th>Subject</th><th>Period</th><th>Topic</th><th>Status</th></tr></thead><tbody>${sessions.map(session=>`<tr><td>${fmt(session.date)}</td><td><b>${esc(session.subject)}</b></td><td>${esc(session.period||'—')}</td><td>${esc(session.topic||'—')}</td><td><span class="tag ${session.status==='present'?'green':session.status==='absent'?'amber':session.status==='late'?'blue':''}">${attendanceStatusLabel(session.status)}</span></td></tr>`).join('')}</tbody></table></div>`:empty('Your course has not published any attendance records for your account yet.','No attendance records');
 }catch(error){summaryEl.innerHTML=empty(esc(error.message),'Could not load attendance');recordsEl.innerHTML=''}
}
async function initializeAttendance(){
 if(canManage){
  $('#attendanceStudentPanel').hidden=true;
  $('#attendanceProgrammeSettings').hidden=!isCollegeAdmin;
  $('#attendanceProgrammeAdminNote').hidden=isCollegeAdmin;
  $('#attendanceStaffPanel').hidden=false;
  const today=new Date();$('#attendanceDate').value=[today.getFullYear(),String(today.getMonth()+1).padStart(2,'0'),String(today.getDate()).padStart(2,'0')].join('-');
  $('#attendanceSessionForm').addEventListener('submit',event=>event.preventDefault());
  await refreshAttendanceProgrammes();
  if(isCollegeAdmin){
  $('#programmeCreateForm').addEventListener('submit',async event=>{
   event.preventDefault();
   const button=event.submitter||event.currentTarget.querySelector('button[type="submit"]');button.disabled=true;
   try{
    const body={name:$('#programmeName').value.trim(),code:$('#programmeCode').value.trim(),semesterCount:Number($('#programmeSemesterCount').value),sections:$('#programmeSections').value.split(',').map(value=>value.trim()).filter(Boolean)};
    const result=await attendanceRequest('/api/attendance/programmes',{method:'POST',body:JSON.stringify(body)});
    $('#programmeCreateForm').reset();$('#programmeSemesterCount').value='8';$('#programmeSections').value='A';
    await refreshAttendanceProgrammes(result.programme.id);toast('Course / programme added.');
   }catch(error){toast(error.message)}finally{button.disabled=false}
  });
  $('#attendanceProgrammeList').addEventListener('click',async event=>{
   const row=event.target.closest('[data-programme-row]');if(!row)return;
   const id=row.dataset.programmeRow;
   if(event.target.closest('[data-programme-save]')){
    const button=event.target.closest('[data-programme-save]');button.disabled=true;
    try{
     const body={name:row.querySelector('[data-programme-name]').value.trim(),code:row.querySelector('[data-programme-code]').value.trim(),semesterCount:Number(row.querySelector('[data-programme-count]').value),sections:row.querySelector('[data-programme-sections]').value.split(',').map(value=>value.trim()).filter(Boolean)};
     await attendanceRequest('/api/attendance/programmes/'+encodeURIComponent(id),{method:'PUT',body:JSON.stringify(body)});
     await refreshAttendanceProgrammes(id);toast('Course settings saved.');
    }catch(error){toast(error.message)}finally{button.disabled=false}
   }
   if(event.target.closest('[data-programme-delete]')){
    if(!confirm('Delete this course / programme? It must have no student accounts or attendance history.'))return;
    try{await attendanceRequest('/api/attendance/programmes/'+encodeURIComponent(id),{method:'DELETE'});await refreshAttendanceProgrammes();attendanceRoster=[];attendanceSessions=[];attendanceLoadedSemester='';attendanceLoadedProgrammeId='';renderAttendanceRoster();$('#attendanceHistoryPanel').hidden=true;toast('Course / programme deleted.')}catch(error){toast(error.message)}
   }
  });
  }
  $('#attendanceProgramme').addEventListener('change',()=>{fillAttendanceSemesters();attendanceRoster=[];attendanceSessions=[];attendanceLoadedSemester='';attendanceLoadedProgrammeId='';attendanceLoadedSection='';renderAttendanceRoster();$('#attendanceHistoryPanel').hidden=true;$('#attendanceStatus').textContent='Load the student list for this course, semester and section.'});
  $('#attendanceSemester').addEventListener('change',()=>{attendanceRoster=[];attendanceSessions=[];attendanceLoadedSemester='';attendanceLoadedProgrammeId='';renderAttendanceRoster();$('#attendanceHistoryPanel').hidden=true;$('#attendanceStatus').textContent='Load the student list for this semester.'});
  $('#attendanceSection').addEventListener('change',()=>{attendanceRoster=[];attendanceSessions=[];attendanceLoadedSemester='';attendanceLoadedProgrammeId='';attendanceLoadedSection='';renderAttendanceRoster();$('#attendanceHistoryPanel').hidden=true;$('#attendanceStatus').textContent='Load the student list for this section.'});
  $('#attendanceLoadRoster').addEventListener('click',loadStaffAttendance);
  $('#attendanceSaveBtn').addEventListener('click',async()=>{
   const programmeId=$('#attendanceProgramme').value,semester=$('#attendanceSemester').value;
   const section=$('#attendanceSection').value;
   if(!attendanceRoster.length||attendanceLoadedSemester!==semester||attendanceLoadedProgrammeId!==programmeId||attendanceLoadedSection!==section){toast('Load the student list first.');return}
   const subject=$('#attendanceSubject').value.trim();const date=$('#attendanceDate').value;
   if(subject.length<2||!date){toast('Enter a subject and class date.');return}
   const records=$$('[data-attendance-student]').map(select=>({studentId:select.dataset.attendanceStudent,status:select.value}));
   if(records.some(record=>!record.status)){toast('Mark every student before saving.');return}
   const button=$('#attendanceSaveBtn');button.disabled=true;button.textContent='Saving…';
   try{
    await attendanceRequest('/api/attendance',{method:'POST',body:JSON.stringify({programmeId,semester,section,subject,date,period:$('#attendancePeriod').value.trim(),topic:$('#attendanceTopic').value.trim(),records})});
    toast('Attendance saved successfully.');$('#attendanceStatus').textContent='Attendance saved.';$('#attendanceSubject').value='';$('#attendancePeriod').value='';$('#attendanceTopic').value='';renderAttendanceRoster();await loadStaffAttendance();
   }catch(error){toast(error.message);$('#attendanceStatus').textContent=error.message}
   finally{button.disabled=!attendanceRoster.length;button.textContent='Save attendance'}
  });
  $('#attendanceRefreshStaff').addEventListener('click',loadStaffAttendance);
  $('#attendanceRosterArea').addEventListener('click',event=>{const button=event.target.closest('[data-attendance-bulk]');if(!button)return;$$('[data-attendance-student]').forEach(select=>select.value=button.dataset.attendanceBulk)});
  $('#attendanceHistory').addEventListener('click',async event=>{const button=event.target.closest('[data-attendance-delete]');if(!button)return;if(!confirm('Delete this attendance session? This cannot be undone.'))return;try{await attendanceRequest('/api/attendance/'+encodeURIComponent(button.dataset.attendanceDelete),{method:'DELETE'});toast('Attendance session deleted.');await loadStaffAttendance()}catch(error){toast(error.message)}});
  await loadStaffAttendance();
 }else{
  $('#attendanceProgrammeSettings').hidden=true;
  $('#attendanceStaffPanel').hidden=true;$('#attendanceHistoryPanel').hidden=true;$('#attendanceStudentPanel').hidden=false;
  $('#attendanceRefreshStudent').addEventListener('click',renderStudentAttendance);
  await renderStudentAttendance();
 }
}

const field=(name,label,type='text',opts={})=>({name,label,type,...opts});
function openModal(type,id=null){if(!canManage){toast('Only department accounts can publish or edit content.');return}modalMode=type;editingId=id;currentFile=null;const collections={event:'events',resource:'resources',paper:'papers',suggestion:'suggestions',update:'updates'};const collection=collections[type];const old=id?data[collection].find(x=>x.id===id):{};const specs={event:[field('title','Event title'),field('date','Date','date'),field('type','Event type','select',{options:['CA exam','Assignment','Semester exam','Class / timetable','Result / registration','Deadline','Holiday','Other']}),field('subject','Subject / department'),field('details','Details','textarea',{full:true})],resource:[field('title','Resource title'),field('subject','Subject'),field('description','Description','textarea',{full:true}),field('tags','Keywords / tags','text',{full:true,placeholder:'e.g. matrices, rank, eigenvalues'}),field('date','Added date','date'),field('url','External link (optional)','url',{full:true}),field('file','Attach file (optional)','file',{full:true})],paper:[field('title','Paper title'),field('subject','Subject'),field('ca','Assessment','select',{options:['CA 1','CA 2','CA 3','Mid-semester','Other']}),field('year','Year'),field('description','Description','textarea',{full:true}),field('tags','Topics / keywords','text',{full:true,placeholder:'e.g. matrices, rank, determinants'}),field('date','Paper date','date'),field('url','External link (optional)','url',{full:true}),field('file','Attach paper (PDF or image)','file',{full:true})],suggestion:[field('topic','Suggested topic'),field('subject','Subject'),field('keywords','Keywords to compare','text',{full:true,placeholder:'Separate keywords with commas'})],update:[field('title','Update title'),field('category','Category','select',{options:['Notice','Exam update','Timetable','Event','Holiday','Getting started','Other']}),field('date','Date','date'),field('message','Announcement details','textarea',{full:true})]};$('#modalTitle').textContent=(id?'Edit ':'Add ')+({event:'semester date',resource:'study resource',paper:'CA previous paper',suggestion:'suggestion',update:'college update'}[type]);$('#modalDesc').textContent='Add accurate information from your college or study materials.';const container=$('#formFields');container.innerHTML=specs[type].map(s=>{const val=old?.[s.name]??(s.name==='date'?new Date().toISOString().slice(0,10):'');let html='';if(s.type==='select')html=`<select class="field" name="${s.name}">${s.options.map(o=>`<option ${val===o?'selected':''}>${o}</option>`).join('')}</select>`;else if(s.type==='textarea')html=`<textarea class="field" name="${s.name}" placeholder="${esc(s.placeholder||'')}">${esc(val)}</textarea>`;else if(s.type==='file')html=`<input class="field" type="file" name="${s.name}" accept=".pdf,.doc,.docx,.ppt,.pptx,.png,.jpg,.jpeg,.txt" />${old?.fileName?`<small style="color:#74809a">Current file: ${esc(old.fileName)} (choose a new file to replace)</small>`:''}`;else html=`<input class="field" type="${s.type}" name="${s.name}" value="${esc(val)}" placeholder="${esc(s.placeholder||'')}" />`;return `<div class="form-field ${s.full?'full':''}"><label>${s.label}</label>${html}</div>`}).join('');$('#modalBackdrop').classList.add('show')}
function closeModal(){$('#modalBackdrop').classList.remove('show');$('#itemForm').reset();currentFile=null;editingId=null}
async function storeFile(file){const dataUrl=await readBlobAsDataUrl(file);const response=await fetch('/api/files',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:file.name,type:file.type||'application/octet-stream',dataUrl})});const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'File upload failed.');return result}
async function getFile(id){const response=await fetch('/api/files/'+encodeURIComponent(id),{credentials:'same-origin'});if(!response.ok)return null;const blob=await response.blob();const disposition=response.headers.get('Content-Disposition')||'';const match=disposition.match(/filename=\"?([^\";]+)\"?/i);return {id,name:match?match[1]:'college-hub-file',type:blob.type,blob}}
async function removeFile(id){if(!id)return;const response=await fetch('/api/files/'+encodeURIComponent(id),{method:'DELETE',credentials:'same-origin'});if(!response.ok){const result=await response.json().catch(()=>({}));throw new Error(result.error||'The attached file could not be deleted.')}}
function clearFileStore(){return Promise.resolve()}
function readBlobAsDataUrl(blob){return new Promise((res,rej)=>{const reader=new FileReader();reader.onload=()=>res(reader.result);reader.onerror=()=>rej(reader.error);reader.readAsDataURL(blob)})}
function dataUrlToBlob(value){const parts=String(value||'').split(',');if(parts.length!==2||!/^data:[^;]+;base64$/.test(parts[0]))throw new Error('Invalid attachment data');const mime=parts[0].slice(5,parts[0].indexOf(';'));const binary=atob(parts[1]);if(binary.length>10*1024*1024)throw new Error('Attachment is too large');const bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);return new Blob([bytes],{type:mime})}
function safeHttpUrl(value){try{const u=new URL(value);return u.protocol==='https:'||u.protocol==='http:'}catch{return false}}
$('#itemForm').addEventListener('submit',async e=>{e.preventDefault();const form=new FormData(e.currentTarget);const collections={event:'events',resource:'resources',paper:'papers',suggestion:'suggestions',update:'updates'};const arr=data[collections[modalMode]];const old=editingId?arr.find(x=>x.id===editingId):null;const item={...(old||{}),id:old?.id||modalMode[0]+Date.now().toString(36)};for(const [k,v] of form.entries())if(k!=='file')item[k]=String(v).trim();if((modalMode==='resource'||modalMode==='paper')&&item.url&&!safeHttpUrl(item.url)){toast('External links must start with http:// or https://');return}if(modalMode==='resource'||modalMode==='paper'){const file=$('#formFields input[type=file]')?.files?.[0];if(file){if(file.size>10*1024*1024){toast('Choose a file smaller than 10 MB.');return}try{const saved=await storeFile(file);if(old?.fileId)await removeFile(old.fileId);item.fileId=saved.id;item.fileName=saved.name}catch(err){toast('File could not be saved in this browser.');return}}}if(old)Object.assign(old,item);else arr.unshift(item);const saved=await save();if(!saved)return;closeModal();toast(old?'Changes saved':'Added to College Hub')});
async function openAttachment(id,type){const arr=data[type==='paper'?'papers':'resources'];const item=arr.find(x=>x.id===id);if(!item)return;if(item.fileId){try{const record=await getFile(item.fileId);if(record){const url=URL.createObjectURL(record.blob);const a=document.createElement('a');a.href=url;a.download=record.name;a.target='_blank';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);return}}catch{}}if(item.url&&safeHttpUrl(item.url)){window.open(item.url,'_blank','noopener,noreferrer');return}toast('No file or external link attached to this item yet.')}
function editItem(id,type){if(!canManage)return;openModal(type,id)}async function deleteItem(id,type){if(!canManage)return;if(!confirm('Delete this item from College Hub?'))return;const map={event:'events',resource:'resources',paper:'papers',suggestion:'suggestions',update:'updates'};const collection=map[type],previous=data[collection],item=previous.find(x=>x.id===id);data[collection]=previous.filter(x=>x.id!==id);const saved=await save();if(!saved){data[collection]=previous;renderAll();toast('The item could not be deleted. Please try again.');return}try{if(item?.fileId)await removeFile(item.fileId);toast('Item and attached file deleted.')}catch(error){toast('The item was removed, but its attachment cleanup failed.')}}
function quickAdd(){if(!canManage)return;const choice=prompt('What would you like to add? Type: date, note, paper, suggestion or update');if(!choice)return;const map={date:'event',note:'resource',paper:'paper',suggestion:'suggestion',update:'update'};const type=map[choice.toLowerCase()];if(type)openModal(type);else toast('Choose date, note, paper, suggestion or update.')}
$$('#nav button').forEach(b=>b.addEventListener('click',()=>go(b.dataset.page)));document.addEventListener('click',e=>{const p=e.target.closest('[data-page]');if(p){go(p.dataset.page);return}const a=e.target.closest('[data-action]');if(a){const act=a.dataset.action;if(act==='quick-add')quickAdd();else openModal(({ 'add-event':'event','add-resource':'resource','add-paper':'paper','add-suggestion':'suggestion','add-update':'update'})[act]);return}const op=e.target.closest('[data-edit],[data-delete],[data-file]');if(op){if(op.dataset.edit)editItem(op.dataset.edit,op.dataset.type);else if(op.dataset.delete)deleteItem(op.dataset.delete,op.dataset.type);else openAttachment(op.dataset.file,op.dataset.type)}});
$('#modalClose').onclick=closeModal;$('#cancelModal').onclick=closeModal;$('#modalBackdrop').addEventListener('click',e=>{if(e.target.id==='modalBackdrop')closeModal()});$('#mobileMenu').onclick=()=>$('#sidebar').classList.toggle('open');
$('#eventFilter').onchange=renderEvents;$('#eventSearch').oninput=renderEvents;$('#notesSearch').oninput=renderNotes;$('#notesSubject').onchange=renderNotes;$('#papersSearch').oninput=renderPapers;$('#papersSubject').onchange=renderPapers;
$('#globalSearch').addEventListener('keydown',e=>{if(e.key==='Enter'){const q=e.target.value.trim();if(!q)return;const hits=[['notes',data.resources],['papers',data.papers],['updates',data.updates]].filter(([k,arr])=>arr.some(x=>JSON.stringify(x).toLowerCase().includes(q.toLowerCase())));if(hits.length){go(hits[0][0]);const field=hits[0][0]==='notes'?'#notesSearch':hits[0][0]==='papers'?'#papersSearch':null;if(field){$(field).value=q;hits[0][0]==='notes'?renderNotes():renderPapers()}else toast('Matching update found in College Updates.')}else toast('No matches found in saved data.')}});

$('#exportCalendarBtn').onclick=()=>{const calendar=CollegeHubCalendar.toICS(data.events,data.profile.college?`${data.profile.college} — College Hub`: 'College Hub Calendar');const blob=new Blob([calendar],{type:'text/calendar;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='college-hub-calendar.ics';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('Calendar exported. Import the .ics file into your calendar app.')};
$('#exportBtn').onclick=async()=>{try{const backupData=clone(data);const attachments=[];for(const collection of ['resources','papers']){for(const item of backupData[collection]){if(!item.fileId)continue;const record=await getFile(item.fileId);if(record?.blob){attachments.push({collection,itemId:item.id,name:record.name,type:record.type||'application/octet-stream',dataUrl:await readBlobAsDataUrl(record.blob)})}}}const payload={schemaVersion:2,exportedAt:new Date().toISOString(),data:backupData,attachments};const blob=new Blob([JSON.stringify(payload)],{type:'application/json'});const a=document.createElement('a');const url=URL.createObjectURL(blob);a.href=url;a.download='college-hub-backup.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast(`Backup exported with ${attachments.length} attachment(s)`)}catch(err){toast('Backup could not be created. Try removing large files.')}};
$('#importFile').onchange=async e=>{const file=e.target.files[0];if(!file)return;try{if(file.size>35*1024*1024)throw new Error('Backup file is too large');const parsed=JSON.parse(await file.text());const incoming=parsed.data||parsed;const collections=['events','resources','papers','suggestions','updates'];if(!incoming.profile||collections.some(key=>!Array.isArray(incoming[key])))throw new Error('Invalid backup');const attachments=Array.isArray(parsed.attachments)?parsed.attachments:[];if(attachments.length>100)throw new Error('Too many attachments');let totalBytes=0;const prepared=[];for(const attachment of attachments){if(!['resources','papers'].includes(attachment.collection))throw new Error('Invalid attachment collection');const owner=incoming[attachment.collection].find(x=>x.id===attachment.itemId);if(!owner)continue;const blob=dataUrlToBlob(attachment.dataUrl);totalBytes+=blob.size;if(totalBytes>25*1024*1024)throw new Error('Attachments exceed the backup limit');prepared.push({owner,blob,name:String(attachment.name||'attachment'),type:String(attachment.type||blob.type||'application/octet-stream')})}const restored={...clone(sample),...incoming,profile:{...sample.profile,...incoming.profile}};await clearFileStore();for(const entry of prepared){const file=new File([entry.blob],entry.name,{type:entry.type});const stored=await storeFile(file);entry.owner.fileId=stored.id;entry.owner.fileName=stored.name}for(const collection of ['resources','papers']){restored[collection].forEach(item=>{if(item.fileId&&!prepared.some(x=>x.owner===item))item.fileId=null})}data=restored;const saved=await save();if(!saved)throw new Error('Could not save the restored department backup.');toast(`Backup restored with ${prepared.length} attachment(s)`)}catch(err){toast(err.message==='Backup file is too large'||err.message==='Attachments exceed the backup limit'?err.message:'That backup file is invalid or could not be restored.')}e.target.value=''};
async function signOut(){try{await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin'})}finally{window.location.reload()}}
$('#logoutBtn').addEventListener('click',signOut);
$('#settingsLogout').addEventListener('click',signOut);
async function initializeDepartmentWorkspace(){try{const response=await fetch('/api/data',{credentials:'same-origin'});const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'Your session has expired.');data=result.data;renderAll();initializeAttendance();if('serviceWorker' in navigator && (location.protocol==='https:' || location.hostname==='localhost' || location.hostname==='127.0.0.1'))navigator.serviceWorker.register('./sw.js').catch(()=>{});}catch(error){toast(error.message||'Could not load department information.');if(error.message&&error.message.toLowerCase().includes('sign in'))window.location.reload();}}

let collegeAdminConfig=null;
function adminSelect(id){return document.getElementById(id)}
function adminFillBranches(prefix){
 const branchSelect=adminSelect(`admin${prefix}Branch`);
 if(!branchSelect||!collegeAdminConfig)return;
 const branches=collegeAdminConfig.college.departments||[];
 branchSelect.innerHTML='<option value="">Choose branch</option>'+branches.map(branch=>`<option value="${esc(branch.id)}">${esc(branch.name)} (${esc(branch.id)})</option>`).join('');
 if(branches.length===1)branchSelect.value=branches[0].id;
 adminFillProgrammes(prefix);
}
function adminFillProgrammes(prefix){
 const branch=adminSelect(`admin${prefix}Branch`)?.value||'';
 const programmeSelect=adminSelect(`admin${prefix}Programme`);
 if(!programmeSelect||!collegeAdminConfig)return;
 const programmes=collegeAdminConfig.programmesByDepartment?.[branch]||[];
 programmeSelect.innerHTML='<option value="">Choose course / programme</option>'+programmes.map(programme=>`<option value="${esc(programme.id)}">${esc(programme.name)} · ${programme.semesterCount} semesters</option>`).join('');
 adminFillProgrammeDependents(prefix);
}
function adminFillProgrammeDependents(prefix){
 const programmeId=adminSelect(`admin${prefix}Programme`)?.value||'';
 const branch=adminSelect(`admin${prefix}Branch`)?.value||'';
 const programme=(collegeAdminConfig?.programmesByDepartment?.[branch]||[]).find(item=>item.id===programmeId);
 const semesterSelect=adminSelect(`admin${prefix}Semester`);
 const sectionSelect=adminSelect(`admin${prefix}Section`);
 if(!semesterSelect||!sectionSelect)return;
 if(prefix==='Teacher'){
  const semesterOptions=['<option value="*">All semesters</option>'];
  if(programme)for(let n=1;n<=programme.semesterCount;n++)semesterOptions.push(`<option value="Semester ${n}">Semester ${n}</option>`);
  semesterSelect.innerHTML=semesterOptions.join('');
  const sections=programme?.sections||[];
  sectionSelect.innerHTML='<option value="*">All sections</option>'+sections.map(section=>`<option value="${esc(section)}">Section ${esc(section)}</option>`).join('');
 }else{
  const semesters=programme?Array.from({length:programme.semesterCount},(_,i)=>`<option value="Semester ${i+1}">Semester ${i+1}</option>`):[];
  semesterSelect.innerHTML='<option value="">Choose semester</option>'+semesters.join('');
  sectionSelect.innerHTML='<option value="">Choose section</option>'+(programme?.sections||[]).map(section=>`<option value="${esc(section)}">Section ${esc(section)}</option>`).join('');
 }
}
async function refreshCollegeAdminConfig(){
 const result=await attendanceRequest('/api/admin/college-config');
 collegeAdminConfig=result;
 const c=result.college,l=c.limits,u=result.usage;
 $('#collegeAdminIdentity').textContent=`${c.name} · College code: ${c.code}`;
 $('#adminTeacherCount').textContent=`${u.teachers} / ${l.maxTeachers}`;
 $('#adminTeacherLimit').textContent=`${Math.max(0,l.maxTeachers-u.teachers)} teacher/staff account slots remaining`;
 $('#adminStudentCount').textContent=`${u.students} / ${l.maxStudents}`;
 $('#adminStudentLimit').textContent=`${Math.max(0,l.maxStudents-u.students)} student account slots remaining`;
 $('#adminBranchCount').textContent=`${u.branches} / ${l.maxBranches}`;
 $('#adminBranchLimit').textContent=`${Math.max(0,l.maxBranches-u.branches)} branch slots remaining`;
}
async function initializeCollegeAdminPanel(){
 const panel=$('#collegeAdminPanel');
 if(!isCollegeAdmin||!panel)return;
 panel.hidden=false;
 try{
  await refreshCollegeAdminConfig();
  adminFillBranches('Teacher');adminFillBranches('Student');
  $('#adminTeacherBranch').addEventListener('change',()=>adminFillProgrammes('Teacher'));
  $('#adminTeacherProgramme').addEventListener('change',()=>adminFillProgrammeDependents('Teacher'));
  $('#adminStudentBranch').addEventListener('change',()=>adminFillProgrammes('Student'));
  $('#adminStudentProgramme').addEventListener('change',()=>adminFillProgrammeDependents('Student'));
  $('#refreshCollegeAdmin').addEventListener('click',async()=>{try{await refreshCollegeAdminConfig();adminFillBranches('Teacher');adminFillBranches('Student');toast('College account summary refreshed.')}catch(error){toast(error.message)}});
  $('#adminCollegeProfileForm').addEventListener('submit',async event=>{
   event.preventDefault();const button=$('#adminCollegeProfileSave'),status=$('#adminCollegeProfileStatus');button.disabled=true;status.textContent='Saving college identity…';
   try{
    await attendanceRequest('/api/admin/college-profile',{method:'PUT',body:JSON.stringify({name:$('#adminCollegeName').value.trim(),code:$('#adminCollegeCode').value.trim()})});
    status.textContent='College name and code saved. The new code will be required at the next sign-in.';toast('College identity updated.');await refreshCollegeAdminConfig();
   }catch(error){status.textContent=error.message;toast(error.message)}finally{button.disabled=false}
  });
  $('#adminCapacityForm').addEventListener('submit',async event=>{
   event.preventDefault();const button=$('#adminCapacitySave'),status=$('#adminCapacityStatus');button.disabled=true;status.textContent='Saving capacity limits…';
   try{
    await attendanceRequest('/api/admin/college-limits',{method:'PUT',body:JSON.stringify({maxTeachers:Number($('#adminMaxTeachers').value),maxStudents:Number($('#adminMaxStudents').value),maxBranches:Number($('#adminMaxBranches').value),maxSectionsPerProgramme:Number($('#adminMaxSections').value)})});
    status.textContent='College limits saved.';toast('College capacity limits updated.');await refreshCollegeAdminConfig();
   }catch(error){status.textContent=error.message;toast(error.message)}finally{button.disabled=false}
  });
  $('#adminBranchForm').addEventListener('submit',async event=>{
   event.preventDefault();const button=$('#adminBranchCreate'),status=$('#adminBranchStatus');button.disabled=true;status.textContent='Adding branch…';
   try{
    await attendanceRequest('/api/admin/branches',{method:'POST',body:JSON.stringify({id:$('#adminBranchCode').value.trim(),name:$('#adminBranchName').value.trim()})});
    $('#adminBranchForm').reset();status.textContent='Branch added. Sign out and sign in again to select it in your administrator workspace.';toast('Branch added.');await refreshCollegeAdminConfig();adminFillBranches('Teacher');adminFillBranches('Student');
   }catch(error){status.textContent=error.message;toast(error.message)}finally{button.disabled=false}
  });
  $('#adminTeacherForm').addEventListener('submit',async event=>{
   event.preventDefault();const button=$('#adminTeacherCreate'),status=$('#adminTeacherStatus');button.disabled=true;status.textContent='Creating teacher account…';
   try{
    await attendanceRequest('/api/admin/accounts/teacher',{method:'POST',body:JSON.stringify({name:$('#adminTeacherName').value.trim(),username:$('#adminTeacherLoginId').value.trim(),password:$('#adminTeacherPassword').value,department:$('#adminTeacherBranch').value,programmeId:$('#adminTeacherProgramme').value,semester:$('#adminTeacherSemester').value,section:$('#adminTeacherSection').value})});
    $('#adminTeacherForm').reset();adminFillBranches('Teacher');status.textContent='Teacher account created. Give the Login ID and temporary password directly to the teacher.';toast('Teacher account created.');await refreshCollegeAdminConfig();
   }catch(error){status.textContent=error.message;toast(error.message)}finally{button.disabled=false}
  });
  $('#adminStudentForm').addEventListener('submit',async event=>{
   event.preventDefault();const button=$('#adminStudentCreate'),status=$('#adminStudentStatus');button.disabled=true;status.textContent='Creating student account…';
   try{
    await attendanceRequest('/api/admin/accounts/student',{method:'POST',body:JSON.stringify({name:$('#adminStudentName').value.trim(),username:$('#adminStudentLoginId').value.trim(),password:$('#adminStudentPassword').value,department:$('#adminStudentBranch').value,programmeId:$('#adminStudentProgramme').value,semester:$('#adminStudentSemester').value,section:$('#adminStudentSection').value})});
    $('#adminStudentForm').reset();adminFillBranches('Student');status.textContent='Student account created. Give the Login ID and temporary password securely to the student.';toast('Student account created.');await refreshCollegeAdminConfig();
   }catch(error){status.textContent=error.message;toast(error.message)}finally{button.disabled=false}
  });
 }catch(error){panel.hidden=false;$('#collegeAdminIdentity').textContent=error.message;toast('College administration details could not be loaded.');}
}
initializeDepartmentWorkspace();
initializeCollegeAdminPanel();
})();
