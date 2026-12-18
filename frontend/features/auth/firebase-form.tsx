'use client';
import { useCallback,useEffect,useRef,useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { GoogleAuthProvider,OAuthProvider,sendEmailVerification,signInWithEmailAndPassword,signInWithPopup,signInWithRedirect,getRedirectResult,getAdditionalUserInfo } from 'firebase/auth';
import { Eye,EyeOff,Globe } from 'lucide-react';
import { getFirebaseAuth,restoreFirebaseAuth } from '@/frontend/lib/firebase';
import { synchronizeFirebaseSession,useFirebaseAuth } from '@/frontend/components/providers/firebase-auth-provider';
import { useGlobalLoading } from '@/frontend/components/providers/loading-provider';
import { safeStudentAuthDestination } from '@/shared/contracts/student-administration';
import { accountNames } from '@/shared/contracts/account';
import { hasPendingInvitation } from '@/frontend/lib/teacher-invitation-storage';
import { invitationPagePath } from '@/shared/invitation-link';
import { registerFirebaseAccount } from '@/frontend/lib/signup-recovery';
import { storeAccountDraft } from '@/frontend/lib/account-draft';
import EduLabsMark from '@/frontend/components/edulabs-mark';
import { useLanguage } from '@/frontend/components/language-provider';
import type { MessageKey } from '@/frontend/locales/messages';
import { Button } from '@/frontend/components/design/button';
import { Field } from '@/frontend/components/design/field';
import { AvatarPicker } from './avatar-picker';
import { GoogleIcon,AppleIcon } from './provider-icons';

const authErrorEntries:Record<string,{key:MessageKey;fallback:string}>={
 'auth/invalid-credential':{key:'auth.err.invalid_credential',fallback:'Email or password is incorrect.'},
 'auth/email-already-in-use':{key:'auth.err.email_in_use',fallback:'This email already has an account. Sign in or reset your password.'},
 'auth/weak-password':{key:'auth.err.weak_password',fallback:'Choose a stronger password (at least 8 characters with a number).'},
 'auth/too-many-requests':{key:'auth.err.too_many_requests',fallback:'Too many attempts. Please wait before trying again.'},
 'auth/unauthorized-domain':{key:'auth.err.unauthorized_domain',fallback:'This website domain needs to be authorized in Firebase.'},
 'auth/popup-closed-by-user':{key:'auth.err.popup_closed',fallback:'Sign-in was cancelled.'},
 'auth/operation-not-allowed':{key:'auth.err.operation_not_allowed',fallback:'This sign-in method is not enabled. Use an available method.'},
 'auth/requires-recent-login':{key:'auth.err.requires_recent_login',fallback:'Please verify your current sign-in again before changing this setting.'},
 'auth/wrong-password':{key:'auth.err.wrong_password',fallback:'The current password is incorrect.'},
 'auth/invalid-email':{key:'auth.err.invalid_email',fallback:'Enter a valid email address.'},
 'auth/network-request-failed':{key:'auth.err.network',fallback:'Check your connection and retry.'},
 'auth/account-exists-with-different-credential':{key:'auth.err.different_credential',fallback:'Sign in using the method already linked to this account. Accounts are never linked automatically by email.'},
};
const signupMessageKeys:Record<string,MessageKey>={
 'Your account is saved. Your name could not be updated. Retry while signed in; do not create another account.':'auth.msg.name_update_failed',
 'Your account is already verified.':'auth.msg.already_verified',
 'Your account is saved. Check your email for a verification link. You can sign in later with the same account.':'auth.msg.saved_check_email',
 'Your account is saved. Verification email is temporarily rate-limited. Wait before retrying, or sign in later with the same account and resend verification. Learning access remains locked.':'auth.msg.verify_rate_limited',
 'Your account is saved, but verification email could not be sent. Retry verification while signed in, or sign in later with the same account. Learning access remains locked.':'auth.msg.verify_send_failed',
};
export function readableAuthError(failure:unknown,tr?:(key:MessageKey)=>string){
 if(Array.isArray((failure as {issues?:unknown})?.issues))return tr?tr('auth.err.invalid_names'):'Enter valid first and last names.';
 const code=(failure as {code?:string})?.code;
 const entry=code?authErrorEntries[code]:undefined;
 if(entry)return tr?tr(entry.key):entry.fallback;
 if(failure instanceof Error&&!code)return failure.message;
 return tr?tr('auth.err.generic'):'Unable to complete this request. Please try again.';
}
async function rememberProviderProfile(credential:import('firebase/auth').UserCredential){
 const info=getAdditionalUserInfo(credential);if(!info?.isNewUser)return;
 const supplied=info.profile??{},parts=(credential.user.displayName??'').trim().split(/\s+/);
 const appleName=supplied.name&&typeof supplied.name==='object'?supplied.name as Record<string,unknown>:{};
 const first=typeof supplied.given_name==='string'?supplied.given_name:typeof appleName.firstName==='string'?appleName.firstName:parts[0]??'',last=typeof supplied.family_name==='string'?supplied.family_name:typeof appleName.lastName==='string'?appleName.lastName:parts.slice(1).join(' ');
 // Provider-supplied names are editable presentation only, never authorization.
 try{await storeAccountDraft(credential.user.uid,first.slice(0,60),last.slice(0,60),null,'provider');}catch{/* Manual onboarding remains available. */}
}
// The student contract only knows student destinations. A teacher with a stored invitation is sent back to the invitation page, never anywhere else.
function authDestination(raw:string|null){if(raw===invitationPagePath)return invitationPagePath;const destination=safeStudentAuthDestination(raw);return destination==='/home'&&hasPendingInvitation()?invitationPagePath:destination;}
function readRememberedNext(){try{return sessionStorage.getItem('edulabs-auth-next');}catch{return null;}}
export function FirebaseForm({register=false}:{register?:boolean}){
 const router=useRouter();const {t,language,setLanguage}=useLanguage();
 const {beginFirstLoad}=useGlobalLoading();
 const {user,loading,error,refresh}=useFirebaseAuth();
 const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[confirm,setConfirm]=useState(''),[firstName,setFirstName]=useState(''),[lastName,setLastName]=useState(''),[photo,setPhoto]=useState<File|null>(null),[show,setShow]=useState(false),[showConfirm,setShowConfirm]=useState(false),[next,setNext]=useState('/home'),[busy,setBusy]=useState(false),[message,setMessage]=useState<string|null>(null),[retryAt,setRetryAt]=useState(0),[now,setNow]=useState(0);
 const [redirectReady,setRedirectReady]=useState(false);
 const redirecting=useRef(false),operation=useRef(false);const apple=process.env.NEXT_PUBLIC_FIREBASE_APPLE_ENABLED==='true';
 useEffect(()=>{setNext(authDestination(new URLSearchParams(window.location.search).get('next')||readRememberedNext()));const tick=()=>setNow(Date.now());tick();const timer=setInterval(tick,1000);return()=>clearInterval(timer);},[]);
 // `fresh` is true when the person has just signed in here: the logo overlay then plays once over the first page. A session restored on arrival goes straight home.
 const goHome=useCallback((fresh=false)=>{if(redirecting.current)return;redirecting.current=true;const destination=authDestination(new URLSearchParams(window.location.search).get('next')||readRememberedNext());try{sessionStorage.removeItem('edulabs-auth-next');}catch{}if(fresh)beginFirstLoad();router.replace(destination);},[router,beginFirstLoad]);
 const run=async(fn:()=>Promise<void>)=>{if(operation.current)return;operation.current=true;setBusy(true);setMessage(null);try{await restoreFirebaseAuth();await fn();}catch(e){setMessage(readableAuthError(e,t));}finally{operation.current=false;setBusy(false);}};
 useEffect(()=>{let active=true;void restoreFirebaseAuth().then(()=>getRedirectResult(getFirebaseAuth())).then(async value=>{if(value){beginFirstLoad();await rememberProviderProfile(value);}}).catch(e=>{if(active)setMessage(readableAuthError(e,t));}).finally(()=>{if(active)setRedirectReady(true);});return()=>{active=false;};},[beginFirstLoad,t]);
 useEffect(()=>{if(user?.emailVerified&&!loading&&!error&&!busy&&redirectReady)goHome();},[user,loading,error,busy,redirectReady,goHome]);
 const submit=()=>run(async()=>{
  if(register){accountNames.parse({firstName,lastName});if(password!==confirm)throw Error(t('auth.err.passwords_must_match'));if(password.length<8)throw Error(t('auth.err.min_length'));if(!/\d/.test(password))throw Error(t('auth.err.no_number'));if(Date.now()<retryAt)throw Error(t('auth.err.wait_verify'));
   const result=await registerFirebaseAccount(getFirebaseAuth(),email,password,`${firstName.trim()} ${lastName.trim()}`);setRetryAt(Date.now()+result.retryAfterSeconds*1000);
   const regKey=signupMessageKeys[result.message];const localizedMsg=regKey?t(regKey):result.message;setMessage(localizedMsg);
   try{await storeAccountDraft(result.user.uid,firstName.trim(),lastName.trim(),photo);}catch{setMessage(`${localizedMsg} ${t('auth.msg.draft_not_saved')}`);}
   if(result.user.emailVerified){await synchronizeFirebaseSession(result.user);goHome(true);}
  }else{const credential=await signInWithEmailAndPassword(getFirebaseAuth(),email.trim(),password);if(!credential.user.emailVerified){setMessage(t('auth.msg.verify_first'));return;}await synchronizeFirebaseSession(credential.user);goHome(true);}
 });
 const provider=(kind:'google'|'apple')=>run(async()=>{if(kind==='apple'&&!apple)throw Error(t('auth.err.apple_not_configured'));try{sessionStorage.setItem('edulabs-auth-next',next);}catch{}const value=kind==='google'?new GoogleAuthProvider():new OAuthProvider('apple.com');if(value instanceof OAuthProvider){value.addScope('email');value.addScope('name');}try{const credential=await signInWithPopup(getFirebaseAuth(),value);await rememberProviderProfile(credential);await synchronizeFirebaseSession(credential.user);goHome(true);}catch(e){if(['auth/popup-blocked','auth/operation-not-supported-in-this-environment'].includes((e as {code:string}).code))await signInWithRedirect(getFirebaseAuth(),value);else throw e;}});
 return <div data-auth-surface className="d-auth-wrap">
  <button type="button" className="d-auth-lang d-focus" onClick={()=>setLanguage(language==='ar'?'en':'ar')}><Globe aria-hidden className="h-4 w-4"/><span>{language==='ar'?'English':'العربية'}</span></button>
  <section className="d-auth">
   <div className="d-auth-top">
    <EduLabsMark grow lightShadowOnly className="h-14 w-14"/>
    <span className="d-auth-word">EduLabs</span>
   </div>
   <header className="d-auth-head">
    <h1 className="d-title">{t(register?'auth.signup.title':'auth.signin.title')}</h1>
   </header>
   <div className="d-auth-providers">
    <Button block size="lg" variant="secondary" disabled={busy||loading} onClick={()=>void provider('google')}><GoogleIcon/>{t('auth.continue_google')}</Button>
    {apple&&<Button block size="lg" variant="secondary" disabled={busy||loading} onClick={()=>void provider('apple')}><AppleIcon/>{t('auth.continue_apple')}</Button>}
   </div>
   <div className="d-auth-or" aria-hidden="true"><span>{t('auth.or')}</span></div>
   <form onSubmit={e=>{e.preventDefault();void submit();}} className="d-auth-form"><fieldset disabled={busy||loading} className="d-auth-fields">
    {register&&<><AvatarPicker design file={photo} onChange={setPhoto}/><div className="d-auth-names"><Field label={t('account.first_name')} required maxLength={60} autoComplete="given-name" value={firstName} onChange={e=>setFirstName(e.target.value)}/><Field label={t('account.last_name')} required maxLength={60} autoComplete="family-name" value={lastName} onChange={e=>setLastName(e.target.value)}/></div></>}
    <Field label={t('pr.forgot.email')} required type="email" inputMode="email" dir="ltr" autoComplete="email" autoCapitalize="none" spellCheck={false} value={email} onChange={e=>setEmail(e.target.value)}/>
    <Field label={t('auth.password')} required type={show?'text':'password'} minLength={register?8:undefined} dir="ltr" autoComplete={register?'new-password':'current-password'} value={password} onChange={e=>setPassword(e.target.value)} trailing={<button type="button" aria-label={show?t('auth.hide_password'):t('auth.show_password')} aria-pressed={show} className="d-field-toggle" onClick={()=>setShow(!show)}>{show?<EyeOff className="h-5 w-5"/>:<Eye className="h-5 w-5"/>}</button>}/>
    {register&&<><Field label={t('auth.confirm_password')} required type={showConfirm?'text':'password'} dir="ltr" autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)} aria-invalid={!!confirm&&password!==confirm} trailing={<button type="button" aria-label={showConfirm?t('auth.hide_confirm_password'):t('auth.show_confirm_password')} aria-pressed={showConfirm} className="d-field-toggle" onClick={()=>setShowConfirm(!showConfirm)}>{showConfirm?<EyeOff className="h-5 w-5"/>:<Eye className="h-5 w-5"/>}</button>}/><p className="d-field-hint">{t('auth.password_rule')}{confirm?` ${password===confirm?t('auth.passwords_match'):t('auth.passwords_mismatch')}`:''}</p></>}
    {!register&&<p className="d-auth-forgot"><Link className="d-auth-textlink" href="/forgot-password">{t('pr.signin_link')}</Link></p>}
    <Button type="submit" variant="primary" size="lg" block>{busy?t('auth.please_wait'):t(register?'auth.create_account':'auth.sign_in')}</Button>
   </fieldset></form>
   {user&&!user.emailVerified&&<div className="d-auth-verify"><p>{t('auth.verify_box')}</p><div className="d-auth-links"><Button variant="tertiary" disabled={busy||now<retryAt} onClick={()=>void run(async()=>{if(Date.now()<retryAt)throw Error(t('auth.err.wait_resend'));setRetryAt(Date.now()+60000);await sendEmailVerification(user);setMessage(t('auth.msg.verification_sent'));})}>{now<retryAt?t('auth.resend_in',{seconds:Math.ceil((retryAt-now)/1000)}):t('auth.resend_verification')}</Button><Button variant="tertiary" disabled={busy} onClick={()=>void run(async()=>{await refresh();goHome();})}>{t('auth.verified_email')}</Button></div></div>}
   {(message||error)&&<p role="status" aria-live="polite" className="d-notice d-auth-message">{message||error}</p>}
   <p className="d-auth-foot">{t(register?'auth.already_have_account':'auth.new_to_edulabs')}{' '}<Link className="d-auth-textlink" href={(register?'/sign-in':'/sign-up')+(next==='/home'?'':'?next='+encodeURIComponent(next))}>{t(register?'auth.sign_in':'auth.create_an_account')}</Link></p>
  </section>
 </div>;
}
