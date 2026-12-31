# Zotero Flow — website source and publishing notes

This directory is the static, dependency-free website for Zotero Flow. It is intended for the repository’s existing `gh-pages` publishing branch, at its root. The same branch also carries Zotero’s update manifest. The site must never replace or delete `update-beta.json`, `update.json` (when present), or `.nojekyll`.

## Files

- `index.html` — product landing page and feature overview.
- `guides/` — focused, original guides for Zotero auto-scroll and Pomodoro research workflows.
- `install/` — XPI installation and troubleshooting instructions.
- `privacy/` — local data and privacy explanation.
- `assets/` — local CSS, JavaScript, SVG branding and the 1200×630 social preview card.
- `robots.txt`, `sitemap.xml` and `sitemap-pages.xml` — crawl instructions and canonical public URLs. The renamed sitemap is the preferred Search Console submission; `sitemap.xml` remains as a compatibility copy.
- `404.html` — helpful, non-indexable not-found page.

The site intentionally uses no framework, build step, external font, analytics script, CDN or remote image. It can be served as static files. `assets/site.js` provides only the mobile navigation and browser-only interface demonstrations; it does not connect to Zotero or access user documents.

## Local validation

Run the dependency-free site checks from the repository root (Python 3.10+ and Node.js are sufficient):

```bash
python3 scripts/validate_site.py
node --check assets/site.js
```

Open the root `index.html` locally or serve the folder with any static HTTP server. The page’s browser demos are illustrative, not a live Zotero integration.

## Publishing workflow

The GitHub Pages source remains the root of `gh-pages`. Changes should be proposed on a short-lived branch and merged by pull request into `gh-pages`; do not commit directly to the publishing branch.

When preparing a PR, start from the current `gh-pages` head and add/replace the website files listed above. Preserve every existing `update*.json` manifest and `.nojekyll` unchanged. The website update must not modify the main plugin source, release workflow, package version, or Zotero update feed.

GitHub Pages branch publishing deploys the current contents of the configured source branch after a merge. See [GitHub’s publishing-source documentation](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

## SEO operations after publishing

1. Confirm that the public home page, guide pages, `robots.txt`, `sitemap.xml`, and `sitemap-pages.xml` return successfully over HTTPS.
2. In Google Search Console, add the exact URL-prefix property `https://amirhpartovi.github.io/zotero-flow/` (or a Domain property if you control and verify a suitable domain). Complete one of Google’s offered ownership-verification methods. No verification token is committed to this repository.
3. Submit `https://amirhpartovi.github.io/zotero-flow/sitemap-pages.xml` in Search Console’s Sitemaps report. This renamed copy is provided as an alternate endpoint for diagnosis; `sitemap.xml` is retained unchanged. A submitted sitemap is a discovery hint, not a guarantee of crawling or indexing.
4. Use URL Inspection to request indexing for the homepage and the two main guides after confirming their canonical URLs. Review Page indexing and Core Web Vitals reports as Search Console collects data.
5. Keep the product copy, supported-reader caveats and release links in sync with the shipped code. Prefer useful, original guidance and genuine references over keyword repetition or thin pages.

## Release links and product accuracy

The install links intentionally use GitHub’s `releases/latest/download/zotero-flow.xpi` URL rather than a hard-coded version. The site does not publish an embedded version number, so routine beta releases do not require a website edit.

The public pages describe the repository’s implemented behavior as of 31 December 2026. In particular:

- Auto-scroll is implemented for PDF, snapshot and EPUB in **View → Scrolled** mode. Paginated EPUB is not a continuous scroll surface.
- Split-view auto-scroll remains a tracked limitation; do not describe it as shipped.
- Zen mode, the focus HUD, full theme/accessibility polish and bundled Persian localization remain Phase 5 work.
- The browser demo is a local visual demonstration, not the plugin itself.

## Maintenance

When a page changes, update its `lastmod` in both `sitemap.xml` and `sitemap-pages.xml`. Keep their URL sets identical, add only canonical, indexable pages, and keep `404.html` out of both. Keep all page titles, meta descriptions, canonical URLs and Open Graph URLs aligned. Update the social card when the brand or primary positioning changes.
