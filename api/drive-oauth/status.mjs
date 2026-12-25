// Owner enrollment status POST: default-off until independently verified production gates.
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

export default async function handler(request,response){
 if(process.env.VERCEL_ENV!=='production'||process.env.ARNITE_DRIVE_OAUTH_ENABLED!=='true'||process.env.ARNITE_DRIVE_OAUTH_HOSTED_PROOF!=='true')return unavailable(request,response)
 // No request or provider credentials are read when either flag is disabled.
 let configured
 try{configured=(await import('../../server/drive-oauth-config.mjs')).configuredDriveRuntime()}catch{return unavailable(request,response)}
 if(!configured)return unavailable(request,response)
 try{return await configured.runtime.status(request,response)}finally{try{await configured.close()}catch{/* no credentials or diagnostics */}}
}
