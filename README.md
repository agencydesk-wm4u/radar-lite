# radar-lite

Lightweight website crawler used for a daily on-page check. No third-party dependencies.

- `crawler.mjs` — fetches the sitemap, samples pages, extracts on-page signals, scores them.
- `.github/workflows/crawl.yml` — manual run with a site list, or scheduled via the `SITE_LIST` secret.

The site list is never stored in this repository; it comes from the `SITE_LIST` Actions secret.
