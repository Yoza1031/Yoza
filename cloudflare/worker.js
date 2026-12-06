const corsHeaders = {
  "Access-Control-Allow-Origin": "https://yoza1031.github.io",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Vary": "Origin"
};
const json = (data, status=200) => new Response(JSON.stringify(data), {status,headers:{...corsHeaders,"Content-Type":"application/json"}});
const enc = new TextEncoder();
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
function safeName(name) { return (name||"artwork").normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g,"-").replace(/^-+|-+$/g,"").slice(0,90)||"artwork"; }
async function requireAuth(request,env) {
  const token=(request.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
  return token && await verify(token,env.JWT_SECRET);
}
export default {
 async fetch(request,env) {
  const url=new URL(request.url);
  if(request.method==="OPTIONS") return new Response(null,{headers:corsHeaders});
  if(url.pathname.startsWith("/api/") && request.headers.get("Origin")!=="https://yoza1031.github.io") return json({error:"Origin not allowed"},403);
  if(url.pathname==="/api/login" && request.method==="POST") {
    const {password}=await request.json().catch(()=>({}));
    if(!env.ADMIN_PASSWORD || !env.JWT_SECRET || password!==env.ADMIN_PASSWORD) return json({error:"Incorrect password"},401);
    const token=await sign({sub:"yoza-admin",exp:Math.floor(Date.now()/1000)+43200},env.JWT_SECRET);
    return json({token,expiresIn:43200});
  }
  if(url.pathname==="/api/artworks" && request.method==="GET") {
    const {results}=await env.DB.prepare("SELECT id,title,category,description,object_key,created_at FROM artworks ORDER BY created_at DESC").all();
    return json({artworks:results.map(a=>({...a,url:"/media/"+encodeURIComponent(a.object_key)}))});
  }
  if(url.pathname.startsWith("/media/") && request.method==="GET") {
    const key=decodeURIComponent(url.pathname.slice(7));
    const obj=await env.ARTWORKS.get(key);
    if(!obj) return new Response("Not found",{status:404});
    const headers=new Headers();
    obj.writeHttpMetadata(headers);
    headers.set("Cache-Control","public, max-age=86400");
    headers.set("ETag",obj.httpEtag);
    return new Response(obj.body,{headers});
  }
  if(!await requireAuth(request,env)) return json({error:"Please log in again"},401);
  if(url.pathname==="/api/artworks" && request.method==="POST") {
    const form=await request.formData();
    const file=form.get("image");
    const title=String(form.get("title")||"").trim();
    const category=String(form.get("category")||"Illustration").trim();
    const description=String(form.get("description")||"").trim();
    if(!(file instanceof File) || !file.size) return json({error:"Choose an image first"},400);
    if(!file.type.startsWith("image/") || !["image/png","image/jpeg","image/webp","image/gif","image/avif","image/bmp","image/tiff"].includes(file.type)) return json({error:"Use PNG, JPG, WebP, GIF, AVIF, BMP or TIFF"},415);
    if(file.size>20*1024*1024) return json({error:"Maximum image size is 20 MB"},413);
    const id=crypto.randomUUID();
    const key=id+"-"+safeName(file.name);
    await env.ARTWORKS.put(key,file.stream(),{httpMetadata:{contentType:file.type}});
    try {
      await env.DB.prepare("INSERT INTO artworks (id,title,category,description,object_key,content_type,created_at) VALUES (?,?,?,?,?,?,?)")
       .bind(id,title||"Untitled piece",category,description,key,file.type,new Date().toISOString()).run();
    } catch(e) { await env.ARTWORKS.delete(key); throw e; }
    return json({ok:true,id},201);
  }
  const match=url.pathname.match(/^\/api\/artworks\/([a-f0-9-]+)$/i);
  if(match && request.method==="PATCH") {
    const row=await env.DB.prepare("SELECT object_key FROM artworks WHERE id=?").bind(match[1]).first();
    if(!row) return json({error:"Artwork not found"},404);
    let title,category,description,file;
    if((request.headers.get("Content-Type")||"").includes("multipart/form-data")) {
      const form=await request.formData();
      title=form.get("title"); category=form.get("category"); description=form.get("description"); file=form.get("image");
    } else ({title,category,description}=await request.json());
    if(file instanceof File && file.size) {
      if(!["image/png","image/jpeg","image/webp","image/gif","image/avif","image/bmp","image/tiff"].includes(file.type)) return json({error:"Unsupported image format"},415);
      if(file.size>20*1024*1024) return json({error:"Maximum image size is 20 MB"},413);
      const key=match[1]+"-"+safeName(file.name);
      await env.ARTWORKS.put(key,file.stream(),{httpMetadata:{contentType:file.type}});
      await env.ARTWORKS.delete(row.object_key);
      await env.DB.prepare("UPDATE artworks SET object_key=?,content_type=? WHERE id=?").bind(key,file.type,match[1]).run();
    }
    await env.DB.prepare("UPDATE artworks SET title=?,category=?,description=? WHERE id=?")
      .bind(String(title||"Untitled piece").trim(),String(category||"Illustration").trim(),String(description||"").trim(),match[1]).run();
    return json({ok:true});
  }
  if(match && request.method==="DELETE") {
    const row=await env.DB.prepare("SELECT object_key FROM artworks WHERE id=?").bind(match[1]).first();
    if(!row) return json({error:"Artwork not found"},404);
    await env.ARTWORKS.delete(row.object_key);
    await env.DB.prepare("DELETE FROM artworks WHERE id=?").bind(match[1]).run();
    return json({ok:true});
  }
  return json({error:"Not found"},404);
 }
};