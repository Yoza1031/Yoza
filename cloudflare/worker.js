const enc = new TextEncoder();
const PUBLIC_ORIGIN = "https://yoza1031.github.io";
const json = (data, status=200, origin=PUBLIC_ORIGIN) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin",
    "Cache-Control": "no-store"
  }
});
const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
const unb64u = value => Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")+"===".slice((value.length+3)%4)),c=>c.charCodeAt(0));
async function sign(payload, secret) {
  const head=b64u(enc.encode(JSON.stringify({alg:"HS256",typ:"JWT"})));
  const body=b64u(enc.encode(JSON.stringify(payload)));
  const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sig=b64u(await crypto.subtle.sign("HMAC",key,enc.encode(head+"."+body)));
  return head+"."+body+"."+sig;
}
async function verify(token,secret) {
  try {
    const [h,p,s]=token.split(".");
    const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
    const ok=await crypto.subtle.verify("HMAC",key,unb64u(s),enc.encode(h+"."+p));
    const payload=JSON.parse(new TextDecoder().decode(unb64u(p)));
    return ok && payload.exp>Date.now()/1000;
  } catch { return false; }
}
function allowedOrigin(origin,env) { return origin===PUBLIC_ORIGIN || (!!env.ADMIN_ORIGIN && origin===env.ADMIN_ORIGIN); }
function githubHeaders(env) { return {Authorization:"Bearer "+env.GITHUB_TOKEN,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","User-Agent":"Yoza-Art-Admin"}; }
const repoPath = (path,env) => "https://api.github.com/repos/"+(env.GITHUB_REPO||"Yoza1031/Yoza")+"/contents/"+path.split("/").map(encodeURIComponent).join("/");
async function getRepoFile(path,env) {
  const r=await fetch(repoPath(path,env)+"?ref="+encodeURIComponent(env.GITHUB_BRANCH||"main"),{headers:githubHeaders(env)});
  if(r.status===404)return null;
  if(!r.ok)throw new Error("GitHub read failed ("+r.status+")");
  const data=await r.json(),raw=atob((data.content||"").replace(/\s/g,""));
  const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
  return {sha:data.sha,content:new TextDecoder().decode(bytes)};
}
async function putRepoFile(path,content,sha,message,env,contentIsBase64=false) {
  const body={message,content:contentIsBase64?content:bytesToBase64(enc.encode(content)),branch:env.GITHUB_BRANCH||"main"};
  if(sha)body.sha=sha;
  const r=await fetch(repoPath(path,env),{method:"PUT",headers:{...githubHeaders(env),"Content-Type":"application/json"},body:JSON.stringify(body)});
  if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d.message||"GitHub write failed ("+r.status+")");}
  return r.json();
}
async function deleteRepoFile(path,message,env) {
  const file=await getRepoFile(path,env);if(!file)return;
  const r=await fetch(repoPath(path,env),{method:"DELETE",headers:{...githubHeaders(env),"Content-Type":"application/json"},body:JSON.stringify({message,sha:file.sha,branch:env.GITHUB_BRANCH||"main"})});
  if(!r.ok&&r.status!==404)throw new Error("GitHub delete failed ("+r.status+")");
}
async function readArtworks(env) {
  const file=await getRepoFile("data/artworks.json",env);if(!file)return {artworks:[],sha:null};
  try{const parsed=JSON.parse(file.content);return {artworks:Array.isArray(parsed.artworks)?parsed.artworks:[],sha:file.sha};}
  catch{throw new Error("data/artworks.json is not valid JSON");}
}
async function saveArtworks(artworks,sha,message,env) { return putRepoFile("data/artworks.json",JSON.stringify({artworks},null,2)+"\\n",sha,message,env); }
function safeName(name) { return (name||"artwork").normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g,"-").replace(/^-+|-+$/g,"").slice(0,70)||"artwork"; }
function bytesToBase64(bytes) { let binary="";for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(binary); }
async function requireAuth(request,env) { const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");return !!token&&!!env.JWT_SECRET&&await verify(token,env.JWT_SECRET); }
const imageTypes=["image/png","image/jpeg","image/webp","image/gif","image/avif"];
export default {
 async fetch(request,env) {
  const url=new URL(request.url),origin=request.headers.get("Origin")||PUBLIC_ORIGIN;
  if(request.method==="OPTIONS")return new Response(null,{headers:{"Access-Control-Allow-Origin":allowedOrigin(origin,env)?origin:PUBLIC_ORIGIN,"Access-Control-Allow-Methods":"GET,POST,PATCH,DELETE,OPTIONS","Access-Control-Allow-Headers":"Content-Type, Authorization","Vary":"Origin"}});
  if(url.pathname.startsWith("/api/")&&!allowedOrigin(origin,env))return json({error:"Origin not allowed"},403);
  if(url.pathname==="/api/login"&&request.method==="POST") {
    if(origin!==env.ADMIN_ORIGIN)return json({error:"Admin origin not allowed"},403,origin);
    const {password}=await request.json().catch(()=>({}));
    if(!env.ADMIN_PASSWORD||!env.JWT_SECRET||password!==env.ADMIN_PASSWORD)return json({error:"Incorrect password"},401,origin);
    const token=await sign({sub:"yoza-admin",exp:Math.floor(Date.now()/1000)+43200},env.JWT_SECRET);
    return json({token,expiresIn:43200},200,origin);
  }
  if(url.pathname==="/api/artworks"&&request.method==="GET") {
    try{const {artworks}=await readArtworks(env);const response=json({artworks:artworks.map(a=>({...a,url:"/media/"+encodeURIComponent(a.image)}))},200,origin);response.headers.set("Cache-Control","public, max-age=60, stale-while-revalidate=300");return response;}
    catch(e){return json({error:e.message},500,origin);}
  }
  if(url.pathname.startsWith("/media/")&&request.method==="GET") {
    const name=decodeURIComponent(url.pathname.slice(7));
    const allowedPath=name.startsWith("uploads/")||name.startsWith("artworks/")||name==="art contest till finals.jpg";
    if(!allowedPath||name.includes("..")||name.startsWith("/"))return new Response("Not found",{status:404});
    const raw="https://raw.githubusercontent.com/"+(env.GITHUB_REPO||"Yoza1031/Yoza")+"/"+(env.GITHUB_BRANCH||"main")+"/"+name.split("/").map(encodeURIComponent).join("/");
    const width=Math.min(2000,Math.max(320,Number(url.searchParams.get("width"))||760));
    const quality=Math.min(90,Math.max(55,Number(url.searchParams.get("quality"))||78));
    let image;
    try{image=await fetch(raw,{cf:{image:{width,quality,fit:"scale-down",format:"auto"}}});}
    catch{image=await fetch(raw);}
    if(!image.ok)return new Response("Not found",{status:404});
    const headers=new Headers(image.headers);
    headers.set("Cache-Control","public, max-age=31536000, immutable");
    headers.delete("Access-Control-Allow-Origin");
    return new Response(image.body,{headers});
  }
  if(!await requireAuth(request,env))return json({error:"Please log in again"},401,origin);
  try {
    if(url.pathname==="/api/artworks"&&request.method==="POST") {
      const form=await request.formData(),file=form.get("image");
      if(!(file instanceof File)||!file.size)return json({error:"Choose an image first"},400,origin);
      if(!imageTypes.includes(file.type))return json({error:"Use PNG, JPG, WebP, GIF or AVIF"},415,origin);
      if(file.size>10*1024*1024)return json({error:"Maximum image size is 10 MB"},413,origin);
      const id=crypto.randomUUID(),imagePath="uploads/"+id+"-"+safeName(file.name);
      await putRepoFile(imagePath,bytesToBase64(new Uint8Array(await file.arrayBuffer())),null,"Add artwork image: "+safeName(file.name),env,true);
      const {artworks,sha}=await readArtworks(env);
      const item={id,title:String(form.get("title")||"Untitled piece").trim().slice(0,120),category:String(form.get("category")||"Illustration").trim().slice(0,80),description:String(form.get("description")||"").trim().slice(0,500),image:imagePath,created_at:new Date().toISOString()};
      try{await saveArtworks([item,...artworks],sha,"Add artwork: "+item.title,env);}
      catch(e){await deleteRepoFile(imagePath,"Remove orphaned artwork upload",env).catch(()=>{});throw e;}
      return json({ok:true,id},201,origin);
    }
    const match=url.pathname.match(/^\/api\/artworks\/([a-f0-9-]+)$/i);
    if(match&&request.method==="PATCH") {
      const {artworks,sha}=await readArtworks(env),index=artworks.findIndex(a=>a.id===match[1]);
      if(index<0)return json({error:"Artwork not found"},404,origin);
      const old={...artworks[index]};let title,category,description,file=null;
      if((request.headers.get("Content-Type")||"").includes("multipart/form-data")){const form=await request.formData();title=form.get("title");category=form.get("category");description=form.get("description");file=form.get("image");}
      else ({title,category,description}=await request.json());
      let newImage=null;
      if(file instanceof File&&file.size) {
        if(!imageTypes.includes(file.type))return json({error:"Use PNG, JPG, WebP, GIF or AVIF"},415,origin);
        if(file.size>10*1024*1024)return json({error:"Maximum image size is 10 MB"},413,origin);
        newImage="uploads/"+match[1]+"-"+crypto.randomUUID()+"-"+safeName(file.name);
        await putRepoFile(newImage,bytesToBase64(new Uint8Array(await file.arrayBuffer())),null,"Replace artwork image",env,true);
      }
      artworks[index]={...old,title:String(title||"Untitled piece").trim().slice(0,120),category:String(category||"Illustration").trim().slice(0,80),description:String(description||"").trim().slice(0,500),...(newImage?{image:newImage}:{})};
      await saveArtworks(artworks,sha,"Update artwork: "+artworks[index].title,env);
      if(newImage&&old.image)await deleteRepoFile(old.image,"Remove replaced artwork image",env).catch(()=>{});
      return json({ok:true},200,origin);
    }
    if(match&&request.method==="DELETE") {
      const {artworks,sha}=await readArtworks(env),item=artworks.find(a=>a.id===match[1]);
      if(!item)return json({error:"Artwork not found"},404,origin);
      await saveArtworks(artworks.filter(a=>a.id!==match[1]),sha,"Delete artwork: "+item.title,env);
      if(item.image)await deleteRepoFile(item.image,"Delete artwork image: "+item.title,env).catch(()=>{});
      return json({ok:true},200,origin);
    }
    return json({error:"Not found"},404,origin);
  }catch(e){return json({error:e.message||"Server error"},500,origin);}
 }
};