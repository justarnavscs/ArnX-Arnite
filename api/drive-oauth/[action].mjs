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
 if(method==='POST'&&url==='/api/drive-oauth/start')return 'start'
 if(method==='POST'&&url==='/api/drive-oauth/status')return 'status'
 if(method==='GET'&&url.startsWith('/api/drive-oauth/callback?'))return 'callback'
 return null
}
export default async function handler(request,response){
 if(process.env.VERCEL_ENV!=='production'||process.env.ARNITE_DRIVE_OAUTH_ENABLED!=='true'||process.env.ARNITE_DRIVE_OAUTH_HOSTED_PROOF!=='true')return unavailable(request,response)
 // No provider configuration is read for unrecognized paths or methods.
 const route=driveRoute(request.method,request.url)
 if(!route)return unavailable(request,response)
 let configured
 try{configured=(await import('../../server/drive-oauth-config.mjs')).configuredDriveRuntime()}catch{return unavailable(request,response)}
 if(!configured)return unavailable(request,response)
 try{return await configured.runtime[route](request,response)}finally{try{await configured.close()}catch{/* no credentials or diagnostics */}}
}
