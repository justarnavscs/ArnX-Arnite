import {scopedWorkerConfig} from '../../docs/rollouts/arnite-avatar-scoped-ledger.mjs'
const ID=/^[A-Za-z0-9_-]{10,200}$/u,UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
export function driveAvatarRuntimeConfig(env){
 // Explicitly selected mode and independent hosted proof. No fallback when malformed.
 if(env?.ARNITE_AVATAR_STORAGE_PROVIDER!=='drive'||env.ARNITE_DRIVE_AVATAR_PRIMARY!=='true'||
    env.ARNITE_DRIVE_AVATAR_HOSTED_PROOF!=='true'||env.ARNITE_AVATAR_DRIVE_SCOPED_WORKER!=='true'||
    env.ARNITE_AVATAR_SUPABASE_SERVICE_KEY)return null
 const worker=scopedWorkerConfig({
  VERCEL:env.VERCEL,VERCEL_ENV:env.VERCEL_ENV,VERCEL_TARGET_ENV:env.VERCEL_TARGET_ENV,
  ARNITE_AVATAR_SCOPED_WORKER:'true',VITE_SUPABASE_URL:env.VITE_SUPABASE_URL,
  ARNITE_AVATAR_POOLER_HOST:env.ARNITE_AVATAR_POOLER_HOST,ARNITE_AVATAR_POOLER_CA:env.ARNITE_AVATAR_POOLER_CA,
  ARNITE_AVATAR_WORKER_PASSWORD:env.ARNITE_AVATAR_DRIVE_WORKER_PASSWORD
 })
 const rootId=env.ARNITE_DRIVE_AVATAR_ROOT_ID,folderId=env.ARNITE_DRIVE_AVATAR_FOLDER_ID
 const owner=env.ARNITE_DRIVE_AVATAR_OWNER_ID,subject=env.ARNITE_DRIVE_AVATAR_SUBJECT
 const encoded=env.ARNITE_DRIVE_VAULT_KEY,version=env.ARNITE_DRIVE_VAULT_KEY_VERSION
 const clientId=env.ARNITE_DRIVE_OAUTH_CLIENT_ID,clientSecret=env.ARNITE_DRIVE_OAUTH_CLIENT_SECRET
 if(!worker||!ID.test(rootId??'')||!ID.test(folderId??'')||rootId===folderId||!UUID.test(owner??'')||
    typeof subject!=='string'||!/^[0-9]{1,128}$/.test(subject)||typeof encoded!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(encoded)||
    typeof version!=='string'||!/^[1-9][0-9]{0,9}$/.test(version)||Number(version)>2147483647||
    typeof clientId!=='string'||!/^[-A-Za-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)||
    typeof clientSecret!=='string'||!/^[!-~]{16,512}$/.test(clientSecret))return null
 const key=Buffer.from(encoded,'base64url')
 if(key.length!==32||key.toString('base64url')!==encoded)return null
 return {worker:{...worker,user:worker.user.replace(/^arnite_avatar_worker\./,'arnite_avatar_drive_worker.'),application_name:'arnite-avatar-drive-worker'},rootId,folderId,owner,subject,key,keyVersion:Number(version),clientId,clientSecret}
}
