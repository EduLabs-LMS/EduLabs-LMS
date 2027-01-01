import 'server-only';
import { getSupabaseServerClient } from '@/server/integrations/supabase';
import type { Json } from '@/shared/contracts/database.types';
import { planLimit } from '@/shared/plan-limit';
function failure(code:string|undefined):Error&{status:number}{
 const status=code==='42501'?403:code==='PT409'?409:code==='PT429'?429:['23514','23505','23502','22P02','22007','22008'].includes(code??'')?400:503;
 return Object.assign(Error(status===403?'Access unavailable or permission denied.':status===409?'This record changed. Refresh before trying again.':status===429?'Too many requests. Please try later.':status===400?'Check the details and existing access.':'Student administration is unavailable or requires its approved database update.'),{status});
}
// softRefusal (A3-09): the function answers a refusal as {refused:true,code} instead of raising, so the refusal is counted toward the rate limit in the same transaction (a raised error would roll the count back); it is turned back into the same error here.
export async function studentAdministration<T=unknown>(action:string, data:Json={},offeringId:string|null=null,subjectId:string|null=null,version:number|null=null,requestId:string|null=null):Promise<T>{
 const client=await getSupabaseServerClient();const r=await client.rpc('student_administration',{p_action:action,p_data:{...(data as Record<string,Json>),softRefusal:true},p_offering:offeringId,p_subject:subjectId,p_version:version,p_request:requestId});
 const limit=planLimit(r.error);if(limit)throw Object.assign(Error(limit.message),{status:409});
 if(r.error||r.data===null)throw failure(r.error?.code);
 const refused=r.data as {refused?:boolean;code?:string};if(refused&&refused.refused===true)throw failure(refused.code);
 return r.data as T;
}
