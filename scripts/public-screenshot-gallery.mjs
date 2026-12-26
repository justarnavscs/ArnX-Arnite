import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import sharp from 'sharp'
import { chromium } from '@playwright/test'

const ORIGIN = 'https://www.arnite.me'
const MAX_IMAGE_BYTES = 350_000
const MAX_TOTAL_BYTES = 1_250_000
export const views = [
  [
    "arnav-agarwal-arnite-homepage",
    "/",
    "Arnav Agarwal",
    "Portfolio screenshot showing Arnav Agarwal's name above a mountain background and the featured ShopX TRP card.",
    "Arnav Agarwal portfolio"
  ],
  [
    "arnav-agarwal-books-catalogue",
    "/books.html",
    "Books by Arnav Agarwal",
    "Books catalogue screenshot with the library heading and cards containing book covers and descriptions.",
    "Books by Arnav Agarwal"
  ],
  [
    "studio-arnx-blog",
    "/blog",
    "Blog",
    "The Studio ArnX blog screenshot with illustrated articles about technology, an email updates section and article search.",
    "The Studio ArnX blog"
  ],
  [
    "arnite-projects-shopx-trp-jarvis",
    "/#projects",
    "Selected work",
    "Selected work section screenshot showing ShopX TRP retail software and JARVIS I Robot project entries.",
    "Selected work"
  ],
  [
    "arnav-agarwal-project-jarvis",
    "/projects/jarvis.html",
    "Project JARVIS",
    "Project JARVIS notes screenshot describing the humanoid robot voice interface and Astra-Ai browser assistant.",
    "Project JARVIS notes"
  ]
].map(([slug, route, heading, alt, label], index) => ({slug,route,heading,alt,label,...[{"width":1355,"height":931},{"width":1348,"height":926},{"width":1355,"height":931},{"width":1355,"height":931},{"width":1348,"height":926}][index]}))
const assetPath = slug => '/screenshots/' + slug + '.webp'
const escape = value => String(value).replace(/[&<>"']/g, value => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[value])
const galleryPath = '/screenshots.html'

export function galleryHtml() {
  const cards = views.map(v => '<figure><a href="'+assetPath(v.slug)+'"><img src="'+assetPath(v.slug)+'" alt="'+escape(v.alt)+'" width="'+v.width+'" height="'+v.height+'" loading="'+(views.indexOf(v)<2?'eager':'lazy')+'" decoding="async"></a><figcaption><h2>'+escape(v.label)+'</h2><p>'+escape(v.alt)+'</p><a href="'+escape(v.route)+'">Visit this part of Arnite</a></figcaption></figure>').join('\n')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Arnite website screenshots | Arnav Agarwal, The Studio ArnX</title>
<meta name="description" content="Explore screenshots of the public Arnite portfolio, books, blog and projects by Arnav Agarwal.">
<link rel="canonical" href="${ORIGIN+galleryPath}">
<meta property="og:type" content="website"><meta property="og:url" content="${ORIGIN+galleryPath}">
<meta property="og:title" content="Arnite public website screenshots">
<style>body{font:1rem/1.6 system-ui,sans-serif;background:#eaf3f8;color:#142f45;margin:0}header,main{max-width:1160px;margin:auto;padding:1rem 1.25rem}header{border-bottom:1px solid #bacaD7}a{color:#12486b}a:focus-visible{outline:3px solid #12486b;outline-offset:4px}h1{font-size:clamp(2rem,5vw,3.4rem);line-height:1.2;margin:.7em 0 .25em}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,27rem),1fr));gap:1.5rem}figure{margin:0;background:#fff;border:1px solid #cbdae5;border-radius:1rem;overflow:hidden}figure a{display:block}figure img{display:block;width:100%;height:auto}figcaption{padding:1rem}figcaption a{display:inline-flex;align-items:center;min-height:44px}h2{line-height:1.3;font-size:1.15rem;margin:0}p{margin:.5em 0}</style>
</head><body><header><a href="/">The Studio ArnX · Home</a></header><main><h1>Arnite website screenshots</h1><p>Public-facing views of Arnav Agarwal’s portfolio, writing and selected projects. These are snapshots of the website, not private dashboards or live account data. Follow the links for current pages.</p><div class="grid">${cards}</div></main></body></html>\n`
}
export function imageSitemap() {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"><url><loc>'+ORIGIN+galleryPath+'</loc>'+views.map(v=>'<image:image><image:loc>'+ORIGIN+assetPath(v.slug)+'</image:loc></image:image>').join('')+'</url></urlset>\n'
}

async function capture(directory) {
  await fs.mkdir(directory, { recursive: true })
  const browser = await chromium.launch()
  try {
    for (const view of views) {
      const context = await browser.newContext({viewport:{width:view.width,height:view.height},deviceScaleFactor:1,reducedMotion:'reduce',colorScheme:'light',acceptDownloads:false})
      try {
        const page = await context.newPage()
        const response = await page.goto(ORIGIN+view.route,{waitUntil:'domcontentloaded',timeout:30_000})
        if (!response?.ok() || new URL(page.url()).origin !== ORIGIN || new URL(page.url()).pathname !== new URL(ORIGIN+view.route).pathname) throw new Error('Unexpected public response: '+view.slug)
        for(const name of ['SKIP','Not now']) {
          const control=page.getByRole('button',{name,exact:true})
          if(await control.isVisible()) await control.click()
        }
        const heading=page.getByRole('heading',{name:view.route.includes('#')?/Selected\s*work/i:view.heading,exact:!view.route.includes('#')}).first()
        await heading.waitFor({state:'visible',timeout:30_000})
        if(view.route.includes('#')) await heading.scrollIntoViewIfNeeded()
        // The public blog progressively hydrates. Wait for artwork, not the SSR fallback.
        if(view.route==='/blog') await page.getByRole('img',{name:/glowing chip/}).waitFor()
        if(view.route==='/' || view.route.includes('#')) {
          await page.getByRole('link',{name:'Sign in',exact:true}).waitFor({state:'visible'})
        }
        await page.evaluate(()=>document.fonts.ready)
        await page.waitForFunction(()=>[...document.images].filter(image=>{
          const rect=image.getBoundingClientRect()
          return rect.bottom>0 && rect.top<innerHeight && rect.right>0 && rect.left<innerWidth
        }).every(image=>image.complete && image.naturalWidth>0),{},{timeout:30_000})
        await page.mouse.move(0,0)
        const bytes=await page.screenshot({animations:'disabled',type:'png'})
        const webp=await sharp(bytes).webp({quality:88,effort:6}).toBuffer()
        if (webp.length>MAX_IMAGE_BYTES) throw new Error('Screenshot exceeds budget: '+view.slug)
        await fs.writeFile(path.join(directory,view.slug+'.webp'),webp,{flag:'wx'})
        console.log('Captured public view:',view.slug,webp.length,'bytes')
      } finally { await context.close() }
    }
  } finally { await browser.close() }
}
async function install(directory) {
  // Installation is separate and never runs during normal build. Review every screenshot first.
  const images=[]
  for(const view of views) {
    const filename=view.slug+'.webp'
    const bytes=await fs.readFile(path.join(directory,filename))
    const metadata=await sharp(bytes).metadata()
    if(metadata.format!=='webp'||metadata.width!==view.width||metadata.height!==view.height||!bytes.length||bytes.length>MAX_IMAGE_BYTES) throw new Error('Invalid screenshot: '+filename)
    images.push({filename,bytes})
  }
  if(images.reduce((sum,image)=>sum+image.bytes.length,0)>MAX_TOTAL_BYTES) throw new Error('Total image budget exceeded')
  const robots=await fs.readFile('public/robots.txt','utf8')
  const portfolio=await fs.readFile('src/Portfolio.jsx','utf8')
  const hook='              <a href="/privacy"'
  if(!portfolio.includes(hook)||portfolio.includes('href="/screenshots.html"')) throw new Error('Review homepage footer before installing')
  if(robots.includes('Sitemap: '+ORIGIN+'/sitemap-images.xml')) throw new Error('Image sitemap already installed')
  await fs.mkdir('public/screenshots',{recursive:true})
  for(const image of images) await fs.writeFile(path.join('public/screenshots',image.filename),image.bytes,{flag:'wx'})
  await fs.writeFile('public/screenshots.html',galleryHtml(),{flag:'wx'})
  await fs.writeFile('public/sitemap-images.xml',imageSitemap(),{flag:'wx'})
  await fs.writeFile('public/robots.txt',robots.trimEnd()+'\nSitemap: '+ORIGIN+'/sitemap-images.xml\n')
  await fs.writeFile('src/Portfolio.jsx',portfolio.replace(hook,'              <a href="/screenshots.html" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-white">Website screenshots</a>\n'+hook))
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const command=process.argv[2]
  if(!['capture','install-reviewed'].includes(command)||!process.argv[3]) throw new Error('Usage: node scripts/public-screenshot-gallery.mjs capture|install-reviewed /absolute/staging/directory')
  const directory=path.resolve(process.argv[3])
  if(command==='capture') await capture(directory)
  else await install(directory)
}
