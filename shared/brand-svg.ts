/** Canonical Rooftop logomark SVG served at /favicon.svg and /admin/favicon.svg. */
export const ROOFTOP_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="b3bgR" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#7665FF"/>
      <stop offset="52%" stop-color="#6C5BFF"/>
      <stop offset="100%" stop-color="#4435CC"/>
    </linearGradient>
    <mask id="rSlash">
      <rect width="512" height="512" fill="#fff"/>
      <polygon points="124,234 314,158 314,174 124,250" fill="#000"/>
    </mask>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#b3bgR)"/>
  <g fill="#FFFFFF" mask="url(#rSlash)">
    <polygon points="104,196 378,86 352,136 376,154 376,248 212,324 212,398 140,398 140,224 212,196 212,258 304,216 304,168 140,234 140,196"/>
  </g>
  <polygon fill="#FFFFFF" points="258,316 326,282 406,398 314,398"/>
</svg>
`
