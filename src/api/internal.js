import { readSharedRoleAvailability, validateRoleSwitchSession } from "../us/sharedRoleContract.js";
import { safeJson } from "../utils/apiSafe";
import { getSalonSlug, getMasterSlug } from "../utils/slug";

// GEO-R: use explicitly built API endpoint in isolated staging.
const API_BASE = String(
  import.meta.env.VITE_API_BASE ||
  window.TOTEM_API_BASE ||
  "https://api.totemv.com"
).replace(/\/$/, "") + "/internal";
const TEMPLATE_VERSION = "v1";
const AUTH_TOKEN_KEY="TOTEM_AUTH_TOKEN";
const AUTH_EPOCH_KEY="TOTEM_AUTH_EPOCH";
const LEGACY_AUTH_KEYS=["TOTEM_ACCESS_TOKEN","TOTEM_INTERNAL_TOKEN"];
let authRevision=0, observedToken="", observedEpoch="", storageFailed=false;
function readStored(key){
  try{return String(window.localStorage.getItem(key)||"").trim();}
  catch{storageFailed=true;return "";}
}
function clearAccountGlobals(){
  for(const key of [AUTH_TOKEN_KEY,...LEGACY_AUTH_KEYS])window[key]="";
  for(const key of ["__TOTEM_UI_LOCALE__","__TOTEM_MARKET_CONTEXT__","__TOTEM_SALON_BILLING__","__TOTEM_MASTER_BILLING__"])window[key]=null;
}
function syncAuth(){
  const token=readStored(AUTH_TOKEN_KEY),epoch=readStored(AUTH_EPOCH_KEY);
  const next=storageFailed?"":token;
  if(next!==observedToken||epoch!==observedEpoch){
    observedToken=next;observedEpoch=epoch;authRevision++;clearAccountGlobals();
  }
  return observedToken;
}
syncAuth();
export function getAuthAccessToken(){return syncAuth();}
export function getAuthRevision(){syncAuth();return authRevision;}
export function subscribeAuthRevision(listener){
  const changed=()=>{syncAuth();listener();};
  const external=event=>{if(event.key===null||event.key===AUTH_TOKEN_KEY||event.key===AUTH_EPOCH_KEY)changed();};
  window.addEventListener("totem:auth-changed",changed);window.addEventListener("storage",external);
  return ()=>{window.removeEventListener("totem:auth-changed",changed);window.removeEventListener("storage",external);};
}
export function captureAuthContext(){const token=getAuthAccessToken();return {token,revision:authRevision};}
export function isAuthContextCurrent(context){return getAuthAccessToken()===context.token&&authRevision===context.revision;}
function assertAuthContext(context){if(!isAuthContextCurrent(context))throw Error("AUTH_CONTEXT_CHANGED");}
export function setAuthAccessToken(token){
  const normalized=String(token||"").trim();
  // The primary token is authoritative; never resurrect an alias/window token.
  try{
    window.localStorage.setItem(AUTH_TOKEN_KEY,normalized);
    window.localStorage.setItem(AUTH_EPOCH_KEY,window.crypto.randomUUID());
    for(const key of LEGACY_AUTH_KEYS)window.localStorage.removeItem(key);
    storageFailed=false;
  }catch{
    storageFailed=true;
    try{window.localStorage.removeItem(AUTH_TOKEN_KEY);}catch{}
  }
  authRevision++;observedToken=storageFailed?"":normalized;observedEpoch=readStored(AUTH_EPOCH_KEY);
  clearAccountGlobals();
  window.dispatchEvent(new Event("totem:auth-changed"));
  if(storageFailed&&normalized)throw Error("AUTH_STORAGE_UNAVAILABLE");
  return storageFailed?"":normalized;
}
export function clearAuthAccessToken(){return setAuthAccessToken("");}
export function hasAuthAccessToken(){return Boolean(getAuthAccessToken());}
function tokenRole(token){
  try{const v=token.split(".")[1].replace(/-/g,"+").replace(/_/g,"/");
    return JSON.parse(window.atob(v.padEnd(Math.ceil(v.length/4)*4,"="))).role;
  }catch{return "";}
}
function logoutPath(token){return tokenRole(token)==="admin"?"/admin/auth/logout":"/auth/logout";}
async function revokeCapturedToken(token,path,localCleared){
  if(!token)return {ok:localCleared,local_cleared:localCleared,server_revoked:false,no_session:true};
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),5000);
  try{
    const result=await safeJson(API_BASE+path,{method:"POST",cache:"no-store",headers:{Authorization:"Bearer "+token},signal:controller.signal,keepalive:true});
    const revoked=result.ok&&result.json?.ok===true;
    return {ok:revoked&&localCleared,local_cleared:localCleared,server_revoked:revoked};
  }catch{return {ok:false,local_cleared:localCleared,server_revoked:false,error:"AUTH_LOGOUT_REMOTE_UNCONFIRMED"};}
  finally{clearTimeout(timeout);}
}
function beginAuthAttempt(){
  const previous=getAuthAccessToken();clearAuthAccessToken();
  if(previous)void revokeCapturedToken(previous,logoutPath(previous),!storageFailed);
  if(storageFailed)throw Error("AUTH_STORAGE_UNAVAILABLE");
  return captureAuthContext();
}
function acceptAuthAttempt(attempt,token){assertAuthContext(attempt);return setAuthAccessToken(token);}

function buildJsonHeaders(extraHeaders = {}, includeContentType = true){
  const headers = {
    ...(includeContentType ? { "Content-Type": "application/json" } : {}),
    ...(extraHeaders || {})
  };

  const token = getAuthAccessToken();
  if(token && !headers.Authorization){
    headers.Authorization = `Bearer ${token}`;
  }

  const selectedLocale = window.__TOTEM_UI_LOCALE__;
  const supported = window.__TOTEM_MARKET_CONTEXT__?.supported_locales;
  if (selectedLocale && supported?.includes(selectedLocale) && !headers["x-totem-locale"]) {
    headers["x-totem-locale"] = selectedLocale;
  }
  return headers;
}

function buildAuthHeaders(extraHeaders = {}){
  const headers = {
    ...(extraHeaders || {})
  };

  const token = getAuthAccessToken();
  if(token && !headers.Authorization){
    headers.Authorization = `Bearer ${token}`;
  }

  const selectedLocale = window.__TOTEM_UI_LOCALE__;
  const supported = window.__TOTEM_MARKET_CONTEXT__?.supported_locales;
  if (selectedLocale && supported?.includes(selectedLocale) && !headers["x-totem-locale"]) {
    headers["x-totem-locale"] = selectedLocale;
  }
  return headers;
}

async function safeInternalJson(path, opts = {}){
  const method = String(opts.method || "GET").toUpperCase();
  const headers = buildJsonHeaders(opts.headers || {}, method !== "GET");

  const context=captureAuthContext();
  const result=await safeJson(`${API_BASE}${path}`, {
    ...opts,
    method,
    headers,
    cache:"no-store"
  });
  assertAuthContext(context);
  return result;
}

async function safeInternalRequest(path, opts = {}){
  const method = String(opts.method || "GET").toUpperCase();
  const headers = buildAuthHeaders(opts.headers || {});
  const context=captureAuthContext();
  const r = await fetch(`${API_BASE}${path}`, {
    ...opts,
    method,
    headers,
    cache:"no-store"
  });

  const ct = (r.headers.get("content-type") || "").toLowerCase();
  const text = await r.text().catch(()=> "");
  let json = null;

  if(ct.includes("application/json") && text){
    try{
      json = JSON.parse(text);
    }catch(e){
      json = null;
    }
  }

  assertAuthContext(context);
  return {
    ok:r.ok,
    status:r.status,
    ct,
    text,
    json
  };
}

