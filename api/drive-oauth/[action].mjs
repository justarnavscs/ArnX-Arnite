// OAuth start POST: default-off until independently verified production gates.
function unavailable(_request, response) {
  response.setHeader('Cache-Control', 'private, no-store, max-age=0')
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.setHeader('Referrer-Policy', 'no-referrer')
  response.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
  response.statusCode = 404
  response.end('{"error":"Unavailable"}')
}

// One Vercel dynamic function preserves three exact canonical public paths.
export function driveRoute(method,url){
 if(typeof url!=='string'||url.length>8192)return null
 // Vercel can append its dynamic segment as a same-name query on POST.
 // Never accept a mismatching action, another query, or a noncanonical path.
 if(method==='POST')for(const verb of ['start','status','picker']){
  const path='/api/drive-oauth/'+verb
  if(url===path||url===path+'?action='+verb)return verb
 }
 if(method==='GET'&&url.startsWith('/api/drive-oauth/callback?'))return 'callback'
 return null
}
export default async function handler(request,response){
 if(process.env.VERCEL_ENV!=='production'||process.env.ARNITE_DRIVE_OAUTH_ENABLED!=='true'||process.env.ARNITE_DRIVE_OAUTH_HOSTED_PROOF!=='true')return unavailable(request,response)
 // No provider configuration is read for unrecognized paths or methods.
 const route=driveRoute(request.method,request.url)
 if(!route){console.warn('Drive OAuth: rejected route shape');return unavailable(request,response)}
 if(route==='picker'&&process.env.ARNITE_DRIVE_PICKER_ENABLED!=='true')return unavailable(request,response)
 let configured
 try{configured=(await import('../../server/drive-oauth-config.mjs')).configuredDriveRuntime()}catch{return unavailable(request,response)}
 if(!configured){console.warn('Drive OAuth: runtime unavailable');return unavailable(request,response)}
 // Canonicalize only an exact, matched platform route; runtime still checks method, origin and signed session.
 const canonical=route==='callback'?request:{method:request.method,url:'/api/drive-oauth/'+route,headers:request.headers}
 try{return await configured.runtime[route](canonical,response)}finally{try{await configured.close()}catch{/* no credentials or diagnostics */}}
}
