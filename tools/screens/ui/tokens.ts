// Colours and letters of the page, dark alone. The letters are Rooftop's own, served by ../serve.ts.
export const FONT_WEIGHTS = [400, 500, 600, 700] as const;

export const TOKENS_CSS = `
${FONT_WEIGHTS.map((w) => `@font-face{font-family:Barlow;font-weight:${w};font-display:swap;src:url("/fonts/barlow-${w}.ttf") format("truetype")}`).join("\n")}
:root{
  color-scheme:dark;
  --bg:#111216;--side:#15161b;--card:#18191f;--raised:#22242c;--line:#2a2c36;
  --ink:#e8e9ef;--dim:#a6a9b8;--faint:#7d8193;--blue:#6554fa;--thumb:#3a3d4a;
  --red:#ff9494;--red-wash:#f8717129;--red-full:#b91c1c;
  --sans:Barlow,system-ui,sans-serif;
}
*{box-sizing:border-box;margin:0;padding:0;scrollbar-width:thin;scrollbar-color:var(--thumb) transparent}
html,body{height:100%;background:var(--bg);color:var(--ink);font:400 15px/1.45 var(--sans);-webkit-font-smoothing:antialiased}
button,input{font:inherit;color:inherit}
button{border:0;background:none;cursor:pointer}
:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
[hidden]{display:none!important}
`;