// Compatibility adapter for existing src/api/master.js callers.
// Reuses this canonical SDK transport, token, URL and error parser.
// It does not create another API client, route or login/session mechanism.
export async function masterCabinetLegacyJson(path, { method = "GET", body } = {}) {
  if (typeof path !== "string" || !path.startsWith("/masters/")) {
    throw new Error("MASTER_LEGACY_PATH_INVALID");
  }
  const response = await safeInternalRequest(path, {
    method,
    ...(body === undefined ? {} : {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    throw new Error(String(response.json?.error || response.json?.message || "API_ERROR"));
  }
  if (response.json === null || typeof response.json === "undefined") {
    throw new Error("API_ERROR");
  }
  return response.json;
}

function buildQuery(params = {}){
  const searchParams = new URLSearchParams();

  for(const [key, value] of Object.entries(params || {})){
    if(value === null || typeof value === "undefined" || value === ""){
      continue;
    }

    searchParams.set(key, String(value));
  }

  const query = searchParams.toString();
  return query ? `?${query}` : "";
}

/* ===============================
   BILLING GUARDS
================================ */

export function canWriteByBilling(billingAccess){
  if (!billingAccess) return true;
  if (billingAccess.exists === false) return true;
  return billingAccess.can_write !== false;
}

export function canWithdrawByBilling(billingAccess){
  if (!billingAccess) return true;
  if (billingAccess.exists === false) return true;
  return billingAccess.can_withdraw !== false;
}

export function getBillingBlockReason(billingAccess){
  if (!billingAccess) return null;

  if (billingAccess.access_state === "blocked") {
    return "BILLING_BLOCKED";
  }

  if (billingAccess.can_withdraw === false && billingAccess.access_state === "grace") {
    return "WITHDRAW_DISABLED_IN_GRACE";
  }

  if (billingAccess.can_write === false) {
    return "WRITE_DISABLED_BY_BILLING";
  }

  if (billingAccess.can_withdraw === false) {
    return "WITHDRAW_DISABLED_BY_BILLING";
  }

  return null;
}

/* ===============================
   AUTH API
================================ */

async function requestSession(){
  const r = await safeInternalJson(`/auth/session/resolve`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"AUTH_SESSION_RESOLVE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"AUTH_SESSION_RESOLVE_API_NOT_OK", detail:j };
  return {
    ok:true,
    authenticated:Boolean(j.authenticated),
    role:j.role || "public",
    reason:j.reason || null,
    auth:j.auth || null,
    identity:j.identity || null
  };
}

let sessionRequest=null,sessionRequestRevision=-1;
export function resolveSession(){
  const revision=getAuthRevision();
  if(sessionRequest&&sessionRequestRevision===revision)return sessionRequest;
  sessionRequestRevision=revision;
  const request=requestSession().catch(()=>({ok:false,error:"AUTH_SESSION_RESOLVE_FAILED"}));
  sessionRequest=request;
  request.finally(()=>{if(sessionRequest===request)sessionRequest=null;}).catch(()=>{});
  return request;
}

// Reuse the one existing token store and canonical internal transport. The
// role token is verified against the server before replacing the old token.
export async function getUsOwnSalonRoleAvailability(salonSlug,{signal}={}){
  const r=await safeInternalJson("/auth/role/options",{method:"GET",cache:"no-store",signal});
  return readSharedRoleAvailability(r.ok?r.json:null,salonSlug);
}
export async function getUsOwnSalonRoleOptions(salonSlug,opts={}){
  return (await getUsOwnSalonRoleAvailability(salonSlug,opts)).options;
}
const US_ROLE_SWITCH_CODE_RELEASE_APPROVED=false;
export const isUsOwnSalonRoleSwitchReleased=()=>US_ROLE_SWITCH_CODE_RELEASE_APPROVED;
export async function switchUsOwnSalonContext({role,masterRequestId,password,masterSlug}={}){
  if(!US_ROLE_SWITCH_CODE_RELEASE_APPROVED)throw Error("US_ROLE_CONTEXT_HOLD");
  const context=captureAuthContext();
  const oldToken=context.token;
  if(!oldToken||typeof password!=="string"||!password||!["master","salon_admin"].includes(role))
    throw Error("US_ROLE_CONTEXT_INVALID");
  const before=await resolveSession();
  if(!before.ok||!before.authenticated||before.auth?.source!=="session"||
     before.role!==(role==="master"?"salon_admin":"master")||
     role==="salon_admin"&&before.auth?.us_role_context!=="own_salon_master_v1")
    throw Error("US_ROLE_CONTEXT_INVALID");
  const body={role,password,...(role==="master"?{master_request_id:masterRequestId}:{})};
  const r=await safeInternalJson("/auth/role/switch",{method:"POST",cache:"no-store",
    headers:{Authorization:"Bearer "+oldToken},body:JSON.stringify(body)});
  if(!r.ok||r.json?.ok!==true)throw Error(r.json?.error||"US_ROLE_CONTEXT_SWITCH_FAILED");
  const access=r.json.access_token;
  if(typeof access!=="string"||!access||r.json.role!==role)
    throw Error("US_ROLE_CONTEXT_RESPONSE_INVALID");
  const check=await safeInternalJson("/auth/session/resolve",{method:"GET",cache:"no-store",headers:{Authorization:"Bearer "+access}});
  if(!check.ok||!validateRoleSwitchSession(before,check.json,role,masterSlug)||
      !isAuthContextCurrent(context))
    throw Error("US_ROLE_CONTEXT_RESPONSE_INVALID");
  setAuthAccessToken(access);
  return {role,master_slug:role==="master"?check.json.auth.master_slug:null};
}

async function localeApiJson(path, { method = "GET", body, signal, token } = {}) {
  if(token && token!==getAuthAccessToken())throw Error("AUTH_CONTEXT_CHANGED");
  const response = await safeInternalRequest(path, {
    method, signal,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!response.ok || response.json?.ok !== true) {
    const serverCode = response.json?.error;
    const code = typeof serverCode === "string" && /^[A-Z][A-Z0-9_]+$/.test(serverCode)
      ? serverCode : response.status === 404 ? "LOCALE_ENDPOINT_UNAVAILABLE" : "LOCALE_REQUEST_FAILED";
    throw Object.assign(new Error(code), { code, status: response.status });
  }
  return response.json;
}

export function getLocaleOwnerContext(owner, options = {}) {
  return localeApiJson("/locale-context" + buildQuery({ owner_type: owner.type, owner_slug: owner.slug }), options);
}

export function getLocalePreference(marketCode, options = {}) {
  return localeApiJson("/locale-preference" + buildQuery({ market_code: marketCode }), options);
}

export function saveLocalePreference(marketCode, locale, options = {}) {
  return localeApiJson("/locale-preference", { ...options, method: "PUT", body: { market_code: marketCode, locale } });
}

export async function getPublicMarketContext(salonSlug = null, { signal } = {}) {
  const base = String(
    import.meta.env.VITE_API_BASE ||
    window.TOTEM_API_BASE ||
    "https://api.totemv.com"
  ).replace(/\/$/, "");
  const response = await fetch(base + "/public/market-context" + buildQuery({ salon_slug: salonSlug }), {
    method: "GET", headers: { Accept: "application/json" }, credentials: "omit", signal,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.ok !== true || !payload.market_context) {
    throw Object.assign(new Error("MARKET_CONTEXT_UNAVAILABLE"), { status: response.status });
  }
  return payload.market_context;
}

export async function loginWithPassword({ email = "", phone = "", password = "" } = {}){
  const body = {};
  if(String(email || "").trim()) body.email = String(email).trim();
  if(String(phone || "").trim()) body.phone = String(phone).trim();
  body.password = String(password || "");

  const attempt=beginAuthAttempt();
  const r = await safeInternalJson(`/auth/login`, {
    method: "POST",
    body: JSON.stringify(body)
  });

  if(!r.ok) return { ok:false, error:"AUTH_LOGIN_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"AUTH_LOGIN_API_NOT_OK", detail:j };
  const accessToken = String(j.access_token || j.token || "").trim();
  if(!accessToken){
    return { ok:false, error:"AUTH_LOGIN_NO_TOKEN", detail:j };
  }

  if(accessToken){
    acceptAuthAttempt(attempt,accessToken);
  }else{
    assertAuthContext(attempt);
    clearAuthAccessToken();
  }

  return {
    ok:true,
    access_token:accessToken,
    token_type:j.token_type || "Bearer",
    auth:j.auth || null,
    auth_context:j.auth_context || null
  };
}

export async function authLogin({ login = "", password = "", role = "", slug = "" } = {}){
  const normalizedLogin = String(login || "").trim();
  const normalizedPassword = String(password || "");
  const body = {
    password: normalizedPassword
  };

  if(normalizedLogin.includes("@")){
    body.email = normalizedLogin;
  }else{
    body.phone = normalizedLogin;
  }

  if(String(role || "").trim()){
    body.role = String(role).trim();
  }

  if(String(slug || "").trim()){
    body.slug = String(slug).trim();
  }

  const attempt=beginAuthAttempt();
  const r = await safeInternalJson(`/auth/login`, {
    method: "POST",
    body: JSON.stringify(body)
  });

  if(!r.ok) return { ok:false, error:"AUTH_LOGIN_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"AUTH_LOGIN_API_NOT_OK", detail:j };
  const accessToken = String(j.access_token || j.token || "").trim();
  if(!accessToken){
    return { ok:false, error:"AUTH_LOGIN_NO_TOKEN", detail:j };
  }

  if(accessToken){
    acceptAuthAttempt(attempt,accessToken);
  }else{
    assertAuthContext(attempt);
    clearAuthAccessToken();
  }

  return {
    ok:true,
    access_token:accessToken,
    token_type:j.token_type || "Bearer",
    auth:j.auth || null,
    auth_context:j.auth_context || null
  };
}

export function logoutCurrentSession(){
  const token=getAuthAccessToken();clearAuthAccessToken();
  return revokeCapturedToken(token,logoutPath(token),!storageFailed);
}
export function logoutAllSessions(){
  const token=getAuthAccessToken();
  if(tokenRole(token)==="admin")return Promise.resolve({ok:false,error:"ADMIN_LOGOUT_ALL_UNSUPPORTED"});
  clearAuthAccessToken();return revokeCapturedToken(token,"/auth/logout-all",!storageFailed);
}
export async function adminLogin({email,password}={}){
  const attempt=beginAuthAttempt();
  const r=await safeInternalJson("/admin/auth/login",{method:"POST",cache:"no-store",body:JSON.stringify({email,password})});
  const token=String(r.json?.access_token||"").trim();
  if(!r.ok||r.json?.ok!==true||!token)throw Error("ADMIN_LOGIN_FAILED");
  acceptAuthAttempt(attempt,token);return {ok:true};
}

export async function startAuth(payload){
  const r = await safeInternalJson(`/auth/start`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"AUTH_START_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"AUTH_START_API_NOT_OK", detail:j };
  return { ok:true, result:j };
}

export async function authStart({ login = "", purpose = "", role = "", slug = "" } = {}){
  const normalizedLogin = String(login || "").trim();
  const payload = {
    login: normalizedLogin,
    purpose: String(purpose || "").trim() || "login"
  };

  if(normalizedLogin.includes("@")){
    payload.email = normalizedLogin;
  }else if(normalizedLogin){
    payload.phone = normalizedLogin;
  }

  if(String(role || "").trim()){
    payload.role = String(role).trim();
  }

  if(String(slug || "").trim()){
    payload.slug = String(slug).trim();
  }

  return startAuth(payload);
}

export async function verifyAuth(payload){
  const attempt=beginAuthAttempt();
  const r = await safeInternalJson(`/auth/verify`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"AUTH_VERIFY_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"AUTH_VERIFY_API_NOT_OK", detail:j };

  const accessToken = String(j.access_token || j.token || "").trim();
  if(accessToken){
    acceptAuthAttempt(attempt,accessToken);
  }else{
    assertAuthContext(attempt);
    clearAuthAccessToken();
  }

  return {
    ok:true,
    access_token:accessToken,
    token_type:j.token_type || "Bearer",
    auth:j.auth || null
  };
}

export async function setPassword(payload){
  const r = await safeInternalJson(`/auth/set-password`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"AUTH_SET_PASSWORD_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"AUTH_SET_PASSWORD_API_NOT_OK", detail:j };
  return { ok:true, result:j };
}

export async function startPasswordReset(payload){
  const r = await safeInternalJson(`/auth/password/reset/start`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"AUTH_PASSWORD_RESET_START_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"AUTH_PASSWORD_RESET_START_API_NOT_OK", detail:j };
  return { ok:true, result:j };
}

export async function finishPasswordReset(payload){
  const r = await safeInternalJson(`/auth/password/reset/finish`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"AUTH_PASSWORD_RESET_FINISH_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"AUTH_PASSWORD_RESET_FINISH_API_NOT_OK", detail:j };
  return { ok:true, result:j };
}

/* ===============================
   ADMIN OPEN OWNER API
================================ */

// Admin market catalog is server authoritative. A DB-active market is not
// necessarily enabled for owner opening (e.g. KZ policy, US feature HOLD).

const US_M_REASONS = new Set(["READBACK_ONLY","STATE_NOT_ELIGIBLE","NOT_ADMITTED","WAIT_OPERATOR","READY"]);
const US_M_PURPOSES = ["approve","provision","reject"];
function usOpeningId(value){
  const id = String(value ?? "");
  if(!/^[1-9][0-9]{0,15}$/.test(id) || !Number.isSafeInteger(Number(id))) throw Error("US_OPENING_ID_INVALID");
  return id;
}
function usOpeningRow(row){
  const id = usOpeningId(row?.id);
  const market = row?.market_code ?? row?.precheck_result_json?.normalized?.market_code ?? row?.precheck_result_json?.market_code;
  if(market !== "US" || !["salon","master"].includes(row.owner_type)) throw Error("US_OPENING_SCOPE_INVALID");
  return id;
}
async function readUsOpening(path, signal){
  const r = await safeInternalJson("/admin/open-owner/" + path, {method:"GET", signal, credentials:"omit", redirect:"error"});
  if(!r.ok || r.json?.ok !== true) throw Error("US_OPENING_READ_UNAVAILABLE");
  return r.json;
}
export async function listAdminUsOpeningQueue({cursor,signal} = {}){
  const q = new URLSearchParams({market:"US",limit:"25"});
  if(cursor) q.set("cursor",cursor);
  const j = await readUsOpening("requests?" + q, signal);
  const p = j.pagination;
  if(p?.contract !== "g5_owner_queue_v1" || p.scope?.market !== "US" ||
     p.scope?.owner_type !== null || p.scope?.status !== null || typeof p.has_more !== "boolean" ||
     (p.has_more ? typeof p.next_cursor !== "string" || !p.next_cursor : p.next_cursor !== null) ||
     !Array.isArray(j.requests) || j.requests.length > 25 ||
     new Set(j.requests.map(usOpeningRow)).size !== j.requests.length) throw Error("US_OPENING_SCOPE_INVALID");
  return {requests:j.requests,nextCursor:p.next_cursor};
}
export async function getAdminUsOpeningReadback(value, signal){
  const id = usOpeningId(value);
  const root = "requests/" + id;
  const [detail,audit] = await Promise.all([
    readUsOpening(root + "?market=US", signal),
    readUsOpening(root + "/audit?market=US", signal),
  ]);
  if(usOpeningRow(detail.request) !== id || usOpeningId(audit.request_id) !== id ||
     !Array.isArray(audit.audit_events)) throw Error("US_OPENING_SCOPE_INVALID");
  let geo = null;
  if(detail.request.owner_type === "salon" && ["provisioned","activated"].includes(detail.request.status)){
    const r = await readUsOpening(root + "/us-primary-location?market=US", signal);
    if(usOpeningId(r.request_id) !== id || typeof r.location_ready !== "boolean") throw Error("US_OPENING_SCOPE_INVALID");
    geo = r.location_ready;
  }
  return {request:detail.request, audit:audit.audit_events, geo, release:detail.us_manual_release ?? null};
}
export async function getAdminUsManualCommandStatus(value, signal){
  const id = usOpeningId(value);
  const j = await readUsOpening("requests/" + id + "/manual-command?market=US", signal);
  if(j.contract !== "owner_manual_m_v1" || j.request_id !== id || !US_M_PURPOSES.every(p=>{
    const x=j.commands?.[p];
    return US_M_REASONS.has(x?.reason) && x.ready === (x.reason === "READY");
  })) throw Error("US_OPENING_COMMAND_SCOPE_INVALID");
  return j.commands;
}
export async function executeAdminUsManualCommand(value, purpose, reason){
  const id = usOpeningId(value);
  if(!US_M_PURPOSES.includes(purpose)) throw Error("US_OPENING_PURPOSE_INVALID");
  const body = purpose === "reject" ? {reason:String(reason ?? "").trim()} : {};
  if(purpose === "reject" && (body.reason.length < 3 || body.reason.length > 500 ||
      /[\x00-\x1f\x7f]/.test(body.reason))) throw Error("US_OPENING_REASON_INVALID");
  // No signing material or operator credential enters the browser. A response
  // is only acknowledgement; the caller independently reads detail and audit.
  const r = await safeInternalRequest("/admin/open-owner/requests/" + id + "/manual-command/" + purpose + "?market=US",
    {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
      credentials:"omit",redirect:"error"});
  return r.status === 202 && r.json?.ok === true && r.json.request_id === id &&
    r.json.purpose === purpose && r.json.state === "READBACK_REQUIRED";
}

export async function getAdminMarketCatalog(){
  const response = await safeInternalJson("/admin/markets", { method: "GET" });
  const json = response.json;
  if(!response.ok || !json?.ok){
    return { ok:false, error:json?.error || "ADMIN_MARKETS_UNAVAILABLE", status:response.status };
  }
  const items = json?.data?.items;
  if(!Array.isArray(items)){
    return { ok:false, error:"ADMIN_MARKET_CATALOG_INVALID" };
  }
  return { ok:true, markets:items, result:json };
}

export async function getAdminUsGeoCatalog(){
  const response = await safeInternalJson("/admin/open-owner/us-geo-catalog", { method: "GET" });
  const json = response.json;
  if(!response.ok || !json?.ok){
    return { ok:false, error:json?.error || "US_GEO_CATALOG_UNAVAILABLE", status:response.status };
  }
  if(json.market_code !== "US" || json.currency_code !== "USD" ||
     !Array.isArray(json.states) || !Array.isArray(json.timezones) ||
     json.states.length !== 51 || json.timezones.length !== 29){
    return { ok:false, error:"US_GEO_CATALOG_CONTRACT_MISMATCH" };
  }
  return { ok:true, states:json.states, timezones:json.timezones, result:json };
}

export async function getAdminUsPrimaryLocation(requestId){
  const id=encodeURIComponent(String(requestId||"").trim());
  const response = await safeInternalJson(`/admin/open-owner/requests/${id}/us-primary-location`, { method:"GET" });
  const json=response.json;
  if(!response.ok || !json?.ok){
    return { ok:false, error:json?.error || "US_PRIMARY_LOCATION_READ_FAILED", status:response.status };
  }
  if(json.market_code !== "US" || json.currency_code !== "USD" ||
     !Array.isArray(json.locations)){
    return { ok:false, error:"US_PRIMARY_LOCATION_READBACK_MISMATCH" };
  }
  return { ok:true, location_ready:json.location_ready===true,
    can_prepare:json.can_prepare===true, locations:json.locations, result:json };
}

export async function prepareAdminUsPrimaryLocation(requestId,payload){
  const id=encodeURIComponent(String(requestId||"").trim());
  const response=await safeInternalJson(`/admin/open-owner/requests/${id}/us-primary-location`,{
    method:"POST",body:JSON.stringify(payload || {})
  });
  const json=response.json;
  if(!response.ok || !json?.ok){
    return {ok:false,error:json?.error || "US_PRIMARY_LOCATION_PREPARE_FAILED",status:response.status};
  }
  if(json.market_code !== "US" || json.currency_code !== "USD" ||
     json.location?.enabled !== true || json.location?.geo_status !== "VERIFIED_GEOMETRY"){
    return {ok:false,error:"US_PRIMARY_LOCATION_POST_READBACK_MISMATCH"};
  }
  return {ok:true,location:json.location,idempotent:json.idempotent===true,result:json};
}

export async function getAdminOpenOwnerStats(){
  const r = await safeInternalJson(`/admin/open-owner/stats`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_STATS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_STATS_API_NOT_OK", detail:j };
  return {
    ok:true,
    stats:j
  };
}

export async function precheckAdminOpenOwner(payload = {}){
  const r = await safeInternalJson(`/admin/open-owner/precheck`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_PRECHECK_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_PRECHECK_API_NOT_OK", detail:j };
  return {
    ok:true,
    valid:Boolean(j.valid),
    errors:j.errors || [],
    normalized:j.normalized || null,
    checks:j.checks || [],
    result:j
  };
}

export async function createAdminOpenOwnerRequest(payload = {}){
  const r = await safeInternalJson(`/admin/open-owner/requests`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_CREATE_REQUEST_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_CREATE_REQUEST_API_NOT_OK", detail:j };
  return {
    ok:true,
    request:j.request || null,
    moderation_case_id:j.moderation_case_id || null,
    audit_event_id:j.audit_event_id || null,
    result:j
  };
}

export async function listAdminOpenOwnerRequests({ limit = 100 } = {}){
  const safeLimit = Number.isInteger(Number(limit)) && Number(limit) > 0 ? Number(limit) : 100;
  const r = await safeInternalJson(`/admin/open-owner/requests?limit=${encodeURIComponent(String(safeLimit))}`, {
    method: "GET"
  });
  if(!r.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_LIST_REQUESTS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_LIST_REQUESTS_API_NOT_OK", detail:j };
  return {
    ok:true,
    requests:j.requests || [],
    result:j
  };
}

export async function getAdminOpenOwnerRequest(requestId){
  const id = encodeURIComponent(String(requestId || "").trim());
  const r = await safeInternalJson(`/admin/open-owner/requests/${id}`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_GET_REQUEST_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_GET_REQUEST_API_NOT_OK", detail:j };
  return {
    ok:true,
    request:j.request || null,
    result:j
  };
}

export async function approveAdminOpenOwnerRequest(requestId){
  const id = encodeURIComponent(String(requestId || "").trim());
  const r = await safeInternalJson(`/admin/open-owner/requests/${id}/approve`, {
    method: "POST"
  });
  if(!r.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_APPROVE_REQUEST_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_APPROVE_REQUEST_API_NOT_OK", detail:j };
  return {
    ok:true,
    request:j.request || null,
    audit_event_id:j.audit_event_id || null,
    idempotent:Boolean(j.idempotent),
    result:j
  };
}

export async function provisionAdminOpenOwnerRequest(requestId){
  const id = encodeURIComponent(String(requestId || "").trim());
  const r = await safeInternalJson(`/admin/open-owner/requests/${id}/provision`, {
    method: "POST"
  });
  if(!r.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_PROVISION_REQUEST_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_PROVISION_REQUEST_API_NOT_OK", detail:j };
  return {
    ok:true,
    request:j.request || null,
    provision_result:j.provision_result || null,
    bind_result:j.bind_result || null,
    links:j.links || null,
    audit_event_id:j.audit_event_id || null,
    idempotent:Boolean(j.idempotent),
    result:j
  };
}

export async function previewAdminOpenOwnerEmail(requestId){
  const id = encodeURIComponent(String(requestId || "").trim());
  const r = await safeInternalJson(`/admin/open-owner/requests/${id}/email-preview`, {
    method: "POST"
  });
  if(!r.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_EMAIL_PREVIEW_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_EMAIL_PREVIEW_API_NOT_OK", detail:j };
  return {
    ok:true,
    request:j.request || null,
    preview:j.preview || null,
    audit_event_id:j.audit_event_id || null,
    result:j
  };
}

export async function sendAdminOpenOwnerEmail(requestId){
  const id = encodeURIComponent(String(requestId || "").trim());
  let response = null;
  let text = "";

  try{
    response = await fetch(API_BASE + "/admin/open-owner/requests/" + id + "/send-email", {
      method: "POST",
      headers: buildJsonHeaders({}, true)
    });
    text = await response.text();
  }catch(e){
    return { ok:false, error:"ADMIN_OPEN_OWNER_SEND_EMAIL_FETCH_FAILED", detail:e };
  }

  let j = null;
  try{
    j = text ? JSON.parse(text) : null;
  }catch(e){
    j = null;
  }

  if(!response.ok){
    return {
      ok:false,
      error:j?.error || ("HTTP_" + response.status),
      status:response.status || null,
      request:j?.request || null,
      message_id:j?.message_id || null,
      gmail_message_id:j?.gmail_message_id || null,
      audit_event_id:j?.audit_event_id || null,
      result:j || null,
      raw:text || "",
      detail:{ ok:false, status:response.status || null, json:j, text }
    };
  }

  if(!j || !j.ok) return { ok:false, error:j?.error || "ADMIN_OPEN_OWNER_SEND_EMAIL_API_NOT_OK", detail:j, result:j || null };
  return {
    ok:true,
    request:j.request || null,
    message_id:j.message_id || null,
    gmail_message_id:j.gmail_message_id || null,
    audit_event_id:j.audit_event_id || null,
    result:j
  };
}

export async function resendAdminOpenOwnerEmail(requestId){
  const id = encodeURIComponent(String(requestId || "").trim());
  let response = null;
  let text = "";

  try{
    response = await fetch(API_BASE + "/admin/open-owner/requests/" + id + "/resend-email", {
      method: "POST",
      headers: buildJsonHeaders({}, true)
    });
    text = await response.text();
  }catch(e){
    return { ok:false, error:"ADMIN_OPEN_OWNER_RESEND_EMAIL_FETCH_FAILED", detail:e };
  }

  let j = null;
  try{
    j = text ? JSON.parse(text) : null;
  }catch(e){
    j = null;
  }

  if(!response.ok){
    return {
      ok:false,
      error:j?.error || ("HTTP_" + response.status),
      status:response.status || null,
      request:j?.request || null,
      message_id:j?.message_id || null,
      gmail_message_id:j?.gmail_message_id || null,
      audit_event_id:j?.audit_event_id || null,
      result:j || null,
      raw:text || "",
      detail:{ ok:false, status:response.status || null, json:j, text }
    };
  }

  if(!j || !j.ok) return { ok:false, error:j?.error || "ADMIN_OPEN_OWNER_RESEND_EMAIL_API_NOT_OK", detail:j, result:j || null };
  return {
    ok:true,
    request:j.request || null,
    message_id:j.message_id || null,
    gmail_message_id:j.gmail_message_id || null,
    audit_event_id:j.audit_event_id || null,
    result:j
  };
}

export async function getAdminOpenOwnerAudit(requestId){
  const id = encodeURIComponent(String(requestId || "").trim());
  const r = await safeInternalJson(`/admin/open-owner/requests/${id}/audit`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_AUDIT_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_OPEN_OWNER_AUDIT_API_NOT_OK", detail:j };
  return {
    ok:true,
    request_id:j.request_id || null,
    audit_events:j.audit_events || [],
    messages:j.messages || [],
    traces:j.traces || [],
    result:j
  };
}

export async function getAdminNotifications(options = {}){
  const suffix = buildQuery({
    target_type: options.target_type,
    target_id: options.target_id,
    owner_type: options.owner_type,
    owner_id: options.owner_id,
    channel: options.channel,
    status: options.status,
    priority: options.priority,
    limit: options.limit,
    offset: options.offset
  });

  const r = await safeInternalJson(`/admin/notifications${suffix}`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"ADMIN_NOTIFICATIONS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_NOTIFICATIONS_API_NOT_OK", detail:j };
  return j;
}

export async function getAdminNotificationDeliveries(options = {}){
  const suffix = buildQuery({
    notification_id: options.notification_id,
    channel: options.channel,
    status: options.status,
    provider: options.provider,
    limit: options.limit,
    offset: options.offset
  });

  const r = await safeInternalJson(`/admin/notifications/deliveries${suffix}`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"ADMIN_NOTIFICATION_DELIVERIES_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_NOTIFICATION_DELIVERIES_API_NOT_OK", detail:j };
  return j;
}

export async function retryAdminNotificationDelivery(deliveryId){
  const id = Number.parseInt(String(deliveryId ?? ""), 10);
  const r = await safeInternalJson(`/admin/notifications/deliveries/${id}/retry`, { method: "POST" });
  if(!r.ok) return { ok:false, error:"ADMIN_NOTIFICATION_DELIVERY_RETRY_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_NOTIFICATION_DELIVERY_RETRY_API_NOT_OK", detail:j };
  return j;
}

export async function getAdminPushSubscriptions(options = {}){
  const suffix = buildQuery({
    user_type: options.user_type,
    user_id: options.user_id,
    platform: options.platform,
    enabled: options.enabled,
    limit: options.limit,
    offset: options.offset
  });

  const r = await safeInternalJson(`/admin/notifications/push-subscriptions${suffix}`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"ADMIN_PUSH_SUBSCRIPTIONS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_PUSH_SUBSCRIPTIONS_API_NOT_OK", detail:j };
  return j;
}

export async function getAdminWithdrawRequestsSummary(){
  const r = await safeInternalJson(`/money-core/admin/withdraw-requests-summary`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUESTS_SUMMARY_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUESTS_SUMMARY_API_NOT_OK", detail:j };
  return {
    ok:true,
    summary:j.summary || {},
    by_status:Array.isArray(j.by_status) ? j.by_status : [],
    generated_at:j.generated_at || null,
    result:j
  };
}

export async function getAdminWithdrawRequests(options = {}){
  const suffix = buildQuery({
    limit: options.limit,
    offset: options.offset,
    status: options.status,
    owner_type: options.owner_type,
    owner_id: options.owner_id,
    provider_code: options.provider_code,
  });

  const r = await safeInternalJson(`/money-core/admin/withdraw-requests${suffix}`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUESTS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUESTS_API_NOT_OK", detail:j };
  return {
    ok:true,
    requests:Array.isArray(j.data) ? j.data : Array.isArray(j.requests) ? j.requests : [],
    meta:j.meta || {},
    result:j
  };
}

export async function getAdminWithdrawRequestById(id){
  const safeId = encodeURIComponent(String(id || "").trim());
  const r = await safeInternalJson(`/money-core/admin/withdraw-requests/${safeId}`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUEST_GET_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUEST_GET_API_NOT_OK", detail:j };
  return {
    ok:true,
    request:j.data || j.request || null,
    meta:j.meta || {},
    result:j
  };
}

async function adminWithdrawRequestAction(path, body = {}, errorPrefix = "ADMIN_WITHDRAW_REQUEST_ACTION"){
  const r = await safeInternalJson(path, {
    method: "POST",
    body: JSON.stringify(body || {})
  });

  if(!r.ok) return { ok:false, error:`${errorPrefix}_FETCH_FAILED`, detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:`${errorPrefix}_API_NOT_OK`, detail:j };
  return { ok:true, ...j };
}

export async function adminClaimWithdrawRequest(id){
  const safeId = encodeURIComponent(String(id || "").trim());
  return adminWithdrawRequestAction(`/money-core/admin/withdraw-requests/${safeId}/claim`, {}, "ADMIN_WITHDRAW_REQUEST_CLAIM");
}

export async function adminRejectWithdrawRequest(id, reason){
  const safeId = encodeURIComponent(String(id || "").trim());
  return adminWithdrawRequestAction(
    `/money-core/admin/withdraw-requests/${safeId}/reject`,
    { reason: String(reason || "").trim() },
    "ADMIN_WITHDRAW_REQUEST_REJECT"
  );
}

export async function adminCommentWithdrawRequest(id, comment){
  const safeId = encodeURIComponent(String(id || "").trim());
  return adminWithdrawRequestAction(
    `/money-core/admin/withdraw-requests/${safeId}/comment`,
    { comment: String(comment || "").trim() },
    "ADMIN_WITHDRAW_REQUEST_COMMENT"
  );
}

export async function adminStartProcessingWithdrawRequest(id, payload = {}) {
  const safeId = encodeURIComponent(String(id || "").trim());
  const body = {};

  if (payload && typeof payload === "object") {
    if (String(payload.payout_provider || "").trim()) {
      body.payout_provider = String(payload.payout_provider || "").trim();
    }

    if (String(payload.internal_note || "").trim()) {
      body.internal_note = String(payload.internal_note || "").trim();
    }

    if (String(payload.reason || "").trim()) {
      body.reason = String(payload.reason || "").trim();
    }
  }

  const r = await safeInternalJson(`/money-core/admin/withdraw-requests/${safeId}/start-processing`, {
    method: "POST",
    body: JSON.stringify(body),
  });

  if(!r.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUEST_START_PROCESSING_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUEST_START_PROCESSING_API_NOT_OK", detail:j };
  return { ok:true, ...j };
}

export async function adminCompleteWithdrawRequest(id, payload = {}) {
  const safeId = encodeURIComponent(String(id || "").trim());
  const body = {};

  if (payload && typeof payload === "object") {
    if (String(payload.external_ref || "").trim()) {
      body.external_ref = String(payload.external_ref || "").trim();
    }

    if (String(payload.bank_reference || "").trim()) {
      body.bank_reference = String(payload.bank_reference || "").trim();
    }

    if (String(payload.receipt_url || "").trim()) {
      body.receipt_url = String(payload.receipt_url || "").trim();
    }
  }

  const r = await safeInternalJson(`/money-core/admin/withdraw-requests/${safeId}/complete`, {
    method: "POST",
    body: JSON.stringify(body),
  });

  if(!r.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUEST_COMPLETE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUEST_COMPLETE_API_NOT_OK", detail:j };
  return { ok:true, ...j };
}

export async function adminFailWithdrawRequest(id, payload = {}) {
  const safeId = encodeURIComponent(String(id || "").trim());
  const body = {};

  if (payload && typeof payload === "object" && String(payload.failure_reason || "").trim()) {
    body.failure_reason = String(payload.failure_reason || "").trim();
  }

  const r = await safeInternalJson(`/money-core/admin/withdraw-requests/${safeId}/fail`, {
    method: "POST",
    body: JSON.stringify(body),
  });

  if(!r.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUEST_FAIL_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"ADMIN_WITHDRAW_REQUEST_FAIL_API_NOT_OK", detail:j };
  return { ok:true, ...j };
}

/* ===============================
   SALON (OWNER) API
================================ */

export async function getSalon(salonSlug = getSalonSlug(), { signal } = {}){
  const r = await safeInternalJson(`/salons/${encodeURIComponent(String(salonSlug || "").trim())}`, {
    method: "GET", cache: "no-store", signal
  });
  if(!r.ok) return { ok:false, error:"SALON_FETCH_FAILED", detail:r };

  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_API_NOT_OK", detail:j };

  return {
    ok:true,
    salon: j.salon,
    billing_access: j.billing_access || null,
    profile: j.profile || null,
    profile_revision: j.profile_revision || null,
    profile_editable_fields: j.profile_editable_fields || null,
    profile_unsupported_fields: j.profile_unsupported_fields || null,
    profile_can_write: j.profile_can_write,
    profile_saved: j.profile_saved,
  };
}

export async function getMetrics(salonSlug = getSalonSlug()){
  const r = await safeInternalJson(`/salons/${salonSlug}/metrics`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"METRICS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"METRICS_API_NOT_OK", detail:j };
  return { ok:true, metrics: j.metrics || {} };
}

export async function getBookings(salonSlug = getSalonSlug()){
  const r = await safeInternalJson(`/salons/${salonSlug}/bookings`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"BOOKINGS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"BOOKINGS_API_NOT_OK", detail:j };
  return { ok:true, bookings: j.bookings || [] };
}

export async function getSalonCalendar(salonSlug = getSalonSlug(), date, locationCode = ""){
  const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
  const suffix = buildQuery({
    ...(date ? {date: String(date).trim()} : {}),
    ...(locationCode ? {location_code: String(locationCode).trim()} : {})
  });

  const r = await safeInternalJson(`/salons/${safeSlug}/calendar${suffix}`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"SALON_CALENDAR_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_CALENDAR_API_NOT_OK", detail:j };

  return {
    ok:true,
    salon: j.salon || null,
    market_code: j.market_code || null,
    location: j.location || null,
    date: j.date || null,
    masters: j.masters || [],
    working_hours: j.working_hours || [],
    events: j.events || [],
    summary: j.summary || {}
  };
}

// Existing US owner location endpoint: one SDK network transport for
// the branch editor AND the salon calendar. No extra core API.
export async function getSalonUsLocations(salonSlug = getSalonSlug(), {signal} = {}){
  const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
  const r = await safeInternalJson(`/salons/${safeSlug}/us-locations`, {
    method:"GET",cache:"no-store",signal
  });
  if(!r.ok || r.json?.ok !== true){
    const error = new Error(String(r.json?.error || "US_LOCATIONS_REQUEST_FAILED"));
    error.status = r.status || 0;
    throw error;
  }
  return r.json;
}

export async function mutateSalonUsLocation(
  salonSlug, method, locationCode = "", payload = null, {signal, activate = false} = {}
){
  if(!["POST","PUT"].includes(method) ||
     (activate && method !== "POST") ||
     (activate && !locationCode) ||
     (locationCode && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(locationCode))) {
    throw new Error("US_LOCATIONS_METHOD_INVALID");
  }
  const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
  const suffix = locationCode
    ? `/${encodeURIComponent(String(locationCode))}` : "";
  const path = `/salons/${safeSlug}/us-locations${suffix}${activate ? "/activate" : ""}`;
  const r = await safeInternalJson(path, {
    method,cache:"no-store",signal,
    ...(payload ? {body:JSON.stringify(payload)} : {})
  });
  if(!r.ok || r.json?.ok !== true){
    const error = new Error(String(r.json?.error || "US_LOCATIONS_REQUEST_FAILED"));
    error.status = r.status || 0;
    throw error;
  }
  return r.json;
}

export async function getOwnerQrPaymentOptions(bookingId){
  const safeBookingId = Number(bookingId);
  const r = await safeInternalJson(`/payments/owner-qr/options?booking_id=${encodeURIComponent(String(Number.isInteger(safeBookingId) && safeBookingId > 0 ? safeBookingId : ""))}`, {
    method: "GET"
  });
  if(!r.ok) return { ok:false, error:"OWNER_QR_PAYMENT_OPTIONS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"OWNER_QR_PAYMENT_OPTIONS_API_NOT_OK", detail:j };
  return {
    ok:true,
    booking_id: j.booking_id ?? safeBookingId ?? null,
    destinations: j.destinations || []
  };
}

async function getOwnerQrDestinationsRequest(path){
  const r = await safeInternalJson(path, { method: "GET" });
  if(!r.ok) return { ok:false, error:"OWNER_QR_DESTINATIONS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"OWNER_QR_DESTINATIONS_API_NOT_OK", detail:j };
  return { ok:true, destination: j.destination || null, destinations: j.destinations || [] };
}

async function mutateOwnerQrDestinationRequest(path, payload = {}){
  const r = await safeInternalJson(path, {
    method: "PATCH",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"OWNER_QR_DESTINATION_MUTATION_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"OWNER_QR_DESTINATION_API_NOT_OK", detail:j };
  return { ok:true, destination: j.destination || null };
}

async function uploadOwnerQrDestinationImageRequest(path, file){
  const formData = new FormData();
  if(file){
    formData.append("image", file);
  }

  const r = await safeInternalRequest(path, {
    method: "POST",
    body: formData
  });
  if(!r.ok){
    return {
      ok:false,
      error:r.json?.error || "OWNER_QR_IMAGE_UPLOAD_FETCH_FAILED",
      detail:r
    };
  }
  const j = r.json;
  if(!j || !j.ok){
    return { ok:false, error:"OWNER_QR_IMAGE_UPLOAD_API_NOT_OK", detail:j || r };
  }
  return { ok:true, destination: j.destination || null };
}

async function deleteOwnerQrDestinationImageRequest(path){
  const r = await safeInternalRequest(path, {
    method: "DELETE"
  });
  if(!r.ok){
    return {
      ok:false,
      error:r.json?.error || "OWNER_QR_IMAGE_DELETE_FETCH_FAILED",
      detail:r
    };
  }
  const j = r.json;
  if(!j || !j.ok){
    return { ok:false, error:"OWNER_QR_IMAGE_DELETE_API_NOT_OK", detail:j || r };
  }
  return { ok:true, destination: j.destination || null };
}

export async function getSalonOwnerQrDestinations(salonSlug = getSalonSlug()){
  return getOwnerQrDestinationsRequest(`/salons/${salonSlug}/money-core/owner-qr-destinations`);
}

export async function getSalonActiveOwnerQrDestination(salonSlug = getSalonSlug()){
  return getOwnerQrDestinationsRequest(`/salons/${salonSlug}/money-core/owner-qr-destinations/active`);
}

export async function createSalonOwnerQrDestination(salonSlug = getSalonSlug(), payload = {}){
  const r = await safeInternalJson(`/salons/${salonSlug}/money-core/owner-qr-destinations`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"SALON_OWNER_QR_DESTINATION_CREATE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_OWNER_QR_DESTINATION_CREATE_API_NOT_OK", detail:j };
  return { ok:true, destination: j.destination || null };
}

export async function updateSalonOwnerQrDestination(salonSlug = getSalonSlug(), destinationId, payload = {}){
  return mutateOwnerQrDestinationRequest(`/salons/${salonSlug}/money-core/owner-qr-destinations/${encodeURIComponent(String(destinationId || "").trim())}`, payload);
}

export async function deactivateSalonOwnerQrDestination(salonSlug = getSalonSlug(), destinationId){
  return mutateOwnerQrDestinationRequest(`/salons/${salonSlug}/money-core/owner-qr-destinations/${encodeURIComponent(String(destinationId || "").trim())}/deactivate`, {});
}

export async function uploadSalonOwnerQrDestinationImage(salonSlug = getSalonSlug(), destinationId, file){
  return uploadOwnerQrDestinationImageRequest(`/salons/${salonSlug}/money-core/owner-qr-destinations/${encodeURIComponent(String(destinationId || "").trim())}/image`, file);
}

export async function deleteSalonOwnerQrDestinationImage(salonSlug = getSalonSlug(), destinationId){
  return deleteOwnerQrDestinationImageRequest(`/salons/${salonSlug}/money-core/owner-qr-destinations/${encodeURIComponent(String(destinationId || "").trim())}/image`);
}

export async function getMasters(salonSlug = getSalonSlug()){
  const r = await safeInternalJson(`/salons/${salonSlug}/masters`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTERS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(Array.isArray(j)) return { ok:true, masters: j };
  if(!j || j.ok === false) return { ok:false, error:"MASTERS_API_NOT_OK", detail:j };
  return { ok:true, masters: j.masters || j.items || j.data?.masters || [] };
}

export async function getClients(salonSlug = getSalonSlug()){
  const r = await safeInternalJson(`/salons/${salonSlug}/clients`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"CLIENTS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"CLIENTS_API_NOT_OK", detail:j };
  return { ok:true, clients: j.clients || [] };
}

export async function getSalonMetrics(salonSlug = getSalonSlug()){
  return getMetrics(salonSlug);
}

export async function getSalonMasters(salonSlug = getSalonSlug()){
  return getMasters(salonSlug);
}

export async function getSalonWalletBalance(salonSlug = getSalonSlug()){
  const r = await safeInternalJson(`/salons/${salonSlug}/wallet-balance`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"SALON_WALLET_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_WALLET_API_NOT_OK", detail:j };
  return { ok:true, wallet: j.wallet || j.data?.wallet || j.data || j };
}

export async function getSalonSettlements(salonSlug = getSalonSlug()){
  const r = await safeInternalJson(`/salons/${salonSlug}/settlements`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"SALON_SETTLEMENTS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_SETTLEMENTS_API_NOT_OK", detail:j };
  return {
    ok:true,
    settlements: j.settlements || j.periods || j.items || j.data?.settlements || []
  };
}

export async function getSalonPayouts(salonSlug = getSalonSlug()){
  const r = await safeInternalJson(`/salons/${salonSlug}/payouts`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"SALON_PAYOUTS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_PAYOUTS_API_NOT_OK", detail:j };
  return {
    ok:true,
    payouts: j.payouts || j.items || j.data?.payouts || []
  };
}

export async function getSalonLedger(salonSlug = getSalonSlug()){
  const r = await safeInternalJson(`/salons/${salonSlug}/ledger`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"SALON_LEDGER_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_LEDGER_API_NOT_OK", detail:j };
  return {
    ok:true,
    ledger: j.ledger || j.entries || j.items || j.data?.ledger || []
  };
}

export async function getSalonContracts(salonSlug = getSalonSlug()){
  const r = await safeInternalJson(`/salons/${salonSlug}/contracts`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"SALON_CONTRACTS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_CONTRACTS_API_NOT_OK", detail:j };
  return {
    ok:true,
    contracts: j.contracts || j.items || j.data?.contracts || []
  };
}

export async function getSalonRentObligations(salonSlug = getSalonSlug(), params = {}){
  const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
  const suffix = buildQuery({
    status: params?.status,
    from: params?.from,
    to: params?.to
  });
  const r = await safeInternalJson(`/salons/${safeSlug}/rent-obligations${suffix}`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"SALON_RENT_OBLIGATIONS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_RENT_OBLIGATIONS_API_NOT_OK", detail:j };
  return {
    ok:true,
    obligations: j.obligations || [],
    summary: j.summary || null
  };
}

export async function getSalonSalaryObligations(salonSlug = getSalonSlug(), params = {}){
  const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
  const suffix = buildQuery({
    status: params?.status,
    from: params?.from,
    to: params?.to
  });
  const r = await safeInternalJson(`/salons/${safeSlug}/salary-obligations${suffix}`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"SALON_SALARY_OBLIGATIONS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_SALARY_OBLIGATIONS_API_NOT_OK", detail:j };
  return {
    ok:true,
    obligations: j.obligations || [],
    summary: j.summary || null
  };
}

export async function createSalonContract(salonSlug = getSalonSlug(), payload = {}){
  const r = await safeInternalJson(`/salons/${salonSlug}/contracts`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
  if(!r.ok) return { ok:false, error:"SALON_CONTRACT_CREATE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_CONTRACT_CREATE_API_NOT_OK", detail:j };
  return { ok:true, contract: j.contract || j.data || j };
}

export async function acceptContract(contractId){
  const r = await safeInternalJson(`/contracts/${contractId}/accept`, { method: "POST" });
  if(!r.ok) return { ok:false, error:"CONTRACT_ACCEPT_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"CONTRACT_ACCEPT_API_NOT_OK", detail:j };
  return { ok:true, contract: j.contract || j.data || j };
}

export async function archiveContract(contractId){
  const r = await safeInternalJson(`/contracts/${contractId}/archive`, { method: "POST" });
  if(!r.ok) return { ok:false, error:"CONTRACT_ARCHIVE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"CONTRACT_ARCHIVE_API_NOT_OK", detail:j };
  return { ok:true, contract: j.contract || j.data || j };
}

export async function getSalonServices(salonSlug = getSalonSlug()){
  const r = await safeInternalJson(`/salons/${salonSlug}/services`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"SALON_SERVICES_FETCH_FAILED", detail:r };
  const j = r.json;
  if(Array.isArray(j)) return { ok:true, services: j };
  if(!j || j.ok === false) return { ok:false, error:"SALON_SERVICES_API_NOT_OK", detail:j };
  return { ok:true, services: j.services || j.items || j.data?.services || [] };
}

export async function terminateSalonMaster(salonSlug = getSalonSlug(), masterId){
  const r = await safeInternalJson(`/salons/${salonSlug}/masters/${masterId}/terminate`, {
    method: "POST"
  });
  if(!r.ok) return { ok:false, error:"SALON_MASTER_TERMINATE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || j.ok === false) return { ok:false, error:"SALON_MASTER_TERMINATE_API_NOT_OK", detail:j };
  return { ok:true, result: j };
}

export async function activateSalonMaster(salonSlug = getSalonSlug(), masterId){
  const r = await safeInternalJson(`/salons/${salonSlug}/masters/${masterId}/activate`, {
    method: "POST"
  });
  if(!r.ok) return { ok:false, error:"SALON_MASTER_ACTIVATE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || j.ok === false) return { ok:false, error:"SALON_MASTER_ACTIVATE_API_NOT_OK", detail:j };
  return { ok:true, result: j };
}

export async function provisionMaster(payload = {}){
  const r = await safeInternalJson(`/provision/masters`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
  if(!r.ok) return { ok:false, error:"PROVISION_MASTER_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || j.ok === false) return { ok:false, error:"PROVISION_MASTER_API_NOT_OK", detail:j };
  return { ok:true, result: j };
}

// Profile changes use the EXISTING canonical salon/master root paths.
// Transport, bearer header and locale are supplied by safeInternalJson only.
async function patchCanonicalOwnerProfile(ownerType, ownerSlug, payload, { signal } = {}){
  const section = ownerType === "salon" ? "salons" : ownerType === "master" ? "masters" : null;
  if(!section || !ownerSlug) throw new Error("PROFILE_TARGET_INVALID");
  const r = await safeInternalJson(`/${section}/${encodeURIComponent(String(ownerSlug).trim())}`, {
    method: "PATCH", cache: "no-store", signal,
    body: JSON.stringify(payload)
  });
  if(!r.ok || !r.json?.ok) {
    const problem = new Error(String(r.json?.error || "PROFILE_UPDATE_FAILED"));
    problem.status = r.status || r.json?.status || 0;
    throw problem;
  }
  return r.json;
}

export function patchSalonProfile(salonSlug, payload, options = {}){
  return patchCanonicalOwnerProfile("salon", salonSlug, payload, options);
}

export function patchMasterProfile(masterSlug, payload, options = {}){
  return patchCanonicalOwnerProfile("master", masterSlug, payload, options);
}

// Canonical SDK HTTP transport for existing US/USD service-price link.
async function requestUsOwnerServicePrice(ownerType, ownerSlug, serviceLinkId,
  { method = "GET", amountMinor, expectedVersion, signal } = {}) {
  const type=String(ownerType || "").trim();
  const slug=String(ownerSlug || "").trim();
  const id=Number(serviceLinkId);
  if (!["salon","master"].includes(type) ||
      !/^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/.test(slug) ||
      !Number.isSafeInteger(id) || id < 1 ||
      !/^[1-9][0-9]*$/.test(String(serviceLinkId)) ||
      !["GET","PUT"].includes(method)) {
    throw new Error("US_PRICE_TARGET_INVALID");
  }
  if (!getAuthAccessToken()) {
    const error=new Error("US_PRICE_OWNER_SESSION_REQUIRED");
    error.status=401;
    throw error;
  }
  const path=`/us-service-prices/${encodeURIComponent(type)}/${encodeURIComponent(slug)}/${id}`;
  const r=await safeInternalJson(path,{
    method,cache:"no-store",signal,credentials:"omit",
    ...(method==="PUT"
      ? {body:JSON.stringify({amount_minor:amountMinor,expected_version:expectedVersion})}
      : {})
  });
  if (!r.ok || r.json?.ok!==true) {
    const error=new Error(String(r.json?.error||"US_PRICE_REQUEST_FAILED"));
    error.status=Number(r.status||0);
    throw error;
  }
  return r.json;
}

export function getUsOwnerServicePrice(ownerType, ownerSlug, serviceLinkId,
  { signal } = {}) {
  return requestUsOwnerServicePrice(ownerType,ownerSlug,serviceLinkId,
    {method:"GET",signal});
}

export function putUsOwnerServicePrice(ownerType, ownerSlug, serviceLinkId,
  amountMinor, expectedVersion, { signal } = {}) {
  if (!Number.isSafeInteger(amountMinor) || !Number.isSafeInteger(expectedVersion)
      || expectedVersion < 0) {
    const error=new Error("US_PRICE_AMOUNT_OR_VERSION_INVALID");
    error.status=400;
    throw error;
  }
  return requestUsOwnerServicePrice(ownerType,ownerSlug,serviceLinkId,
    {method:"PUT",amountMinor,expectedVersion,signal});
}

/* ===============================
   MASTER API
================================ */

export async function getMaster(masterSlug = getMasterSlug(), { signal } = {}){
  const r = await safeInternalJson(`/masters/${encodeURIComponent(String(masterSlug || "").trim())}`, {
    method: "GET", cache: "no-store", signal
  });
  if(!r.ok) return { ok:false, error:"MASTER_FETCH_FAILED", detail:r };

  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_API_NOT_OK", detail:j };

  return {
    ok:true,
    master: j.master,
    billing_access: j.billing_access || null,
    profile: j.profile || null,
    profile_revision: j.profile_revision || null,
    profile_editable_fields: j.profile_editable_fields || null,
    profile_unsupported_fields: j.profile_unsupported_fields || null,
    profile_can_write: j.profile_can_write,
    profile_saved: j.profile_saved,
  };
}

export async function getMasterMetrics(masterSlug = getMasterSlug()){
  const r = await safeInternalJson(`/masters/${masterSlug}/metrics`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_METRICS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_METRICS_API_NOT_OK", detail:j };
  return { ok:true, metrics: j.metrics || {} };
}

export async function getMasterBookings(
  masterSlug = getMasterSlug(), {usLocationScope = false} = {}
){
  // Keep the KG/KZ request EXACTLY as it was: URL and fetch options.
  // Location enrichment is opt-in only for the US master schedule.
  const path = usLocationScope
    ? `/masters/${encodeURIComponent(String(masterSlug || "").trim())}/bookings?calendar_scope=us_location`
    : `/masters/${masterSlug}/bookings`;
  const r = await safeInternalJson(path,
    usLocationScope ? {method:"GET",cache:"no-store"} : {method:"GET"});
  if(!r.ok) return { ok:false, error:"MASTER_BOOKINGS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_BOOKINGS_API_NOT_OK", detail:j };
  // The regular KG/KZ bookings contract is unchanged.
  return usLocationScope
    ? {ok:true,bookings:j.bookings || [],calendar_scope:j.calendar_scope,
       market_code:j.market_code}
    : {ok:true,bookings:j.bookings || []};
}

// US-MASTER-BOOKING-02: a master-only manual booking via the SAME
// canonical public transaction after server-side direct owner verification.
// Idempotency key must remain unchanged while the request is uncertain.
export async function postUsMasterManualBooking(masterSlug,body,idempotencyKey) {
  const slug=String(masterSlug||"").trim();
  if(!/^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/.test(slug)||
     typeof idempotencyKey!=="string"||
     !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)||
     !getAuthAccessToken()) {
    throw Error("US_MANUAL_MASTER_SESSION_OR_KEY_REQUIRED");
  }
  const r=await safeInternalJson(
    "/masters/"+encodeURIComponent(slug)+"/us-manual-bookings",
    {method:"POST",cache:"no-store",credentials:"omit",
     headers:{"idempotency-key":idempotencyKey},
     body:JSON.stringify(body)}
  );
  if(!r.ok||r.json?.ok!==true) {
    const error=new Error(String(r.json?.error||"US_MANUAL_BOOKING_FAILED"));
    error.status=Number(r.status||0);
    throw error;
  }
  return r.json;
}

// Existing canonical master router: US-only location working hours.
// All network/auth work remains in safeInternalJson; no second transport.
async function masterUsHoursRequest(masterSlug,{method="GET",
  salonSlug="",locationCode="",body=null,signal}={}){
  const master=String(masterSlug||"").trim();
  const salon=String(salonSlug||"").trim();
  const location=String(locationCode||"").trim();
  if(!/^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/.test(master) ||
     (!!salon !== !!location) || (method!=="GET" && method!=="PUT") ||
     (method==="PUT" && !salon) ||
     (salon && !/^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/.test(salon)) ||
     (location && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(location))) {
    throw new Error("US_MASTER_HOURS_SCOPE_INVALID");
  }
  const suffix=salon
    ? "?salon_slug="+encodeURIComponent(salon)+"&location_code="+
      encodeURIComponent(location) : "";
  const r=await safeInternalJson(
    `/masters/${encodeURIComponent(master)}/us-working-hours${suffix}`,
    {method,cache:"no-store",signal,
      ...(method==="PUT"?{body:JSON.stringify(body)}:{})}
  );
  if(!r.ok || r.json?.ok!==true){
    const detail=r.json||r.detail?.json||{};
    const problem=new Error(String(detail.error||r.error||"US_MASTER_HOURS_REQUEST_FAILED"));
    problem.status=Number(r.status||r.detail?.status||0);
    throw problem;
  }
  return r.json;
}

export async function getMasterUsWorkingHours(
  masterSlug,{salonSlug="",locationCode="",signal}={}
){
  return masterUsHoursRequest(masterSlug,{
    method:"GET",salonSlug,locationCode,signal,
  });
}

export async function putMasterUsWorkingHours(
  masterSlug,{salonSlug,locationCode,body,signal}={}
){
  return masterUsHoursRequest(masterSlug,{
    method:"PUT",salonSlug,locationCode,body,signal,
  });
}

export async function getMasterPendingCashBookings(masterSlug = getMasterSlug()){
  const r = await safeInternalJson(`/masters/${masterSlug}/pending-cash-bookings`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_PENDING_CASH_BOOKINGS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_PENDING_CASH_BOOKINGS_API_NOT_OK", detail:j };
  return {
    ok:true,
    bookings: j.bookings || [],
    count: Number(j.count || 0),
    amount: j.amount || 0
  };
}

export async function getMasterOwnerQrDestinations(masterSlug = getMasterSlug()){
  return getOwnerQrDestinationsRequest(`/masters/${masterSlug}/money-core/owner-qr-destinations`);
}

export async function getMasterActiveOwnerQrDestination(masterSlug = getMasterSlug()){
  return getOwnerQrDestinationsRequest(`/masters/${masterSlug}/money-core/owner-qr-destinations/active`);
}

export async function createMasterOwnerQrDestination(masterSlug = getMasterSlug(), payload = {}){
  const r = await safeInternalJson(`/masters/${masterSlug}/money-core/owner-qr-destinations`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"MASTER_OWNER_QR_DESTINATION_CREATE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_OWNER_QR_DESTINATION_CREATE_API_NOT_OK", detail:j };
  return { ok:true, destination: j.destination || null };
}

export async function updateMasterOwnerQrDestination(masterSlug = getMasterSlug(), destinationId, payload = {}){
  return mutateOwnerQrDestinationRequest(`/masters/${masterSlug}/money-core/owner-qr-destinations/${encodeURIComponent(String(destinationId || "").trim())}`, payload);
}

export async function deactivateMasterOwnerQrDestination(masterSlug = getMasterSlug(), destinationId){
  return mutateOwnerQrDestinationRequest(`/masters/${masterSlug}/money-core/owner-qr-destinations/${encodeURIComponent(String(destinationId || "").trim())}/deactivate`, {});
}

export async function uploadMasterOwnerQrDestinationImage(masterSlug = getMasterSlug(), destinationId, file){
  return uploadOwnerQrDestinationImageRequest(`/masters/${masterSlug}/money-core/owner-qr-destinations/${encodeURIComponent(String(destinationId || "").trim())}/image`, file);
}

export async function deleteMasterOwnerQrDestinationImage(masterSlug = getMasterSlug(), destinationId){
  return deleteOwnerQrDestinationImageRequest(`/masters/${masterSlug}/money-core/owner-qr-destinations/${encodeURIComponent(String(destinationId || "").trim())}/image`);
}

export async function createPendingOwnerQrPayment(payload = {}){
  const r = await safeInternalJson(`/payments/owner-qr/pending`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"OWNER_QR_PENDING_PAYMENT_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"OWNER_QR_PENDING_PAYMENT_API_NOT_OK", detail:j };
  return { ok:true, payment: j.payment || null, qr_destination: j.qr_destination || null };
}

export async function confirmOwnerQrPayment(paymentId){
  const safePaymentId = Number(paymentId);
  const r = await safeInternalJson(`/payments/owner-qr/${encodeURIComponent(String(Number.isInteger(safePaymentId) && safePaymentId > 0 ? safePaymentId : ""))}/confirm`, {
    method: "POST",
    body: JSON.stringify({})
  });
  if(!r.ok) return { ok:false, error:"OWNER_QR_CONFIRM_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"OWNER_QR_CONFIRM_API_NOT_OK", detail:j };
  return { ok:true, payment: j.payment || null, obligations: j.obligations || [] };
}

export async function rejectOwnerQrPayment(paymentId, rejectionReason){
  const safePaymentId = Number(paymentId);
  const r = await safeInternalJson(`/payments/owner-qr/${encodeURIComponent(String(Number.isInteger(safePaymentId) && safePaymentId > 0 ? safePaymentId : ""))}/reject`, {
    method: "POST",
    body: JSON.stringify({
      rejection_reason: String(rejectionReason || "").trim()
    })
  });
  if(!r.ok) return { ok:false, error:"OWNER_QR_REJECT_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"OWNER_QR_REJECT_API_NOT_OK", detail:j };
  return { ok:true, payment: j.payment || null, obligations: j.obligations || [] };
}

export async function getSalonOwnerQrPayments(salonSlug = getSalonSlug()){
  const r = await safeInternalJson(`/salons/${salonSlug}/owner-qr-payments`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"SALON_OWNER_QR_PAYMENTS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_OWNER_QR_PAYMENTS_API_NOT_OK", detail:j };
  return { ok:true, payments: j.payments || [] };
}

export async function getMasterOwnerQrPayments(masterSlug = getMasterSlug()){
  const r = await safeInternalJson(`/masters/${masterSlug}/owner-qr-payments`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_OWNER_QR_PAYMENTS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_OWNER_QR_PAYMENTS_API_NOT_OK", detail:j };
  return { ok:true, payments: j.payments || [] };
}

export async function getOwnerQrObligations(ownerType, ownerId){
  const safeOwnerType = encodeURIComponent(String(ownerType || "").trim());
  const safeOwnerId = encodeURIComponent(String(Number.isInteger(Number(ownerId)) && Number(ownerId) > 0 ? Number(ownerId) : ""));
  const r = await safeInternalJson(`/money-core/owners/${safeOwnerType}/${safeOwnerId}/owner-obligations`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"OWNER_QR_OBLIGATIONS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"OWNER_QR_OBLIGATIONS_API_NOT_OK", detail:j };
  return {
    ok:true,
    owner_type: j.owner_type || null,
    owner_id: j.owner_id || null,
    outgoing_open_total: j.outgoing_open_total || 0,
    incoming_open_total: j.incoming_open_total || 0,
    rows: j.rows || []
  };
}

export async function postMasterPushSubscription(masterSlug = getMasterSlug(), payload = {}){
  const safeSlug = encodeURIComponent(String(masterSlug || "").trim());
  const r = await safeInternalJson(`/masters/${safeSlug}/push-subscriptions`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"MASTER_PUSH_SUBSCRIPTION_SAVE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_PUSH_SUBSCRIPTION_SAVE_API_NOT_OK", detail:j };
  return { ok:true, result: j };
}

export async function deleteMasterPushSubscription(masterSlug = getMasterSlug(), deviceId){
  const safeSlug = encodeURIComponent(String(masterSlug || "").trim());
  const safeDeviceId = encodeURIComponent(String(deviceId || "").trim());
  const r = await safeInternalJson(`/masters/${safeSlug}/push-subscriptions/${safeDeviceId}`, {
    method: "DELETE"
  });
  if(!r.ok) return { ok:false, error:"MASTER_PUSH_SUBSCRIPTION_REVOKE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_PUSH_SUBSCRIPTION_REVOKE_API_NOT_OK", detail:j };
  return { ok:true, result: j };
}

export async function confirmSalonCashPayment(payload = {}){
  const r = await safeInternalJson(`/payments/direct/salon/confirm-cash`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"SALON_CASH_CONFIRM_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_CASH_CONFIRM_API_NOT_OK", detail:j };
  return { ok:true, result: j };
}

export async function confirmSalonRentPayment(salonSlug = getSalonSlug(), payload = {}){
  const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
  const r = await safeInternalJson(`/salons/${safeSlug}/rent-payments/confirm`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"SALON_RENT_PAYMENT_CONFIRM_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_RENT_PAYMENT_CONFIRM_API_NOT_OK", detail:j };
  return { ok:true, result: j };
}

export async function confirmSalonSalaryObligation(salonSlug = getSalonSlug(), payload = {}){
  const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
  const r = await safeInternalJson(`/salons/${safeSlug}/salary-obligations/confirm`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"SALON_SALARY_OBLIGATION_CONFIRM_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_SALARY_OBLIGATION_CONFIRM_API_NOT_OK", detail:j };
  return { ok:true, result: j };
}

export async function confirmMasterCashPayment(payload = {}){
  const r = await safeInternalJson(`/payments/direct/master/confirm-cash`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"MASTER_CASH_CONFIRM_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_CASH_CONFIRM_API_NOT_OK", detail:j };
  return { ok:true, result: j };
}

export async function getMasterClients(masterSlug = getMasterSlug()){
  const r = await safeInternalJson(`/masters/${masterSlug}/clients`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_CLIENTS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_CLIENTS_API_NOT_OK", detail:j };
  return { ok:true, clients: j.clients || [] };
}

export async function getMasterServices(masterSlug = getMasterSlug()){
  const r = await safeInternalJson(`/masters/${masterSlug}/services`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_SERVICES_FETCH_FAILED", detail:r };
  const j = r.json;
  if(Array.isArray(j)) return { ok:true, services: j };
  if(!j || j.ok === false) return { ok:false, error:"MASTER_SERVICES_API_NOT_OK", detail:j };
  return { ok:true, services: j.services || j.items || j.data?.services || [] };
}

export async function updateMasterService(masterSlug = getMasterSlug(), serviceId, payload = {}){
  const r = await safeInternalJson(`/masters/${masterSlug}/services/${serviceId}`, {
    method: "PATCH",
    body: JSON.stringify(payload)
  });
  if(!r.ok) return { ok:false, error:"MASTER_SERVICE_UPDATE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_SERVICE_UPDATE_API_NOT_OK", detail:j };
  return { ok:true, service: j.service || j.item || j.data || j };
}

// US-SERVICES-01: reuse the canonical owner token/base/JSON error transport.
function scopedUsServiceLinkPath(ownerType,ownerSlug) {
  if (!["salon","master"].includes(ownerType) ||
      typeof ownerSlug!=="string" ||
      !/^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/.test(ownerSlug)) {
    throw Error("US_SERVICE_LINK_OWNER_INVALID");
  }
  return "/us-service-links/"+ownerType+"/"+encodeURIComponent(ownerSlug);
}

export async function getUsScopedServiceLinkOptions(ownerType,ownerSlug,{signal}={}) {
  const response=await safeInternalRequest(
    scopedUsServiceLinkPath(ownerType,ownerSlug)+"/options",
    {method:"GET",signal});
  if (!response.ok||response.json?.ok!==true) {
    throw Error(String(response.json?.error||"US_SERVICE_LINK_OPTIONS_UNAVAILABLE"));
  }
  const data=response.json;
  if(data.market_code!=="US"||data.currency_code!=="USD"||
     data.owner_type!==ownerType||data.owner_slug!==ownerSlug||
     !Array.isArray(data.salons)||!Array.isArray(data.masters)||
     !Array.isArray(data.catalog_services)) {
    throw Error("US_SERVICE_LINK_OPTIONS_CONTRACT_MISMATCH");
  }
  return data;
}

export async function createUsScopedServiceLink(ownerType,ownerSlug,payload,{signal}={}) {
  const response=await safeInternalRequest(
    scopedUsServiceLinkPath(ownerType,ownerSlug),
    {method:"POST",signal,
     headers:{"Content-Type":"application/json"},
     body:JSON.stringify(payload)});
  if (!response.ok||response.json?.ok!==true) {
    throw Error(String(response.json?.error||"US_SERVICE_LINK_SAVE_UNAVAILABLE"));
  }
  return response.json;
}

export async function attachSalonService(salonSlug = getSalonSlug(), payload = {}){
  const r = await safeInternalJson(`/salons/${salonSlug}/services`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
  if(!r.ok) return { ok:false, error:"SALON_SERVICE_ATTACH_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_SERVICE_ATTACH_API_NOT_OK", detail:j };
  return { ok:true, service: j.service || j.item || j.data || j };
}

export async function postSalonPushSubscription(salonSlug = getSalonSlug(), payload = {}){
  const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
  const r = await safeInternalJson(`/salons/${safeSlug}/push-subscriptions`, {
    method: "POST",
    body: JSON.stringify(payload || {})
  });
  if(!r.ok) return { ok:false, error:"SALON_PUSH_SUBSCRIPTION_SAVE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_PUSH_SUBSCRIPTION_SAVE_API_NOT_OK", detail:j };
  return { ok:true, result: j };
}

export async function deleteSalonPushSubscription(salonSlug = getSalonSlug(), deviceId){
  const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
  const safeDeviceId = encodeURIComponent(String(deviceId || "").trim());
  const r = await safeInternalJson(`/salons/${safeSlug}/push-subscriptions/${safeDeviceId}`, {
    method: "DELETE"
  });
  if(!r.ok) return { ok:false, error:"SALON_PUSH_SUBSCRIPTION_REVOKE_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_PUSH_SUBSCRIPTION_REVOKE_API_NOT_OK", detail:j };
  return { ok:true, result: j };
}

export async function getMasterWalletBalance(masterSlug = getMasterSlug()){
  const r = await safeInternalJson(`/masters/${masterSlug}/wallet-balance`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_WALLET_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_WALLET_API_NOT_OK", detail:j };
  return { ok:true, wallet: j.wallet || j.data?.wallet || j.data || j };
}

export async function getMasterSettlements(masterSlug = getMasterSlug()){
  const r = await safeInternalJson(`/masters/${masterSlug}/settlements`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_SETTLEMENTS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_SETTLEMENTS_API_NOT_OK", detail:j };
  return {
    ok:true,
    settlements: j.settlements || j.periods || j.items || j.data?.settlements || []
  };
}

export async function getMasterPayouts(masterSlug = getMasterSlug()){
  const r = await safeInternalJson(`/masters/${masterSlug}/payouts`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_PAYOUTS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_PAYOUTS_API_NOT_OK", detail:j };
  return {
    ok:true,
    payouts: j.payouts || j.items || j.data?.payouts || []
  };
}

export async function getMasterLedger(masterSlug = getMasterSlug()){
  const r = await safeInternalJson(`/masters/${masterSlug}/ledger`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_LEDGER_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_LEDGER_API_NOT_OK", detail:j };
  return {
    ok:true,
    ledger: j.ledger || j.entries || j.items || j.data?.ledger || []
  };
}

export async function getMasterActiveContract(masterSlug = getMasterSlug()){
  const r = await safeInternalJson(`/contracts/master/${masterSlug}/active`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_ACTIVE_CONTRACT_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_ACTIVE_CONTRACT_API_NOT_OK", detail:j };
  return {
    ok:true,
    contract: j.contract || j.active_contract || j.data || null
  };
}

export async function getMasterContractHistory(masterSlug = getMasterSlug()){
  const r = await safeInternalJson(`/contracts/master/${masterSlug}/history`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_CONTRACT_HISTORY_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_CONTRACT_HISTORY_API_NOT_OK", detail:j };
  return {
    ok:true,
    history: j.history || j.contracts || j.items || []
  };
}

export async function getMasterRentObligations(masterSlug = getMasterSlug(), params = {}){
  const safeSlug = encodeURIComponent(String(masterSlug || "").trim());
  const suffix = buildQuery({
    status: params?.status,
    from: params?.from,
    to: params?.to
  });
  const r = await safeInternalJson(`/masters/${safeSlug}/rent-obligations${suffix}`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_RENT_OBLIGATIONS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_RENT_OBLIGATIONS_API_NOT_OK", detail:j };
  return {
    ok:true,
    obligations: j.obligations || [],
    summary: j.summary || null
  };
}

export async function getMasterSalaryObligations(masterSlug = getMasterSlug(), params = {}){
  const safeSlug = encodeURIComponent(String(masterSlug || "").trim());
  const suffix = buildQuery({
    status: params?.status,
    from: params?.from,
    to: params?.to
  });
  const r = await safeInternalJson(`/masters/${safeSlug}/salary-obligations${suffix}`, { method: "GET" });
  if(!r.ok) return { ok:false, error:"MASTER_SALARY_OBLIGATIONS_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_SALARY_OBLIGATIONS_API_NOT_OK", detail:j };
  return {
    ok:true,
    obligations: j.obligations || [],
    summary: j.summary || null
  };
}

/* ===============================
   BOOKING ACTIONS
================================ */

// All salon booking lifecycle actions use the existing authorized tenant route.
export async function bookingAction(id, action, salonSlug){
  const normalizedAction=String(action||"").trim().toLowerCase();
  const slug=String(salonSlug||"");
  if(!/^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/.test(slug) ||
     !/^[1-9][0-9]*$/.test(String(id)) || !Number.isSafeInteger(Number(id)) ||
     !["confirm","complete","cancel"].includes(normalizedAction))
    return {ok:false,error:"BOOKING_ACTION_TARGET_INVALID"};
  const context=captureAuthContext();
  if(!context.token)return {ok:false,error:"BOOKING_OWNER_SESSION_REQUIRED"};
  const r=await safeJson(
    API_BASE.slice(0,-"/internal".length)+"/public/salons/"+encodeURIComponent(slug)+"/bookings/"+encodeURIComponent(String(id))+"/lifecycle",
    {method:"POST",cache:"no-store",headers:buildJsonHeaders({Authorization:"Bearer "+context.token}),
      body:JSON.stringify({action:normalizedAction})});
  assertAuthContext(context);
  const expected={confirm:"confirmed",complete:"completed",cancel:"cancelled"}[normalizedAction];
  const acceptable=[expected,...(normalizedAction==="confirm"?["already_confirmed"]:normalizedAction==="cancel"?["already_cancelled"]:[])];
  if(!r.ok || r.json?.ok!==true || !acceptable.includes(r.json.status))
    return {ok:false,error:"BOOKING_ACTION_API_NOT_OK",detail:r};
  return {ok:true,result:r.json};
}

/* ===============================
   CREATE BOOKING
================================ */

export async function createBooking(payload){
  const r = await safeInternalJson(
    `/bookings/create`,
    {
      method:"POST",
      body: JSON.stringify(payload)
    }
  );

  if(!r.ok) return { ok:false, error:"CREATE_BOOKING_FETCH_FAILED", detail:r };

  const j = r.json;

  if(!j || !j.ok) return { ok:false, error:"CREATE_BOOKING_API_NOT_OK", detail:j };

  return { ok:true, booking:j.booking };
}

/* ===============================
   MOVE BOOKING
================================ */

export async function moveBooking(id,start_at){
  const r = await safeInternalJson(
    `/bookings/${id}/move`,
    {
      method:"PATCH",
      body: JSON.stringify({ start_at })
    }
  );

  if(!r.ok) return { ok:false, error:"MOVE_BOOKING_FETCH_FAILED", detail:r };

  const j = r.json;

  if(!j || !j.ok) return { ok:false, error:"MOVE_BOOKING_API_NOT_OK", detail:j };

  return { ok:true, booking:j.booking };
}

/* ===============================
   WITHDRAWS (FIXED)
================================ */

export async function getSalonMoneyCoreSummary(salonSlug = getSalonSlug()){
  try{
    const r = await safeInternalJson(`/salons/${salonSlug}/money-core/summary`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"SALON_MONEY_CORE_SUMMARY_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"SALON_MONEY_CORE_SUMMARY_API_NOT_OK", detail:j };
    return { ok:true, summary:j.summary || j.data || j };
  }catch(e){
    return { ok:false, error:"SALON_MONEY_CORE_SUMMARY_FETCH_FAILED", detail:e };
  }
}

export async function getMasterMoneyCoreSummary(masterSlug = getMasterSlug()){
  try{
    const r = await safeInternalJson(`/masters/${masterSlug}/money-core/summary`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MASTER_MONEY_CORE_SUMMARY_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MASTER_MONEY_CORE_SUMMARY_API_NOT_OK", detail:j };
    return { ok:true, summary:j.summary || j.data || j };
  }catch(e){
    return { ok:false, error:"MASTER_MONEY_CORE_SUMMARY_FETCH_FAILED", detail:e };
  }
}

export async function getMoneyCoreFlags(){
  try{
    const r = await safeInternalJson(`/money-core/flags`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MONEY_CORE_FLAGS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MONEY_CORE_FLAGS_API_NOT_OK", detail:j };
    return { ok:true, flags: j.flags || j.data || j };
  }catch(e){
    return { ok:false, error:"MONEY_CORE_FLAGS_FETCH_FAILED", detail:e };
  }
}

function buildMoneyCoreSplitAllocationsQuery(params = {}){
  const query = new URLSearchParams();
  const allowed = [
    "provider_settlement_id",
    "payment_id",
    "booking_id",
    "owner_type",
    "owner_id",
    "status",
    "limit",
    "offset"
  ];

  allowed.forEach((key) => {
    const value = params?.[key];
    if(value !== undefined && value !== null && String(value).trim() !== ""){
      query.set(key, String(value).trim());
    }
  });

  const qs = query.toString();
  return qs ? `?${qs}` : "";
}

export async function getSalonSplitAllocations(salonSlug = getSalonSlug(), params = {}){
  try{
    const safeSlug = String(salonSlug || "").trim();
    if(!safeSlug){
      return { ok:false, error:"SALON_SLUG_REQUIRED" };
    }

    const ownerId = params?.owner_id ?? params?.ownerId;
    if(ownerId === undefined || ownerId === null || String(ownerId).trim() === ""){
      return { ok:false, error:"SALON_OWNER_ID_REQUIRED" };
    }

    const query = buildMoneyCoreSplitAllocationsQuery({
      ...params,
      owner_type: "salon",
      owner_id: ownerId
    });
    const r = await safeInternalJson(`/money-core/split-allocations${query}`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"SALON_SPLIT_ALLOCATIONS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"SALON_SPLIT_ALLOCATIONS_API_NOT_OK", detail:j };
    return { ok:true, allocations: Array.isArray(j.allocations) ? j.allocations : [] };
  }catch(e){
    return { ok:false, error:"SALON_SPLIT_ALLOCATIONS_FETCH_FAILED", detail:e };
  }
}

export async function getMasterSplitAllocations(masterSlug = getMasterSlug(), params = {}){
  try{
    const safeSlug = String(masterSlug || "").trim();
    if(!safeSlug){
      return { ok:false, error:"MASTER_SLUG_REQUIRED" };
    }

    const ownerId = params?.owner_id ?? params?.ownerId;
    if(ownerId === undefined || ownerId === null || String(ownerId).trim() === ""){
      return { ok:false, error:"MASTER_OWNER_ID_REQUIRED" };
    }

    const query = buildMoneyCoreSplitAllocationsQuery({
      ...params,
      owner_type: "master",
      owner_id: ownerId
    });
    const r = await safeInternalJson(`/money-core/split-allocations${query}`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MASTER_SPLIT_ALLOCATIONS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MASTER_SPLIT_ALLOCATIONS_API_NOT_OK", detail:j };
    return { ok:true, allocations: Array.isArray(j.allocations) ? j.allocations : [] };
  }catch(e){
    return { ok:false, error:"MASTER_SPLIT_ALLOCATIONS_FETCH_FAILED", detail:e };
  }
}

function normalizeOwnerBookingType(ownerType){
  const value = String(ownerType || "").trim().toLowerCase();
  if(value === "salon" || value === "master") return value;
  return "";
}

async function safeInternalBlob(path, opts = {}){
  const method = String(opts.method || "GET").toUpperCase();
  const headers = buildJsonHeaders(opts.headers || {}, false);
  const response = await fetch(`${API_BASE}${path}`, {
    ...opts,
    method,
    headers
  });

  if(!response.ok){
    let detail = null;

    try{
      const text = await response.text();
      detail = text ? JSON.parse(text) : null;
    }catch(e){
      detail = null;
    }

    return {
      ok: false,
      error: `HTTP_${response.status}`,
      detail: {
        status: response.status,
        body: detail
      }
    };
  }

  const blob = await response.blob();
  return { ok:true, blob, response };
}

export async function getOwnerBookingQrPayload(ownerType, slug){
  try{
    const safeOwnerType = normalizeOwnerBookingType(ownerType);
    const safeSlug = String(slug || "").trim();

    if(!safeOwnerType){
      return { ok:false, error:"OWNER_TYPE_INVALID" };
    }

    if(!safeSlug){
      return { ok:false, error:"OWNER_SLUG_REQUIRED" };
    }

    const r = await safeInternalJson(`/entry/${encodeURIComponent(safeOwnerType)}/${encodeURIComponent(safeSlug)}/qr-payload?target=booking`, {
      method: "GET"
    });

    if(!r.ok) return { ok:false, error:"OWNER_BOOKING_QR_PAYLOAD_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"OWNER_BOOKING_QR_PAYLOAD_API_NOT_OK", detail:j };
    return { ok:true, payload: j };
  }catch(e){
    return { ok:false, error:"OWNER_BOOKING_QR_PAYLOAD_FETCH_FAILED", detail:e };
  }
}

export async function getOwnerBookingQrPngBlob(ownerType, slug){
  try{
    const safeOwnerType = normalizeOwnerBookingType(ownerType);
    const safeSlug = String(slug || "").trim();

    if(!safeOwnerType){
      return { ok:false, error:"OWNER_TYPE_INVALID" };
    }

    if(!safeSlug){
      return { ok:false, error:"OWNER_SLUG_REQUIRED" };
    }

    const r = await safeInternalBlob(`/entry/${encodeURIComponent(safeOwnerType)}/${encodeURIComponent(safeSlug)}/qr.png?target=booking`, {
      method: "GET",
      headers: {
        Accept: "image/png"
      }
    });

    if(!r.ok) return { ok:false, error:"OWNER_BOOKING_QR_PNG_FETCH_FAILED", detail:r };
    return { ok:true, blob: r.blob };
  }catch(e){
    return { ok:false, error:"OWNER_BOOKING_QR_PNG_FETCH_FAILED", detail:e };
  }
}

export async function getInternalMobileConfig(){
  return safeInternalJson(`/mobile/config`, { method: "GET" });
}

export async function getInternalMobileLocations(){
  return safeInternalJson(`/mobile/locations`, { method: "GET" });
}

export async function getMoneyCoreDestinationProviders(filters = {}){
  try{
    const qs = new URLSearchParams();
    if(filters.method) qs.set("method", String(filters.method));
    if(typeof filters.enabled !== "undefined" && filters.enabled !== null && filters.enabled !== ""){
      qs.set("enabled", String(filters.enabled));
    }
    if(filters.country) qs.set("country", String(filters.country));

    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const r = await safeInternalJson(`/money-core/destination-providers${suffix}`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MONEY_CORE_DESTINATION_PROVIDERS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MONEY_CORE_DESTINATION_PROVIDERS_API_NOT_OK", detail:j };
    return { ok:true, providers:j.providers || j.data || j };
  }catch(e){
    return { ok:false, error:"MONEY_CORE_DESTINATION_PROVIDERS_FETCH_FAILED", detail:e };
  }
}

export async function getMoneyCoreOwnerWithdrawDestinations(ownerType, ownerId, filters = {}){
  try{
    const qs = new URLSearchParams();
    if(filters.method) qs.set("method", String(filters.method));
    if(filters.status) qs.set("status", String(filters.status));

    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const r = await safeInternalJson(`/money-core/owners/${encodeURIComponent(ownerType)}/${encodeURIComponent(ownerId)}/withdraw-destinations${suffix}`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_DESTINATIONS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_DESTINATIONS_API_NOT_OK", detail:j };
    return { ok:true, destinations:j.destinations || j.data || j };
  }catch(e){
    return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_DESTINATIONS_FETCH_FAILED", detail:e };
  }
}

export async function createMoneyCoreOwnerWithdrawDestination(ownerType, ownerId, payload = {}){
  try{
    const r = await safeInternalJson(`/money-core/owners/${encodeURIComponent(ownerType)}/${encodeURIComponent(ownerId)}/withdraw-destinations`, {
      method: "POST",
      body: JSON.stringify(payload || {})
    });
    if(!r.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_DESTINATION_CREATE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_DESTINATION_CREATE_API_NOT_OK", detail:j };
    return { ok:true, destination:j.destination || j.data || j };
  }catch(e){
    return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_DESTINATION_CREATE_FETCH_FAILED", detail:e };
  }
}

export async function updateMoneyCoreWithdrawDestination(destinationId, payload = {}){
  try{
    const r = await safeInternalJson(`/money-core/withdraw-destinations/${encodeURIComponent(destinationId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload || {})
    });
    if(!r.ok) return { ok:false, error:"MONEY_CORE_WITHDRAW_DESTINATION_UPDATE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MONEY_CORE_WITHDRAW_DESTINATION_UPDATE_API_NOT_OK", detail:j };
    return { ok:true, destination:j.destination || j.data || j };
  }catch(e){
    return { ok:false, error:"MONEY_CORE_WITHDRAW_DESTINATION_UPDATE_FETCH_FAILED", detail:e };
  }
}

export async function archiveMoneyCoreWithdrawDestination(destinationId){
  try{
    const r = await safeInternalJson(`/money-core/withdraw-destinations/${encodeURIComponent(destinationId)}/archive`, { method: "POST" });
    if(!r.ok) return { ok:false, error:"MONEY_CORE_WITHDRAW_DESTINATION_ARCHIVE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MONEY_CORE_WITHDRAW_DESTINATION_ARCHIVE_API_NOT_OK", detail:j };
    return { ok:true, destination:j.destination || j.data || j };
  }catch(e){
    return { ok:false, error:"MONEY_CORE_WITHDRAW_DESTINATION_ARCHIVE_FETCH_FAILED", detail:e };
  }
}

export async function getMoneyCoreOwnerWithdrawSettings(ownerType, ownerId){
  try{
    const r = await safeInternalJson(`/money-core/owners/${encodeURIComponent(ownerType)}/${encodeURIComponent(ownerId)}/withdraw-settings`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_SETTINGS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_SETTINGS_API_NOT_OK", detail:j };
    return { ok:true, settings:j.settings || j.data || j };
  }catch(e){
    return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_SETTINGS_FETCH_FAILED", detail:e };
  }
}

export async function updateMoneyCoreOwnerWithdrawSettings(ownerType, ownerId, payload = {}){
  try{
    const r = await safeInternalJson(`/money-core/owners/${encodeURIComponent(ownerType)}/${encodeURIComponent(ownerId)}/withdraw-settings`, {
      method: "PATCH",
      body: JSON.stringify(payload || {})
    });
    if(!r.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_SETTINGS_UPDATE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_SETTINGS_UPDATE_API_NOT_OK", detail:j };
    return { ok:true, settings:j.settings || j.data || j };
  }catch(e){
    return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_SETTINGS_UPDATE_FETCH_FAILED", detail:e };
  }
}

export async function getMoneyCoreOwnerWithdrawRequests(ownerType, ownerId, filters = {}){
  try{
    const qs = new URLSearchParams();
    if(filters.status) qs.set("status", String(filters.status));
    if(typeof filters.destination_id !== "undefined" && filters.destination_id !== null && filters.destination_id !== "") qs.set("destination_id", String(filters.destination_id));
    if(typeof filters.limit !== "undefined" && filters.limit !== null && filters.limit !== "") qs.set("limit", String(filters.limit));
    if(typeof filters.offset !== "undefined" && filters.offset !== null && filters.offset !== "") qs.set("offset", String(filters.offset));

    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const r = await safeInternalJson(`/money-core/owners/${encodeURIComponent(ownerType)}/${encodeURIComponent(ownerId)}/withdraw-requests${suffix}`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_REQUESTS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_REQUESTS_API_NOT_OK", detail:j };
    return { ok:true, requests:j.requests || j.data || j };
  }catch(e){
    return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_REQUESTS_FETCH_FAILED", detail:e };
  }
}

export async function createMoneyCoreOwnerWithdrawRequest(ownerType, ownerId, payload = {}){
  try{
    const r = await safeInternalJson(`/money-core/owners/${encodeURIComponent(ownerType)}/${encodeURIComponent(ownerId)}/withdraw-requests`, {
      method: "POST",
      body: JSON.stringify(payload || {})
    });
    if(!r.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_REQUEST_CREATE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_REQUEST_CREATE_API_NOT_OK", detail:j };
    return { ok:true, request:j.request || j.data || j, ledger:j.ledger || null };
  }catch(e){
    return { ok:false, error:"MONEY_CORE_OWNER_WITHDRAW_REQUEST_CREATE_FETCH_FAILED", detail:e };
  }
}

export async function getSalonWithdrawDestinations(salonSlug, filters = {}){
  try{
    const qs = new URLSearchParams();
    if(filters.method) qs.set("method", String(filters.method));
    if(filters.status) qs.set("status", String(filters.status));

    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const r = await safeInternalJson(`/salons/${encodeURIComponent(String(salonSlug || "").trim())}/money-core/withdraw-destinations${suffix}`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"SALON_WITHDRAW_DESTINATIONS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"SALON_WITHDRAW_DESTINATIONS_API_NOT_OK", detail:j };
    return { ok:true, destinations:j.destinations || j.data || j };
  }catch(e){
    return { ok:false, error:"SALON_WITHDRAW_DESTINATIONS_FETCH_FAILED", detail:e };
  }
}

export async function createSalonWithdrawDestination(salonSlug, payload = {}){
  try{
    const r = await safeInternalJson(`/salons/${encodeURIComponent(String(salonSlug || "").trim())}/money-core/withdraw-destinations`, {
      method: "POST",
      body: JSON.stringify(payload || {})
    });
    if(!r.ok) return { ok:false, error:"SALON_WITHDRAW_DESTINATION_CREATE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"SALON_WITHDRAW_DESTINATION_CREATE_API_NOT_OK", detail:j };
    return { ok:true, destination:j.destination || j.data || j };
  }catch(e){
    return { ok:false, error:"SALON_WITHDRAW_DESTINATION_CREATE_FETCH_FAILED", detail:e };
  }
}

export async function getSalonWithdrawSettings(salonSlug){
  try{
    const r = await safeInternalJson(`/salons/${encodeURIComponent(String(salonSlug || "").trim())}/money-core/withdraw-settings`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"SALON_WITHDRAW_SETTINGS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"SALON_WITHDRAW_SETTINGS_API_NOT_OK", detail:j };
    return { ok:true, settings:j.settings || j.data || j };
  }catch(e){
    return { ok:false, error:"SALON_WITHDRAW_SETTINGS_FETCH_FAILED", detail:e };
  }
}

export async function updateSalonWithdrawSettings(salonSlug, payload = {}){
  try{
    const r = await safeInternalJson(`/salons/${encodeURIComponent(String(salonSlug || "").trim())}/money-core/withdraw-settings`, {
      method: "PATCH",
      body: JSON.stringify(payload || {})
    });
    if(!r.ok) return { ok:false, error:"SALON_WITHDRAW_SETTINGS_UPDATE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"SALON_WITHDRAW_SETTINGS_UPDATE_API_NOT_OK", detail:j };
    return { ok:true, settings:j.settings || j.data || j };
  }catch(e){
    return { ok:false, error:"SALON_WITHDRAW_SETTINGS_UPDATE_FETCH_FAILED", detail:e };
  }
}

export async function getSalonWithdrawRequests(salonSlug, filters = {}){
  try{
    const qs = new URLSearchParams();
    if(filters.status) qs.set("status", String(filters.status));
    if(typeof filters.destination_id !== "undefined" && filters.destination_id !== null && filters.destination_id !== "") qs.set("destination_id", String(filters.destination_id));
    if(typeof filters.limit !== "undefined" && filters.limit !== null && filters.limit !== "") qs.set("limit", String(filters.limit));
    if(typeof filters.offset !== "undefined" && filters.offset !== null && filters.offset !== "") qs.set("offset", String(filters.offset));

    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const r = await safeInternalJson(`/salons/${encodeURIComponent(String(salonSlug || "").trim())}/money-core/withdraw-requests${suffix}`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"SALON_WITHDRAW_REQUESTS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"SALON_WITHDRAW_REQUESTS_API_NOT_OK", detail:j };
    return { ok:true, requests:j.requests || j.data || j };
  }catch(e){
    return { ok:false, error:"SALON_WITHDRAW_REQUESTS_FETCH_FAILED", detail:e };
  }
}

export async function createSalonWithdrawRequest(salonSlug, payload = {}){
  try{
    const r = await safeInternalJson(`/salons/${encodeURIComponent(String(salonSlug || "").trim())}/money-core/withdraw-requests`, {
      method: "POST",
      body: JSON.stringify(payload || {})
    });
    if(!r.ok) return { ok:false, error:"SALON_WITHDRAW_REQUEST_CREATE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"SALON_WITHDRAW_REQUEST_CREATE_API_NOT_OK", detail:j };
    return { ok:true, request:j.request || j.data || j, ledger:j.ledger || null };
  }catch(e){
    return { ok:false, error:"SALON_WITHDRAW_REQUEST_CREATE_FETCH_FAILED", detail:e };
  }
}

export async function getMasterWithdrawDestinations(masterSlug, filters = {}){
  try{
    const qs = new URLSearchParams();
    if(filters.method) qs.set("method", String(filters.method));
    if(filters.status) qs.set("status", String(filters.status));

    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const r = await safeInternalJson(`/masters/${encodeURIComponent(String(masterSlug || "").trim())}/money-core/withdraw-destinations${suffix}`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MASTER_WITHDRAW_DESTINATIONS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MASTER_WITHDRAW_DESTINATIONS_API_NOT_OK", detail:j };
    return { ok:true, destinations:j.destinations || j.data || j };
  }catch(e){
    return { ok:false, error:"MASTER_WITHDRAW_DESTINATIONS_FETCH_FAILED", detail:e };
  }
}

export async function createMasterWithdrawDestination(masterSlug, payload = {}){
  try{
    const r = await safeInternalJson(`/masters/${encodeURIComponent(String(masterSlug || "").trim())}/money-core/withdraw-destinations`, {
      method: "POST",
      body: JSON.stringify(payload || {})
    });
    if(!r.ok) return { ok:false, error:"MASTER_WITHDRAW_DESTINATION_CREATE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MASTER_WITHDRAW_DESTINATION_CREATE_API_NOT_OK", detail:j };
    return { ok:true, destination:j.destination || j.data || j };
  }catch(e){
    return { ok:false, error:"MASTER_WITHDRAW_DESTINATION_CREATE_FETCH_FAILED", detail:e };
  }
}

export async function getMasterWithdrawSettings(masterSlug){
  try{
    const r = await safeInternalJson(`/masters/${encodeURIComponent(String(masterSlug || "").trim())}/money-core/withdraw-settings`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MASTER_WITHDRAW_SETTINGS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MASTER_WITHDRAW_SETTINGS_API_NOT_OK", detail:j };
    return { ok:true, settings:j.settings || j.data || j };
  }catch(e){
    return { ok:false, error:"MASTER_WITHDRAW_SETTINGS_FETCH_FAILED", detail:e };
  }
}

export async function updateMasterWithdrawSettings(masterSlug, payload = {}){
  try{
    const r = await safeInternalJson(`/masters/${encodeURIComponent(String(masterSlug || "").trim())}/money-core/withdraw-settings`, {
      method: "PATCH",
      body: JSON.stringify(payload || {})
    });
    if(!r.ok) return { ok:false, error:"MASTER_WITHDRAW_SETTINGS_UPDATE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MASTER_WITHDRAW_SETTINGS_UPDATE_API_NOT_OK", detail:j };
    return { ok:true, settings:j.settings || j.data || j };
  }catch(e){
    return { ok:false, error:"MASTER_WITHDRAW_SETTINGS_UPDATE_FETCH_FAILED", detail:e };
  }
}

export async function getMasterWithdrawRequests(masterSlug, filters = {}){
  try{
    const qs = new URLSearchParams();
    if(filters.status) qs.set("status", String(filters.status));
    if(typeof filters.destination_id !== "undefined" && filters.destination_id !== null && filters.destination_id !== "") qs.set("destination_id", String(filters.destination_id));
    if(typeof filters.limit !== "undefined" && filters.limit !== null && filters.limit !== "") qs.set("limit", String(filters.limit));
    if(typeof filters.offset !== "undefined" && filters.offset !== null && filters.offset !== "") qs.set("offset", String(filters.offset));

    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const r = await safeInternalJson(`/masters/${encodeURIComponent(String(masterSlug || "").trim())}/money-core/withdraw-requests${suffix}`, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MASTER_WITHDRAW_REQUESTS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MASTER_WITHDRAW_REQUESTS_API_NOT_OK", detail:j };
    return { ok:true, requests:j.requests || j.data || j };
  }catch(e){
    return { ok:false, error:"MASTER_WITHDRAW_REQUESTS_FETCH_FAILED", detail:e };
  }
}

export async function createMasterWithdrawRequest(masterSlug, payload = {}){
  try{
    const r = await safeInternalJson(`/masters/${encodeURIComponent(String(masterSlug || "").trim())}/money-core/withdraw-requests`, {
      method: "POST",
      body: JSON.stringify(payload || {})
    });
    if(!r.ok) return { ok:false, error:"MASTER_WITHDRAW_REQUEST_CREATE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MASTER_WITHDRAW_REQUEST_CREATE_API_NOT_OK", detail:j };
    return { ok:true, request:j.request || j.data || j, ledger:j.ledger || null };
  }catch(e){
    return { ok:false, error:"MASTER_WITHDRAW_REQUEST_CREATE_FETCH_FAILED", detail:e };
  }
}

export async function createSalonWithdraw(amount, billingAccess, salonSlug = getSalonSlug()){
    if (!canWithdrawByBilling(billingAccess)) {
      return { ok:false, error:"WITHDRAW_BLOCKED_BY_BILLING" };
    }

  const r = await safeInternalJson(
    `/salons/${salonSlug}/withdraw`,
    {
      method:"POST",
      body: JSON.stringify({ amount })
    }
  );

  if(!r.ok) return { ok:false, error:"SALON_WITHDRAW_FETCH_FAILED", detail:r };

  const j = r.json;

  if(!j || !j.ok) return { ok:false, error:"SALON_WITHDRAW_API_NOT_OK", detail:j };

  return {
    ok:true,
    withdraw_id: j.withdraw_id || null,
    amount: j.amount,
    status: j.status || null,
    billing_access: j.billing_access || null,
    result: j
  };
}

export async function createMasterWithdraw(amount, billingAccess, masterSlug = getMasterSlug()){
  if (!canWithdrawByBilling(billingAccess)) {
    return { ok:false, error:"WITHDRAW_BLOCKED_BY_BILLING" };
  }

  const r = await safeInternalJson(
    `/masters/${masterSlug}/withdraw`,
    {
      method:"POST",
      body: JSON.stringify({ amount })
    }
  );

  if(!r.ok) return { ok:false, error:"MASTER_WITHDRAW_FETCH_FAILED", detail:r };

  const j = r.json;

  if(!j || !j.ok) return { ok:false, error:"MASTER_WITHDRAW_API_NOT_OK", detail:j };

  return {
    ok:true,
    withdraw_id: j.withdraw_id || null,
    amount: j.amount,
    status: j.status || null,
    billing_access: j.billing_access || null,
    result: j
  };
}

/* ===============================
   TEMPLATE SYSTEM SHARED
================================ */

function getInternalTemplateToken(){return getAuthAccessToken();}

export function hasInternalTemplateToken(){
  return Boolean(getInternalTemplateToken());
}

async function safeTemplateJson(path, opts = {}){
  const token = getInternalTemplateToken();
  const headers = {
    "Content-Type": "application/json",
    ...(opts.headers || {})
  };

  if(token){
    headers.Authorization = `Bearer ${token}`;
  }

  return safeInternalJson(path,{...opts,headers});
}

function buildTemplatePublicPath(ownerType, ownerSlug){
  return `${API_BASE}/templates-public/${ownerType}/${ownerSlug}/published?version=${TEMPLATE_VERSION}`;
}

function buildTemplateDraftBody(draft){
  return JSON.stringify({
    template_version: TEMPLATE_VERSION,
    draft
  });
}

function buildTemplatePublishBody(publishedBy){
  return JSON.stringify({
    template_version: TEMPLATE_VERSION,
    published_by: publishedBy
  });
}

/* ===============================
   TEMPLATE SYSTEM (SALON)
================================ */

export async function getSalonTemplateDocument(salonSlug = getSalonSlug()){
  const r = await safeTemplateJson(`/templates/salon/${salonSlug}`);
  if(!r.ok) return { ok:false, error:"SALON_TEMPLATE_DOCUMENT_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_TEMPLATE_DOCUMENT_API_NOT_OK", detail:j };
  return { ok:true, document: j.document || null };
}

export async function saveSalonTemplateDraft(draft, salonSlug = getSalonSlug()){
  const r = await safeTemplateJson(`/templates/salon/${salonSlug}/draft`, {
    method: "PUT",
    body: buildTemplateDraftBody(draft)
  });
  if(!r.ok) return { ok:false, error:"SALON_TEMPLATE_DRAFT_SAVE_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_TEMPLATE_DRAFT_SAVE_API_NOT_OK", detail:j };
  return { ok:true, document: j.document || null };
}

export async function getSalonTemplatePublished(salonSlug = getSalonSlug()){
  const r = await safeJson(buildTemplatePublicPath("salon", salonSlug));
  if(!r.ok) return { ok:false, error:"SALON_TEMPLATE_PUBLISHED_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_TEMPLATE_PUBLISHED_API_NOT_OK", detail:j };
  return {
    ok:true,
    payload: j.payload || null,
    meta: j.meta || null,
    published_exists: Boolean(j.published_exists)
  };
}

export async function getSalonTemplatePreview(salonSlug = getSalonSlug()){
  const r = await safeTemplateJson(`/templates/salon/${salonSlug}/preview?version=${TEMPLATE_VERSION}`);
  if(!r.ok) return { ok:false, error:"SALON_TEMPLATE_PREVIEW_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_TEMPLATE_PREVIEW_API_NOT_OK", detail:j };
  return {
    ok:true,
    payload: j.payload || null,
    validation: j.validation || null,
    is_ready_for_preview: Boolean(j.is_ready_for_preview)
  };
}

export async function publishSalonTemplate(salonSlug = getSalonSlug(), publishedBy = "system:1"){
  const r = await safeTemplateJson(`/templates/salon/${salonSlug}/publish`, {
    method: "POST",
    body: buildTemplatePublishBody(publishedBy)
  });
  if(!r.ok) return { ok:false, error:"SALON_TEMPLATE_PUBLISH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"SALON_TEMPLATE_PUBLISH_API_NOT_OK", detail:j };
  return { ok:true, published: Boolean(j.published), document: j.document || null };
}

/* ===============================
   TEMPLATE SYSTEM (MASTER)
================================ */

export async function getMasterTemplateDocument(masterSlug = getMasterSlug()){
  const r = await safeTemplateJson(`/templates/master/${masterSlug}`);
  if(!r.ok) return { ok:false, error:"MASTER_TEMPLATE_DOCUMENT_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_TEMPLATE_DOCUMENT_API_NOT_OK", detail:j };
  return { ok:true, document: j.document || null };
}

export async function saveMasterTemplateDraft(draft, masterSlug = getMasterSlug()){
  const r = await safeTemplateJson(`/templates/master/${masterSlug}/draft`, {
    method: "PUT",
    body: buildTemplateDraftBody(draft)
  });
  if(!r.ok) return { ok:false, error:"MASTER_TEMPLATE_DRAFT_SAVE_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_TEMPLATE_DRAFT_SAVE_API_NOT_OK", detail:j };
  return { ok:true, document: j.document || null };
}

export async function getMasterTemplatePublished(masterSlug = getMasterSlug()){
  const r = await safeJson(buildTemplatePublicPath("master", masterSlug));
  if(!r.ok) return { ok:false, error:"MASTER_TEMPLATE_PUBLISHED_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_TEMPLATE_PUBLISHED_API_NOT_OK", detail:j };
  return {
    ok:true,
    payload: j.payload || null,
    meta: j.meta || null,
    published_exists: Boolean(j.published_exists)
  };
}

export async function getMasterTemplatePreview(masterSlug = getMasterSlug()){
  const r = await safeTemplateJson(`/templates/master/${masterSlug}/preview?version=${TEMPLATE_VERSION}`);
  if(!r.ok) return { ok:false, error:"MASTER_TEMPLATE_PREVIEW_FETCH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_TEMPLATE_PREVIEW_API_NOT_OK", detail:j };
  return {
    ok:true,
    payload: j.payload || null,
    validation: j.validation || null,
    is_ready_for_preview: Boolean(j.is_ready_for_preview)
  };
}

export async function publishMasterTemplate(masterSlug = getMasterSlug(), publishedBy = "system:1"){
  const r = await safeTemplateJson(`/templates/master/${masterSlug}/publish`, {
    method: "POST",
    body: buildTemplatePublishBody(publishedBy)
  });
  if(!r.ok) return { ok:false, error:"MASTER_TEMPLATE_PUBLISH_FAILED", detail:r };
  const j = r.json;
  if(!j || !j.ok) return { ok:false, error:"MASTER_TEMPLATE_PUBLISH_API_NOT_OK", detail:j };
  return { ok:true, published: Boolean(j.published), document: j.document || null };
}


function buildPaymentProjectionQuery(filters = {}){
  const params = new URLSearchParams();
  const allowed = ['master_id', 'status', 'from', 'to'];

  allowed.forEach((key) => {
    const value = filters && filters[key];
    if(value !== undefined && value !== null && String(value).trim() !== ''){
      params.set(key, String(value).trim());
    }
  });

  const qs = params.toString();
  return qs ? '?' + qs : '';
}

export async function getSalonPaymentProjections(salonSlug = getSalonSlug(), filters = {}){
  try{
    const query = buildPaymentProjectionQuery(filters);
    const r = await safeInternalJson('/salons/' + salonSlug + '/payments/projection' + query, { method: 'GET' });
    if(!r.ok) return { ok:false, error:'SALON_PAYMENT_PROJECTIONS_FETCH_FAILED', detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:'SALON_PAYMENT_PROJECTIONS_API_NOT_OK', detail:j };
    return j;
  }catch(e){
    return { ok:false, error:'SALON_PAYMENT_PROJECTIONS_ERROR', message:e?.message || String(e) };
  }
}

export async function getMasterPaymentProjections(masterSlug = getMasterSlug(), filters = {}){
  try{
    const query = buildPaymentProjectionQuery(filters);
    const r = await safeInternalJson('/masters/' + masterSlug + '/payments/projection' + query, { method: 'GET' });
    if(!r.ok) return { ok:false, error:'MASTER_PAYMENT_PROJECTIONS_FETCH_FAILED', detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:'MASTER_PAYMENT_PROJECTIONS_API_NOT_OK', detail:j };
    return j;
  }catch(e){
    return { ok:false, error:'MASTER_PAYMENT_PROJECTIONS_ERROR', message:e?.message || String(e) };
  }
}

function buildLostProfitQuery(params = {}, allowed = ["from", "to", "master_id", "master_slug", "limit"]){
  const query = new URLSearchParams();

  allowed.forEach((key) => {
    const value = params && params[key];
    if(value !== undefined && value !== null && String(value).trim() !== ""){
      query.set(key, String(value).trim());
    }
  });

  const qs = query.toString();
  return qs ? "?" + qs : "";
}

export async function getSalonLostProfit(salonSlug = getSalonSlug(), params = {}){
  try{
    const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
    const query = buildLostProfitQuery(params, ["from", "to", "master_id", "master_slug", "limit"]);
    const r = await safeInternalJson("/salons/" + safeSlug + "/lost-profit" + query, { method: "GET" });
    if(!r.ok) return { ok:false, error:"SALON_LOST_PROFIT_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"SALON_LOST_PROFIT_API_NOT_OK", detail:j };
    return { ok:true, result:j };
  }catch(e){
    return { ok:false, error:"SALON_LOST_PROFIT_FETCH_FAILED", message:e?.message || String(e) };
  }
}

export async function getMasterLostProfit(masterSlug = getMasterSlug(), params = {}){
  try{
    const safeSlug = encodeURIComponent(String(masterSlug || "").trim());
    const query = buildLostProfitQuery(params, ["from", "to", "limit"]);
    const r = await safeInternalJson("/masters/" + safeSlug + "/lost-profit" + query, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MASTER_LOST_PROFIT_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MASTER_LOST_PROFIT_API_NOT_OK", detail:j };
    return { ok:true, result:j };
  }catch(e){
    return { ok:false, error:"MASTER_LOST_PROFIT_FETCH_FAILED", message:e?.message || String(e) };
  }
}

export async function getSalonCollectionAnchors(salonSlug = getSalonSlug(), params = {}){
  try{
    const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
    const query = buildQuery({
      from: params?.from,
      to: params?.to,
      master_id: params?.master_id,
      master_slug: params?.master_slug,
      limit: params?.limit
    });
    const r = await safeInternalJson("/salons/" + safeSlug + "/collection-anchors" + query, { method: "GET" });
    if(!r.ok) return { ok:false, error:"SALON_COLLECTION_ANCHORS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"SALON_COLLECTION_ANCHORS_API_NOT_OK", detail:j };
    return {
      ok:true,
      scope: j.scope || null,
      filters: j.filters || null,
      summary: j.summary || null,
      rows: Array.isArray(j.rows) ? j.rows : [],
      by_master: Array.isArray(j.by_master) ? j.by_master : [],
      monthly: Array.isArray(j.monthly) ? j.monthly : [],
      close_actions_available: Boolean(j.close_actions_available)
    };
  }catch(e){
    return { ok:false, error:"SALON_COLLECTION_ANCHORS_FETCH_FAILED", message:e?.message || String(e) };
  }
}

export async function getMasterCollectionAnchors(masterSlug = getMasterSlug(), params = {}){
  try{
    const safeSlug = encodeURIComponent(String(masterSlug || "").trim());
    const query = buildQuery({
      from: params?.from,
      to: params?.to,
      limit: params?.limit
    });
    const r = await safeInternalJson("/masters/" + safeSlug + "/collection-anchors" + query, { method: "GET" });
    if(!r.ok) return { ok:false, error:"MASTER_COLLECTION_ANCHORS_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"MASTER_COLLECTION_ANCHORS_API_NOT_OK", detail:j };
    return {
      ok:true,
      scope: j.scope || null,
      filters: j.filters || null,
      summary: j.summary || null,
      rows: Array.isArray(j.rows) ? j.rows : [],
      monthly: Array.isArray(j.monthly) ? j.monthly : [],
      close_actions_available: Boolean(j.close_actions_available)
    };
  }catch(e){
    return { ok:false, error:"MASTER_COLLECTION_ANCHORS_FETCH_FAILED", message:e?.message || String(e) };
  }
}

export async function closeSalonCollectionAnchors(salonSlug = getSalonSlug(), payload = {}){
  try{
    const safeSlug = encodeURIComponent(String(salonSlug || "").trim());
    const r = await safeInternalJson("/salons/" + safeSlug + "/collection-anchors/close", {
      method: "POST",
      body: JSON.stringify(payload || {})
    });
    if(!r.ok) return { ok:false, error:"SALON_COLLECTION_ANCHORS_CLOSE_FETCH_FAILED", detail:r };
    const j = r.json;
    if(!j || !j.ok) return { ok:false, error:"SALON_COLLECTION_ANCHORS_CLOSE_API_NOT_OK", detail:j };
    return {
      ok:true,
      anchor: j.anchor || j.row || j.data || null,
      summary: j.summary || null
    };
  }catch(e){
    return { ok:false, error:"SALON_COLLECTION_ANCHORS_CLOSE_FETCH_FAILED", message:e?.message || String(e) };
  }
}

