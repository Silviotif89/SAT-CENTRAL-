import { createContext,useCallback,useContext,useEffect,useMemo,useRef,useState,type ReactNode } from 'react'
import { ACTIVITY_STORAGE_KEY,ActivityLoadError,activityRepository,commitMonthlyReplacement,readMonthlyReplacementSnapshot } from '../services/activityRepository'
import { totalParticipants } from '../lib/activity'
import type { MonthlyPlanImport } from '../services/monthlyPlanExchange'
import { planMonthlyReplacement } from '../services/monthlyPlanReplacement'
import type { Activity,NewActivity,WeeklyReportStatus } from '../types'

interface Store {activities:Activity[];loading:boolean;loadAttempt:number;loadError:string|null;reload:()=>void;create:(input:NewActivity)=>void;prepareMonthlyReplacement:(input:MonthlyPlanImport)=>Promise<{archived:number;imported:number;preserved:number;apply:()=>Promise<{archived:number;imported:number}>}>;archiveMonthlyPlan:(month:string)=>Promise<number>;update:(id:string,input:NewActivity)=>void;confirmPlan:(id:string,input:NewActivity)=>void;renamePlanActivity:(id:string,topic:string)=>void;deleteActivity:(id:string)=>void;setWeeklyReportStatus:(id:string,status:WeeklyReportStatus)=>void;report:(id:string,men:number,women:number,summary:string,observations:string)=>void;cancel:(id:string,reason:string)=>void;reschedule:(id:string,date:string,time:string,reason:string)=>void;resetDemo:()=>void}
const Context=createContext<Store|null>(null)
const uid=()=>crypto.randomUUID()
export function ActivitiesProvider({children}:{children:ReactNode}){
 const [activities,setActivities]=useState<Activity[]>([]),[loading,setLoading]=useState(true),[loadAttempt,setLoadAttempt]=useState(1),[loadError,setLoadError]=useState<string|null>(null)
 const saved=useRef(new Map<string,Activity>()), saveQueue=useRef(Promise.resolve())
 const loadActivities=useCallback(()=>{setLoading(true);setLoadAttempt(1);setLoadError(null);void(async()=>{for(let attempt=1;attempt<=3;attempt++){setLoadAttempt(attempt);try{const loaded=await activityRepository.list();saved.current=new Map(loaded.map(a=>[a.id,a]));setActivities(loaded);return}catch(error){const retryable=error instanceof ActivityLoadError?error.retryable:error instanceof TypeError||(error instanceof Error&&['AbortError','TimeoutError'].includes(error.name));if(!retryable||attempt===3){setLoadError(error instanceof Error?error.message:'No se pudieron cargar las actividades.');return}await new Promise(resolve=>window.setTimeout(resolve,attempt===1?750:1500))}}})().finally(()=>setLoading(false))},[])
 useEffect(()=>{loadActivities()},[loadActivities])
 useEffect(()=>{if(!loading&&!loadError){const changed=activities.filter(a=>saved.current.get(a.id)!==a);if(changed.length){for(const a of changed)saved.current.set(a.id,a);saveQueue.current=saveQueue.current.catch(()=>{}).then(()=>activityRepository.save(changed));void saveQueue.current.catch(()=>{for(const a of changed)if(saved.current.get(a.id)===a)saved.current.delete(a.id)})}}},[activities,loading,loadError])
 const value=useMemo<Store>(()=>({activities,loading,loadAttempt,loadError,reload:loadActivities,
  create(input){const now=new Date().toISOString();setActivities(x=>[{...input,id:uid(),status:'PROGRAMADA',men:null,women:null,totalParticipants:null,summary:'',cancellationReason:'',rescheduleReason:'',originalDate:null,createdAt:now,updatedAt:now,statusHistory:[],weeklyReportStatus:'PENDIENTE'},...x])},
  async prepareMonthlyReplacement(input){
    await saveQueue.current
    const snapshot=await readMonthlyReplacementSnapshot(input.period)
    const batch=planMonthlyReplacement(snapshot.activities,input,'month',snapshot.protectedIds,new Date().toISOString(),uid)
    if(!batch.imported)throw new Error('El archivo no agregaría actividades nuevas. No se cambió el plan.')
    return {archived:batch.archived,imported:batch.imported,preserved:batch.preserved,async apply(){
      await saveQueue.current
      const result=await commitMonthlyReplacement(input.period,batch.toArchive,batch.inserted,snapshot.versions)
      const removed=new Set(batch.toArchive.map(a=>a.id))
      for(const a of batch.inserted)saved.current.set(a.id,a)
      setActivities(current=>[...batch.inserted,...current.filter(a=>!removed.has(a.id))])
      return result
    }}
  },
  async archiveMonthlyPlan(month){const ids=new Set(activities.filter(activity=>activity.date.startsWith(`${month}-`)&&(activity.status==='PROGRAMADA'||activity.status==='REPROGRAMADA')&&!activity.report&&!activity.isArchived).map(activity=>activity.id));if(!ids.size)return 0;const now=new Date().toISOString(),updated=activities.map(activity=>ids.has(activity.id)?{...activity,isArchived:true,archivedAt:now,updatedAt:now}:activity);await activityRepository.save(updated);setActivities(current=>current.filter(activity=>!ids.has(activity.id)));return ids.size},
  update(id,input){setActivities(x=>x.map(a=>a.id!==id?a:{...a,...input,planReviewStatus:'PENDIENTE',planReviewedAt:undefined,weeklyReportStatus:'PENDIENTE',weeklyReportReviewedAt:undefined,updatedAt:new Date().toISOString(),report:a.report?{...a.report,observations:input.observations}:a.report}))},
  confirmPlan(id,input){setActivities(x=>x.map(a=>a.id!==id?a:{...a,...input,planReviewStatus:'CONFIRMADA',planReviewedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),report:a.report?{...a.report,observations:input.observations}:a.report}))},
  renamePlanActivity(id,topic){setActivities(x=>x.map(a=>a.id!==id?a:{...a,topic:topic.trim(),updatedAt:new Date().toISOString()}))},
  deleteActivity(id){setActivities(x=>x.filter(a=>a.id!==id))},
  setWeeklyReportStatus(id,status){const now=new Date().toISOString();setActivities(x=>x.map(a=>a.id!==id?a:{...a,weeklyReportStatus:status,weeklyReportReviewedAt:now,updatedAt:now}))},
  report(id,men,women,summary,observations){if(!Number.isInteger(men)||!Number.isInteger(women)||men<0||women<0||!summary.trim())return;setActivities(x=>x.map(a=>{if(a.id!==id||!['PROGRAMADA','REPROGRAMADA','DESARROLLADA'].includes(a.status))return a;const now=new Date().toISOString(),wasDeveloped=a.status==='DESARROLLADA';return {...a,status:'DESARROLLADA',men,women,totalParticipants:totalParticipants(men,women),summary:summary.trim(),observations,weeklyReportStatus:'PENDIENTE',weeklyReportReviewedAt:undefined,updatedAt:now,report:{id:a.report?.id??uid(),activityId:id,men,women,totalParticipants:totalParticipants(men,women),summary:summary.trim(),observations,reportedAt:now},statusHistory:wasDeveloped?a.statusHistory:[...a.statusHistory,{id:uid(),activityId:id,from:a.status,to:'DESARROLLADA',changedAt:now}]}}))},
  cancel(id,reason){const cleanReason=reason.trim();if(!cleanReason)return;setActivities(x=>x.map(a=>a.id!==id||!['PROGRAMADA','REPROGRAMADA'].includes(a.status)?a:{...a,status:'CANCELADA',planReviewStatus:'CANCELADA',planReviewedAt:new Date().toISOString(),weeklyReportStatus:'EXCLUIDA',weeklyReportReviewedAt:new Date().toISOString(),cancellationReason:cleanReason,updatedAt:new Date().toISOString(),statusHistory:[...a.statusHistory,{id:uid(),activityId:id,from:a.status,to:'CANCELADA',reason:cleanReason,changedAt:new Date().toISOString()}]}))},
  reschedule(id,date,time,reason){const cleanReason=reason.trim();if(!date||!time||!cleanReason)return;setActivities(x=>x.map(a=>{if(a.id!==id||!['PROGRAMADA','REPROGRAMADA','CANCELADA'].includes(a.status))return a;const now=new Date().toISOString(),restored=a.status==='CANCELADA'&&date===a.date&&!a.originalDate,nextStatus=restored?'PROGRAMADA':'REPROGRAMADA',history=a.status==='CANCELADA'&&a.cancellationReason.trim()&&!a.statusHistory.some(change=>change.to==='CANCELADA')?[...a.statusHistory,{id:uid(),activityId:id,from:'PROGRAMADA' as const,to:'CANCELADA' as const,reason:a.cancellationReason,changedAt:a.updatedAt||now}]:a.statusHistory;return {...a,status:nextStatus,planReviewStatus:restored?'PENDIENTE':'REPROGRAMADA',planReviewedAt:restored?undefined:now,weeklyReportStatus:'PENDIENTE',weeklyReportReviewedAt:undefined,originalDate:restored?a.originalDate:a.originalDate??a.date,date,time,cancellationReason:'',rescheduleReason:restored?'':cleanReason,updatedAt:now,statusHistory:[...history,{id:uid(),activityId:id,from:a.status,to:nextStatus,reason:cleanReason,changedAt:now}]}}))},
  resetDemo(){localStorage.removeItem(ACTIVITY_STORAGE_KEY);loadActivities()}
 }),[activities,loading,loadAttempt,loadError,loadActivities])
 return <Context.Provider value={value}>{children}</Context.Provider>
}
// eslint-disable-next-line react-refresh/only-export-components
export const useActivities=()=>{const v=useContext(Context);if(!v)throw new Error('ActivitiesProvider requerido');return v}

