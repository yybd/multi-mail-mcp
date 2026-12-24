// The look of the owner's page: monochrome, typography-led, hairline rules, light only. The
// tokens and components follow mail-agent's own pages. Logical properties throughout, since
// the page is also in Hebrew.

export const CSS = `
:root{color-scheme:light;--bg:#F5F5F7;--surface:#FFF;--line:#E3E3E8;--line-strong:#C6C6CC;--ink:#1D1D1F;--soft:#6E6E73;--ink-dim:#48484A;
--body:-apple-system,BlinkMacSystemFont,system-ui,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace;--gutter:clamp(20px,5vw,48px)}
*,*::before,*::after{box-sizing:border-box}*{margin:0}html{-webkit-text-size-adjust:100%}
body{background:var(--bg);color:var(--ink);font:1rem/1.6 var(--body);-webkit-font-smoothing:antialiased;min-block-size:100svh;display:flex;flex-direction:column}
main{flex:1}a{color:inherit}button{font:inherit;color:inherit;background:none;border:0;cursor:pointer}
::selection{background:var(--ink);color:#fff}:focus-visible{outline:2px solid var(--ink);outline-offset:2px;border-radius:2px}
h1,h2,h3{font-weight:700;text-wrap:balance;line-height:1.2}h1{font-size:clamp(2rem,1.2rem + 3.4vw,3.2rem)}h2{font-size:clamp(1.25rem,1.05rem + .9vw,1.6rem)}h3{font-size:clamp(1.02rem,.95rem + .5vw,1.25rem);line-height:1.35}
:lang(he){line-height:1.7}:lang(he) :is(h1,h2,h3){line-height:1.2}
.overline{font:500 .72rem/1.6 var(--mono);text-transform:uppercase;letter-spacing:.04em;color:var(--soft)}
:lang(he) :is(.overline,.chip),:lang(he).overline{font-family:var(--body);font-size:.8rem;letter-spacing:0}
.mono,code,pre{font-family:var(--mono);font-size:.85em;overflow-wrap:anywhere}.muted{color:var(--soft)}
.ltr{direction:ltr;unicode-bidi:isolate}[dir=rtl] .ltr{text-align:right}
.container{inline-size:100%;max-inline-size:1120px;margin-inline:auto;padding-inline:var(--gutter)}
.section{padding-block:clamp(20px,3.5vw,36px)}
.section-head{display:flex;align-items:baseline;justify-content:space-between;gap:16px;border-block-start:1px solid var(--line);padding-block-start:16px;margin-block-end:16px}
.site-header{border-block-end:1px solid var(--line)}.site-header .container{display:flex;align-items:center;justify-content:space-between;gap:16px;min-block-size:64px}
.wordmark{font-weight:700;font-size:1.15rem;letter-spacing:.01em;white-space:nowrap;direction:ltr}.wordmark span{color:var(--soft)}
.hero{padding-block:clamp(32px,6vw,60px) clamp(16px,3vw,28px)}.hero .overline{display:block;margin-block-end:14px}
.hero h1{background-image:linear-gradient(135deg,var(--ink) 0%,var(--soft) 100%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;max-inline-size:26ch}
[dir=rtl] .hero h1{background-image:linear-gradient(225deg,var(--ink) 0%,var(--soft) 100%)}
@media(forced-colors:active){.hero h1{background-image:none;-webkit-text-fill-color:currentColor}}
.lede{font-size:clamp(1.02rem,1rem + .3vw,1.15rem);color:var(--soft);max-inline-size:60ch;margin-block-start:14px}
.chip{display:inline-block;white-space:nowrap;font:.68rem/1.6 var(--mono);letter-spacing:.04em;color:var(--ink);border:1px solid var(--line-strong);border-radius:999px;padding:3px 10px;vertical-align:middle}.chip--low{border-style:dashed;color:var(--soft)}
.notice{border:1px solid var(--line-strong);border-radius:10px;padding:12px 14px;font-size:.9rem;background:var(--surface)}
.notice--strong{border-color:var(--ink);border-inline-start-width:4px}
.notice ul{margin-block:8px 0;padding-inline-start:1.2em;display:grid;gap:6px;max-inline-size:72ch}.notice p,.notice pre{margin-block-start:10px}.notice>:first-child{margin-block-start:0}
.notice pre{white-space:pre-wrap;background:var(--bg);border-radius:6px;padding:8px 10px}
.form{max-inline-size:760px;display:grid;gap:16px}.field{display:flex;flex-direction:column;gap:6px}
.field label,.label{font-weight:600;font-size:.9rem}.hint{font-weight:400;color:var(--soft);font-size:.82rem}
.field-row{display:grid;gap:16px}@media(min-width:720px){.field-row{grid-template-columns:2fr 1fr}}
textarea,input[type=text],input[type=number]{font:inherit;color:var(--ink);background:var(--surface);border:1px solid var(--line-strong);border-radius:10px;padding:10px 12px;inline-size:100%;min-block-size:44px;resize:vertical}
select{-webkit-appearance:none;appearance:none;font:inherit;color:var(--ink);background-color:var(--surface);border:1px solid var(--line-strong);border-radius:10px;inline-size:100%;min-block-size:44px;padding-block:9px;padding-inline:12px 36px;cursor:pointer;
background-image:linear-gradient(45deg,transparent 50%,var(--soft) 50%),linear-gradient(135deg,var(--soft) 50%,transparent 50%);background-size:5px 5px;background-repeat:no-repeat;background-position:calc(100% - 19px) 52%,calc(100% - 14px) 52%}
:is(textarea,input,select):focus-visible{outline:2px solid var(--ink);outline-offset:1px;border-color:var(--ink);border-radius:10px}
.check{display:flex;align-items:flex-start;gap:10px;font-size:.9rem;font-weight:600;cursor:pointer}.check input{accent-color:var(--ink);inline-size:18px;block-size:18px;margin-block-start:3px;flex:none}.check .hint{display:block}
.actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.btn{display:inline-flex;align-items:center;justify-content:center;min-block-size:44px;padding:10px 22px;border-radius:10px;font-weight:600;font-size:.95rem;border:1px solid transparent}
.btn-primary{background:var(--ink-dim);color:#fff}.btn-primary:hover{background:var(--ink)}
.btn-secondary{border-color:var(--line-strong);background:var(--surface)}.btn-secondary:hover{border-color:var(--ink)}
.pick{display:inline-flex;align-items:center;white-space:nowrap;font-size:.85rem;font-weight:600;background:var(--surface);border:1px solid var(--soft);border-radius:999px;padding:4px 14px;min-block-size:32px}
.pick:hover,.pick:focus-visible{background:var(--ink);color:#fff;border-color:var(--ink);border-radius:999px}.pick--quiet{border-color:var(--line-strong);color:var(--soft);font-weight:500}
@media(pointer:coarse){.pick{min-block-size:44px}}
.rows{list-style:none;padding:0;margin-block-start:-16px}.row{border-block-end:1px solid var(--line);display:grid;grid-template-columns:auto 1fr;gap:12px clamp(12px,2.5vw,24px);padding-block:clamp(16px,2.5vw,22px)}
.rows+.hint{margin-block-start:16px}.row-num{font:.78rem/2 var(--mono);color:var(--soft);min-inline-size:2ch}.row-body{min-inline-size:0}.row-body h3{overflow-wrap:anywhere}
.row-meta{display:flex;flex-wrap:wrap;gap:4px 14px;margin-block-start:6px;font-size:.8rem;color:var(--soft)}.row-meta span{overflow-wrap:anywhere}
.row-what{color:var(--soft);font-size:.92rem;margin-block-start:8px;max-inline-size:80ch;white-space:pre-wrap;overflow-wrap:anywhere}
.row .actions{gap:8px;margin-block-start:14px}
@media(max-width:719px){.row{grid-template-columns:1fr}.row-num{display:none}}
.log{list-style:none;padding:0;display:grid;gap:6px;font-size:.85rem;margin-block-start:12px}.log li{overflow-wrap:anywhere}
details summary{cursor:pointer;font-weight:600;list-style:none}details summary::-webkit-details-marker{display:none}
details summary::after{content:" +";font-family:var(--mono);color:var(--soft)}details[open] summary::after{content:" −"}details[open] summary{margin-block-end:20px}
.add{border-block:1px solid var(--line);padding-block:16px}
.site-footer{border-block-start:1px solid var(--line);padding-block:22px;margin-block-start:32px}
.site-footer .container{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;font-size:.82rem;color:var(--soft)}
.langs{display:flex;gap:6px}.langs a{text-decoration:none;font:.78rem/1.6 var(--mono);padding:4px 8px;border-radius:3px}.langs a[aria-current]{background:var(--line);color:var(--ink)}.langs a:hover{background:var(--ink);color:#fff}`;
