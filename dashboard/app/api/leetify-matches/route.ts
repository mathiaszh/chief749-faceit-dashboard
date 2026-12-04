import {ApiError,faceit,validateNickname} from '../../../lib/faceit.mjs';
import {leetify} from '../../../lib/leetify.mjs';

export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store, max-age=0'};
const matchIdPattern=/^1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fields=['leetify_rating','ct_leetify_rating','t_leetify_rating','preaim','reaction_time','counter_strafing_shots_good_ratio','spray_accuracy','accuracy_enemy_spotted','trade_kills_succeed','traded_deaths_succeed','utility_on_death_avg','flashbang_hit_foe_avg_duration','he_foes_damage_avg'];
const cacheTtl=8*60*60*1000;
const matchCache=new Map<string,{expiresAt:number,value:DisplayMatch|null}>();
type DisplayMatch={id:string|null;finishedAt:string|null;sourceId:string;map:string;stats:Record<string,number|null>};
type LeetifyMatch={id?:unknown;finished_at?:unknown;data_source?:unknown;map_name?:unknown;stats?:Array<{steam64_id?:unknown;[key:string]:unknown}>};
let active=0,windowStart=0,requests=0;

function remember(key:string,value:DisplayMatch|null){
 if(matchCache.size>=500){const oldest=matchCache.keys().next().value;if(oldest)matchCache.delete(oldest);}
 matchCache.set(key,{expiresAt:Date.now()+cacheTtl,value});
 return value;
}
async function matchDetails(matchId:string,steamId:string,key:string):Promise<DisplayMatch|null>{
 const cacheKey=steamId+':'+matchId,existing=matchCache.get(cacheKey);
 if(existing&&existing.expiresAt>Date.now())return existing.value;
 if(existing)matchCache.delete(cacheKey);
 const result=await leetify('/v2/matches/faceit/'+encodeURIComponent(matchId),key);
 if(result.status===404)return remember(cacheKey,null);
 if(result.status===429)throw new ApiError('Leetify har midlertidigt begrænset opslagene. Prøv igen om lidt.',429);
 if(result.status!==200||!result.data)throw new ApiError('Leetify-data kunne ikke hentes.',502);
 const match=result.data as LeetifyMatch;
 const playerStats=match.stats?.find(player=>player.steam64_id===steamId);
 if(!playerStats)return remember(cacheKey,null);
 const stats=Object.fromEntries(fields.map(field=>{
  const value=playerStats[field];
  return [field,typeof value==='number'&&Number.isFinite(value)?value:null];
 }));
 return remember(cacheKey,{
  id:typeof match.id==='string'?match.id:null,
  finishedAt:typeof match.finished_at==='string'?match.finished_at:null,
  sourceId:matchId,
  map:typeof match.map_name==='string'?match.map_name:'',
  stats,
 });
}
async function mapConcurrent<T,R>(items:T[],limit:number,fn:(item:T)=>Promise<R>):Promise<R[]>{
 const queue=items.map((item,index)=>({item,index})),results:Array<R|undefined>=new Array(items.length);
 const workers=Array.from({length:Math.min(limit,items.length)},async()=>{
  while(queue.length){const next=queue.shift();if(!next)return;results[next.index]=await fn(next.item);}
 });
 await Promise.all(workers);
 return results.filter((value):value is R=>value!==undefined);
}
export async function POST(request:Request){
 const now=Date.now();if(now-windowStart>=60000){windowStart=now;requests=0;}
 if(active>=3||requests>=20)return Response.json({error:'Vent et minut, og prøv igen.'},{status:429,headers:{...headers,'Retry-After':'60'}});
 requests++;active++;
 try{
  let body:{nickname?:unknown;matchIds?:unknown};
  try{body=await request.json() as {nickname?:unknown;matchIds?:unknown};}catch{throw new ApiError('Ugyldig forespørgsel.',400);}
  const nickname=validateNickname(typeof body.nickname==='string'?body.nickname:null);
  if(!Array.isArray(body.matchIds)||body.matchIds.length>10||body.matchIds.some(id=>typeof id!=='string'||!matchIdPattern.test(id)))throw new ApiError('Ugyldige FACEIT-kamp-ID’er.',400);
  const matchIds=[...new Set(body.matchIds as string[])];
  const player=await faceit('players?nickname='+encodeURIComponent(nickname),process.env.FACEIT_API_KEY);
  const steamId=player.steam_id_64||player.games?.cs2?.game_player_id;
  if(!/^\d{17}$/.test(steamId||''))throw new ApiError('Spilleren mangler et gyldigt Steam-ID.',422);
  const key=process.env.LEETIFY_API_KEY;
  if(!key)throw new ApiError('LEETIFY_API_KEY mangler på serveren.',503);
  const matches=await mapConcurrent(matchIds,3,matchId=>matchDetails(matchId,steamId,key));
  return Response.json({nickname:player.nickname,matches:matches.filter((match):match is DisplayMatch=>Boolean(match))},{headers});
 }catch(error){return Response.json({error:error instanceof ApiError?error.message:'Leetify-data kunne ikke hentes.'},{status:error instanceof ApiError?error.status:502,headers});}
 finally{active--;}
}
