import { septemberActivities } from '../data/septemberActivities'
import { octoberActivities } from '../data/octoberActivities'
import {collapseKnownMatagalpaDuplicate} from '../lib/duplicateActivities'
import type { Activity } from '../types'
import { supabaseRequest } from './supabaseAuth'

export interface ActivityRepository { list():Promise<Activity[]>; save(items:Activity[]):Promise<void> }
export class ActivityLoadError extends Error { constructor(message:string,readonly retryable:boolean){super(message);this.name='ActivityLoadError'} }
export const ACTIVITY_STORAGE_KEY='sat-intur-september-2026-v4'
const OCTOBER_MIGRATION_KEY='sat-intur-october-2026-imported-v2'
const initialActivities=[...septemberActivities,...octoberActivities]
const fingerprint=(activity:Activity)=>`${activity.delegationId}|${activity.date}|${activity.topic.trim().toLocaleLowerCase('es')}`
export const localActivityRepository:ActivityRepository={
 async list(){
  const raw=localStorage.getItem(ACTIVITY_STORAGE_KEY)
  if(!raw){const cleaned=collapseKnownMatagalpaDuplicate(initialActivities);localStorage.setItem(ACTIVITY_STORAGE_KEY,JSON.stringify(cleaned));localStorage.setItem(OCTOBER_MIGRATION_KEY,'1');return cleaned}
  try{
   const stored=JSON.parse(raw) as Activity[]
   const migrated=localStorage.getItem(OCTOBER_MIGRATION_KEY)?stored:(()=>{const known=new Set(stored.map(fingerprint)),additions=octoberActivities.filter(activity=>!known.has(fingerprint(activity)));return [...stored,...additions]})()
   const cleaned=collapseKnownMatagalpaDuplicate(migrated)
   if(cleaned.length!==stored.length||!localStorage.getItem(OCTOBER_MIGRATION_KEY))localStorage.setItem(ACTIVITY_STORAGE_KEY,JSON.stringify(cleaned))
   localStorage.setItem(OCTOBER_MIGRATION_KEY,'1');return cleaned.filter(activity=>!activity.isArchived)
  }catch{localStorage.setItem(ACTIVITY_STORAGE_KEY,JSON.stringify(initialActivities));localStorage.setItem(OCTOBER_MIGRATION_KEY,'1');return initialActivities}
 },
 async save(items){
  let archived:Activity[]=[]
  try{const stored=JSON.parse(localStorage.getItem(ACTIVITY_STORAGE_KEY)??'[]') as Activity[];archived=Array.isArray(stored)?stored.filter(activity=>activity.isArchived===true&&!items.some(item=>item.id===activity.id)):[]}catch{archived=[]}
  localStorage.setItem(ACTIVITY_STORAGE_KEY,JSON.stringify([...items,...archived]))
 },
}

const asRow=(activity:Activity)=>({
 id:activity.id,delegation_id:activity.delegationId,topic:activity.topic,activity_type:activity.activityType,activity_date:activity.date,activity_time:activity.time??'',municipality:activity.municipality??'',location:activity.location??'',responsible:activity.responsible??'',institution:activity.institution??'',modality:activity.modality??'',training_provider:activity.trainingProvider??'',ddt_facilitator:activity.ddtFacilitator??'',projected_participants:activity.projectedParticipants??0,status:activity.status,men:activity.men,women:activity.women,total_participants:activity.totalParticipants,summary:activity.summary??'',observations:activity.observations??'',cancellation_reason:activity.cancellationReason??'',reschedule_reason:activity.rescheduleReason??'',original_date:activity.originalDate,created_at:activity.createdAt,updated_at:activity.updatedAt,payload:activity
})
export const supabaseActivityRepository:ActivityRepository={
 async list(){const response=await supabaseRequest('sat_activities?select=payload&order=activity_date.asc&limit=1000',{signal:AbortSignal.timeout(8_000)});if(!response.ok)throw new ActivityLoadError('No se pudieron cargar las actividades de SAT Central.',[408,429,500,502,503,504].includes(response.status));const rows=await response.json() as Array<{payload:Activity}>;return rows.map(row=>row.payload).filter((activity):activity is Activity=>Boolean(activity)&&activity.isArchived!==true)},
 async save(items){const response=await supabaseRequest('sat_activities?on_conflict=id',{method:'POST',headers:{'Content-Type':'application/json',Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify(items.map(asRow))});if(!response.ok)throw new Error('No se pudieron guardar los cambios en SAT Central.')},
}
export const activityRepository:ActivityRepository=supabaseActivityRepository


export interface MonthlyReplacementSnapshot {
 activities:Activity[]
 versions:Map<string,string>
 protectedIds:Set<string>
}

export async function readMonthlyReplacementSnapshot(period:string):Promise<MonthlyReplacementSnapshot> {
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(period))throw new Error('El mes indicado no es válido.')
 const year=Number(period.slice(0,4)),month=Number(period.slice(5,7))
 const next=`${String(year+(month===12?1:0)).padStart(4,'0')}-${String(month===12?1:month+1).padStart(2,'0')}-01`
 const response=await supabaseRequest(`sat_activities?select=id,payload,updated_at&activity_date=gte.${period}-01&activity_date=lt.${next}&order=id&limit=1000`)
 if(!response.ok)throw new Error('No se pudo consultar el plan vigente. No se cambió el plan.')
 const rows=await response.json() as Array<{id:string;payload:Activity;updated_at:string}>
 if(rows.length>=1000)throw new Error('El mes excede el límite de revisión. No se cambió el plan.')
 const active=rows.filter(r=>r.payload&&r.payload.isArchived!==true)
 const protectedIds=new Set<string>()
 for(let i=0;i<active.length;i+=60){
  const ids=encodeURIComponent(active.slice(i,i+60).map(r=>JSON.stringify(r.id)).join(','))
  const endpoints=['sat_activity_reports','sat_transport_drafts']
  const results=await Promise.all(endpoints.map(t=>supabaseRequest(`${t}?select=activity_id&activity_id=in.(${ids})`)))
  for(const related of results){
   if(!related.ok)throw new Error('No se pudo comprobar qué actividades tienen informes o transporte. No se cambió el plan.')
   for(const row of await related.json() as Array<{activity_id:string}>)protectedIds.add(row.activity_id)
  }
 }
 return {activities:active.map(r=>r.payload),versions:new Map(active.map(r=>[r.id,r.updated_at])),protectedIds}
}

export async function commitMonthlyReplacement(period:string,archive:Activity[],insert:Activity[],versions:Map<string,string>){
 const response=await supabaseRequest('rpc/replace_sat_monthly_plan',{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
   p_month:`${period}-01`,
   p_archive:archive.map(a=>({id:a.id,updated_at:versions.get(a.id)})),
   p_insert:insert.map(asRow),
  }),
 })
 if(!response.ok){
  const detail=await response.json().catch(()=>null) as {message?:string}|null
  throw new Error(detail?.message?.includes('No se cambió el plan')||detail?.message?.includes('no se cambió el plan')?detail.message:'No se pudo confirmar el reemplazo. Recargá el SAT para comprobar antes de volver a intentar.')
 }
 return await response.json() as {archived:number;imported:number}
}
