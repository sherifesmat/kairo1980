/* ---------------------------------------------------------------------------
   KAIRO 1980: the holiday band, dressed for the occasion
   ---------------------------------------------------------------------------
   order.js decides WHETHER a band is up, what it says and whether we are open.
   This file only makes it a sight: a painted scene over the band, a scene over
   the whole window once a visit, and the days, hours, minutes and seconds
   until we open again. It is fetched only while there is something to
   celebrate (dressBand() in order.js), like pay.js and qr.js.

   Everything is drawn here, on a canvas: no picture is downloaded, nothing is
   asked of another host, and it is sharp on every screen.

   A new occasion is one entry in THEMES and one line in worker/occasions.js.

   The lights change at most twice a second and only the small ones do. WCAG
   2.3.1 draws the line at three flashes a second: do not make them faster. A
   visitor who asked their system for less motion gets the finished picture,
   standing still, and no opening scene.
--------------------------------------------------------------------------- */
(function () {
  'use strict';

  var TAU = Math.PI * 2;
  var CALM = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /* A search engine is here to read the menu, and a scene laid over it would be read as an
     advertisement in front of the page. */
  var ROBOT = /bot|crawl|spider|slurp|lighthouse|preview/i.test(navigator.userAgent);
  var INTRO_MS = 7600;

  var NIGHT = ['#050a24', '#13235a', '#3f3a78', '#8a5a72'];
  var THEMES = {
    christmas: {
      title: { de: 'Frohe Weihnachten', en: 'Merry Christmas', ar: 'عيد ميلاد مجيد' },
      sub: {
        de: 'Festliche Grüße von den Pyramiden nach Hockenheim',
        en: 'Season’s greetings from the pyramids to Hockenheim',
        ar: 'أجمل التهاني من الأهرامات لهوكنهايم'
      },
      sky: ['#040a26', '#0e2358', '#2c4a86', '#7f95b8'], sand: ['#eef4ff', '#a9bddf'],
      stone: ['#8a6a4d', '#54404f'], peak: '#c2a074',
      lights: ['#ff4d4d', '#ffd24a', '#4fe07f', '#57b6ff', '#ff8bd0'],
      bulbs: true, dressed: true, star: true, snow: true, moon: true, camels: 'sleigh', gifts: true
    },
    newyear: {
      title: { de: 'Frohes neues Jahr {year}', en: 'Happy New Year {year}', ar: 'سنة سعيدة {year}' },
      sub: {
        de: 'Auf ein Jahr voller Genuss und schöner Momente',
        en: 'To a year of good food and good company',
        ar: 'سنة كلها أكل حلو ولمّة حلوة'
      },
      sky: ['#02030f', '#071a33', '#0d3b4f', '#1d6a6e'], sand: ['#14344a', '#05101f'],
      stone: ['#c69a63', '#4d3650'],
      lights: ['#ffd24a', '#fff3c9', '#ff6f91', '#5ff0d8'],
      city: true, countdown: true, fireworks: 1.6, confetti: true
    },
    ramadan: {
      title: { de: 'Ramadan Kareem', en: 'Ramadan Kareem', ar: 'رمضان كريم' },
      sub: {
        de: 'Wir wünschen einen gesegneten Fastenmonat',
        en: 'We wish you a blessed month',
        ar: 'كل سنة وإنتم طيبين'
      },
      sky: ['#04122b', '#0b2f52', '#1f5a70', '#c98a5a'], sand: ['#8d6a4b', '#2f2531'],
      stone: ['#c99a5c', '#5a4046'], lights: ['#ffd98a', '#ffb84a'],
      crescent: true, lanterns: true, mosque: true, dust: true, camels: 'caravan'
    },
    eid: {
      title: { de: 'Eid Mubarak', en: 'Eid Mubarak', ar: 'عيد مبارك' },
      sub: {
        de: 'Ein gesegnetes Fest für Sie und Ihre Familie',
        en: 'A blessed feast to you and your family',
        ar: 'كل عام وإنتم بخير'
      },
      sky: ['#0b0a30', '#2b1c62', '#6a3a80', '#e39a63'], sand: ['#a87a55', '#3b2740'],
      stone: ['#d9aa66', '#6b4557'], lights: ['#ffd98a', '#7ff0c0', '#ff9ecb'],
      bulbs: true, crescent: true, lanterns: true, mosque: true, fireworks: 0.6, dust: true, camels: 'caravan'
    },
    easter: {
      title: { de: 'Frohe Ostern', en: 'Happy Easter', ar: 'عيد قيامة مجيد' },
      sub: {
        de: 'Frühlingsgrüße aus der Küche von KAIRO 1980',
        en: 'Spring greetings from the KAIRO 1980 kitchen',
        ar: 'تهنئة الربيع من مطبخ KAIRO 1980'
      },
      sky: ['#2b5f9e', '#6aa3cf', '#f3b8a6', '#ffe3b5'], sand: ['#a9cf7c', '#5d9550'],
      stone: ['#ecc98d', '#b08561'], lights: ['#ffb3d1', '#fff1a8', '#a8e6cf', '#b9c8ff'],
      day: true, sun: 0.62, petals: true, eggs: true, birds: true
    },
    summer: {
      title: { de: 'Sonnige Grüße', en: 'Sunny greetings', ar: 'تحية مشمسة' },
      sub: {
        de: 'Vom Nil an den Rhein: Genießen Sie den Sommer',
        en: 'From the Nile to the Rhine: enjoy the summer',
        ar: 'من النيل للراين: صيف سعيد'
      },
      sky: ['#25356f', '#a34a6c', '#f27d4b', '#ffd27a'], sand: ['#d99a55', '#8c5135'],
      stone: ['#d98f55', '#713c3d'], lights: ['#ffd98a', '#ffb06a'],
      day: true, sun: 0.7, nile: true, birds: true, dust: true
    },
    party: {
      title: { de: 'Wir feiern!', en: 'Let’s celebrate!', ar: 'تعالوا نحتفل!' },
      sub: {
        de: 'Schön, dass Sie dabei sind', en: 'So good to have you with us', ar: 'منورينا'
      },
      sky: NIGHT, sand: ['#8f6a58', '#37253a'], stone: ['#d3a567', '#5f4453'],
      lights: ['#ff5d5d', '#ffd24a', '#4fe07f', '#57b6ff', '#ff8bd0'],
      bulbs: true, outline: true, fireworks: 0.8, confetti: true, camels: 'caravan'
    }
  };

  var WORDS = {
    de: { days: 'Tage', hours: 'Std.', minutes: 'Min.', seconds: 'Sek.', until: 'bis wir wieder öffnen',
      newYear: 'bis zum neuen Jahr', again: '✨ Noch einmal ansehen', enter: 'Weiter zur Website', intro: 'Festlicher Gruß' },
    en: { days: 'days', hours: 'hours', minutes: 'min', seconds: 'sec', until: 'until we open again',
      newYear: 'until the new year', again: '✨ Watch it again', enter: 'Continue to the website', intro: 'A festive greeting' },
    ar: { days: 'يوم', hours: 'ساعة', minutes: 'دقيقة', seconds: 'ثانية', until: 'ونفتح تاني',
      newYear: 'على السنة الجديدة', again: '✨ شوفها تاني', enter: 'كمّل للموقع', intro: 'تهنئة العيد' }
  };

  function lang() {
    var l = (window.KairoLang && window.KairoLang.current) || document.documentElement.lang;
    return WORDS[l] ? l : 'de';
  }
  /* The new year is the one the days lead into: 27 December 2026 greets 2027. */
  function yearOf(from) {
    return +from.slice(0, 4) + (+from.slice(5, 7) > 6 ? 1 : 0);
  }
  function make(tag, cls, parent) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (parent) parent.appendChild(el);
    return el;
  }

  /* --- painting ------------------------------------------------------------ */

  // The same picture every time: a scene whose dunes move between two frames is a fault.
  function dice(seed) {
    return function () {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
  }
  function clamp(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function ease(v) { v = clamp(v); return v * v * (3 - 2 * v); }

  // One soft ball of light per colour, painted once. shadowBlur on every bulb stops a phone.
  var balls = {};
  function ball(color) {
    if (balls[color]) return balls[color];
    var c = document.createElement('canvas'), g = c.getContext('2d');
    c.width = c.height = 64;
    var r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    // Fading to a clear black instead of a clear self leaves a grey ring by daylight.
    r.addColorStop(0, '#ffffff'); r.addColorStop(0.14, color); r.addColorStop(1, color + '00');
    g.globalAlpha = 1; g.fillStyle = r; g.fillRect(0, 0, 64, 64);
    balls[color] = c;
    return c;
  }
  function glow(g, x, y, r, color, alpha) {
    if (alpha <= 0) return;
    g.globalAlpha = alpha;
    g.drawImage(ball(color), x - r, y - r, r * 2, r * 2);
    g.globalAlpha = 1;
  }

  var CAMEL = typeof Path2D === 'function' && new Path2D(
    'M8 46C5 38 9 31 19 30C27 29 31 13 40 13C49 13 51 28 58 30C64 32 69 31 72 25C75 18 75 10 82 7' +
    'L83 4L86 7C92 7 97 10 98 14C98 17 94 18 89 17C85 18 85 24 83 31C80 41 74 47 67 49' +
    'L66 62L68 80L63 80L61 63L59 52L57 64L58 80L53 80L52 63L50 51C43 53 35 53 29 51' +
    'L28 63L30 80L25 80L23 63L22 53L18 64L17 80L12 80L13 63L12 50C10 54 9 57 7 59C7 55 8 50 8 46Z');

  function Scene(canvas, theme, options) {
    var g = canvas.getContext('2d');
    var still = null, w = 0, h = 0, s = 1, ground = 0, pyramids = [], bulbs = [], garland = [];
    var stars = [], flakes = [], rockets = [], sparks = [], last = 0, nextRocket = 2.4;
    var full = !!options.full;

    function resize() {
      var box = canvas.getBoundingClientRect();
      var ratio = Math.min(window.devicePixelRatio || 1, 2);
      if (!box.width || !box.height) return false;
      if (Math.abs(box.width - w) < 1 && Math.abs(box.height - h) < 1) return true;
      w = box.width; h = box.height;
      canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio);
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      lay();
      still = document.createElement('canvas');
      still.width = canvas.width; still.height = canvas.height;
      var b = still.getContext('2d');
      b.setTransform(ratio, 0, 0, ratio, 0, 0);
      backdrop(b);
      return true;
    }

    // Where everything stands. On a phone the great pyramid is in the middle under the words; on a
    // wide screen it is beside them.
    function lay() {
      var rnd = dice(1980), narrow = w < 760, i;
      s = Math.min(1.7, Math.max(0.62, (full ? Math.min(w / 900, h / 620) : h / 420)));
      ground = h * (theme.city ? (full ? 0.76 : 0.74) : full ? 0.84 : 0.86);
      var big = narrow
        ? { x: w * 0.5, half: Math.min(w * 0.46, h * 0.36), high: Math.min(w * 0.6, h * (full ? 0.42 : 0.29)) }
        : { x: w * (full ? 0.84 : 0.81), half: h * (full ? 0.42 : 0.5), high: h * (full ? 0.54 : 0.62) };
      pyramids = narrow
        ? [{ x: w * 0.04, half: w * 0.3, high: big.high * 0.55 }, { x: w * 0.98, half: w * 0.3, high: big.high * 0.5 }, big]
        : [{ x: w * 0.3, half: h * 0.24, high: h * 0.25 }, { x: w * 0.13, half: h * 0.38, high: h * 0.45 }, big];
      if (theme.city) pyramids = [];   // the city and the river instead
      stars = [];
      for (i = 0; i < Math.min(190, w * h / 4200); i++) {
        stars.push({ x: rnd() * w, y: rnd() * ground * 0.86, r: 0.4 + rnd() * 1.3, p: rnd() * TAU, v: 0.6 + rnd() * 1.6 });
      }
      flakes = [];
      var many = theme.snow ? 130 : theme.confetti ? 60 : theme.petals ? 46 : theme.dust ? 46 : 0;
      many = Math.round(many * Math.min(1.7, Math.max(0.55, w / 900)) * (full ? 1.5 : 1));
      for (i = 0; i < many; i++) {
        flakes.push({ x: rnd(), y: rnd(), z: 0.35 + rnd() * 0.65, p: rnd() * TAU, c: i });
      }
      // The lights wound round the great pyramid, from the foot to the top.
      bulbs = [];
      if (theme.dressed) {
        var rows = 8;
        for (var row = 0; row < rows; row++) {
          var up = 0.04 + row * 0.115, width = big.half * (1 - up), n = Math.max(3, Math.round(width / (8.5 * s)));
          for (i = 0; i <= n; i++) {
            var t = i / n * 2 - 1;
            bulbs.push({
              x: big.x + t * width * 0.99,
              y: ground - big.high * (up - 0.05 * (1 - t * t)) - 1,
              c: (i + row * 2) % theme.lights.length, on: (row + i / n) / rows
            });
          }
        }
      }
      if (theme.outline) {
        pyramids.forEach(function (p, k) {
          var n = Math.round(p.high / (11 * s));
          for (i = 0; i <= n; i++) {
            [-1, 1].forEach(function (side) {
              var x = p.x + side * p.half * (1 - i / n), y = ground - p.high * i / n;
              // Not the ones behind the great pyramid.
              if (k < 2 && y > ground - big.high * (1 - Math.abs(x - big.x) / big.half)) return;
              bulbs.push({ x: x, y: y, c: (i + k) % theme.lights.length, on: i / n });
            });
          }
        });
      }
      // The string of bulbs across the top.
      garland = [];
      if (theme.bulbs) {
        var span = narrow ? w / 2 : w / Math.round(w / 330), count = narrow ? 8 : 12;
        for (var left = 0; left < w - 2; left += span) {
          for (i = 0; i < count; i++) {
            var u = (i + 0.5) / count;
            garland.push({ x: left + u * span, y: -4 + 4 * u * (1 - u) * 34 * s, c: garland.length % theme.lights.length });
          }
        }
        garland.span = span;
      }
    }

    function dune(b, base, swell, phase, colors) {
      var fill = b.createLinearGradient(0, base - swell, 0, h);
      fill.addColorStop(0, colors[0]); fill.addColorStop(1, colors[1]);
      b.fillStyle = fill; b.beginPath(); b.moveTo(0, h);
      for (var x = 0; x <= w + 12; x += 12) {
        b.lineTo(x, base - swell * (0.5 + 0.5 * Math.sin(x / (150 * s) + phase) * Math.cos(x / (390 * s) + phase * 2)));
      }
      b.lineTo(w + 12, h); b.closePath(); b.fill();
    }

    function pyramid(b, p, far) {
      var top = ground - p.high, ridge = p.x + p.half * 0.26;
      var lit = b.createLinearGradient(p.x - p.half, ground, p.x, top);
      lit.addColorStop(0, theme.stone[0]); lit.addColorStop(1, theme.peak || (theme.day ? '#fff0cc' : '#f3dcae'));
      b.fillStyle = lit;
      b.beginPath(); b.moveTo(p.x, top); b.lineTo(p.x - p.half, ground + 4); b.lineTo(ridge, ground + 4); b.closePath(); b.fill();
      var dark = b.createLinearGradient(p.x, top, p.x + p.half, ground);
      dark.addColorStop(0, theme.stone[1]); dark.addColorStop(1, theme.day ? '#8c6354' : '#2f2540');
      b.fillStyle = dark;
      b.beginPath(); b.moveTo(p.x, top); b.lineTo(ridge, ground + 4); b.lineTo(p.x + p.half, ground + 4); b.closePath(); b.fill();
      // The courses of stone.
      b.save();
      b.beginPath(); b.moveTo(p.x, top); b.lineTo(p.x - p.half, ground + 4); b.lineTo(p.x + p.half, ground + 4); b.closePath(); b.clip();
      var rnd = dice(Math.round(p.high * 7) + 3), course = Math.max(4, 7.5 * s);
      for (var y = top + course; y < ground; y += course) {
        b.strokeStyle = 'rgba(45,25,20,0.2)'; b.lineWidth = 1;
        b.beginPath(); b.moveTo(p.x - p.half, y); b.lineTo(p.x + p.half, y); b.stroke();
        b.fillStyle = 'rgba(255,240,205,0.13)';
        for (var n = 0; n < 6; n++) b.fillRect(p.x - p.half + rnd() * p.half * 2, y + 1, 9 * s + rnd() * 14 * s, course - 1);
      }
      if (theme.snow) {
        b.fillStyle = 'rgba(244,249,255,0.95)';
        b.beginPath(); b.moveTo(p.x, top - 2);
        var cap = p.high * 0.2, wide = p.half * 0.2;
        b.lineTo(p.x - wide - 3, top + cap);
        for (var k = 0; k <= 8; k++) b.lineTo(p.x - wide + k * wide / 4, top + cap + (k % 2 ? 9 : -2) * s);
        b.closePath(); b.fill();
      }
      b.restore();
      if (far) {   // the haze of the distance
        b.fillStyle = theme.sky[2]; b.globalAlpha = 0.34;
        b.beginPath(); b.moveTo(p.x, top - 1); b.lineTo(p.x - p.half - 1, ground + 4); b.lineTo(p.x + p.half + 1, ground + 4); b.closePath(); b.fill();
        b.globalAlpha = 1;
      }
    }

    function palm(b, x, y, size, color) {
      b.strokeStyle = b.fillStyle = color; b.lineCap = 'round';
      b.lineWidth = 5 * size;
      b.beginPath(); b.moveTo(x, y); b.quadraticCurveTo(x + 9 * size, y - 44 * size, x + 3 * size, y - 88 * size); b.stroke();
      for (var i = 0; i < 9; i++) {
        var a = -Math.PI * (0.02 + i * 0.12), long = 44 * size, tx = x + 3 * size, ty = y - 88 * size;
        var ex = tx + Math.cos(a) * long, ey = ty + Math.sin(a) * long * 0.62 + 15 * size;
        b.beginPath(); b.moveTo(tx, ty);
        b.quadraticCurveTo(tx + Math.cos(a) * long * 0.55, ty + Math.sin(a) * long * 0.95 - 5 * size, ex, ey);
        b.quadraticCurveTo(tx + Math.cos(a) * long * 0.5, ty + Math.sin(a) * long * 0.6 + 6 * size, tx, ty);
        b.fill();
      }
    }

    function mosque(b, x, size, color) {
      var y = ground + 4;
      b.fillStyle = color;
      function dome(cx, base, r) {
        b.beginPath(); b.moveTo(cx - r, base);
        b.bezierCurveTo(cx - r * 1.25, base - r * 0.95, cx - r * 0.35, base - r * 1.15, cx, base - r * 1.6);
        b.bezierCurveTo(cx + r * 0.35, base - r * 1.15, cx + r * 1.25, base - r * 0.95, cx + r, base);
        b.fill(); b.fillRect(cx - size, base - r * 1.6 - 9 * size, 2 * size, 10 * size);
      }
      function tower(cx, high) {
        b.fillRect(cx - 5 * size, y - high, 10 * size, high);
        b.fillRect(cx - 9 * size, y - high * 0.62, 18 * size, 4 * size);
        b.fillRect(cx - 9 * size, y - high, 18 * size, 4 * size);
        b.fillRect(cx - 4 * size, y - high - 15 * size, 8 * size, 16 * size);
        dome(cx, y - high - 14 * size, 6 * size);
      }
      b.fillRect(x - 62 * size, y - 42 * size, 124 * size, 42 * size);
      dome(x, y - 40 * size, 33 * size); dome(x - 45 * size, y - 41 * size, 14 * size); dome(x + 45 * size, y - 41 * size, 14 * size);
      tower(x - 78 * size, 128 * size); tower(x + 78 * size, 112 * size);
      b.fillStyle = '#ffd98a';
      for (var i = -2; i <= 2; i++) {
        b.beginPath(); b.arc(x + i * 23 * size, y - 19 * size, 4.6 * size, Math.PI, 0);
        b.rect(x + i * 23 * size - 4.6 * size, y - 19 * size, 9.2 * size, 11 * size); b.fill();
      }
    }

    function backdrop(b) {
      var sky = b.createLinearGradient(0, 0, 0, ground);
      theme.sky.forEach(function (c, i) { sky.addColorStop(i / (theme.sky.length - 1), c); });
      b.fillStyle = sky; b.fillRect(0, 0, w, h);
      var narrow = w < 760, i;
      if (!theme.day) {   // the milky way
        b.save(); b.translate(w * 0.42, ground * 0.35); b.rotate(-0.32);
        var band = b.createLinearGradient(0, -h * 0.2, 0, h * 0.2);
        band.addColorStop(0, 'rgba(160,180,255,0)'); band.addColorStop(0.5, 'rgba(190,200,255,0.15)'); band.addColorStop(1, 'rgba(160,180,255,0)');
        b.fillStyle = band; b.fillRect(-w, -h * 0.2, w * 2, h * 0.4); b.restore();
      }
      if (theme.sun) {
        var sx = narrow ? w * 0.76 : w * 0.56, sy = ground * theme.sun, sr = 50 * s;
        var halo = b.createRadialGradient(sx, sy, sr * 0.4, sx, sy, sr * 5.5);
        halo.addColorStop(0, 'rgba(255,240,190,0.95)'); halo.addColorStop(0.25, 'rgba(255,205,130,0.45)'); halo.addColorStop(1, 'rgba(255,190,110,0)');
        b.fillStyle = halo; b.fillRect(0, 0, w, h);
        b.fillStyle = '#fff3cf'; b.beginPath(); b.arc(sx, sy, sr, 0, TAU); b.fill();
      }
      if (theme.moon || theme.crescent) {
        var r = (theme.crescent ? 40 : 25) * s, mx = narrow ? w * 0.86 : w * 0.095, my = (narrow ? (full ? 0.2 : 0.56) : 0.27) * h;
        if (narrow && theme.crescent) { mx = w * 0.82; my = h * 0.47; r *= 0.8; }
        var shine = b.createRadialGradient(mx, my, r * 0.5, mx, my, r * 4.4);
        shine.addColorStop(0, 'rgba(255,240,200,0.5)'); shine.addColorStop(1, 'rgba(255,240,200,0)');
        b.fillStyle = shine; b.fillRect(mx - r * 5, my - r * 5, r * 10, r * 10);
        b.fillStyle = '#fff1c4'; b.beginPath();
        if (theme.crescent) {
          b.arc(mx, my, r, 0.35 * Math.PI, 1.65 * Math.PI);
          b.arc(mx + r * 0.42, my, r * 0.895, 1.6 * Math.PI, 0.4 * Math.PI, true);
        } else b.arc(mx, my, r, 0, TAU);
        b.fill();
        if (!theme.crescent) {
          b.fillStyle = 'rgba(190,170,130,0.35)';
          [[-0.3, -0.2, 0.22], [0.3, 0.25, 0.28], [0.15, -0.45, 0.13]].forEach(function (m) {
            b.beginPath(); b.arc(mx + m[0] * r, my + m[1] * r, m[2] * r, 0, TAU); b.fill();
          });
        }
      }
      if (theme.city) { cairo(b); return; }
      dune(b, ground - 6 * s, 20 * s, 2.1, [theme.sand[1], theme.sand[1]]);
      if (theme.mosque) mosque(b, narrow ? w * 0.2 : w * 0.5, s * (narrow ? 0.62 : 0.85), '#1a1430');
      for (i = 0; i < pyramids.length; i++) pyramid(b, pyramids[i], i < 2);
      if (theme.nile) {
        var water = b.createLinearGradient(0, ground, 0, h);
        water.addColorStop(0, '#ffbe73'); water.addColorStop(0.4, '#c5607a'); water.addColorStop(1, '#3a2c66');
        b.fillStyle = water; b.fillRect(0, ground, w, h - ground);
      } else dune(b, ground + 7 * s, 16 * s, 0.4, theme.sand);
      var tree = theme.day ? '#3f3a35' : '#120d22';
      if (!narrow) { palm(b, w * 0.025, ground + 24 * s, 1.18 * s, tree); palm(b, w * 0.065, ground + 28 * s, 0.86 * s, tree); }
      palm(b, narrow ? w * 0.93 : w * 0.985, ground + 24 * s, (narrow ? 0.8 : 1.1) * s, tree);
      if (theme.gifts) gifts(b);
      if (theme.eggs) eggs(b);
    }

    /* Where the tower stands. */
    function towerX() { return w < 760 ? w * 0.17 : w * 0.82; }

    /* Cairo across the river: the houses with their windows lit, the domes, and the tower with
       its lotus crown. */
    function cairo(b) {
      var rnd = dice(2027), x = -10, i, tallness = full ? 2 : 1;
      var water = b.createLinearGradient(0, ground, 0, h);
      water.addColorStop(0, theme.sand[0]); water.addColorStop(1, theme.sand[1]);
      while (x < w) {
        var wide = (20 + rnd() * 34) * s, high = (18 + rnd() * 52) * s * tallness;
        b.fillStyle = '#0a1226'; b.fillRect(x, ground - high, wide + 1, high);
        if (rnd() < 0.2) { b.beginPath(); b.arc(x + wide / 2, ground - high, wide * 0.36, Math.PI, 0); b.fill(); }
        for (var wy = ground - high + 6 * s; wy < ground - 5 * s; wy += 9 * s) {
          for (var wx = x + 4 * s; wx < x + wide - 4 * s; wx += 8 * s) {
            if (rnd() < 0.36) { b.fillStyle = rnd() < 0.8 ? '#ffd98a' : '#9fe8ff'; b.fillRect(wx, wy, 3 * s, 4 * s); }
          }
        }
        x += wide;
      }
      b.fillStyle = water; b.fillRect(0, ground, w, h - ground);
      var tx = towerX(), tall = h * (full ? 0.4 : 0.36), top = ground - tall, half = (full ? 14 : 9) * s;
      b.fillStyle = '#15213f';
      b.beginPath(); b.moveTo(tx - half * 1.3, ground); b.lineTo(tx - half, top + 22 * s); b.lineTo(tx + half, top + 22 * s); b.lineTo(tx + half * 1.3, ground); b.closePath(); b.fill();
      b.save(); b.clip(); b.strokeStyle = 'rgba(255,205,120,0.75)'; b.lineWidth = 1;
      for (i = -2; i < tall / (9 * s) + 2; i++) {
        var y = top + i * 9 * s;
        b.beginPath(); b.moveTo(tx - half * 2, y); b.lineTo(tx + half * 2, y + 30 * s); b.moveTo(tx + half * 2, y); b.lineTo(tx - half * 2, y + 30 * s); b.stroke();
      }
      b.restore();
      // The crown: the petals of a lotus, and the needle above them.
      b.fillStyle = '#f0c46a';
      [-2, -1, 0, 1, 2].forEach(function (k) {
        b.beginPath(); b.moveTo(tx + k * 3 * s, top + 24 * s);
        b.quadraticCurveTo(tx + k * 11 * s, top + 12 * s, tx + k * 7.5 * s, top - (3 - Math.abs(k)) * 4 * s + 6 * s);
        b.quadraticCurveTo(tx + k * 3 * s, top + 10 * s, tx + k * 3 * s, top + 24 * s); b.fill();
      });
      b.fillRect(tx - 1, top - 30 * s, 2, 30 * s);
      // What stands on the bank, once more in the water.
      b.globalAlpha = 0.22;
      for (i = 0; i < 90; i++) {
        b.fillStyle = i % 5 ? '#ffd98a' : '#9fe8ff';
        b.fillRect(rnd() * w, ground + 3 + rnd() * (h - ground), (6 + rnd() * 16) * s, 1.4);
      }
      b.fillStyle = '#f0c46a';
      for (i = 0; i < 9; i++) b.fillRect(tx - (9 - i) * s + Math.sin(i * 2) * 3, ground + 4 + i * 7 * s, (18 - i * 2) * s, 2);
      b.globalAlpha = 1;
    }

    /* A felucca with a lamp aboard, its sail glowing, on the river. */
    function river(t) {
      var i, narrow = w < 760, x = w * (narrow ? 0.62 : 0.6) + Math.sin(t * 0.16) * w * 0.05, size = (narrow ? 1.25 : 1.5) * s * (full ? 1.6 : 1);
      g.strokeStyle = 'rgba(160,240,230,0.35)'; g.lineWidth = 1.4;
      for (i = 0; i < 40; i++) {
        var ry = ground + 6 + (i * 37 % 100) / 100 * (h - ground), rx = ((i * 73 % 100) / 100 + Math.sin(t * 0.4 + i) * 0.014) * w;
        g.globalAlpha = 0.3 + 0.7 * Math.abs(Math.sin(t * 1.1 + i * 1.9)); g.beginPath(); g.moveTo(rx, ry); g.lineTo(rx + (10 + i % 5 * 8) * s, ry); g.stroke();
      }
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'lighter';
      glow(g, x + 16 * size, ground - 24 * size, 66 * size, '#ffb347', 0.55);
      for (i = 0; i < 6; i++) glow(g, x + 14 * size + Math.sin(t * 2 + i) * 4, ground + (22 + i * 9) * s, (18 - i * 2) * s, '#ffb347', 0.4);
      g.globalCompositeOperation = 'source-over';
      felucca(x, size, t);
      felucca(((t * 0.006 + (narrow ? 0.12 : 0.22)) % 1.2 - 0.1) * w, 0.55 * s, t);
      // Lanterns let go from the bank, rising.
      for (i = 0; i < (narrow ? 9 : 18); i++) {
        var up = (i * 0.137 + t * (0.022 + i % 3 * 0.006)) % 1, lx = ((i * 0.618) % 1) * w + Math.sin(t * 0.7 + i) * 9 * s;
        var ly = ground - up * ground * 0.95, r = (3.2 + i % 3 * 1.3) * s, fade = clamp((1 - up) * 1.6) * clamp(up * 8);
        g.globalCompositeOperation = 'lighter'; glow(g, lx, ly, r * 4.5, '#ff9d2e', 0.6 * fade); g.globalCompositeOperation = 'source-over';
        g.globalAlpha = fade; g.fillStyle = '#ffc56b';
        g.beginPath(); g.moveTo(lx - r, ly - r * 1.3); g.lineTo(lx + r, ly - r * 1.3); g.lineTo(lx + r * 0.65, ly + r); g.lineTo(lx - r * 0.65, ly + r); g.closePath(); g.fill();
        g.globalAlpha = 1;
      }
      var beat = 0.6 + 0.4 * Math.sin(t * 3);
      g.globalCompositeOperation = 'lighter';
      glow(g, towerX(), ground - h * (full ? 0.4 : 0.36) - 30 * s, 12 * s, '#ff6f91', beat);
      glow(g, towerX(), ground - h * (full ? 0.4 : 0.36) + 8 * s, 30 * s, '#ffd24a', 0.45);
      g.globalCompositeOperation = 'source-over';
    }

    function gifts(b) {
      var x0 = pyramids[2].x - pyramids[2].half * 0.62;
      [[0, 26, 24, '#c8313b', '#ffd98a'], [30, 20, 18, '#1f7a4d', '#fff0c9'], [55, 30, 28, '#e0a93f', '#b3262f'],
        [92, 19, 24, '#3a63b8', '#fff0c9'], [116, 26, 18, '#b3262f', '#fff0c9']].forEach(function (p) {
        var x = x0 + p[0] * s, wide = p[1] * s, high = p[2] * s, y = ground + 14 * s - high;
        b.fillStyle = p[3]; b.fillRect(x, y, wide, high);
        b.fillStyle = 'rgba(0,0,0,0.2)'; b.fillRect(x + wide * 0.72, y, wide * 0.28, high);
        b.fillStyle = p[4]; b.fillRect(x + wide * 0.42, y, wide * 0.16, high); b.fillRect(x, y + high * 0.38, wide, high * 0.14);
        b.strokeStyle = p[4]; b.lineWidth = 2.4 * s;
        b.beginPath(); b.ellipse(x + wide * 0.36, y - 3 * s, 5 * s, 3 * s, 0.5, 0, TAU); b.stroke();
        b.beginPath(); b.ellipse(x + wide * 0.64, y - 3 * s, 5 * s, 3 * s, -0.5, 0, TAU); b.stroke();
      });
    }

    function eggs(b) {
      var rnd = dice(77), n = Math.round(w / (72 * s));
      for (var i = 0; i < n; i++) {
        var x = (i + 0.2 + rnd() * 0.6) * w / n, y = ground + (16 + rnd() * 20) * s, r = (8 + rnd() * 5) * s;
        b.save(); b.translate(x, y); b.rotate((rnd() - 0.5) * 0.5);
        b.beginPath(); b.ellipse(0, 0, r, r * 1.32, 0, 0, TAU);
        b.fillStyle = ['#ff8fb4', '#ffd75e', '#7fc9ff', '#b59bff', '#ff9d6b'][i % 5]; b.fill(); b.clip();
        b.strokeStyle = 'rgba(255,255,255,0.85)'; b.lineWidth = 2.2 * s;
        for (var row = -1; row <= 1; row++) {
          b.beginPath();
          for (var k = -4; k <= 4; k++) b.lineTo(k * r / 4, row * r * 0.65 + (k % 2 ? 2.6 : -2.6) * s);
          b.stroke();
        }
        b.restore();
        b.strokeStyle = '#4c8a3f'; b.lineWidth = 1.6 * s;
        for (k = -3; k <= 3; k++) {
          b.beginPath(); b.moveTo(x + k * 5 * s, y + r * 1.5); b.quadraticCurveTo(x + k * 6 * s, y + r, x + k * 7 * s, y + r * 0.55); b.stroke();
        }
      }
    }

    function lantern(x, long, size, t, k) {
      var on = options.intro ? ease((t - 1.1 - k * 0.22) * 1.6) : 1;
      var drop = options.intro ? 1 - Math.pow(1 - clamp((t - 0.2 - k * 0.12) / 0.9), 3) : 1;
      var flicker = 0.86 + 0.14 * Math.sin(t * 5 + k * 2.3) * Math.sin(t * 3.1 + k);
      g.save(); g.translate(x, -20 * s); g.rotate(Math.sin(t * 1.1 + k * 1.7) * 0.045);
      var y = (long + 20 * s) * drop;
      g.strokeStyle = '#c8a055'; g.lineWidth = 1.3;
      g.beginPath(); g.moveTo(0, 0); g.lineTo(0, y); g.stroke();
      g.globalCompositeOperation = 'lighter';
      glow(g, 0, y + 28 * size, 92 * size, '#ff9d2e', 0.75 * on * flicker);
      g.globalCompositeOperation = 'source-over';
      g.translate(0, y); g.scale(size, size);
      g.fillStyle = '#b07a2a'; g.strokeStyle = '#ffdf9a'; g.lineWidth = 1.2;
      g.beginPath(); g.arc(0, 2, 4, 0, TAU); g.stroke();
      g.beginPath(); g.moveTo(-11, 16); g.quadraticCurveTo(-9, 6, 0, 5); g.quadraticCurveTo(9, 6, 11, 16); g.closePath(); g.fill(); g.stroke();
      g.beginPath(); g.moveTo(-11, 16); g.lineTo(-17, 28); g.lineTo(-11, 48); g.lineTo(11, 48); g.lineTo(17, 28); g.lineTo(11, 16); g.closePath();
      g.fillStyle = on > 0.05 ? ['#ffcf6b', '#ff8f6b', '#8fe0c0', '#ffb1d8'][k % 4] : '#4a3a30';
      g.globalAlpha = 0.55 + 0.45 * on * flicker; g.fill(); g.globalAlpha = 1; g.stroke();
      g.beginPath(); g.moveTo(-5, 16); g.lineTo(-7, 28); g.lineTo(-5, 48); g.moveTo(5, 16); g.lineTo(7, 28); g.lineTo(5, 48); g.moveTo(-17, 28); g.lineTo(17, 28); g.stroke();
      g.fillStyle = '#b07a2a'; g.beginPath(); g.moveTo(-12, 48); g.lineTo(12, 48); g.lineTo(8, 55); g.lineTo(-8, 55); g.closePath(); g.fill(); g.stroke();
      g.restore();
    }

    function caravan(t) {
      if (!CAMEL) return;
      var size = 0.6 * s, gap = 92 * size, sleigh = theme.camels === 'sleigh';
      var n = w < 760 ? 2 : 3, road = w + gap * (n + 3);
      // In the opening scene they are already on their way; otherwise they cross every 70 seconds.
      var x = options.still ? w * 0.4 : ((t * (full ? 46 : 26) * s + w * (full ? 0.16 : 0.3)) % road);
      var y0 = ground + 28 * s - 80 * size;
      for (var i = 0; i < n; i++) {
        var cx = x - i * gap, bob = Math.sin(t * 4 + i) * 1.3 * s;
        g.save(); g.translate(cx, y0 + bob); g.scale(size, size);
        g.fillStyle = '#241427'; g.fill(CAMEL);
        g.fillStyle = sleigh ? '#c8313b' : '#b07a2a';   // the saddle cloth
        g.beginPath(); g.moveTo(29, 25); g.quadraticCurveTo(40, 8, 51, 25); g.lineTo(54, 41); g.lineTo(27, 41); g.closePath(); g.fill();
        g.strokeStyle = '#ffd98a'; g.lineWidth = 2; g.beginPath(); g.moveTo(27, 40); g.lineTo(54, 40); g.stroke();
        if (sleigh) {
          g.fillStyle = '#e23b46'; g.beginPath(); g.moveTo(77, 6); g.quadraticCurveTo(76, -8, 65, -4); g.quadraticCurveTo(76, -14, 88, 5); g.closePath(); g.fill();
          g.fillStyle = '#ffffff'; g.beginPath(); g.arc(65, -3, 3.6, 0, TAU); g.fill(); g.fillRect(75, 4, 14, 3.6);
        }
        g.restore();
        if (i || sleigh) {
          g.strokeStyle = 'rgba(255,217,138,0.75)'; g.lineWidth = 1.2;
          g.beginPath(); g.moveTo(cx + (i ? 78 : 0) * size + (i ? 0 : 0), y0 + 24 * size);
          if (i) { g.quadraticCurveTo(cx + 90 * size, y0 + 46 * size, cx + gap + 10 * size, y0 + 36 * size); g.stroke(); }
        }
      }
      if (sleigh) {
        g.save(); g.translate(x - n * gap - 8 * size, y0); g.scale(size, size);
        g.strokeStyle = 'rgba(255,217,138,0.8)'; g.lineWidth = 2; g.beginPath(); g.moveTo(72, 52); g.lineTo(112, 38); g.stroke();
        g.strokeStyle = '#ffd98a'; g.lineWidth = 3.4; g.beginPath(); g.moveTo(0, 78); g.lineTo(76, 78); g.quadraticCurveTo(92, 78, 88, 64); g.stroke();
        g.beginPath(); g.moveTo(18, 78); g.lineTo(18, 64); g.moveTo(58, 78); g.lineTo(58, 64); g.stroke();
        g.fillStyle = '#7a4a2a'; g.beginPath(); g.moveTo(10, 36); g.bezierCurveTo(4, 8, 40, 6, 48, 30); g.lineTo(44, 48); g.lineTo(10, 48); g.closePath(); g.fill();   // the sack
        [['#ffd24a', 14, 14], ['#4fe07f', 26, 6], ['#57b6ff', 38, 16]].forEach(function (p) { g.fillStyle = p[0]; g.fillRect(p[1], p[2], 12, 13); });
        g.fillStyle = '#c0212c'; g.beginPath(); g.moveTo(-6, 26); g.quadraticCurveTo(4, 44, 30, 42); g.lineTo(62, 42); g.quadraticCurveTo(76, 42, 82, 28); g.quadraticCurveTo(86, 66, 62, 66); g.lineTo(12, 66); g.quadraticCurveTo(-8, 62, -6, 26); g.fill();
        g.strokeStyle = '#ffd98a'; g.lineWidth = 2.4; g.stroke();
        g.restore();
      }
    }

    function felucca(x, size, t) {
      var y = ground + 15 * s + Math.sin(t * 1.3 + x) * 1.4;
      g.save(); g.translate(x, y); g.scale(size, size);
      g.fillStyle = 'rgba(255,240,210,0.2)'; g.beginPath(); g.moveTo(-2, 4); g.lineTo(34, 8); g.lineTo(2, 44); g.closePath(); g.fill();
      g.fillStyle = '#fff2d6'; g.beginPath(); g.moveTo(-4, -4); g.quadraticCurveTo(22, -44, 14, -86); g.quadraticCurveTo(44, -34, 34, -6); g.closePath(); g.fill();
      g.strokeStyle = '#3b2030'; g.lineWidth = 2.4; g.beginPath(); g.moveTo(2, 0); g.lineTo(3, -50); g.moveTo(-6, -4); g.lineTo(16, -90); g.stroke();
      g.fillStyle = '#3b2030'; g.beginPath(); g.moveTo(-32, -3); g.quadraticCurveTo(0, 5, 42, -5); g.quadraticCurveTo(32, 11, 0, 11); g.quadraticCurveTo(-24, 11, -32, -3); g.fill();
      g.restore();
    }

    function burst(x, y, power, color) {
      var n = Math.round((w < 760 ? 42 : 68) * power), ring = Math.random() < 0.35;
      for (var i = 0; i < n; i++) {
        var a = i / n * TAU, v = (ring ? 1 : 0.35 + Math.random() * 0.75) * 190 * s * (0.7 + power * 0.4);
        sparks.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, fade: 0.5 + Math.random() * 0.35, c: color });
      }
      sparks.push({ x: x, y: y, vx: 0, vy: 0, life: 1, fade: 3.2, c: color, flash: 90 * s * power });
    }

    function fireworks(t, dt) {
      if (t > nextRocket - (options.intro ? 1.7 : 0)) {
        nextRocket = t + (options.intro ? 1.7 : 0) + (options.intro ? 0.34 : 0.9 / theme.fireworks) + Math.random() * 0.5;
        rockets.push({ x: w * (0.08 + Math.random() * 0.84), y: ground, to: h * (0.1 + Math.random() * 0.34), c: theme.lights[Math.floor(Math.random() * theme.lights.length)] });
      }
      g.globalCompositeOperation = 'lighter';
      rockets = rockets.filter(function (r) {
        r.y -= 520 * s * dt;
        glow(g, r.x, r.y, 9 * s, '#ffe9b0', 1);
        glow(g, r.x, r.y + 12 * s, 6 * s, '#ffb84a', 0.6);
        glow(g, r.x, r.y + 22 * s, 4 * s, '#ff8f3a', 0.4);
        if (r.y > r.to) return true;
        burst(r.x, r.y, 0.75 + Math.random() * 0.45, r.c);
        return false;
      });
      sparks = sparks.filter(function (p) {
        p.life -= p.fade * dt;
        if (p.life <= 0) return false;
        if (p.flash) { glow(g, p.x, p.y, p.flash, p.c, p.life * 0.6); return true; }
        var drag = Math.pow(0.22, dt);
        p.vx *= drag; p.vy = p.vy * drag + 42 * s * dt; p.x += p.vx * dt; p.y += p.vy * dt;
        glow(g, p.x, p.y, (3 + 4.6 * p.life) * s, p.c, p.life);
        return true;
      });
      g.globalCompositeOperation = 'source-over';
    }

    function falling(t) {
      flakes.forEach(function (f, i) {
        var x, y, up = theme.dust;
        if (up && !theme.snow) {
          x = (f.x + Math.sin(t * 0.25 + f.p) * 0.03) * w; y = (1 - (f.y + t * 0.025 * f.z) % 1) * h;
          glow(g, x, y, 5 * f.z * s, '#ffd98a', 0.25 + 0.55 * Math.abs(Math.sin(t * 0.8 + f.p)));
          return;
        }
        var fast = theme.snow ? 0.075 : theme.petals ? 0.05 : 0.1;
        x = ((f.x + Math.sin(t * 0.5 * f.z + f.p) * 0.025 + t * 0.008) % 1) * (w + 20) - 10;
        y = ((f.y + t * fast * f.z) % 1) * (h + 24) - 12;
        if (theme.snow) {
          g.fillStyle = 'rgba(255,255,255,' + (0.4 + f.z * 0.55) + ')';
          g.beginPath(); g.arc(x, y, (0.8 + f.z * 2.3) * Math.min(1.25, s), 0, TAU); g.fill();
        } else {
          g.save(); g.translate(x, y); g.rotate(t * f.z * 1.6 + f.p);
          g.scale(1, 0.25 + 0.75 * Math.abs(Math.sin(t * 1.7 * f.z + f.p)));
          g.fillStyle = theme.petals ? ['#ffc3d8', '#fff0f5', '#ff9dbf'][i % 3] : theme.lights[i % theme.lights.length];
          if (theme.petals) { g.beginPath(); g.ellipse(0, 0, 6 * f.z * s, 3.6 * f.z * s, 0, 0, TAU); g.fill(); }
          else g.fillRect(-4 * f.z * s, -2.4 * f.z * s, 8 * f.z * s, 4.8 * f.z * s);
          g.restore();
        }
      });
    }

    function star(x, y, r, turn) {
      g.save(); g.translate(x, y); g.rotate(turn);
      g.beginPath();
      for (var i = 0; i < 10; i++) {
        var a = -Math.PI / 2 + i * Math.PI / 5, d = i % 2 ? r * 0.44 : r;
        g.lineTo(Math.cos(a) * d, Math.sin(a) * d);
      }
      g.closePath(); g.fillStyle = '#fff0b8'; g.fill(); g.strokeStyle = '#f0b43c'; g.lineWidth = 1.5 * s; g.stroke();
      g.restore();
    }

    this.draw = function (t) {
      if (!resize()) return;
      var dt = Math.min(0.05, Math.max(0, t - last)), i, b; last = t;
      var narrow = w < 760, top = pyramids[2] || { x: w * 0.5, high: h * 0.4 }, ax = top.x, ay = ground - top.high;
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
      g.drawImage(still, 0, 0, w, h);

      if (!theme.day) {
        g.fillStyle = '#ffffff';
        for (i = 0; i < stars.length; i++) {
          b = stars[i];
          // Behind the pyramids there are none to see.
          if (pyramids.some(function (p) { return b.y > ground - p.high * (1 - Math.abs(b.x - p.x) / p.half); })) continue;
          g.globalAlpha = 0.3 + 0.7 * Math.abs(Math.sin(t * b.v * 0.6 + b.p));
          g.beginPath(); g.arc(b.x, b.y, b.r, 0, TAU); g.fill();
        }
        g.globalAlpha = 1;
      }
      if (theme.birds) {
        g.strokeStyle = 'rgba(50,30,50,0.65)'; g.lineWidth = 1.8;
        for (i = 0; i < 6; i++) {
          var bx = ((t * 0.018 + i * 0.045) % 1.2 - 0.1) * w, by = h * (0.5 + 0.035 * ((i * 7) % 4)), wing = Math.sin(t * 5 + i) * 4 * s;
          g.beginPath(); g.moveTo(bx - 9 * s, by - wing); g.quadraticCurveTo(bx - 3 * s, by - 3 * s, bx, by); g.quadraticCurveTo(bx + 3 * s, by - 3 * s, bx + 9 * s, by - wing); g.stroke();
        }
      }
      if (theme.fireworks && !options.still) fireworks(t, dt);
      if (theme.fireworks && options.still && !sparks.length) {
        [[0.16, 0.24], [0.5, 0.6], [0.7, 0.2]].forEach(function (p, k) { burst(p[0] * w, p[1] * h, 1, theme.lights[k]); });
        for (i = 0; i < 12; i++) fireworks(0, 0.05);
        nextRocket = Infinity;
      }

      // --- the lights. In the opening scene the star flies in, lands, and switches them on.
      var landed = options.intro && theme.star ? 1.35 : 0.3;
      var lit = options.intro ? (t - landed) / 1.5 : 2;
      g.globalCompositeOperation = 'lighter';
      for (i = 0; i < bulbs.length; i++) {
        b = bulbs[i];
        if (b.on > lit) continue;
        var beat = (Math.floor(t * 1.6) + b.c) % 2 ? 1 : 0.42;
        glow(g, b.x, b.y, (theme.dressed ? 8.6 : 6.4) * s, theme.lights[b.c], beat);
      }
      if (theme.star) {
        var fly = options.intro ? clamp((t - 0.15) / 1.2) : 1, e = fly * fly * (3 - 2 * fly);
        var sx = (w < 760 ? -0.15 : 0.02) * w * (1 - e) + ax * e, sy = h * 0.5 * (1 - e) + ay * e - Math.sin(e * Math.PI) * h * 0.36;
        if (options.intro && fly < 1) {
          for (i = 1; i < 26; i++) {
            var q = Math.max(0, fly - i * 0.013), eq = q * q * (3 - 2 * q);
            glow(g, (w < 760 ? -0.15 : 0.02) * w * (1 - eq) + ax * eq, h * 0.5 * (1 - eq) + ay * eq - Math.sin(eq * Math.PI) * h * 0.36, (22 - i * 0.75) * s, i % 2 ? '#ffd24a' : '#fff3c9', (1 - i / 26) * 0.7);
          }
        }
        var pulse = 0.82 + 0.18 * Math.sin(t * 3);
        glow(g, sx, sy, 92 * s * pulse, '#ffcf5a', 0.6);
        g.strokeStyle = '#fff0b8';
        for (i = 0; i < 8; i++) {
          var a = i * TAU / 8 + t * 0.12, reach = (i % 2 ? 34 : 62) * s * pulse;
          g.globalAlpha = 0.5; g.lineWidth = 1.5; g.beginPath(); g.moveTo(sx, sy); g.lineTo(sx + Math.cos(a) * reach, sy + Math.sin(a) * reach); g.stroke();
        }
        g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
        star(sx, sy, 19 * s, fly < 1 ? t * 7 : Math.sin(t * 1.4) * 0.07);
        g.globalCompositeOperation = 'lighter';
      }
      // One soft wave of light as it lands, once.
      var wave = options.intro ? t - (theme.star ? 1.35 : 1) : 9;
      if (wave > 0 && wave < 1.1) {
        glow(g, ax, ay, (0.25 + wave) * Math.max(w, h), theme.lights[theme.star ? 1 : 0], 0.75 * Math.pow(1 - wave / 1.1, 2));
      }
      g.globalCompositeOperation = 'source-over';

      if (theme.nile) {
        g.strokeStyle = 'rgba(255,240,205,0.4)'; g.lineWidth = 1.4;
        for (i = 0; i < 34; i++) {
          var ry = ground + 5 + (i * 37 % 100) / 100 * (h - ground), rx = ((i * 73 % 100) / 100 + Math.sin(t * 0.4 + i) * 0.012) * w, rl = (12 + i % 5 * 9) * s;
          g.globalAlpha = 0.35 + 0.65 * Math.abs(Math.sin(t * 1.1 + i * 1.9)); g.beginPath(); g.moveTo(rx, ry); g.lineTo(rx + rl, ry); g.stroke();
        }
        g.globalAlpha = 1;
        felucca(((t * 0.008 + 0.36) % 1.2 - 0.1) * w, 0.95 * s, t);
        felucca(((t * 0.005 + 0.1) % 1.2 - 0.1) * w, 0.58 * s, t);
      }
      if (theme.city) river(t);
      if (theme.camels) caravan(t);
      if (theme.lanterns) {
        var at = narrow ? [0.07, 0.24, 0.76, 0.93] : [0.04, 0.17, 0.255, 0.7, 0.86, 0.95];
        var long = narrow ? [0.1, 0.02, 0.02, 0.12] : [0.42, 0.1, 0.24, 0.12, 0.05, 0.3];
        at.forEach(function (p, k) { lantern(p * w, long[k] * h * (full ? 0.8 : 0.85), (narrow ? 0.72 : 1) * s, t, k); });
      }
      if (garland.length) {
        g.strokeStyle = '#17301f'; g.lineWidth = 2.6 * Math.min(1.3, s);
        for (var gx = 0; gx < w - 2; gx += garland.span) {
          g.beginPath(); g.moveTo(gx, -4); g.quadraticCurveTo(gx + garland.span / 2, 64 * s, gx + garland.span, -4); g.stroke();
        }
        for (i = 0; i < garland.length; i++) {
          b = garland[i];
          var hue = theme.lights[b.c], strong = (Math.floor(t * 1.6) + i) % 2;
          g.fillStyle = hue; g.globalAlpha = strong ? 1 : 0.5;
          g.beginPath(); g.ellipse(b.x, b.y + 8 * s, 4.2 * s, 6.2 * s, 0, 0, TAU); g.fill(); g.globalAlpha = 1;
          g.fillStyle = '#17301f'; g.fillRect(b.x - 2.4 * s, b.y - 1 * s, 4.8 * s, 4 * s);
          if (strong) { g.globalCompositeOperation = 'lighter'; glow(g, b.x, b.y + 8 * s, 21 * s, hue, 0.85); g.globalCompositeOperation = 'source-over'; }
        }
      }
      falling(t);
    };
  }

  /* --- the words ----------------------------------------------------------- */

  function words(parent, now) {
    var box = make('div', 'festive-words', parent);
    var title = make('div', 'festive-title', box), sub = make('div', 'festive-sub', box);
    return {
      box: box,
      paint: function () {
        title.textContent = now.theme.title[lang()].replace('{year}', yearOf(now.options.from));
        sub.textContent = now.theme.sub[lang()];
      }
    };
  }

  function counter(parent, at, until) {
    var box = make('div', 'festive-count', parent), cells = {};
    ['days', 'hours', 'minutes', 'seconds'].forEach(function (key) {
      var cell = make('div', 'festive-count-box', box);
      cells[key] = { number: make('b', '', cell), word: make('span', '', cell) };
    });
    var label = make('div', 'festive-count-label', parent);
    var shown = {};
    return function () {
      var left = Math.floor((at - Date.now()) / 1000);
      box.hidden = label.hidden = !(left > 0);
      if (!(left > 0)) return;
      var values = { days: Math.floor(left / 86400), hours: Math.floor(left / 3600) % 24, minutes: Math.floor(left / 60) % 60, seconds: left % 60 };
      Object.keys(values).forEach(function (key) {
        var text = (values[key] < 10 && key !== 'days' ? '0' : '') + values[key];
        if (shown[key] !== text) cells[key].number.textContent = shown[key] = text;
        cells[key].word.textContent = WORDS[lang()][key];
      });
      label.textContent = WORDS[lang()][until];
    };
  }

  /* --- the opening scene --------------------------------------------------- */

  var intro = null;
  function open(now) {
    if (intro) return;
    var before = document.activeElement;
    var el = make('div', 'festive-intro', document.body);
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', WORDS[lang()].intro);
    var canvas = make('canvas', 'festive-canvas', el);
    canvas.setAttribute('aria-hidden', 'true');
    var text = words(el, now);
    var name = document.createElement('img');
    name.className = 'festive-name'; name.alt = 'KAIRO 1980'; name.width = 680; name.height = 505;
    name.src = 'images/logo-night.webp'; // the original logo with light letters, for the dark scenes
    text.box.insertBefore(name, text.box.firstChild);
    var enter = make('button', 'festive-enter', el);
    enter.type = 'button'; enter.textContent = WORDS[lang()].enter;
    text.paint();
    var scene = new Scene(canvas, now.theme, { full: true, intro: true }), start = 0, gone = false;

    function frame(ms) {
      if (!el.isConnected) return;
      start = start || ms;
      scene.draw((ms - start) / 1000);
      window.requestAnimationFrame(frame);
    }
    function leave() {
      if (gone) return;
      gone = true; intro = null;
      clearTimeout(timer);
      document.removeEventListener('keydown', key, true);
      el.classList.add('is-leaving');
      if (before && before.focus && before !== document.body) before.focus({ preventScroll: true });
      setTimeout(function () { el.remove(); }, 850);
    }
    function key(e) {
      if (e.key === 'Escape') { e.preventDefault(); leave(); }
      if (e.key === 'Tab') { e.preventDefault(); enter.focus(); }
    }
    el.addEventListener('click', leave);
    // Scrolling means "on to the page" as well.
    el.addEventListener('wheel', leave, { passive: true });
    el.addEventListener('touchmove', leave, { passive: true });
    document.addEventListener('keydown', key, true);
    var timer = setTimeout(leave, INTRO_MS);
    intro = { leave: leave };
    enter.focus({ preventScroll: true });
    window.requestAnimationFrame(frame);
  }

  // Once a visit and occasion. Storage may be refused (private windows); then it plays again.
  function firstTime(key) {
    try {
      if (sessionStorage.getItem('kairoFestive') === key) return false;
      sessionStorage.setItem('kairoFestive', key);
    } catch (e) { /* no storage */ }
    return true;
  }

  /* --- the band ------------------------------------------------------------- */

  var worn = null;
  function undress() {
    if (!worn) return;
    clearInterval(worn.tick);
    if (worn.watch) worn.watch.disconnect();
    worn.stage.remove();
    worn.band.classList.remove('is-festive');
    if (intro) intro.leave();
    worn = null;
  }

  function dress(band, options) {
    var theme = THEMES[options.theme];
    if (!band || !theme) return undress();
    var key = [options.theme, options.from, options.until, options.reopensAt, band.className.replace(' is-festive', '')].join('|');
    if (worn && worn.key === key) return;
    undress();
    var stage = document.createElement('div');
    stage.className = 'festive-stage';
    band.insertBefore(stage, band.firstChild);
    band.classList.add('is-festive');
    var now = worn = { key: key, band: band, stage: stage, theme: theme, options: options };
    var canvas = make('canvas', 'festive-canvas', stage);
    canvas.setAttribute('aria-hidden', 'true');
    // The new year is counted down to, unless the day we open again is what matters.
    var closedUntil = options.reopensAt > Date.now();
    var midnight = theme.countdown ? Date.parse(yearOf(options.from) + '-01-01T00:00:00+01:00') : NaN;
    var text = words(stage, now), again = null;
    var count = counter(text.box, closedUntil ? options.reopensAt : midnight, closedUntil ? 'until' : 'newYear');
    if (!CALM) {
      again = make('button', 'festive-again', stage);
      again.type = 'button';
      // The greeting is a link to the menu; this button is not a way there.
      again.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); open(now); });
    }
    now.paint = function () {
      text.paint(); count();
      if (again) again.textContent = WORDS[lang()].again;
    };
    now.paint();
    now.tick = setInterval(count, 1000);

    var scene = new Scene(canvas, theme, { still: CALM });
    if (CALM) {
      scene.draw(4);
      window.addEventListener('resize', function () { if (worn === now) scene.draw(4); });
    } else {
      // Painted only while it can be seen, and not under the opening scene.
      var seen = true, running = false, start = 0;
      var frame = function (ms) {
        if (worn !== now || !seen) { running = false; return; }
        start = start || ms;
        if (!intro || !start || ms - start < 100) scene.draw((ms - start) / 1000 + 4);
        window.requestAnimationFrame(frame);
      };
      var run = function () { if (!running) { running = true; window.requestAnimationFrame(frame); } };
      if ('IntersectionObserver' in window) {
        now.watch = new IntersectionObserver(function (entries) {
          seen = entries[entries.length - 1].isIntersecting;
          if (seen) run();
        });
        now.watch.observe(stage);
      }
      run();
      if (!ROBOT && (options.preview || firstTime(options.theme + options.from))) open(now);
    }
  }

  document.addEventListener('kairo:lang', function () { if (worn) worn.paint(); });

  window.KairoFestive = { dress: dress, undress: undress, themes: Object.keys(THEMES) };
})();
