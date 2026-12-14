import { useEffect, useMemo, useRef, useState } from "react"
import AdminNavigation from "../AdminNavigation"
import {
  approveAdminOpenOwnerRequest,
  listAdminUsOpeningQueue,
  getAdminUsOpeningReadback,
  getAdminUsManualCommandStatus,
  executeAdminUsManualCommand,
  createAdminOpenOwnerRequest,
  getAdminOpenOwnerAudit,
  getAdminOpenOwnerStats,
  getAdminOpenOwnerRequest,
  getAdminMarketCatalog,
  getAdminUsGeoCatalog,
  getAdminUsPrimaryLocation,
  prepareAdminUsPrimaryLocation,
  listAdminOpenOwnerRequests,
  precheckAdminOpenOwner,
  previewAdminOpenOwnerEmail,
  provisionAdminOpenOwnerRequest,
  sendAdminOpenOwnerEmail,
} from "../../api/internal"

function formatDateTime(value, marketCode = "KG", verifiedTimezone = ""){
  if(!value){
    return "-"
  }

  try{
    const date = new Date(value)
    if(Number.isNaN(date.getTime())){
      return String(value)
    }

    return date.toLocaleString("ru-RU", {
      timeZone: marketCode === "US" ? (verifiedTimezone || "UTC") : "Asia/Bishkek",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
  }catch(e){
    return String(value || "-")
  }
}

function stringifyValue(value){
  if(value === null || value === undefined || value === ""){
    return "-"
  }

  if(typeof value === "string"){
    return value
  }

  try{
    return JSON.stringify(value)
  }catch(e){
    return "-"
  }
}

const OPEN_OWNER_PHONE_MESSAGES = Object.freeze({
  PHONE_REQUIRED: "Укажите контактный телефон",
  PHONE_INVALID_FORMAT: "Неверный телефон: укажите действительный номер с кодом страны",
  PHONE_COUNTRY_CODE_REQUIRED: "Укажите код страны телефона, например +7 или +996",
})

function renderOpenOwnerErrors(errors){
  if(!Array.isArray(errors)) return stringifyValue(errors)
  if(!errors.length) return "-"
  return errors.map(code => OPEN_OWNER_PHONE_MESSAGES[String(code)] || String(code)).join("; ")
}

const ADMIN_MARKET_LABELS = Object.freeze({
  KG: "Кыргызстан · KG",
  US: "США · US",
  KZ: "Казахстан · KZ (неактивен)",
  UNCLASSIFIED: "Рынок не подтверждён",
})

function requestMarketCode(request){
  const raw = request?.market_code ??
    request?.precheck_result_json?.normalized?.market_code ??
    request?.precheck_result_json?.market_code ??
    ""
  const code = String(raw || "").toUpperCase()
  return ["KG", "US", "KZ"].includes(code) ? code : "UNCLASSIFIED"
}

function canMutateOwnerRequest(request, catalog){
  const code = requestMarketCode(request)
  if(code === "KZ") return false
  if(code !== "US") return true // Legacy KG/unclassified preserve existing controls.
  const market = catalog.find(row => row.market_code === "US")
  return market?.owner_activation_enabled === true &&
    market?.admin_operation_enabled === true && market?.currency_code === "USD"
}

function blankUsGeoDraft(request = null){
  const normalized = request?.precheck_result_json?.normalized || {}
  return {
    location_code: "main",
    state_code: String(normalized.state_code || ""),
    city_name: String(request?.city || ""),
    street_line1: "",
    street_line2: "",
    postal_code: String(normalized.postal_code || ""),
    timezone_name: "",
    is_primary: true,
  }
}

function normalizeGeoDraft(location){
  if(!location) return null
  return {
    location_code: String(location.location_code || "main"),
    state_code: String(location.state_code || ""),
    city_name: String(location.city_name || ""),
    street_line1: String(location.street_line1 || ""),
    street_line2: String(location.street_line2 || ""),
    postal_code: String(location.postal_code || ""),
    timezone_name: String(location.timezone_name || ""),
    is_primary: true,
  }
}

function buildDefaultForm(){
  return {
    owner_type: "salon",
    name: "",
    slug: "",
    email: "",
    phone: "",
    city: "Бишкек",
    address: "",
    description: "",
    specialization: "",
    work_mode: "independent",
    salon_slug: "",
    admin_notes: "",
  }
}

function normalizeRequestList(result){
  if(Array.isArray(result?.requests)){
    return result.requests
  }

  if(Array.isArray(result?.result?.requests)){
    return result.result.requests
  }

  return []
}

function normalizeStats(result){
  return result?.stats || result?.result || null
}

function getStatusLabel(status){
  switch(String(status || "")){
    case "validated":
      return "Проверен"
    case "approved":
      return "Одобрен"
    case "provisioning":
      return "Открывается"
    case "provisioned":
      return "Доступ создан"
    case "activated":
      return "Активирован"
    case "email_ready":
      return "Email готов"
    case "email_sent":
      return "Email отправлен"
    case "email_failed":
      return "Email ошибка"
    case "failed":
      return "Ошибка открытия"
    case "rejected":
      return "Отклонён"
    default:
      return status || "-"
  }
}

function canApprove(request){
  return String(request?.status || "") === "validated"
}

function canProvision(request){
  return String(request?.status || "") === "approved"
}

function canActivate(request){
  return String(request?.status || "") === "provisioned"
}

function canPreviewEmail(request){
  const status = String(request?.status || "")
  return status === "activated" || status === "email_ready" || status === "email_failed" || status === "email_sent"
}

function canSendEmail(request){
  const status = String(request?.status || "")
  return status === "email_ready" || status === "email_failed"
}

function canCreateRequest(precheckResult){
  return Boolean(precheckResult?.valid)
}

function getAdminOpenOwnerAuthHeaders(){
  const token = localStorage.getItem("TOTEM_AUTH_TOKEN") || ""

  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

async function activateAdminOpenOwnerRequest(requestId){
  const response = await fetch(
    `https://api.totemv.com/internal/admin/open-owner/requests/${encodeURIComponent(requestId)}/activate`,
    {
      method: "POST",
      headers: getAdminOpenOwnerAuthHeaders(),
    }
  )

  let data = null

  try{
    data = await response.json()
  }catch(e){
    data = null
  }

  if(!response.ok){
    return {
      ok: false,
      status: response.status,
      error: data?.error || `HTTP_${response.status}`,
      ...(data || {}),
    }
  }

  return data || { ok: true }
}


const mCommands = [
  ["approve","Одобрить заявку","approved","owner_opening.approved"],
  ["provision","Подготовить кабинет","provisioned","owner_opening.provisioned"],
  ["reject","Отклонить заявку","rejected","owner_opening.rejected"],
]
const mReasons = {
  READBACK_ONLY:"Попытка уже зарегистрирована. Доступна только сверка.",
  STATE_NOT_ELIGIBLE:"Текущий статус не допускает команду.",
  NOT_ADMITTED:"Нет допуска для этой заявки, команды и текущей сессии.",
  WAIT_OPERATOR:"Ожидается свежее подтверждение от ручного оператора M.",
  READY:"Core разрешает одно выполнение.",
}
function attemptedM(id,purpose,mark=false){
  try{
    const key="totem:m-attempt:"+id+":"+purpose
    const saved=window.sessionStorage.getItem(key)==="1"
    if(!saved && mark) window.sessionStorage.setItem(key,"1")
    return saved
  }catch{ return true }
}
function UsManualOpening({id}){
  const [data,setData]=useState(null)
  const [commands,setCommands]=useState(null)
  const [notice,setNotice]=useState("")
  const [reason,setReason]=useState("")
  const [busy,setBusy]=useState(false)
  const [reading,setReading]=useState(false)
  const gate=useRef(false)
  const readEpoch=useRef(0)
  const statusRequest=useRef(null)
  async function refresh(signal){
    const epoch=++readEpoch.current
    setReading(true)
    setData(null)
    try{
      const proof=await getAdminUsOpeningReadback(id,signal)
      if(epoch!==readEpoch.current || signal?.aborted) return null
      setData(proof)
      return proof
    }catch{
      return null
    }finally{
      if(epoch===readEpoch.current && !signal?.aborted) setReading(false)
    }
  }
  async function refreshCommands(){
    statusRequest.current?.abort()
    const ctl=new AbortController()
    statusRequest.current=ctl
    setCommands(null)
    try{
      const result=await getAdminUsManualCommandStatus(id,ctl.signal)
      if(!ctl.signal.aborted) setCommands(result)
    }catch{}
  }
  useEffect(()=>{
    const ctl=new AbortController()
    void refresh(ctl.signal)
    void refreshCommands()
    return ()=>{
      ctl.abort()
      statusRequest.current?.abort()
      readEpoch.current++
    }
    // Each selected US request mounts a separate keyed view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[id])
  const waiting=Boolean(commands && mCommands.some(([p])=>commands[p].reason==="WAIT_OPERATOR"))
  useEffect(()=>{
    if(!waiting || busy) return undefined
    const timer=setTimeout(()=>void refreshCommands(),1500)
    return ()=>clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[commands,waiting,busy])
  const rejection=reason.trim()
  const validReason=rejection.length>=3&&rejection.length<=500&&!/[\x00-\x1f\x7f]/.test(rejection)
  function confirmed(proof, entry){
    return proof?.request?.status===entry[2] && proof.audit.some(row=>row.event_type===entry[3])
  }
  async function reconcile(){
    const proof=await refresh()
    await refreshCommands()
    if(!proof){setNotice("Сверка недоступна. Повтор операции запрещён.");return}
    const done=mCommands.find(entry=>confirmed(proof,entry))
    setNotice(done ? "Core подтвердил: "+getStatusLabel(done[2])+"; событие аудита найдено." :
      "Новый результат не подтверждён. Сверка ничего не отправляла.")
  }
  async function run(entry){
    const [purpose]=entry
    if(gate.current || reading || !data || commands?.[purpose]?.ready!==true ||
       (purpose==="reject"&&!validReason) || attemptedM(id,purpose,true)) return
    gate.current=true
    setBusy(true)
    setNotice("")
    statusRequest.current?.abort()
    setCommands(null)
    try{
      try{await executeAdminUsManualCommand(id,purpose,rejection)}catch{}
      const proof=await refresh()
      setNotice(confirmed(proof,entry) ? "Core подтвердил: "+getStatusLabel(entry[2])+"; событие аудита найдено." :
        "Результат не подтверждён. Только сверка, без повторной отправки.")
      await refreshCommands()
    }finally{
      gate.current=false
      setBusy(false)
    }
  }
  const request=data?.request
  const release=data?.release?.contract==="us_g3_manual_activation_welcome_v1" ? data.release : null
  return <section style={styles.panel}>
    <h2 style={styles.panelTitle}>TOTEM USA · заявка #{id} · режим M</h2>
    {request ? <div style={styles.detailGrid}>
      <div><strong>Статус:</strong> {getStatusLabel(request.status)}</div>
      <div><strong>Владелец:</strong> {request.name || "—"} / {request.slug_final || "—"}</div>
      <div><strong>Контакт Odoo:</strong> {request.source_partner_id ?? "—"}</div>
      <div><strong>CRM / ревизия:</strong> {request.precheck_result_json?.odoo_source_proof?.odoo_lead_id ?? "—"} / {request.precheck_result_json?.odoo_source_proof?.source_revision ?? "—"}</div>
      <div><strong>ID кабинета:</strong> {request.created_owner_id ?? "Не создан"}</div>
      <div><strong>География:</strong> {data.geo===true ? "Локация подтверждена Core" : data.geo===false ? "Локация не подтверждена" : "Не проверена"}</div>
      <div><strong>Оплата:</strong> {release?.paid_authority_contract?.paid_evidence_verified===true ? "Core подтвердил доказательство оплаты" : "Оплата не подтверждена"}</div>
    </div> : <p>{reading ? "Чтение заявки и аудита…" : "Заявка и аудит не подтверждены. Команды заблокированы."}</p>}
    {mCommands.map(entry=>{
      const [purpose,label]=entry
      const state=commands?.[purpose]
      const locked=attemptedM(id,purpose)
      return <div key={purpose} style={styles.buttonRow}>
        <button type="button" style={styles.secondaryButton}
          disabled={!data||busy||reading||locked||state?.ready!==true||(purpose==="reject"&&!validReason)}
          onClick={()=>void run(entry)}>{label}</button>
        <span>{mReasons[locked?"READBACK_ONLY":state?.reason]||"Доступность не подтверждена."}</span>
        {purpose==="reject" && state?.ready && !locked ? <input aria-label="Причина отклонения"
          value={reason} maxLength={500} onChange={event=>setReason(event.target.value)} /> : null}
      </div>
    })}
    <div style={styles.buttonRow}>
      <button type="button" style={styles.secondaryButton} disabled={busy||reading} onClick={()=>void reconcile()}>Сверить заявку и аудит</button>
      <button type="button" style={styles.secondaryButton} disabled={busy||reading||!request||request.owner_type!=="salon"||!["provisioned","activated"].includes(request.status)} onClick={()=>void reconcile()}>Проверить географию</button>
      <button type="button" style={styles.secondaryButton} disabled={busy||reading||!request} onClick={()=>void reconcile()}>Проверить состояние оплаты</button>
    </div>
    <p style={styles.inlineWarning}>Оплата, активация и рассылки не запускаются из режима M.</p>
    {notice?<p role="status">{notice}</p>:null}
    {data?.audit?.length ? <ul>{data.audit.map((event,index)=><li key={event.id??index}>{formatDateTime(event.created_at,"US")} · {event.event_type}</li>)}</ul> : null}
  </section>
}

function UsManualOpeningQueue(){
  const [rows,setRows]=useState([])
  const [page,setPage]=useState([null])
  const [next,setNext]=useState(null)
  const [selected,setSelected]=useState("")
  const [state,setState]=useState("loading")
  useEffect(()=>{
    const ctl=new AbortController()
    setState("loading")
    setNext(null)
    setRows([])
    listAdminUsOpeningQueue({cursor:page.at(-1),signal:ctl.signal}).then(result=>{
      if(ctl.signal.aborted) return
      setRows(result.requests)
      setNext(result.nextCursor)
      setState("loaded")
    }).catch(()=>{if(!ctl.signal.aborted) setState("error")})
    return ()=>ctl.abort()
  },[page])
  return <>
    {state==="loading"?<p>Чтение очереди US…</p>:null}
    {state==="error"?<p role="alert">Core не подтвердил очередь US. <button type="button" onClick={()=>setPage([...page])}>Обновить</button></p>:null}
    {state==="loaded"&&!rows.length?<p>Нет заявок US на этой странице.</p>:null}
    <div style={styles.requestsList}>{rows.map(row=><button type="button" key={row.id} style={styles.requestCard}
      onClick={()=>setSelected(String(row.id))}>#{row.id} · {row.name||"—"} · {getStatusLabel(row.status)}</button>)}</div>
    <div style={styles.buttonRow}>
      <button type="button" disabled={page.length<2||state==="loading"} onClick={()=>{setSelected("");setPage(page.slice(0,-1))}}>Назад</button>
      <button type="button" disabled={!next||state!=="loaded"} onClick={()=>{setSelected("");setPage([...page,next])}}>Далее</button>
    </div>
    {selected?<UsManualOpening key={selected} id={selected}/>:null}
  </>
}

export default function AdminOpenOwnerPage(){
  const [showUsManual,setShowUsManual]=useState(false)
  const [form, setForm] = useState(buildDefaultForm)
  const [stats, setStats] = useState(null)
  const [requests, setRequests] = useState([])
  const [selectedRequestId, setSelectedRequestId] = useState("")
  const [selectedRequest, setSelectedRequest] = useState(null)

  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  const [precheckResult, setPrecheckResult] = useState(null)
  const [emailPreview, setEmailPreview] = useState(null)
  const [audit, setAudit] = useState(null)
  const [auditLoading, setAuditLoading] = useState(false)

  const [marketCatalog, setMarketCatalog] = useState([])
  const [marketCatalogError, setMarketCatalogError] = useState("")
  const [marketCatalogLoading, setMarketCatalogLoading] = useState(true)
  const [geoCatalog, setGeoCatalog] = useState(null)
  const [geoCatalogError, setGeoCatalogError] = useState("")
  const [geoCatalogLoading, setGeoCatalogLoading] = useState(false)
  const [geoDraft, setGeoDraft] = useState(blankUsGeoDraft)
  const [geoReadback, setGeoReadback] = useState(null)
  const [geoSubmitting, setGeoSubmitting] = useState(false)
  const [requestDetailLoading, setRequestDetailLoading] = useState(false)
  const [selectedDetailVerified, setSelectedDetailVerified] = useState(false)
  const formEpoch = useRef(0)
  const precheckSignature = useRef("")
  const selectionEpoch = useRef(0)

  const formMarket = form.market_code === "US" ? "US" : "KG"
  const usCatalogRecord = marketCatalog.find(item => item.market_code === "US")
  const usOwnerEnabled = usCatalogRecord?.owner_activation_enabled === true &&
    usCatalogRecord?.admin_operation_enabled === true &&
    usCatalogRecord?.currency_code === "USD"
  const requestMarket = requestMarketCode(selectedRequest)
  const selectedUsReady = requestMarket !== "US" ||
    (usOwnerEnabled && selectedDetailVerified && !requestDetailLoading)
  const selectedMutationsAllowed = canMutateOwnerRequest(selectedRequest, marketCatalog) &&
    selectedUsReady

  async function loadMarketCatalog(){
    try {
      setMarketCatalogLoading(true)
      setMarketCatalogError("")
      const result = await getAdminMarketCatalog()
      if(!result.ok) throw new Error(result.error || "ADMIN_MARKETS_UNAVAILABLE")
      const actual = result.markets.filter(item => ["KG", "US", "KZ"].includes(item.market_code))
      if(!actual.some(item => item.market_code === "KG" && item.admin_operation_enabled === true)){
        throw new Error("KG_ADMIN_MARKET_NOT_READY")
      }
      setMarketCatalog(actual)
    }catch(e){
      // Do not break the old KG workflow if the additive catalog is unavailable.
      // For US this is intentionally fail-closed.
      setMarketCatalog([])
      setMarketCatalogError(e?.message || "ADMIN_MARKETS_UNAVAILABLE")
    }finally{
      setMarketCatalogLoading(false)
    }
  }

  useEffect(() => {
    loadMarketCatalog()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if(form.market_code !== "US" && requestMarket !== "US") return undefined
    let active = true
    async function readCatalog(){
      setGeoCatalogLoading(true)
      setGeoCatalogError("")
      try {
        const result = await getAdminUsGeoCatalog()
        if(!result.ok) throw new Error(result.error || "US_GEO_CATALOG_UNAVAILABLE")
        if(active) setGeoCatalog({ states:result.states, timezones:result.timezones })
      }catch(e){
        if(active){setGeoCatalog(null);setGeoCatalogError(e?.message || "US_GEO_CATALOG_UNAVAILABLE")}
      }finally{
        if(active) setGeoCatalogLoading(false)
      }
    }
    readCatalog()
    return () => {active=false}
  }, [form.market_code, requestMarket])

  async function loadSelectedRequest(requestId){
    const safeId = String(requestId || "").trim()
    if(!safeId) return
    const epoch = ++selectionEpoch.current
    setRequestDetailLoading(true)
    setSelectedDetailVerified(false)
    setGeoReadback(null)
    setGeoDraft(blankUsGeoDraft())
    try{
      const result = await getAdminOpenOwnerRequest(safeId)
      if(epoch !== selectionEpoch.current) return
      if(!result.ok || !result.request || String(result.request.id) !== safeId){
        throw new Error(result.error || "OWNER_OPENING_DETAIL_READ_FAILED")
      }
      const detail = result.request
      const market = requestMarketCode(detail)
      setSelectedRequest(detail)
      setSelectedDetailVerified(true)
      setGeoDraft(blankUsGeoDraft(detail))
      if(market === "US" && detail.owner_type === "salon" &&
         ["provisioned", "activated", "email_ready", "email_sent", "email_failed"].includes(detail.status)){
        const location = await getAdminUsPrimaryLocation(safeId)
        if(epoch !== selectionEpoch.current) return
        if(!location.ok) throw new Error(location.error || "US_PRIMARY_LOCATION_READ_FAILED")
        const primary = location.locations.find(item => item.is_primary === true)
        if(primary) setGeoDraft(normalizeGeoDraft(primary))
        setGeoReadback(location)
      }
    }catch(e){
      if(epoch === selectionEpoch.current){
        setError(e?.message || "OWNER_OPENING_DETAIL_READ_FAILED")
        setSelectedDetailVerified(false)
        setGeoReadback(null)
      }
    }finally{
      if(epoch === selectionEpoch.current) setRequestDetailLoading(false)
    }
  }

  async function loadData(){
    try{
      setLoading(true)
      setError("")

      const [statsResult, listResult] = await Promise.all([
        getAdminOpenOwnerStats(),
        listAdminOpenOwnerRequests({ limit: 100 }),
      ])

      if(!statsResult.ok){
        throw new Error(statsResult.error || "STATS_LOAD_FAILED")
      }

      if(!listResult.ok){
        throw new Error(listResult.error || "REQUESTS_LOAD_FAILED")
      }

      const nextStats = normalizeStats(statsResult)
      const nextRequests = normalizeRequestList(listResult)

      setStats(nextStats)
      setRequests(nextRequests)

      // Keep the separately verified detail/readback; list cards are partial DTOs.
      // A selected item may also be outside the most recent 100 rows.
    }catch(e){
      setStats(null)
      setRequests([])
      setError(e?.message || "LOAD_FAILED")
    }finally{
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])


  function updateFormField(name, value){
    formEpoch.current += 1
    precheckSignature.current = ""
    setPrecheckResult(null)
    setEmailPreview(null)
    setNotice("")
    setForm((current) => {
      if(name === "market_code"){
        // A switch of jurisdiction never reuses a KG phone, address, or owner.
        const fresh=buildDefaultForm()
        fresh.owner_type=current.owner_type
        if(value === "US"){
          return {
            ...fresh,market_code:"US",phone:"",city:"",address:"",
            state_code:"",postal_code:"",
            work_mode:current.owner_type === "master" ? "attached_to_salon" : "independent",
          }
        }
        return fresh // KG retains the original blank market field contract.
      }
      const next={...current,[name]:value}
      if(name === "owner_type"){
        next.work_mode = value === "master" && current.market_code === "US"
          ? "attached_to_salon" : "independent"
        next.salon_slug = ""
        if(value === "master"){
          next.state_code = ""
          next.postal_code = ""
        }
      }
      return next
    })
  }


  async function runPrecheck(){
    if(formMarket === "US" && (!usOwnerEnabled || marketCatalogLoading)){
      setError("US_ADMIN_ACTIVATION_HOLD")
      return
    }
    const epoch=formEpoch.current
    try{
      setActionLoading(true)
      setError("")
      setNotice("")
      setPrecheckResult(null)
      precheckSignature.current = ""

      const result=await precheckAdminOpenOwner(form)
      if(epoch !== formEpoch.current) return
      if(!result.ok) throw new Error(result.error || "PRECHECK_FAILED")

      const checked=result.result || result
      setPrecheckResult(checked)
      if(checked.valid) precheckSignature.current=JSON.stringify(form)
      setNotice(checked.valid ? "Проверка пройдена" : "Проверка не пройдена")
    }catch(e){
      if(epoch === formEpoch.current) setError(e?.message || "PRECHECK_FAILED")
    }finally{
      setActionLoading(false)
    }
  }

  async function createRequest(){
    if(!precheckResult?.valid || precheckSignature.current !== JSON.stringify(form)){
      setError("RECHECK_REQUIRED_AFTER_FORM_CHANGE")
      return
    }
    if(formMarket === "US" && !usOwnerEnabled){
      setError("US_ADMIN_ACTIVATION_HOLD")
      return
    }
    try{
      setActionLoading(true)
      setError("")
      setNotice("")

      const result = await createAdminOpenOwnerRequest(form)

      if(!result.ok){
        throw new Error(result.error || "CREATE_REQUEST_FAILED")
      }

      setNotice(`Заявка создана: ${result.request?.id || "-"}`)
      setSelectedRequestId(String(result.request?.id || ""))
      setSelectedRequest(result.request || null)
      setPrecheckResult(null)
      setEmailPreview(null)
      setAudit(null)
      formEpoch.current += 1
      precheckSignature.current = ""
      setForm(buildDefaultForm())

      await loadData()
      if(result.request?.id) await loadSelectedRequest(result.request.id)
    }catch(e){
      setError(e?.message || "CREATE_REQUEST_FAILED")
    }finally{
      setActionLoading(false)
    }
  }

  async function runRequestAction(actionName, handler){
    if(!selectedRequest?.id){
      setError("REQUEST_NOT_SELECTED")
      return
    }

    if(!selectedMutationsAllowed || requestMarket === "KZ" || requestMarket === "US"){
      setError("OWNER_MARKET_NOT_READY")
      return
    }
    try{
      setActionLoading(true)
      setError("")
      setNotice("")

      const result = await handler(selectedRequest.id)

      if(!result.ok){
        throw new Error(result.error || `${actionName}: ошибка`)
      }

      setSelectedRequest(result.request || selectedRequest)
      setNotice(`${actionName}: выполнено`)
      await loadData()
      await loadSelectedRequest(selectedRequest.id)
    }catch(e){
      setError(e?.message || `${actionName}: ошибка`)
    }finally{
      setActionLoading(false)
    }
  }

  async function runEmailPreview(){
    if(!selectedRequest?.id){
      setError("REQUEST_NOT_SELECTED")
      return
    }

    if(!selectedMutationsAllowed){
      setError("OWNER_MARKET_NOT_READY")
      return
    }
    try{
      setActionLoading(true)
      setError("")
      setNotice("")
      setEmailPreview(null)

      const result = await previewAdminOpenOwnerEmail(selectedRequest.id)

      if(!result.ok){
        throw new Error(result.error || "EMAIL_PREVIEW_FAILED")
      }

      setSelectedRequest(result.request || selectedRequest)
      setEmailPreview(result.preview || null)
      setNotice("Предпросмотр email готов")
      await loadData()
      await loadSelectedRequest(selectedRequest.id)
    }catch(e){
      setError(e?.message || "EMAIL_PREVIEW_FAILED")
    }finally{
      setActionLoading(false)
    }
  }

  async function runActivate(){
    if(requestMarket === "US" && selectedRequest?.owner_type === "salon" &&
       geoReadback?.location_ready !== true){
      setError("US_PRIMARY_LOCATION_NOT_READY")
      return
    }
    await runRequestAction("Активация", activateAdminOpenOwnerRequest)
  }

  async function runSendEmail(){
    await runRequestAction("Отправка email", sendAdminOpenOwnerEmail)
  }

  async function loadAudit(requestId = selectedRequest?.id){
    const safeId = String(requestId || "").trim()

    if(!safeId){
      setError("REQUEST_NOT_SELECTED")
      return
    }

    try{
      setAuditLoading(true)
      setError("")
      setAudit(null)

      const result = await getAdminOpenOwnerAudit(safeId)

      if(!result.ok){
        throw new Error(result.error || "AUDIT_LOAD_FAILED")
      }

      setAudit(result)
      setNotice("Аудит загружен")
    }catch(e){
      setAudit(null)
      setError(e?.message || "AUDIT_LOAD_FAILED")
    }finally{
      setAuditLoading(false)
    }
  }


  function selectRequest(request){
    selectionEpoch.current += 1
    setSelectedRequestId(String(request?.id || ""))
    setSelectedRequest(request || null)
    setSelectedDetailVerified(false)
    setGeoReadback(null)
    setGeoDraft(blankUsGeoDraft())
    setEmailPreview(null)
    setAudit(null)
    setNotice("")
    setError("")
    if(request?.id) loadSelectedRequest(request.id)
  }

  function updateGeoField(name,value){
    setGeoDraft(current => ({...current,[name]:value}))
    setNotice("")
  }

  async function runPrepareUsLocation(){
    if(!selectedRequest?.id || requestMarket !== "US" ||
       selectedRequest.owner_type !== "salon" ||
       selectedRequest.status !== "provisioned" ||
       !selectedMutationsAllowed || !geoCatalog ||
       geoReadback?.can_prepare !== true || geoReadback?.location_ready === true){
      setError("US_PRIMARY_LOCATION_NOT_AVAILABLE")
      return
    }
    if(!geoCatalog.states.some(item=>item.code===geoDraft.state_code) ||
       !geoCatalog.timezones.includes(geoDraft.timezone_name) ||
       !geoDraft.street_line1.trim() || !geoDraft.city_name.trim() ||
       !geoDraft.postal_code.trim() || !geoDraft.location_code.trim()){
      setError("US_PRIMARY_LOCATION_FIELDS_REQUIRED")
      return
    }
    try{
      setGeoSubmitting(true)
      setError("")
      setNotice("")
      const result=await prepareAdminUsPrimaryLocation(selectedRequest.id,{
        ...geoDraft,is_primary:true,
      })
      if(!result.ok) throw new Error(result.error || "US_PRIMARY_LOCATION_PREPARE_FAILED")
      const readback=await getAdminUsPrimaryLocation(selectedRequest.id)
      if(!readback.ok || readback.location_ready !== true){
        throw new Error(readback.error || "US_PRIMARY_LOCATION_NOT_READY")
      }
      setGeoReadback(readback)
      setNotice(result.idempotent ? "Филиал уже подтверждён" :
        "Геопроверка филиала подтверждена на сервере")
      await loadAudit(selectedRequest.id)
    }catch(e){
      setError(e?.message || "US_PRIMARY_LOCATION_PREPARE_FAILED")
    }finally{
      setGeoSubmitting(false)
    }
  }

  const visibleStats = useMemo(() => {
    return {
      total: stats?.total ?? requests.length,
      byStatus: stats?.counts?.by_status || {},
      byOwnerType: stats?.counts?.by_owner_type || {},
      byEmailStatus: stats?.counts?.by_email_status || {},
      provision: stats?.counts?.provision || {},
      errors: stats?.counts?.errors || {},
    }
  }, [stats, requests.length])

  const sortedRequests = useMemo(() => {
    return [...requests].sort((a, b) => Number(b.id || 0) - Number(a.id || 0))
  }, [requests])

  if(loading){
    return <div style={{ padding: 20 }}>Загрузка...</div>
  }

  if(error === "NO_AUTH" || error === "HTTP_401" || error === "HTTP_403"){
    return (
      <div style={{ padding: 20 }}>
        <AdminNavigation />
        <div>Требуется вход администратора</div>
        <a href="#/admin/login?returnTo=/admin/open-owner">Войти как администратор</a>
      </div>
    )
  }

  return (
    <div style={{ padding: 20 }}>
      <AdminNavigation />

      <h1 style={{ margin: "0 0 16px" }}>Открытие владельца</h1>
      <div style={styles.marketNotice}>
        <strong>Рынки регистрации:</strong> KG — действующий; US — отдельный контур;
        KZ — неактивен. Рынок записи определяется сервером, не номером телефона.
        {marketCatalogError ? <div style={styles.inlineWarning}>
          Не удалось получить каталог рынков: {marketCatalogError}. Открытие US заблокировано; прежний KG-контур доступен.
        </div> : null}
      </div>

      {error ? <div style={styles.errorBox}>Ошибка: {error}</div> : null}
      {notice ? <div style={styles.noticeBox}>{notice}</div> : null}

      <div style={styles.statsGrid}>
        <div style={styles.statCard}>
          <div style={styles.statLabel}>Заявки</div>
          <div style={styles.statValue}>{visibleStats.total}</div>
        </div>

        <div style={styles.statCard}>
          <div style={styles.statLabel}>Доступ создан</div>
          <div style={styles.statValue}>{visibleStats.provision?.provisioned ?? 0}</div>
        </div>

        <div style={styles.statCard}>
          <div style={styles.statLabel}>Email отправлены</div>
          <div style={styles.statValue}>{visibleStats.byEmailStatus?.sent ?? 0}</div>
        </div>

        <div style={styles.statCard}>
          <div style={styles.statLabel}>Ошибки</div>
          <div style={styles.statValue}>
            {(Number(visibleStats.errors?.provision_failed || 0) + Number(visibleStats.errors?.email_failed || 0))}
          </div>
        </div>
      </div>

      <div style={styles.layoutGrid}>
        <section style={styles.panel}>
          <h2 style={styles.panelTitle}>Новый салон / мастер</h2>

          <div style={styles.formGrid}>
            <label style={styles.label}>
              Рынок (ручной выбор)
              <select
                value={formMarket}
                onChange={(event) => updateFormField("market_code", event.target.value)}
                disabled={actionLoading}
                style={styles.input}
              >
                <option value="KG">Кыргызстан · KG</option>
                <option value="US">США · US {usOwnerEnabled ? "· готов к ручной активации" : "· HOLD"}</option>
                <option value="KZ" disabled>Казахстан · KZ · неактивен</option>
              </select>
            </label>
            <div style={{...styles.label, justifyContent:"center"}}>
              <strong>Валюта: {formMarket === "US" ? "USD" : "KGS"}</strong>
              {formMarket === "US"
                ? <span style={styles.inlineWarning}>
                    {marketCatalogLoading ? "Проверяется разрешение US…"
                      : usOwnerEnabled ? "Разрешённый сервером US-контур"
                      : "US АКТИВАЦИЯ ВЫКЛЮЧЕНА. Записи не создаются до серверного разрешения."}
                  </span>
                : <span style={styles.helperText}>Исторический порядок регистрации KG сохранён.</span>}
            </div>
            <label style={styles.label}>
              Тип
              <select
                value={form.owner_type}
                onChange={(event) => updateFormField("owner_type", event.target.value)}
                style={styles.input}
              >
                <option value="salon">Салон</option>
                <option value="master">Мастер</option>
              </select>
            </label>

            <label style={styles.label}>
              Название / имя
              <input
                value={form.name}
                onChange={(event) => updateFormField("name", event.target.value)}
                placeholder="Например: Bella Salon"
                style={styles.input}
              />
            </label>

            <label style={styles.label}>
              Слаг
              <input
                value={form.slug}
                onChange={(event) => updateFormField("slug", event.target.value)}
                placeholder="bella-salon"
                style={styles.input}
              />
            </label>

            <label style={styles.label}>
              Email
              <input
                value={form.email}
                onChange={(event) => updateFormField("email", event.target.value)}
                placeholder="owner@example.com"
                style={styles.input}
              />
            </label>

            <label style={styles.label}>
              Телефон
              <input
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={form.phone}
                onChange={(event) => updateFormField("phone", event.target.value)}
                placeholder={formMarket === "US" ? "+1 212 555 0100" : "+7 925 608 20 00 / +996 555 123 456"}
                style={styles.input}
              />
            </label>

            <label style={styles.label}>
              Город
              <input
                value={form.city}
                onChange={(event) => updateFormField("city", event.target.value)}
                placeholder={formMarket === "US" ? "Город в США" : "Бишкек"}
                style={styles.input}
              />
            </label>

            {formMarket === "US" && form.owner_type === "salon" ? (
              <>
                <label style={styles.label}>
                  Штат США / DC
                  <select
                    value={form.state_code || ""}
                    onChange={(event) => updateFormField("state_code", event.target.value)}
                    style={styles.input}
                    disabled={!geoCatalog}
                  >
                    <option value="">Выберите штат</option>
                    {(geoCatalog?.states || []).map((state) => (
                      <option key={state.code} value={state.code}>
                        {state.name_en} ({state.code})
                      </option>
                    ))}
                  </select>
                </label>
                <label style={styles.label}>
                  ZIP / ZIP+4
                  <input
                    inputMode="numeric"
                    value={form.postal_code || ""}
                    onChange={(event) => updateFormField("postal_code", event.target.value)}
                    placeholder="5 цифр или ZIP+4"
                    style={styles.input}
                  />
                </label>
              </>
            ) : null}

                        <label style={styles.label}>
              Адрес
              <input
                value={form.address}
                onChange={(event) => updateFormField("address", event.target.value)}
                placeholder={formMarket === "US" ? "Адрес для сведений заявки (геопроверка после создания доступа)" : "Адрес"}
                style={styles.input}
              />
            </label>

            <label style={styles.label}>
              Описание
              <input
                value={form.description}
                onChange={(event) => updateFormField("description", event.target.value)}
                placeholder="Краткое описание"
                style={styles.input}
              />
            </label>

            {form.owner_type === "master" ? (
              <>
                <label style={styles.label}>
                  Режим мастера
                  <select
                    value={form.work_mode}
                    onChange={(event) => updateFormField("work_mode", event.target.value)}
                    style={styles.input}
                  >
                    {formMarket !== "US" ? <option value="independent">Независимый мастер</option> : null}
                    <option value="attached_to_salon">Прикрепить к действующему салону</option>
                  </select>
                </label>

                {form.work_mode === "attached_to_salon" ? (
                  <label style={styles.label}>
                    Слаг салона
                    <input
                      value={form.salon_slug}
                      onChange={(event) => updateFormField("salon_slug", event.target.value)}
                      placeholder={formMarket === "US" ? "Слаг действующего US-салона" : "Слаг салона"}
                      style={styles.input}
                    />
                  </label>
                ) : null}
              </>
            ) : null}

            <label style={{ ...styles.label, gridColumn: "1 / -1" }}>
              Заметка администратора
              <textarea
                value={form.admin_notes}
                onChange={(event) => updateFormField("admin_notes", event.target.value)}
                placeholder="Внутренняя заметка"
                style={{ ...styles.input, minHeight: 84, resize: "vertical" }}
              />
            </label>
          </div>

          <div style={styles.buttonRow}>
            <button type="button" onClick={runPrecheck} disabled={actionLoading || (formMarket === "US" && !usOwnerEnabled)} style={styles.secondaryButton}>
              Проверить
            </button>

            <button type="button" onClick={createRequest} disabled={actionLoading || !canCreateRequest(precheckResult) || precheckSignature.current !== JSON.stringify(form) || (formMarket === "US" && !usOwnerEnabled)} style={styles.primaryButton}>
              Создать заявку
            </button>

            <button type="button" onClick={loadData} disabled={actionLoading} style={styles.secondaryButton}>
              Обновить
            </button>
          </div>

          {formMarket === "US" ? (
            <div style={styles.helperText}>
              {geoCatalogLoading ? "Загружаются официальные штаты и IANA-зоны…"
                : geoCatalogError ? "US геокаталог недоступен: " + geoCatalogError
                : "Адрес и IANA-пояс первичного US-филиала подтверждаются отдельно после создания доступа. Без геопроверки активация невозможна."}
            </div>
          ) : null}

          {precheckResult ? (
            <div style={styles.resultBox}>
              <h3 style={styles.smallTitle}>Результат проверки</h3>
              <div><strong>Действителен:</strong> {String(Boolean(precheckResult.valid))}</div>
              <div><strong>Ошибки:</strong> {renderOpenOwnerErrors(precheckResult.errors || [])}</div>
              <div><strong>Нормализовано:</strong> {stringifyValue(precheckResult.normalized)}</div>
            </div>
          ) : null}
        </section>

        <section style={styles.panel}>
          <h2 style={styles.panelTitle}>Заявки</h2>
          <button type="button" style={styles.secondaryButton} aria-expanded={showUsManual}
            onClick={()=>setShowUsManual(value=>!value)}>{showUsManual?"Общий список заявок":"Очередь TOTEM USA · режим M"}</button>
          {showUsManual ? <UsManualOpeningQueue/> : <>
          <p style={styles.helperText}>Показаны последние 100 заявок без скрытой фильтрации. Непривязанные заявки отмечены отдельно; KG им не присваивается автоматически.</p>

          {sortedRequests.length === 0 ? (
            <div>Заявок нет</div>
          ) : (
            <div style={styles.requestsList}>
              {sortedRequests.map((request) => (
                <button
                  key={request.id}
                  type="button"
                  onClick={() => selectRequest(request)}
                  style={{
                    ...styles.requestCard,
                    borderColor: String(selectedRequestId) === String(request.id) ? "#111827" : "#e5e7eb",
                  }}
                >
                  <div><strong>#{request.id}</strong> {request.name || "-"}</div>
                  <div style={styles.marketBadge}>{ADMIN_MARKET_LABELS[requestMarketCode(request)]}</div>
                  <div>{request.owner_type || "-"} / {request.slug_final || request.slug_requested || "-"}</div>
                  <div>{getStatusLabel(request.status)} / email: {request.email_status || "-"}</div>
                  <div>{formatDateTime(request.created_at)}</div>
                </button>
              ))}
            </div>
          )}
          </>}
        </section>
      </div>

      {!showUsManual && selectedRequest ? (
        <section style={styles.panel}>
          <h2 style={styles.panelTitle}>Выбранная заявка #{selectedRequest.id}</h2>
          <div style={styles.marketBadge}>
            Рынок заявки: {ADMIN_MARKET_LABELS[requestMarket]}
            {requestMarket === "US" ? " · USD" : ""}
          </div>
          {requestDetailLoading ? <p style={styles.helperText}>Проверяется карточка заявки и привязка рынка…</p> : null}
          {requestMarket === "US" && !selectedMutationsAllowed ? (
            <div style={styles.inlineWarning}>
              US-действия запрещены, пока Backend не подтвердил рынок, карточку и разрешение активации.
            </div>
          ) : null}

          <div style={styles.detailGrid}>
            <div><strong>Статус:</strong> {selectedRequest.status || "-"}</div>
            <div><strong>Статус email:</strong> {selectedRequest.email_status || "-"}</div>
            {requestMarket === "US" && selectedRequest.owner_type === "salon" ? (
              <>
                <div><strong>Штат:</strong> {selectedRequest.precheck_result_json?.normalized?.state_code || "-"}</div>
                <div><strong>ZIP:</strong> {selectedRequest.precheck_result_json?.normalized?.postal_code || "-"}</div>
                <div><strong>Филиал:</strong> {geoReadback?.location_ready ? "Подтверждён" : "Ожидает подтверждения"}</div>
              </>
            ) : null}
            {requestMarket === "US" && selectedRequest.owner_type === "master" ?
              <div><strong>US-салон:</strong> {selectedRequest.salon_slug || "-"}</div> : null}
            <div><strong>Тип:</strong> {selectedRequest.owner_type || "-"}</div>
            <div><strong>Слаг:</strong> {selectedRequest.slug_final || "-"}</div>
            <div><strong>email:</strong> {selectedRequest.email || "-"}</div>
            <div><strong>Телефон:</strong> {selectedRequest.phone_normalized || selectedRequest.phone_raw || "-"}</div>
            <div><strong>ID владельца:</strong> {selectedRequest.created_owner_id || "-"}</div>
            <div><strong>ID пользователя:</strong> {selectedRequest.created_auth_user_id || "-"}</div>
            <div><strong>ID сообщения:</strong> {selectedRequest.message_id || "-"}</div>
            <div><strong>Создано:</strong> {formatDateTime(selectedRequest.created_at)}</div>
          </div>

          <div style={styles.buttonRow}>
            <button
              type="button"
              onClick={() => runRequestAction("Одобрение", approveAdminOpenOwnerRequest)}
              disabled={actionLoading || requestMarket === "US" || !canApprove(selectedRequest) || !selectedMutationsAllowed}
              style={styles.primaryButton}
            >
              Одобрить
            </button>

            <button
              type="button"
              onClick={() => runRequestAction("Создание доступа", provisionAdminOpenOwnerRequest)}
              disabled={actionLoading || requestMarket === "US" || !canProvision(selectedRequest) || !selectedMutationsAllowed}
              style={styles.primaryButton}
            >
              Создать доступ
            </button>

            <button
              type="button"
              onClick={runActivate}
              disabled={actionLoading || !canActivate(selectedRequest) || !selectedMutationsAllowed || (requestMarket === "US" && selectedRequest.owner_type === "salon" && geoReadback?.location_ready !== true)}
              style={styles.primaryButton}
            >
              Активировать
            </button>

            <button
              type="button"
              onClick={runEmailPreview}
              disabled={actionLoading || !canPreviewEmail(selectedRequest) || !selectedMutationsAllowed}
              style={styles.secondaryButton}
            >
              Предпросмотр email
            </button>

            <button
              type="button"
              onClick={runSendEmail}
              disabled={actionLoading || !canSendEmail(selectedRequest) || !selectedMutationsAllowed}
              style={styles.secondaryButton}
            >
              Отправить email
            </button>

            <button
              type="button"
              onClick={() => loadAudit(selectedRequest.id)}
              disabled={auditLoading}
              style={styles.secondaryButton}
            >
              Аудит
            </button>
          </div>

          {requestMarket === "US" && selectedRequest.owner_type === "salon" &&
           ["provisioned","activated","email_ready","email_sent","email_failed"].includes(selectedRequest.status) ? (
            <div style={styles.resultBox}>
              <h3 style={styles.smallTitle}>Первичный филиал США — обязательная геопроверка</h3>
              <div><strong>Готовность:</strong> {geoReadback?.location_ready === true
                ? "VERIFIED / ENABLED / PRIMARY"
                : requestDetailLoading ? "Проверяется…"
                : "NOT_READY — активация салона запрещена"}</div>
              {geoReadback?.locations?.length ? (
                <div style={styles.helperText}>
                  Существующих филиалов: {geoReadback.locations.length}.
                  {geoReadback.locations.filter(item => item.enabled === true).length} включено.
                  {geoReadback.locations.find(item => item.is_primary)?.timezone_name
                    ? " Подтверждённый IANA-пояс: " +
                      geoReadback.locations.find(item => item.is_primary).timezone_name
                    : ""}
                </div>
              ) : null}
              {selectedRequest.status === "provisioned" && geoReadback?.location_ready !== true ? (
                <>
                  <p style={styles.helperText}>
                    Вводится только адрес существующего настоящего US-салона.
                    Данные сверяются с Census и IANA на сервере, без создания тестовых салонов.
                  </p>
                  <div style={styles.formGrid}>
                    <label style={styles.label}>
                      Код первичного филиала
                      <input
                        value={geoDraft.location_code}
                        onChange={(event) => updateGeoField("location_code", event.target.value)}
                        placeholder="main"
                        style={styles.input}
                        disabled={geoSubmitting || !selectedMutationsAllowed}
                      />
                    </label>
                    <label style={styles.label}>
                      Штат (из подтверждённой заявки)
                      <input readOnly value={geoDraft.state_code} style={styles.readonlyInput} />
                    </label>
                    <label style={styles.label}>
                      Город (из подтверждённой заявки)
                      <input readOnly value={geoDraft.city_name} style={styles.readonlyInput} />
                    </label>
                    <label style={styles.label}>
                      ZIP (из подтверждённой заявки)
                      <input readOnly value={geoDraft.postal_code} style={styles.readonlyInput} />
                    </label>
                    <label style={styles.label}>
                      Улица и номер дома
                      <input
                        value={geoDraft.street_line1}
                        onChange={(event) => updateGeoField("street_line1", event.target.value)}
                        placeholder="Фактическая улица и номер"
                        style={styles.input}
                        disabled={geoSubmitting || !selectedMutationsAllowed}
                      />
                    </label>
                    <label style={styles.label}>
                      Адрес, строка 2 (необязательно)
                      <input
                        value={geoDraft.street_line2}
                        onChange={(event) => updateGeoField("street_line2", event.target.value)}
                        placeholder="Помещение, этаж, офис"
                        style={styles.input}
                        disabled={geoSubmitting || !selectedMutationsAllowed}
                      />
                    </label>
                    <label style={styles.label}>
                      Часовой пояс IANA конкретного филиала
                      <select
                        value={geoDraft.timezone_name}
                        onChange={(event) => updateGeoField("timezone_name", event.target.value)}
                        style={styles.input}
                        disabled={!geoCatalog || geoSubmitting || !selectedMutationsAllowed}
                      >
                        <option value="">Выберите подтверждённый пояс</option>
                        {(geoCatalog?.timezones || []).map(zone =>
                          <option key={zone} value={zone}>{zone}</option>
                        )}
                      </select>
                    </label>
                    <div style={styles.helperText}>UTC не является часовым поясом US-филиала.
                      Без подтверждения адреса кнопка активации останется заблокированной.</div>
                  </div>
                  <div style={styles.buttonRow}>
                    <button
                      type="button"
                      onClick={runPrepareUsLocation}
                      disabled={geoSubmitting || actionLoading || !geoCatalog ||
                        !selectedMutationsAllowed || geoReadback?.can_prepare !== true}
                      style={styles.primaryButton}
                    >
                      {geoSubmitting ? "Проверяется адрес…" : "Подтвердить реальный US-филиал"}
                    </button>
                  </div>
                  {!selectedMutationsAllowed ? <p style={styles.inlineWarning}>
                    Функция отключена до серверного разрешения. Форма доступна для просмотра.
                  </p> : null}
                </>
              ) : null}
            </div>
          ) : null}

          {emailPreview ? (
            <div style={styles.resultBox}>
              <h3 style={styles.smallTitle}>Предпросмотр email</h3>
              <div><strong>Кому:</strong> {emailPreview.to || "-"}</div>
              <div><strong>Тема:</strong> {emailPreview.subject || "-"}</div>
              <pre style={styles.pre}>{emailPreview.text || "-"}</pre>
            </div>
          ) : null}
        </section>
      ) : null}

      {audit ? (
        <section style={styles.panel}>
          <h2 style={styles.panelTitle}>Аудит заявки #{audit.request_id}</h2>

          <div style={styles.statsGrid}>
            <div style={styles.statCard}>
              <div style={styles.statLabel}>События</div>
              <div style={styles.statValue}>{audit.audit_events.length}</div>
            </div>

            <div style={styles.statCard}>
              <div style={styles.statLabel}>Сообщения</div>
              <div style={styles.statValue}>{audit.messages.length}</div>
            </div>

            <div style={styles.statCard}>
              <div style={styles.statLabel}>Трассировки</div>
              <div style={styles.statValue}>{audit.traces.length}</div>
            </div>
          </div>

          <div style={styles.auditGrid}>
            <div>
              <h3 style={styles.smallTitle}>События аудита</h3>
              {audit.audit_events.length === 0 ? <div>Пусто</div> : audit.audit_events.map((item) => (
                <div key={item.id} style={styles.auditCard}>
                  <div><strong>{item.event_type || "-"}</strong></div>
                  <div>{formatDateTime(item.created_at)}</div>
                  <div>{stringifyValue(item.data)}</div>
                </div>
              ))}
            </div>

            <div>
              <h3 style={styles.smallTitle}>Сообщения</h3>
              {audit.messages.length === 0 ? <div>Пусто</div> : audit.messages.map((item) => (
                <div key={item.id} style={styles.auditCard}>
                  <div><strong>сообщение #{item.id}</strong> / {item.status || "-"}</div>
                  <div>{formatDateTime(item.created_at)}</div>
                  <div>{stringifyValue(item.data)}</div>
                </div>
              ))}
            </div>

            <div>
              <h3 style={styles.smallTitle}>Трассировки</h3>
              {audit.traces.length === 0 ? <div>Пусто</div> : audit.traces.map((item) => (
                <div key={item.id} style={styles.auditCard}>
                  <div><strong>трассировка #{item.id}</strong> / {item.status || "-"}</div>
                  <div>ID сообщения: {item.message_id || "-"}</div>
                  <div>{formatDateTime(item.created_at)}</div>
                  <div>{stringifyValue(item.data)}</div>
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : null}
    </div>
  )
}

const styles = {
  marketNotice: {
    background:"#eff6ff",border:"1px solid #bfdbfe",
    borderRadius:8,padding:12,marginBottom:16,lineHeight:1.5,
  },
  marketBadge: {
    display:"inline-block",fontSize:12,fontWeight:700,
    color:"#1e40af",background:"#eff6ff",padding:"2px 7px",
    borderRadius:6,marginBottom:4,
  },
  helperText: {
    color:"#475569",fontSize:13,lineHeight:1.5,marginTop:8,marginBottom:8,
  },
  inlineWarning: {
    display:"block",color:"#92400e",fontSize:13,fontWeight:700,
    padding:7,background:"#fef3c7",borderRadius:6,marginTop:5,
  },
  readonlyInput: {
    border:"1px solid #cbd5e1",borderRadius:8,padding:"10px 12px",
    font:"inherit",background:"#f1f5f9",color:"#475569",
  },
  statsGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
    gap: 12,
    marginBottom: 16,
  },
  statCard: {
    border: "1px solid #ddd",
    borderRadius: 8,
    padding: 12,
    background: "#fff",
  },
  statLabel: {
    color: "#666",
    fontSize: 13,
    marginBottom: 4,
  },
  statValue: {
    fontSize: 22,
    fontWeight: 700,
  },
  layoutGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))",
    gap: 16,
    alignItems: "start",
  },
  panel: {
    minWidth: 0,
    boxSizing: "border-box",
    border: "1px solid #ddd",
    borderRadius: 8,
    padding: 16,
    background: "#fff",
    marginBottom: 16,
  },
  panelTitle: {
    margin: "0 0 12px",
  },
  smallTitle: {
    margin: "0 0 8px",
  },
  formGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
    gap: 12,
  },
  label: {
    display: "grid",
    gap: 6,
    fontWeight: 700,
  },
  input: {
    border: "1px solid #ddd",
    borderRadius: 8,
    padding: "10px 12px",
    font: "inherit",
    fontWeight: 400,
  },
  buttonRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 14,
  },
  primaryButton: {
    border: "1px solid #111",
    borderRadius: 8,
    background: "#111",
    color: "#fff",
    padding: "9px 12px",
    fontWeight: 700,
    cursor: "pointer",
  },
  secondaryButton: {
    border: "1px solid #111",
    borderRadius: 8,
    background: "#fff",
    color: "#111",
    padding: "9px 12px",
    fontWeight: 700,
    cursor: "pointer",
  },
  requestsList: {
    display: "grid",
    gap: 10,
    maxHeight: 520,
    overflowY: "auto",
    paddingRight: 4,
  },
  requestCard: {
    display: "grid",
    gap: 4,
    width: "100%",
    textAlign: "left",
    border: "1px solid #e5e7eb",
    borderRadius: 8,
    padding: 10,
    background: "#fff",
    cursor: "pointer",
  },
  detailGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
    gap: 8,
    marginBottom: 10,
  },
  auditGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
    gap: 12,
  },
  auditCard: {
    border: "1px solid #eee",
    borderRadius: 8,
    padding: 10,
    background: "#fafafa",
    wordBreak: "break-word",
    marginBottom: 8,
  },
  errorBox: {
    border: "1px solid #fecaca",
    background: "#fef2f2",
    color: "#991b1b",
    borderRadius: 8,
    padding: 10,
    marginBottom: 12,
    fontWeight: 700,
  },
  noticeBox: {
    border: "1px solid #bbf7d0",
    background: "#f0fdf4",
    color: "#166534",
    borderRadius: 8,
    padding: 10,
    marginBottom: 12,
    fontWeight: 700,
  },
  resultBox: {
    border: "1px solid #eee",
    borderRadius: 8,
    padding: 12,
    background: "#fafafa",
    marginTop: 12,
    wordBreak: "break-word",
  },
  pre: {
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    background: "#fff",
    border: "1px solid #eee",
    borderRadius: 8,
    padding: 10,
  },
}
