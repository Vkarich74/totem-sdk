import React,{useEffect,useState} from "react";
import {useParams,useNavigate} from "react-router-dom";
import {authLogin,captureAuthContext,isAuthContextCurrent,logoutCurrentSession,subscribeAuthRevision} from "../api/internal.js";

const apiBase=()=>String(import.meta.env.VITE_API_BASE||window.TOTEM_API_BASE||"https://api.totemv.com").replace(/\/+$/,"").replace(/\/internal$/,"");
export const exec39UiEnabled=import.meta.env.VITE_TOTEM_EXEC39_UI==="true";
async function call(slug,suffix,{body,signal}={}){
 const context=captureAuthContext();
 if(!context.token)throw new Error("NO_SESSION");
 const headers={Authorization:"Bearer "+context.token,...(body?{"Content-Type":"application/json"}:{})};
 const response=await fetch(apiBase()+"/internal/exec39/salons/"+encodeURIComponent(slug)+"/"+suffix,{
  method:body?"POST":"GET",headers,cache:"no-store",signal,...(body?{body:JSON.stringify(body)}:{})});
 const result=await response.json().catch(()=>null);
 if(!isAuthContextCurrent(context)||!response.ok||result?.ok!==true)throw new Error(result?.error||"EXEC39_DENIED");
 return result;
}
export function Exec39StaffCabinet(){
 const {slug}=useParams(); const navigate=useNavigate();
 const [signed,setSigned]=useState(Boolean(captureAuthContext().token));
 const [bookings,setBookings]=useState([]),[schedule,setSchedule]=useState([]),[status,setStatus]=useState("");
 const [login,setLogin]=useState(""),[password,setPassword]=useState("");
 const [refresh,setRefresh]=useState(0);
 useEffect(()=>{
  if(!exec39UiEnabled||!signed)return;
  let controller;
  const clear=()=>{setBookings([]);setSchedule([]);};
  const run=async()=>{
   controller?.abort(); controller=new AbortController();
   const signal=controller.signal;
   try{
    const [a,b]=await Promise.all([call(slug,"bookings",{signal}),call(slug,"schedule",{signal})]);
    if(!signal.aborted){setBookings(a.bookings);setSchedule(b.schedule);setStatus("");}
   }catch{if(!signal.aborted){clear();setStatus("Нет доступа или сессия завершена.");}}
  };
  const visible=()=>{if(document.visibilityState==="visible"){clear();void run();}else{controller?.abort();clear();}};
  window.addEventListener("focus",visible);document.addEventListener("visibilitychange",visible);
  const unsubscribe=subscribeAuthRevision(visible);
  void run();const timer=window.setInterval(()=>{if(document.visibilityState==="visible")void run();},15000);
  return()=>{controller?.abort(); clearInterval(timer);window.removeEventListener("focus",visible);document.removeEventListener("visibilitychange",visible);unsubscribe();};
 },[signed,slug,refresh]);
 if(!exec39UiEnabled)return null;
 async function sign(e){
  e.preventDefault();
  try{
   const x=await authLogin({login,password,role:"salon_staff"});
   if(x.ok!==true){setStatus("Вход не выполнен.");return;}
   setSigned(true);setRefresh(n=>n+1);
  }catch{setStatus("Вход не выполнен.");}finally{setPassword("");}
 }
 return <main><h1>Кабинет сотрудника</h1>
  <form onSubmit={sign}>
   <label>Email <input type="email" value={login} onChange={e=>setLogin(e.target.value)} required autoComplete="username"/></label>
   <label>Пароль <input type="password" value={password} onChange={e=>setPassword(e.target.value)} required autoComplete="current-password"/></label>
   <button>Войти как сотрудник</button>
  </form>
  {signed&&<button onClick={()=>{setSigned(false);setBookings([]);setSchedule([]);void logoutCurrentSession();navigate(".",{replace:true});}}>Выйти</button>}
  <p role="status">{status}</p>
  <h2>Назначенные бронирования</h2><ul>{bookings.map(x=><li key={x.id}>{x.start_at} — {x.end_at} · {x.status}{x.public_service_name?" · "+x.public_service_name:""}</li>)}</ul>
  <h2>Моё расписание</h2><ul>{schedule.map((x,i)=><li key={x.start_at+":"+i}>{x.start_at} — {x.end_at} ({x.timezone})</li>)}</ul>
 </main>;
}
export function Exec39OwnerAssignments(){
 const {slug}=useParams();
 const [state,setState]=useState(null),[status,setStatus]=useState(""),[request,setRequest]=useState(null),[busy,setBusy]=useState(false);
 const [op,setOp]=useState("grant"),[staff,setStaff]=useState(""),[booking,setBooking]=useState(""),[key,setKey]=useState(""),
  [start,setStart]=useState(""),[end,setEnd]=useState(""),[password,setPassword]=useState("");
 const refresh=async(signal)=>{try{const x=await call(slug,"owner",{signal});if(!signal?.aborted)setState(x);}catch{if(!signal?.aborted)setState(null);}};
 useEffect(()=>{if(!exec39UiEnabled)return;const c=new AbortController();setState(null);void refresh(c.signal);return()=>c.abort();},[slug]);
 if(!exec39UiEnabled)return null;
 const send=async(e)=>{
  e.preventDefault();if(busy)return;setBusy(true);setStatus("");
  let command=request;
  try{
   if(!command){
    command={op,command_id:crypto.randomUUID()};
    if(op!=="revoke_assignment")command.staff_id=Number(staff);
    if(op==="assign_booking")command.booking_id=Number(booking);
    if(op==="assign_interval")Object.assign(command,{interval_id:key.startsWith("s:")?key.slice(2):crypto.randomUUID(),
      starts_at:new Date(start).toISOString(),ends_at:new Date(end).toISOString()});
    if(op==="revoke_assignment")command.key=key;
    setRequest(command);
   }
   const x=await call(slug,"commands",{body:{...command,password}});
   setRequest(null);setStatus(x.changed?"Изменение сохранено.":"Изменений нет.");await refresh();
  }catch(e){setStatus(e.message==="EXEC39_TRANSACTION_UNCONFIRMED"?"Результат не подтверждён. Обновите список перед повтором.":"Команда не подтверждена. Обновите список или исправьте данные.");}
  finally{setBusy(false);setPassword("");}
 };
 return <section><h1>Назначения сотрудникам</h1>
  <p>Сотруднику доступны только назначенные бронирования и собственное расписание. Назначение не меняет мастера.</p>
  <button onClick={()=>void refresh()}>Обновить список</button>
  {!state?<p>Доступ к управлению не подтверждён.</p>:<>
  <ul>{state.staff.map(x=><li key={x.staff_id}>Сотрудник №{x.staff_id} · {x.active?"доступ открыт":"доступ отозван"}</li>)}</ul>
  <ul>{state.assignments.map(x=><li key={x.resource_key}>{x.resource_key} · сотрудник №{x.staff_id} {x.starts_at&&" · "+x.starts_at+" — "+x.ends_at}</li>)}</ul>
  <form onSubmit={send}>
   <fieldset disabled={busy||Boolean(request)}>
   <label>Операция <select value={op} onChange={e=>{setOp(e.target.value);setKey("");}}>
    <option value="grant">Выдать доступ</option><option value="revoke_access">Отозвать доступ</option>
    <option value="assign_booking">Назначить или переназначить бронь</option><option value="assign_interval">Назначить или изменить интервал</option>
    <option value="revoke_assignment">Отозвать назначение</option>
   </select></label>
   {op!=="revoke_assignment"&&<label>ID сотрудника <input type="number" min="1" required value={staff} onChange={e=>setStaff(e.target.value)}/></label>}
   {op==="assign_booking"&&<label>ID брони <input type="number" min="1" required value={booking} onChange={e=>setBooking(e.target.value)}/></label>}
   {["assign_interval","revoke_assignment"].includes(op)&&<label>{op==="assign_interval"?"ID интервала при изменении":"Ключ назначения"} <input required={op==="revoke_assignment"} value={key} onChange={e=>setKey(e.target.value)}/></label>}
   {op==="assign_interval"&&<><label>Начало UTC <input value={start} onChange={e=>setStart(e.target.value)} placeholder="2026-12-18T11:00:00Z" required/></label><label>Конец UTC <input value={end} onChange={e=>setEnd(e.target.value)} placeholder="2026-12-18T12:00:00Z" required/></label></>}
   </fieldset>
   <label>Подтвердите паролем владельца <input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label>
   <button disabled={busy}>{request?"Повторить ту же команду":"Подтвердить"}</button>
   {request&&<button type="button" disabled={busy} onClick={()=>{setRequest(null);setPassword("");void refresh();}}>Вернуться к списку</button>}
  </form></>}
  <p role="status">{status}</p>
 </section>;
}
