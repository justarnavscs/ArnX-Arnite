# Public screenshot gallery (draft, actual assets)

This tooling captures only anonymous public views of https://www.arnite.me: homepage, books, blog, selected work, and Project JARVIS notes. Never capture account, admin, settings or private content. No third-party image capture service, authentication, fingerprinting, browser persistence, or new runtime dependencies.

1. In an authorized network-connected checkout, `npm ci`; run `npx playwright install chromium` if needed.
2. `node scripts/public-screenshot-gallery.mjs capture /absolute/path/to/empty-staging`
3. Inspect all five actual WebP files visually. Reject blank art, transient overlays, private details, browser errors, or stale views. Do not use generated or substitute screenshots.
4. `node scripts/public-screenshot-gallery.mjs install-reviewed /absolute/path/to/empty-staging` writes the images, crawlable static HTML gallery, image sitemap, sitemap discovery in robots.txt, and one footer link. It validates dimensions and size before installation. Capture/installation is intentionally manual and never executes in the normal production build.
5. `node --test tests/server/public-screenshot-gallery.test.mjs`; `npm run build`. Check built gallery and each image in browser, including anonymous mobile viewport and actual HTTP 200 / correct image/webp responses. Check XML, robots discovery, and canonical links. Review diff before merging.

Five real, signed-out production site views were visually reviewed and installed on this draft (captured 2026-12-26). The original browser screenshots were JPEG, transcoded to WebP without resizing. Total optimized bytes: 419,494. The initial shipped dimensions are 1355×931 (home, blog, projects) and 1348×926 (books, JARVIS). For refreshes, first capture and inspect fresh screenshots into a new empty directory. The install command is intentionally no-clobber; update the generated files and dimensions together in a reviewed branch rather than overwriting deployed files automatically. The draft branch is excluded from automatic Vercel builds; no production deployment or indexing confirmation yet.

Search guidance: [Google Images best practices](https://developers.google.com/search/docs/appearance/google-images) and [Image sitemaps](https://developers.google.com/search/docs/crawling-indexing/sitemaps/image-sitemaps). Uses descriptive file names, `img src`, alt text, captions, XML image locations and first-party crawlable HTML; Google ultimately decides whether and when images are indexed. These steps are not indexing or ranking guarantees.
