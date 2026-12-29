// Anti-FOUC theme + ambiance bootstrap: sets data-theme, data-palette, and preset ambiance before first paint.
// Authoritative validation, custom IndexedDB image hydration, and live listeners run in src/app/core.ts & ambiances.ts.
(() => {
  var MODES = { obsidian: 'dark', onyx: 'dark', sumi: 'dark', ruri: 'dark', hinoki: 'dark', paper: 'light' }
  var PRESETS = {
    nuit: { asset: 'assets/ambiances/nuit.webp', tint: '11, 10, 20' },
    crepuscule: { asset: 'assets/ambiances/crepuscule.webp', tint: '22, 16, 12' },
    pluie: { asset: 'assets/ambiances/pluie.webp', tint: '9, 15, 30' },
    matin: { asset: 'assets/ambiances/matin.webp', tint: '245, 242, 235' },
  }
  try {
    var raw = (localStorage.getItem('rooftop.theme') || '').trim()
    var prefersLight = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches
    var palette = 'obsidian'
    if (raw === 'system') {
      palette = prefersLight ? 'paper' : 'obsidian'
    } else if (raw === 'dark') {
      palette = 'obsidian'
    } else if (raw === 'light') {
      palette = 'paper'
    } else if (Object.prototype.hasOwnProperty.call(MODES, raw)) {
      palette = raw
    }
    var root = document.documentElement
    root.dataset.theme = MODES[palette] || 'dark'
    root.dataset.palette = palette
    var ambRaw = localStorage.getItem('rooftop.ambiance')
    if (ambRaw) {
      var amb = JSON.parse(ambRaw)
      if (amb && typeof amb.kind === 'string' && Object.prototype.hasOwnProperty.call(PRESETS, amb.kind)) {
        var p = PRESETS[amb.kind]
        var url = p.asset
        if (url.charAt(0) !== '/') {
          var baseEl = document.querySelector('base[href]')
          var base = baseEl && baseEl.href
            ? baseEl.href
            : (location.pathname === '/app' || location.pathname.indexOf('/app/') === 0
              ? '/app/'
              : (/^https?:$/i.test(location.protocol) ? '/' : './'))
          try { url = new URL(url, new URL(base, location.href).href).href } catch {}
        }
        root.dataset.ambiance = amb.kind
        root.style.setProperty('--amb-img', 'url("' + url + '")')
        root.style.setProperty('--amb-tint-rgb', p.tint)
      }
    }
  } catch {
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.dataset.palette = 'obsidian'
  }
})()
