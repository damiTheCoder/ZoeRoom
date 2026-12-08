# YouVersion Platform API — capability summary

**Status: research only.** Zoe Studio Lite does not call the YouVersion API
yet. This document captures what the platform offers so the team can decide
whether a future online translation tier is worth the licensing and
operational work.

## Access and licensing

- An **App Key** is required. It is issued from
  [platform.youversion.com](https://platform.youversion.com).
- Each Bible version must be licensed separately before its text can be
  requested. Some versions are free to use; copyrighted translations such as
  **NIV, NKJV and NLT** require a licensing agreement with the rights holder.
- The platform advertises access to **1,000+ Bible versions**, but "available
  in the platform" is not the same as "licensed for this app". Treat the
  licence list as the source of truth.
- Display requirements normally include attribution and a link back to
  YouVersion. Check the terms for the exact wording per translation.

## Search capabilities

| Capability | What it returns |
| --- | --- |
| `search-unified` | Verses, topics and images in one response. |
| `search-verses` | Verse references matching a keyword or phrase. |
| `search-topics` | Topics related to the query. |
| `search-queries` | As-you-type suggestions and trending queries. |

The separate endpoints let the UI ask for only what it needs; the unified
endpoint is useful for a single search box that mixes results.

## Other capabilities

- **Verse of the Day** — curated daily verse images and passages.
- **Passage HTML** — pre-formatted passage HTML with CSS and attribution.
  Useful for a reading view, but it should not replace the operator's
  projector layout; Zoe needs its own typography and safe-area handling.
- **Pagination** — large result sets use a `page_token`. Keep the token for
  "next page" requests and discard it when the query changes.

## Operational constraints

- **Rate limits** apply. A `429` response includes a `Retry-After` header;
  back off and retry instead of hammering the endpoint.
- Network latency and outages matter in a live service. Any online feature
  needs a visible offline fallback to the bundled public-domain database.
- Cache responses only where the licence allows it. Do not redistribute
  copyrighted text in the app bundle or in logs.

## Recommended integration shape (future)

1. Keep the App Key in the Rust sidecar/backend, never in the webview.
2. Add a small proxy command that signs/forwards requests, applies timeouts
   and retries, and returns only the fields the UI needs.
3. Store the operator's licensed-translation list locally and show an
   explicit "online" badge next to those versions.
4. Fall back to the existing offline SQLite translations whenever the network
   or the API is unavailable.
5. Surface attribution exactly as the licence requires, including the
   YouVersion link where mandated.

## Open questions before implementation

- Which translations are actually licensed for a free church app, and at what
  cost?
- Are the search endpoints included in the same licence as the Bible text?
- What are the exact rate limits and caching rules?
- Is commercial use (if Zoe Studio Lite is ever sold) permitted under the
  same agreement?

Use the API reference and licence console inside
[platform.youversion.com](https://platform.youversion.com) for the current
terms; this summary is not legal advice.
