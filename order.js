/* ---------------------------------------------------------------------------
   KAIRO 1980 — opening hours renderer + basket with WhatsApp handover
   ---------------------------------------------------------------------------
   Everything configurable lives in config.js. This file only reads it.

   Why a basket that hands over to WhatsApp instead of plain WhatsApp links:
   a free-text chat order arrives incomplete (no quantities, no address, no
   total) and costs a phone call to repair. A basket that composes the message
   for the guest keeps the conversion in WhatsApp — where this restaurant
   already answers — while guaranteeing a structured, priced order. It needs no
   backend, no cookies and no third-party script: nothing leaves the browser
   until the guest presses "send", which also keeps the site GDPR-clean.

   The basket has no hardcoded menu. It reads every `.mitem[data-item]` out of
   the page, so adding a dish to the HTML is enough to make it orderable.
--------------------------------------------------------------------------- */

(function () {
  'use strict';

  var CFG = window.KAIRO_CONFIG;
  if (!CFG) return;

  /* --- what is true right now ---------------------------------------------
     The opening hours and the ordering switch are things the restaurant
     changes from its phone, so they live in the database rather than in
     config.js. The Worker writes them into the page as a JSON island before
     it is sent (worker/page-render.js), which is why this is read here and
     not fetched: a fetch would mean the guest watches last week's hours
     repaint into this week's a moment after the page appears, and would leave
     a crawler that does not run JavaScript reading whatever config.js shipped
     with.

     config.js is the fallback and nothing more. If the island is missing —
     an old cached page, a Worker that could not reach the database — the site
     publishes the hours it launched with and keeps working. */
  var LIVE = readLiveData();
  function pickupOnly() { return (LIVE.serviceMode || (CFG.service || {}).mode) === "pickup"; }
  if (LIVE.hours && LIVE.hours.days) CFG.hours = LIVE.hours;
  else if (pickupOnly() && (CFG.service || {}).pickupHours) CFG.hours = CFG.service.pickupHours;
  /* The holiday the restaurant announced at /admin. config.js deliberately
     ships no default for it — a holiday is never typed by a developer, see the
     note there — so the island is the only source, and it is put onto CFG at
     boot exactly as the live hours are. Everything downstream then asks one
     object for what is configured, whoever configured it. */
  if (LIVE.holiday) CFG.holiday = LIVE.holiday;
  if (LIVE.celebration) CFG.celebration = LIVE.celebration;

  /* Dishes the kitchen has run out of, written into the page by the Worker so
     the answer is right in the markup rather than a moment after load. The
     `data-soldout` attribute on the row says the same thing for a reader with
     no JavaScript at all; this is the copy the basket asks. */
  var SOLD_OUT = (LIVE && LIVE.soldOut) || {};
  function soldOut(id) { return unavailableFrom(id, {}); }
  function unavailableFrom(id, seen) {
    if (SOLD_OUT[id]) return true;
    if (seen[id]) return false;
    seen[id] = true;
    /* The row carries the same fact as an attribute, which is what a reader
       with no JavaScript sees. Asking both means a page cached with one and
       not the other still refuses the dish — and refusing wrongly costs one
       order, while selling a dish that does not exist costs a phone call and
       the guest's evening. */
    var el = items[id] && items[id].el;
    // A topping is "dish:option" and carries the attribute on its own row.
    var colon = id.indexOf(':');
    if (colon > 0) el = (optionOf(id.slice(0, colon), id.slice(colon + 1)) || {}).el;
    if (!el) return false;
    if (el.getAttribute('data-soldout') === '1') return true;
    return words(el, 'data-unavailable-with').concat(words(el, 'data-contains'))
      .some(function (ref) { return unavailableFrom(ref, seen); });
  }

  function readLiveData() {
    var node = document.getElementById('kairoLive');
    var out = {
      hours: null, ordering: { open: true, resumesAt: null }, soldOut: {},
      extension: null, deliveryShift: null, holiday: null, celebration: null,
      menu: null, menuSent: false
    };
    if (!node) return out;
    try {
      var data = JSON.parse(node.textContent);
      out.hours = data.hours || null;
      out.serviceMode = data.serviceMode || null;
      out.soldOut = data.soldOut || {};
      out.extension = data.extension || null;
      out.deliveryShift = data.deliveryShift || null;
      out.holiday = data.holiday || null;
      out.celebration = data.celebration || null;
      out.menu = data.menu || null;
      out.menuSent = data.menuSent === true;
      if (data.ordering && data.ordering.open === false) {
        /* The WHOLE verdict. `reason` and `namedEnd` were dropped here, which
           made orderingNotice() unable to say either why we had stopped or
           when we were back: every closure read "we are not taking orders,
           please look again later", however carefully the restaurant had
           filled the form in. */
        out.ordering = {
          open: false,
          resumesAt: data.ordering.resumesAt || null,
          reason: data.ordering.reason || null,
          namedEnd: data.ordering.namedEnd === true
        };
      }
    } catch (e) { /* the defaults are a complete answer */ }
    return out;
  }

  /* Closing is always temporary and always carries its own end. Asking the
     clock rather than trusting the flag is what lets a tab left open since
     yesterday evening start taking orders again by itself at midnight, with
     no reload and nothing to switch back. */
  function orderingOpen() {
    if (!LIVE.ordering.open) {
      var at = Date.parse(LIVE.ordering.resumesAt || '');
      if (!isFinite(at) || Date.now() < at) return false;
    }
    return !holidayEnds();
  }

  /* When the /admin switch ends, as a day and a minute in Hockenheim — the
     same two values every other time comparison in this file uses, so no
     instant arithmetic and no timezone to get wrong. */
  function switchEnds() {
    if (LIVE.ordering.open) return null;
    var at = Date.parse(LIVE.ordering.resumesAt || '');
    if (!isFinite(at) || Date.now() >= at) return null;
    return {
      iso: berlinDayOf(at), minutes: hhmm(berlinClock(at)), at: at,
      reason: LIVE.ordering.reason, namedEnd: LIVE.ordering.namedEnd
    };
  }

  /* And when the HOLIDAY ends, which is the other thing that can stop the
     till and was for a while the only one that could not.

     The band went up for a fortnight, the switch was left alone — the admin
     card said the band did not stop orders — and the till sold through the
     absence until an order arrived for an empty kitchen.

     Closing the switch by hand is not the fix either: with no end named it
     runs to midnight tonight, which is right for a closure and lapses every
     night of a fortnight. The dates have to enforce themselves.

     Nothing before `from` is withheld. The band goes up the moment the dates
     are saved, usually a fortnight early, and those are days the restaurant is
     open and selling — which is exactly why announcing and closing stayed two
     facts, and why they are joined here rather than merged at the source.

     Read against the clock like everything else: a tab open across the morning
     we are back starts taking orders again on the next tick, and one open
     across the first night away stops. */
  function holidayEnds() {
    var h = CFG.holiday;
    if (!h || !h.from || !h.until) return null;
    var today = (berlinNow() || {}).iso;
    if (!today || today < h.from || today >= h.until) return null;
    return {
      iso: h.until,
      minutes: 0,
      /* Midday UTC on the day we are back. Used for FORMATTING only — the
         comparison above is day-against-day, so no offset can move it — and
         midday is the hour no timezone can push onto the day before. */
      at: Date.parse(h.until + 'T12:00:00Z'),
      reason: 'holiday',
      /* Always: the day we are back is a date somebody typed, so the guest is
         told "back on Saturday the 19th", never "try again later". */
      namedEnd: true
    };
  }

  /* One verdict from the two. Whichever reaches further wins — a closure
     through the weekend after a holiday ending on Friday is still a closure
     through the weekend, and a holiday still shuts the days a closure set for
     tonight cannot reach. Neither may shorten the other. */
  function closureEnds() {
    var off = switchEnds();
    var away = holidayEnds();
    if (!off) return away;
    if (!away) return off;
    return (away.iso > off.iso || (away.iso === off.iso && away.minutes > off.minutes))
      ? away : off;
  }

  /* Is the moment the guest has actually chosen inside the closure?

     This is the whole difference between withholding an option and refusing an
     order. A kitchen that cannot cook tonight can still take an order for
     tomorrow at seven, and the basket already knows how to schedule one. So
     "as soon as possible" is what the closure takes away — exactly as a lunch
     slot takes away delivery — and a time chosen after we reopen is an
     ordinary order that goes through untouched. */
  function orderingBlocksChoice() {
    var end = closureEnds();
    if (!end) return false;
    if (form.when !== 'scheduled') return true;
    if (!draft.fDate || !draft.fTime) return true;
    var day = String(draft.fDate);
    var minutes = hhmm(draft.fTime);
    return day < end.iso || (day === end.iso && minutes < end.minutes);
  }

  // v2 stores { savedAt, items } instead of a bare id -> qty map, so a basket
  // can expire. v1 keys are removed on sight rather than migrated: they carry
  // no timestamp, so there is no way to tell a five-minute-old basket from a
  // five-week-old one.
  var STORAGE_KEY = 'kairo.cart.v2';
  var LEGACY_STORAGE_KEYS = ['kairo.cart.v1'];
  var DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  var SCHEMA_DAY = {
    mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday',
    fri: 'Friday', sat: 'Saturday', sun: 'Sunday'
  };

  var T = {
    de: {
      days: { mon: 'Montag', tue: 'Dienstag', wed: 'Mittwoch', thu: 'Donnerstag', fri: 'Freitag', sat: 'Samstag', sun: 'Sonntag' },
      closed: 'Geschlossen',
      openLater: 'Heute länger geöffnet — Bestellungen bis {until} Uhr.',
      /* One sentence for both directions: a driver out earlier than usual and
         a driver out later are the same fact with a different time in it, and
         a sentence that simply states today's time is true either way. */
      deliveryToday: 'Heute liefern wir ab {from} Uhr.',
      deliveryTodayAll: 'Heute liefern wir während der gesamten Öffnungszeit.',
      deliveryTodayNone: 'Heute bieten wir ausschließlich Abholung an — es ist kein Fahrer unterwegs.',
      cartPickupOnlyToday: 'Heute bieten wir ausschließlich Abholung an. Für eine Lieferung wählen Sie unter „Wunschtermin“ bitte einen anderen Tag.',
      soldOut: 'Ausverkauft',
      soldOutRemoved: '{dish} ist heute leider ausverkauft und wurde aus dem Warenkorb entfernt.',
      offMenuRemoved: 'Ein Gericht aus deinem Warenkorb steht nicht mehr auf der Karte und wurde entfernt.',
      chooserAdd: 'In den Warenkorb',
      chooserClose: 'Schließen',
      chooserPick: 'Bitte wähle: {group}',
      chooserRequired: 'Wähle 1', chooserMandatory: 'Pflichtfeld', chooserOptional: 'Optional',
      chooserIncluded: 'im Preis enthalten',
      chooserUpTo: 'Bis zu {n}',
      inBasket: '{n} im Warenkorb',
      waPickup: 'Abholbestellung KAIRO 1980\nGerichte und Mengen: \nGewünschte Abholzeit: \nName und Telefonnummer: \nHinweise: ',
      pickupLabel: 'Abholung', deliveryLabel: 'Lieferung',
      deliveryNotice: 'Abholung während der gesamten Öffnungszeit, Lieferung ab {from} Uhr.',
      deliveryClause: 'Bitte beachten: Lieferungen ab {from} Uhr, davor ausschließlich Abholung.',
      hoursByArrangement: 'Firmenbestellungen zu anderen Zeiten nach Absprache.',
      businessByArrangement: 'Liefertermine für Firmenbestellungen nach Absprache — sagen Sie uns einfach, wann Sie es brauchen.',
      cartDeliveryLater: 'Zu dieser Zeit bieten wir ausschließlich Abholung an. Für eine Lieferung wählen Sie unter „Wunschtermin“ bitte eine Zeit ab {from} Uhr.',
      /* The ordering switch. Three sentences, assembled: why (or nothing),
         when we are back (or nothing), and how to reach a person. Each part
         can fall silent on its own, which is what lets one switch produce a
         message that reads properly whether or not a reason was given and
         whether or not an end was named. */
      offNone: 'Wir nehmen zurzeit keine Bestellungen an.',
      offDemand: 'Wir haben gerade außergewöhnlich viele Bestellungen und nehmen vorübergehend keine neuen an.',
      offEmergency: 'Wir mussten die Bestellannahme kurzfristig unterbrechen.',
      offHoliday: 'Wir haben Betriebsferien und nehmen zurzeit keine Bestellungen an.',
      offBackAt: 'Ab {time} Uhr sind wir wieder für Sie da.',
      offBackOn: 'Ab {date} sind wir wieder für Sie da.',
      offHolidayBackOn: 'Ab {date} sind wir, so Gott will, wieder für Sie da.',
      codeLabel: 'Rabattcode',
      codeOffer: 'Nur bis {last}: Mit dem Code {code} bekommen Sie {percent} % statt {normal} % Rabatt, wenn Sie jetzt für die Zeit ab {date} vorbestellen.',
      seasonCodeOffer: 'Geben Sie den Code {code} ein und sparen Sie {percent} % statt {normal} %, nur bis {last}.',
      codeUnknown: 'Diesen Code kennen wir leider nicht.',
      codeNeedsTime: 'Code erkannt. Bitte wählen Sie oben eine Zeit ab {date}, dann gelten die {percent} %.',
      codeApplied: '✓ {percent} % Rabatt sind abgezogen (statt {normal} %).',
      codeOver: 'Der Rabattcode gilt nicht mehr. Ihre Bestellung wurde nicht aufgegeben. Ihr Warenkorb bleibt erhalten.',
      offBackSoon: 'Bitte schauen Sie etwas später noch einmal vorbei.',
      offOrderLater: 'Sie können aber jetzt schon für später bestellen — wählen Sie unter „Wunschtermin“ eine Zeit ab {resumes}.',
      offContact: 'Bei Fragen erreichen Sie uns unter {phone}.',
      ordersOffShort: 'Bestellungen pausiert',
      openNow: 'Jetzt geöffnet', closedNow: 'Zurzeit geschlossen',
      until: 'bis', opensAgain: 'öffnet wieder',
      today: 'Heute',
      add: 'Hinzufügen', remove: 'Entfernen',
      cartOpen: 'Bestellung öffnen', itemsOne: 'Gericht', itemsMany: 'Gerichte',
      cart: 'Bestellung', cartEmpty: 'Ihr Warenkorb ist noch leer.',
      cartEmptyHint: 'Tippen Sie in der Speisekarte auf „+“, um Gerichte hinzuzufügen.',
      subtotal: 'Zwischensumme', discount: 'Direktbestellung', total: 'Gesamt',
      type: 'Lieferung oder Abholung', delivery: 'Lieferung', pickup: 'Abholung',
      name: 'Name', phone: 'Telefon', address: 'Straße & Hausnummer',
      addressPh: 'z. B. Rostocker Straße 20a',
      postcode: 'Postleitzahl', postcodePh: '68766',
      postcodeChoose: 'Bitte wählen', postcodeOther: 'Ihre PLZ fehlt? Anfrage senden',
      postcodeOtherLabel: 'Ihre Postleitzahl (5 Ziffern)',
      postcodeEnquiry: 'Ihre Postleitzahl ist nicht in der Liste. Sie senden uns eine unverbindliche Lieferanfrage — das ist noch keine Bestellung. Liefergebühr und Lieferung klären wir im Chat.',
      deliveryFee: 'Lieferung',
      zoneOk: 'Wir liefern nach {city}.',
      zoneFee: 'Lieferung nach {city}: {fee}.',
      zoneToFree: 'Noch {missing} bis zur kostenfreien Lieferung.',
      zoneFreeReached: 'Lieferung nach {city} — kostenfrei, Sie sparen {saved}.',
      zoneBelowMin: 'Noch {missing} bis zum Mindestbestellwert in {city} ({min} €).',
      // Who the minimum is asked of, written from config.order.minimumOrder so
      // the pages state the rule the basket applies.
      minimumClause: 'Der Mindestbestellwert gilt nur für private Lieferbestellungen — bei Abholung und bei Firmenbestellungen entfällt er.',
      minimumClauseAll: 'Der Mindestbestellwert gilt für jede Lieferbestellung, privat wie geschäftlich — bei Abholung entfällt er.',
      freeDeliveryAll: 'Ab {freeDeliveryFrom} € Bestellwert liefern wir kostenfrei — für jede Bestellung, privat wie geschäftlich.',
      zoneUnknown: 'Diese Postleitzahl liegt außerhalb unseres Liefergebiets. Sie können uns trotzdem eine unverbindliche Anfrage senden — das ist noch keine Bestellung. Wir prüfen, ob wir zu Ihnen liefern können, und antworten direkt im Chat.',
      when: 'Wunschtermin', asap: 'So schnell wie möglich', scheduled: 'Für später planen',
      dateLabel: 'Datum', timeLabel: 'Uhrzeit',
      closedNote: 'Wir haben gerade geschlossen. Sie können trotzdem vorbestellen — wählen Sie einen Wunschtermin, wir bestätigen ihn im Chat.',
      warnClosedAsap: 'Wir sind gerade geschlossen. Bitte wählen Sie einen Termin, zum Beispiel {next}.',
      coSending: 'Ihre Bestellung wird gesendet …',
      coClosedTitle: 'Wir haben gerade geschlossen',
      coClosedText: 'Ihre Bestellung wurde nicht aufgegeben. Ihr Warenkorb bleibt erhalten.',
      coNextText: 'Nächstmöglicher Termin: {next}.',
      coPickNext: 'Für {next} bestellen',
      coNotPlacedTitle: 'Bestellung nicht aufgegeben',
      coNotPlacedText: 'Ihre Bestellung wurde nicht aufgegeben. Ihr Warenkorb bleibt erhalten.',
      coUnknownTitle: 'Wir konnten Ihre Bestellung noch nicht bestätigen',
      coUnknownText: 'Bitte nicht noch einmal bestellen. Wir prüfen, ob sie angekommen ist.',
      coCallUs: 'Wenn das so bleibt, rufen Sie uns bitte an:',
      coCheckAgain: 'Erneut prüfen',
      coBack: 'Zurück zum Warenkorb',
      coNoStorageText: 'Ihr Browser lässt diese Seite gerade nichts speichern, deshalb haben wir nichts gesendet. Bitte versuchen Sie es in einem normalen (nicht privaten) Fenster erneut oder rufen Sie uns an:',
      coThrottledText: 'Gerade kommen zu viele Bestellungen von Ihrem Anschluss. Bitte rufen Sie uns an:',
      warnOutsideHours: 'Zu diesem Termin haben wir geschlossen. Bitte wählen Sie eine Zeit innerhalb der Öffnungszeiten.',
      warnLeadTime: 'Für Firmenbestellungen brauchen wir mindestens {h} Stunden Vorlauf. Wir prüfen den Termin und bestätigen ihn im Chat.',
      warnPastTime: 'Dieser Termin liegt in der Vergangenheit.',
      notes: 'Anmerkung', notesPh: 'Allergien, Klingel, Etage …',
      company: 'Firma / Rechnungsadresse',
      isBusiness: 'Firmenbestellung',
      leadTime: 'Größere Bestellungen bitte mindestens {h} Std. im Voraus.',
      // Wortlaut nach § 312j Abs. 3 BGB.
      orderLiable: 'Zahlungspflichtig bestellen',
      send: 'Per WhatsApp senden', sendRequest: 'Unverbindliche Anfrage senden',
      sending: 'WhatsApp wird geöffnet …',
      sentTitleRequest: 'Anfrage vorbereitet',
      sentTextRequest: 'Bitte senden Sie die Nachricht ab. Es handelt sich um eine Anfrage, nicht um eine bestätigte Bestellung — wir melden uns im Chat, ob wir zu Ihnen liefern können.',
      msgTitleRequest: 'ANFRAGE (keine Bestellung) über kairo1980.de',
      privacy: 'Ihre Angaben werden ausschließlich in die WhatsApp-Nachricht übernommen — wir speichern nichts auf dieser Seite.',
      required: 'Bitte ausfüllen.',
      sentTitle: 'WhatsApp geöffnet',
      sentText: 'Bitte senden Sie die vorbereitete Nachricht ab — wir bestätigen Ihre Bestellung direkt im Chat.',
      payNow: 'Jetzt bezahlen', payHint: 'Optional — Sie können auch bei Erhalt bezahlen.',
      or: 'oder',
      pay: { cash: 'Bargeld', giro: 'EC-/Girocard', card: 'Kreditkarte' },
      // Kennzeichnungspflichtige Allergene nach LMIV (EU) Nr. 1169/2011.
      allergen: {
        gluten: 'Weizen', rye: 'Roggen', barley: 'Gerste', oats: 'Hafer', spelt: 'Dinkel (Weizenart)', khorasan: 'Khorasan-Weizen',
        crustaceans: 'Krebstiere', eggs: 'Eier', fish: 'Fisch', peanuts: 'Erdnüsse', soy: 'Soja', milk: 'Milch',
        almonds: 'Schalenfrüchte (Mandeln)', hazelnuts: 'Schalenfrüchte (Haselnüsse)', walnuts: 'Schalenfrüchte (Walnüsse)',
        cashews: 'Schalenfrüchte (Cashewnüsse)', pecans: 'Schalenfrüchte (Pekannüsse)', brazil_nuts: 'Schalenfrüchte (Paranüsse)',
        pistachios: 'Schalenfrüchte (Pistazien)', macadamias: 'Schalenfrüchte (Macadamianüsse)',
        celery: 'Sellerie', mustard: 'Senf', sesame: 'Sesam', sulphites: 'Sulfite', lupin: 'Lupinen', molluscs: 'Weichtiere',
        // As general as a maker's warning can be; a dish itself names the cereal and the nut.
        cereals: 'glutenhaltiges Getreide', nuts: 'Schalenfrüchte'
      },
      tracesByManufacturer: 'laut Hersteller kann es Spuren enthalten von:',
      allergenLabel: 'Allergene',
      allergenNone: 'Keine kennzeichnungspflichtigen Allergene',
      allergenPending: 'Allergene bitte erfragen',
      allergenLegendTitle: 'Allergenkennzeichnung',
      allergenLegendNote: 'Die Buchstaben hinter einem Gericht nennen die enthaltenen kennzeichnungspflichtigen Allergene nach LMIV (EU) Nr. 1169/2011. Gerichte ohne Buchstaben und ohne * enthalten keine kennzeichnungspflichtigen Allergene. Ein * heißt: Die Angaben liegen uns noch nicht vor — bitte fragen Sie uns vor der Bestellung. Bei Gerichten mit Auswahl nennen die Buchstaben am Gericht die Möglichkeiten für Basis und Topping zusammen. Jede Option und jedes Extra zeigt seine eigenen Allergene; was Sie zusammen wählen, bestimmt Ihr Gericht. Bei Fragen sprechen Sie uns bitte an — auch zu Spuren, die sich in einer offenen Küche nie ganz ausschließen lassen.',
      // Zusatzstoffe, Wortlaut nach § 5 LMZDV; die Lebensmittel selbst enthalten keine.
      additive: {
        colour: 'mit Farbstoff', preservative: 'mit Konservierungsstoff', nitrite_salt: 'mit Nitritpökelsalz', nitrate: 'mit Nitrat',
        nitrite_salt_and_nitrate: 'mit Nitritpökelsalz und Nitrat', antioxidant: 'mit Antioxidationsmittel',
        flavour_enhancer: 'mit Geschmacksverstärker', blackened: 'geschwärzt', waxed: 'gewachst', phosphate: 'mit Phosphat',
        sweeteners: 'mit Süßungsmitteln', phenylalanine: 'enthält eine Phenylalaninquelle',
        laxative: 'kann bei übermäßigem Verzehr abführend wirken', quinine: 'chininhaltig'
      },
      selectionContains: 'Ihre Auswahl enthält:', selectionUnknown: 'Für einen Teil Ihrer Auswahl liegen uns die Angaben noch nicht vor. Bitte fragen Sie uns vor der Bestellung.',
      menuChanged: 'Unsere Speisekarte hat sich geändert, seit Sie diese Seite geöffnet haben. Es wurde nichts bestellt und nichts abgebucht. Bitte laden Sie die Seite neu und wählen Sie noch einmal aus.',
      basketOfOldMenu: 'Unsere Speisekarte hat sich geändert. Bitte stellen Sie Ihren Warenkorb noch einmal zusammen.',
      additivesNote: 'Zusatzstoffe: Kennzeichnungspflichtige Zusatzstoffe stehen direkt am Gericht oder Getränk; alle anderen Speisen enthalten keine. Getränke werden in der verschlossenen Originalflasche abgegeben; maßgeblich ist das Etikett.',
      onlyWheatNote: 'Glutenhaltiges Getreide ist bei uns ausschließlich Weizen.',
      // Wortlaut gesetzlich vorgegeben (LMIV Anhang III Nr. 4.1).
      caffeineNotice: 'Erhöhter Koffeingehalt. Für Kinder und schwangere oder stillende Frauen nicht empfohlen.',
      payOnSite: 'Zahlung bei {type}: {methods}.',
      payOnline: 'Oder direkt online bezahlen — mit Apple Pay, Google Pay, Karte oder PayPal.',
      payInvoice: 'Rechnung (Firmenkunden)',
      // Lower case in English, where "Payment on Pickup" reads like a title.
      // German keeps the capitals: they are nouns.
      atPickup: 'Abholung', atDelivery: 'Lieferung',
      payMethod: 'Zahlungsart',
      payConfigLoading: 'Online-Zahlungsarten werden geprüft …',
      payConfigFailed: 'Online-Zahlungsarten konnten nicht geladen werden.',
      payConfigRetry: 'Online-Zahlung erneut prüfen',
      payOptionOnline: 'Jetzt online bezahlen',
      payOptionOnSite: 'Bei Erhalt bezahlen',
      payOnlineHint: 'Im nächsten Schritt bezahlen Sie {total} mit Apple Pay, Google Pay, Karte oder PayPal. Danach öffnet sich WhatsApp mit Ihrer Bestellung.',
      paySecure: 'Verschlüsselte Zahlung — Kartendaten erreichen kairo1980.de zu keinem Zeitpunkt.',
      payTitle: 'Bezahlen', payAmountLabel: 'Zu zahlen', payRef: 'Bestellnummer',
      payPaidTitle: 'Zahlung erfolgreich',
      payPaidText: 'Vielen Dank! Ihre Zahlung ist eingegangen.',
      // The single most important sentence on the site: the money is ours, the
      // order is not yet. Said plainly, above the button that fixes it.
      mustSend: 'Bitte senden Sie Ihre Bestellung jetzt ab — erst dann erreicht sie unsere Küche.',
      sendOrderNow: 'Bestellung jetzt senden',
      popupBlocked: 'Ihr Browser hat das WhatsApp-Fenster blockiert. Bitte tippen Sie auf den Knopf.',
      payCancelTitle: 'Zahlung abgebrochen',
      payCancelText: 'Es wurde nichts abgebucht. Versuchen Sie es erneut oder bezahlen Sie einfach bei Erhalt.',
      payFailTitle: 'Zahlung fehlgeschlagen',
      payFailText: 'Es wurde nichts abgebucht. Bitte versuchen Sie eine andere Zahlungsart — oder bezahlen Sie bei Erhalt.',
      payDeclined: 'Ihre Bank hat die Zahlung abgelehnt. Es wurde nichts abgebucht.',
      sentPaymentUnsettled: 'Ihre Zahlung ist noch nicht bestätigt. Bitte nicht noch einmal bezahlen: das Restaurant prüft sie und meldet sich im Chat.',
      sentNotConfirmed: 'Noch nicht im System bestätigt. Bitte senden Sie die Nachricht: das Restaurant bestätigt Ihre Bestellung im Chat.',
      totalFoodOnly: 'Essen, ohne Lieferung',
      payReloadText: 'Diese Seite ist nicht mehr aktuell. Es wurde nichts abgebucht. Bitte laden Sie die Seite neu und prüfen Sie Ihre Bestellung.',
      payReload: 'Seite neu laden',
      sentPaymentConflict: 'Diese Bestellung passt nicht zu Ihrer Zahlung. Bitte nicht noch einmal bezahlen: wir klären das mit Ihnen im Chat.',
      sentNotRecorded: 'Ihre Bestellung konnte nicht gespeichert werden. Das Restaurant prüft sie mit Ihnen im Chat.',
      payTotalChanged: 'Der Betrag hat sich inzwischen geändert. Es wurde nichts abgebucht. Bitte laden Sie die Seite neu und prüfen Sie Ihre Bestellung.',
      payPendingTitle: 'Zahlung wird geprüft',
      payPendingText: 'Ihre Zahlung wird noch bestätigt. Senden Sie Ihre Bestellung jetzt ab — wir melden uns im Chat.',
      payUncertainTitle: 'Zahlung noch nicht bestätigt',
      payUncertainText: 'Wir wissen noch nicht, ob Ihre Zahlung durchgegangen ist. Bitte nicht noch einmal bezahlen. Prüfen Sie den Stand gleich noch einmal oder schreiben Sie uns mit der Referenz im Chat.',
      payCheckAgain: 'Stand erneut prüfen',
      payCancelThis: 'Diese Zahlung abbrechen',
      payAskChat: 'Im Chat nachfragen',
      payKnownTitle: 'Bitte nicht noch einmal bezahlen',
      payKnownText: 'Zu dieser Zahlung können wir die Bestellung hier nicht mehr anzeigen. Bitte schreiben Sie uns mit der Referenz im Chat, bevor Sie noch einmal bezahlen oder bestellen; wir klären es mit Ihnen.',
      payUnderstood: 'Verstanden',
      payDetailsTitle: 'Ihre Zahlung ist da',
      payDetailsText: 'Bitte geben Sie noch einmal an, wie wir Sie erreichen. Erst dann geht die bezahlte Bestellung in die Küche.',
      mPayAsk: 'Hallo, ich habe online bezahlt (Referenz {ref}, {amount}). Bitte prüfen Sie meine Bestellung.',
      payDetailsTitlePending: 'Ihre Zahlung wird noch geprüft',
      payDetailsTextPending: 'Bitte geben Sie noch einmal an, wie wir Sie erreichen. Dann geht die Bestellung in die Küche; ob die Zahlung durchgeht, sagen wir Ihnen im Chat.',
      payManualText: 'Diese Zahlung müssen wir von Hand prüfen. Bitte bezahlen oder bestellen Sie nicht noch einmal, bevor Sie mit uns gesprochen haben: schreiben Sie uns mit der Referenz im Chat.',
      payRefundedText: 'Diese Zahlung wurde ganz oder teilweise erstattet. Bitte schreiben Sie uns mit der Referenz im Chat, bevor Sie noch einmal bezahlen oder bestellen.',
      mPayAskOpen: 'Hallo, ich habe eine Online-Zahlung begonnen (Referenz {ref}, {amount}) und weiß nicht, ob sie durchgegangen ist. Bitte prüfen Sie das.',
      payUnavailable: 'Online-Zahlung ist gerade nicht verfügbar. Senden Sie Ihre Bestellung und bezahlen Sie bei Erhalt.',
      payRetry: 'Erneut versuchen',
      paySendAnyway: 'Bestellung senden und bei Erhalt bezahlen',
      payWorking: 'Einen Moment …',
      mPayment: 'Zahlung',
      mPayOnline: 'ONLINE BEZAHLT ✓ ({ref} · {amount})',
      mPayPending: 'Online-Zahlung in Prüfung ({ref}) — bitte Eingang bestätigen',
      mPayOnSite: 'Vor Ort bei {type} ({methods})',
      mRef: 'Bestellnummer',
      mItemCount: '{n} Positionen',
      mListFollows: 'Vollständige Liste folgt gleich im Chat',
      waShortened: 'Ihre Bestellung ist sehr umfangreich. An WhatsApp haben wir eine Kurzfassung übergeben — die vollständige Liste liegt in der Zwischenablage, bitte im Chat einfügen.',
      newOrder: 'Neue Bestellung', close: 'Schließen',
      msgTitle: 'Neue Bestellung über kairo1980.de',
      msgBusiness: 'FIRMENBESTELLUNG',
      mLead: 'Vorlauf', mHours: 'Std.',
      mType: 'Art', mName: 'Name', mPhone: 'Telefon', mAddress: 'Adresse',
      mTime: 'Wunschtermin', mNotes: 'Anmerkung', mCompany: 'Firma',
      mPreorder: 'VORBESTELLUNG — ausserhalb der Öffnungszeiten aufgegeben',
      mCheckTime: 'Wunschtermin ausserhalb der Öffnungszeiten — bitte prüfen',
      mCheckLead: 'Weniger als {h} Std. Vorlauf — bitte prüfen',
      mSubtotal: 'Zwischensumme', mDiscount: 'Rabatt', mTotal: 'Gesamt', mPaypal: 'PayPal',
      mOutsideArea: 'PLZ ausserhalb des Liefergebiets — Anfrage zur Prüfung',
      mUnderMin: 'Unter dem Mindestbestellwert ({min} €)',
      noWhatsapp: 'Kein WhatsApp auf diesem Gerät?',
      qrHint: 'Scannen Sie den Code mit der Handykamera — WhatsApp öffnet sich auf dem Handy mit Ihrer fertigen Bestellung.',
      qrHintLong: 'Scannen Sie den Code mit der Handykamera — der Chat öffnet sich auf Ihrem Handy. Kopieren Sie die Bestellung mit der Schaltfläche darunter und fügen Sie sie dort ein.',
      qrAlt: 'QR-Code, der WhatsApp mit Ihrer Bestellung öffnet',
      copyOrder: 'Bestellung kopieren', copied: 'Kopiert ✓',
      callUs: 'Anrufen', smsUs: 'Per SMS senden',
      openAgain: 'WhatsApp erneut öffnen',
      areaFeeLine: 'Lieferung {fee}',
      areaFreeLine: 'Lieferung frei',
      areaMinOrder: 'Mindestbestellwert {min} €',
      faqHoursLead: 'Unsere aktuellen Öffnungszeiten: ',
      faqHoursTail: 'Der Status im Kontaktbereich zeigt jederzeit an, ob wir gerade geöffnet haben. Bestellungen außerhalb dieser Zeiten erreichen uns als Vorbestellung für Ihren Wunschtermin.',
      waBusiness: 'Hallo KAIRO 1980, ich möchte ein Angebot für eine Firmenbestellung.\n\n' +
        'Firma: \nUngefährer Bestellwert: \nDatum & Uhrzeit: \n' +
        'Lieferung oder Abholung: \nLieferadresse: \nAnmerkung (Allergien o. Ä.): ',
      waSimple: 'Hallo KAIRO 1980! Ich möchte gerne bestellen.'
    },
    en: {
      days: { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' },
      closed: 'Closed',
      openLater: 'Open later today — orders until {until}.',
      deliveryToday: 'Today we deliver from {from}.',
      deliveryTodayAll: 'Today we deliver throughout our opening hours.',
      deliveryTodayNone: 'Today we offer collection only — no driver is out.',
      cartPickupOnlyToday: 'Today we offer collection only. For a delivery, please pick another day under “Preferred time”.',
      soldOut: 'Sold out',
      soldOutRemoved: '{dish} is sold out today and has been removed from your basket.',
      offMenuRemoved: 'A dish in your basket is no longer on the menu and has been removed.',
      chooserAdd: 'Add to basket',
      chooserClose: 'Close',
      chooserPick: 'Please choose: {group}',
      chooserRequired: 'Choose 1', chooserMandatory: 'Required', chooserOptional: 'Optional',
      chooserIncluded: 'included in the price',
      chooserUpTo: 'Up to {n}',
      inBasket: '{n} in basket',
      waPickup: 'Pickup order KAIRO 1980\nDishes and quantities: \nRequested pickup time: \nName and phone: \nNotes: ',
      pickupLabel: 'Pickup', deliveryLabel: 'Delivery',
      deliveryNotice: 'Collection throughout our opening hours, delivery from {from}.',
      deliveryClause: 'Please note: deliveries from {from} — before that, collection only.',
      hoursByArrangement: 'Corporate orders outside these times by arrangement.',
      businessByArrangement: 'Delivery times for corporate orders by arrangement — just tell us when you need it.',
      cartDeliveryLater: 'At this time we offer collection only. For a delivery, pick a time from {from} under "Preferred time".',
      offNone: 'We are not taking orders at the moment.',
      offDemand: 'We have an unusually high number of orders right now and are not taking new ones for the moment.',
      offEmergency: 'We have had to stop taking orders at short notice.',
      offHoliday: 'We are closed for our annual holiday and are not taking orders at the moment.',
      offBackAt: 'We are back from {time}.',
      offBackOn: 'We are back from {date}.',
      offHolidayBackOn: 'God willing, we will be back for you on {date}.',
      codeLabel: 'Discount code',
      codeOffer: 'Only until {last}: with the code {code} you get {percent}% off instead of {normal}% when you pre-order now for {date} or later.',
      seasonCodeOffer: 'Enter the code {code} to get {percent}% off instead of {normal}%, only until {last}.',
      codeUnknown: 'We do not know this code.',
      codeNeedsTime: 'Code accepted. Please pick a time from {date} above and the {percent}% applies.',
      codeApplied: '✓ {percent}% off is taken (instead of {normal}%).',
      codeOver: 'The discount code is no longer valid. Your order was not placed. Your basket is kept.',
      offBackSoon: 'Please check back a little later.',
      offOrderLater: 'You can still order for later — pick a time from {resumes} under “Preferred time”.',
      offContact: 'If you have any questions, reach us on {phone}.',
      ordersOffShort: 'Ordering paused',
      openNow: 'Open now', closedNow: 'Currently closed',
      until: 'until', opensAgain: 'opens again',
      today: 'Today',
      add: 'Add', remove: 'Remove',
      cartOpen: 'Open your order', itemsOne: 'dish', itemsMany: 'dishes',
      cart: 'Your order', cartEmpty: 'Your basket is still empty.',
      cartEmptyHint: 'Tap "+" next to a dish in the menu to add it.',
      subtotal: 'Subtotal', discount: 'Direct order', total: 'Total',
      type: 'Delivery or pickup', delivery: 'Delivery', pickup: 'Pickup',
      name: 'Name', phone: 'Phone', address: 'Street & number',
      addressPh: 'e.g. Rostocker Straße 20a',
      postcode: 'Postcode', postcodePh: '68766',
      postcodeChoose: 'Please choose', postcodeOther: 'Postcode not listed? Send an enquiry',
      postcodeOtherLabel: 'Your postcode (5 digits)',
      postcodeEnquiry: 'Your postcode is not on the list. You are sending us a non-binding delivery enquiry — this is not an order yet. We agree the delivery fee and whether we can deliver in the chat.',
      deliveryFee: 'Delivery',
      zoneOk: 'We deliver to {city}.',
      zoneFee: 'Delivery to {city}: {fee}.',
      zoneToFree: '{missing} to go until delivery is free.',
      zoneFreeReached: 'Delivery to {city} — free, saving you {saved}.',
      zoneBelowMin: '{missing} to go until the minimum order in {city} (€{min}).',
      minimumClause: 'The minimum order value applies to private delivery orders only — it does not apply to collection or to company orders.',
      minimumClauseAll: 'The minimum order value applies to every delivery order, private or corporate — it does not apply to collection.',
      freeDeliveryAll: 'From €{freeDeliveryFrom} we deliver free of charge — on every order, private or corporate.',
      zoneUnknown: 'This postcode is outside our delivery area. You can still send us a non-binding enquiry — this is not an order yet. We will check whether we can deliver to you and reply in the chat.',
      when: 'Preferred time', asap: 'As soon as possible', scheduled: 'Schedule for later',
      dateLabel: 'Date', timeLabel: 'Time',
      closedNote: 'We are closed right now. You can still pre-order — pick a preferred time and we will confirm it in the chat.',
      warnClosedAsap: 'We are closed right now. Please choose a time, for example {next}.',
      coSending: 'Sending your order …',
      coClosedTitle: 'We are closed right now',
      coClosedText: 'Your order was not placed. Your basket is kept.',
      coNextText: 'Next possible time: {next}.',
      coPickNext: 'Order for {next}',
      coNotPlacedTitle: 'Order not placed',
      coNotPlacedText: 'Your order was not placed. Your basket is kept.',
      coUnknownTitle: 'We could not confirm your order yet',
      coUnknownText: 'Please do not order again. We are checking whether it arrived.',
      coCallUs: 'If this does not change, please call us:',
      coCheckAgain: 'Check again',
      coBack: 'Back to the basket',
      coNoStorageText: 'Your browser is not letting this page save anything right now, so nothing was sent. Please try again in a normal (not private) window, or call us:',
      coThrottledText: 'Too many orders are arriving from your connection right now. Please call us:',
      warnOutsideHours: 'We are closed at that time. Please choose a time within our opening hours.',
      warnLeadTime: 'Corporate orders need at least {h} hours lead time. We will check the time and confirm it in the chat.',
      warnPastTime: 'That time is in the past.',
      notes: 'Note', notesPh: 'Allergies, doorbell, floor …',
      company: 'Company / billing address',
      isBusiness: 'Corporate order',
      leadTime: 'Please place larger orders at least {h} hours in advance.',
      orderLiable: 'Order with obligation to pay',
      send: 'Send via WhatsApp', sendRequest: 'Send a non-binding enquiry',
      sending: 'Opening WhatsApp …',
      sentTitleRequest: 'Enquiry prepared',
      sentTextRequest: 'Please send the message. This is an enquiry, not a confirmed order — we will let you know in the chat whether we can deliver to you.',
      msgTitleRequest: 'ENQUIRY (not an order) via kairo1980.de',
      privacy: 'Your details are only copied into the WhatsApp message — nothing is stored on this site.',
      required: 'Please fill this in.',
      sentTitle: 'WhatsApp opened',
      sentText: 'Please send the prepared message — we confirm your order right in the chat.',
      payNow: 'Pay now', payHint: 'Optional — you can also pay on arrival.',
      or: 'or',
      pay: { cash: 'cash', giro: 'girocard', card: 'credit card' },
      allergen: {
        gluten: 'wheat', rye: 'rye', barley: 'barley', oats: 'oats', spelt: 'spelt (a kind of wheat)', khorasan: 'khorasan wheat',
        crustaceans: 'crustaceans', eggs: 'eggs', fish: 'fish', peanuts: 'peanuts', soy: 'soy', milk: 'milk',
        almonds: 'Tree nuts (almonds)', hazelnuts: 'Tree nuts (hazelnuts)', walnuts: 'Tree nuts (walnuts)',
        cashews: 'Tree nuts (cashews)', pecans: 'Tree nuts (pecans)', brazil_nuts: 'Tree nuts (Brazil nuts)',
        pistachios: 'Tree nuts (pistachios)', macadamias: 'Tree nuts (macadamias)',
        celery: 'celery', mustard: 'mustard', sesame: 'sesame', sulphites: 'sulphites', lupin: 'lupin', molluscs: 'molluscs',
        cereals: 'cereals containing gluten', nuts: 'tree nuts'
      },
      tracesByManufacturer: 'the manufacturer says it may contain traces of:',
      allergenLabel: 'Allergens',
      allergenNone: 'No allergens requiring declaration',
      allergenPending: 'Please ask us about allergens',
      allergenLegendTitle: 'Allergen information',
      allergenLegendNote: 'The letters after a dish name list the allergens requiring declaration under LMIV (EU) 1169/2011. Dishes with neither letters nor * contain none. A * means we do not have the information yet — please ask us before you order. For dishes with choices, the letters on the dish cover the base and topping alternatives. Each option and optional extra shows its own allergens; the components you select together determine your dish. Please ask us about anything else — including traces, which an open kitchen can never fully rule out.',
      additive: {
        colour: 'with colouring', preservative: 'with preservative', nitrite_salt: 'with nitrite curing salt', nitrate: 'with nitrate',
        nitrite_salt_and_nitrate: 'with nitrite curing salt and nitrate', antioxidant: 'with antioxidant',
        flavour_enhancer: 'with flavour enhancer', blackened: 'blackened', waxed: 'waxed', phosphate: 'with phosphate',
        sweeteners: 'with sweeteners', phenylalanine: 'contains a source of phenylalanine',
        laxative: 'excessive consumption may have laxative effects', quinine: 'contains quinine'
      },
      selectionContains: 'Your selection contains:', selectionUnknown: 'We do not have the information for part of your selection yet. Please ask us before you order.',
      menuChanged: 'Our menu has changed since you opened this page. Nothing was ordered and nothing was charged. Please reload the page and choose again.',
      basketOfOldMenu: 'Our menu has changed. Please put your basket together again.',
      additivesNote: 'Additives: any additive requiring declaration is shown on the dish or drink itself; every other dish contains none. Drinks are served in the sealed original bottle, and the bottle label is authoritative.',
      onlyWheatNote: 'The only gluten-containing cereal we use is wheat.',
      caffeineNotice: 'High caffeine content. Not recommended for children or pregnant or breastfeeding women.',
      payOnSite: 'Payment on {type}: {methods}.',
      payOnline: 'Or pay online right away — with Apple Pay, Google Pay, card or PayPal.',
      payInvoice: 'Invoice (business customers)',
      atPickup: 'pickup', atDelivery: 'delivery',
      payMethod: 'Payment',
      payConfigLoading: 'Checking online payment methods …',
      payConfigFailed: 'Online payment methods could not be loaded.',
      payConfigRetry: 'Check online payment again',
      payOptionOnline: 'Pay online now',
      payOptionOnSite: 'Pay on arrival',
      payOnlineHint: 'In the next step you pay {total} with Apple Pay, Google Pay, card or PayPal. WhatsApp then opens with your order.',
      paySecure: 'Encrypted payment — card details never reach kairo1980.de.',
      payTitle: 'Payment', payAmountLabel: 'To pay', payRef: 'Order number',
      payPaidTitle: 'Payment successful',
      payPaidText: 'Thank you! Your payment has gone through.',
      mustSend: 'Please send your order now — it only reaches our kitchen once you do.',
      sendOrderNow: 'Send order now',
      popupBlocked: 'Your browser blocked the WhatsApp window. Please tap the button.',
      payCancelTitle: 'Payment cancelled',
      payCancelText: 'Nothing was charged. Try again, or simply pay on arrival.',
      payFailTitle: 'Payment failed',
      payFailText: 'Nothing was charged. Please try another payment method — or pay on arrival.',
      payDeclined: 'Your bank declined the payment. Nothing was charged.',
      sentPaymentUnsettled: 'Your payment is not confirmed yet. Please do not pay again: the restaurant will check it and reply in the chat.',
      sentNotConfirmed: 'Not confirmed in our system yet. Please send the message: the restaurant will confirm your order in the chat.',
      totalFoodOnly: 'Food, delivery not included',
      payReloadText: 'This page is out of date. Nothing was charged. Please reload the page and check your order.',
      payReload: 'Reload the page',
      sentPaymentConflict: 'This order does not match your payment. Please do not pay again: we will sort it out with you in the chat.',
      sentNotRecorded: 'Your order could not be saved. The restaurant will check it with you in the chat.',
      payTotalChanged: 'The amount has changed in the meantime. Nothing was charged. Please reload the page and check your order.',
      payPendingTitle: 'Payment being checked',
      payPendingText: 'Your payment is still being confirmed. Send your order now — we will get back to you in the chat.',
      payUncertainTitle: 'Payment not confirmed yet',
      payUncertainText: 'We do not know yet whether your payment went through. Please do not pay again. Check again in a moment, or message us with the reference in the chat.',
      payCheckAgain: 'Check again',
      payCancelThis: 'Cancel this payment',
      payAskChat: 'Ask in the chat',
      payKnownTitle: 'Please do not pay again',
      payKnownText: 'We can no longer show the order for this payment here. Please message us with the reference in the chat before you pay or order again; we will sort it out with you.',
      payUnderstood: 'Understood',
      payDetailsTitle: 'Your payment has arrived',
      payDetailsText: 'Please tell us again how to reach you. Only then does the paid order go to the kitchen.',
      mPayAsk: 'Hello, I paid online (reference {ref}, {amount}). Please check my order.',
      payDetailsTitlePending: 'Your payment is still being checked',
      payDetailsTextPending: 'Please tell us again how to reach you. Then the order goes to the kitchen; we will tell you in the chat whether the payment goes through.',
      payManualText: 'We need to check this payment by hand. Please do not pay or order again before you have spoken to us: message us with the reference in the chat.',
      payRefundedText: 'This payment was refunded, in full or in part. Please message us with the reference in the chat before you pay or order again.',
      mPayAskOpen: 'Hello, I started an online payment (reference {ref}, {amount}) and do not know whether it went through. Please check.',
      payUnavailable: 'Online payment is unavailable right now. Send your order and pay on arrival.',
      payRetry: 'Try again',
      paySendAnyway: 'Send order and pay on arrival',
      payWorking: 'One moment …',
      mPayment: 'Payment',
      mPayOnline: 'PAID ONLINE ✓ ({ref} · {amount})',
      mPayPending: 'Online payment under review ({ref}) — please confirm receipt',
      mPayOnSite: 'In person on {type} ({methods})',
      mRef: 'Order number',
      mItemCount: '{n} items',
      mListFollows: 'Full list follows in the chat',
      waShortened: 'Your order is very large. We handed WhatsApp a short version — the full list is on your clipboard, please paste it into the chat.',
      newOrder: 'New order', close: 'Close',
      msgTitle: 'New order via kairo1980.de',
      msgBusiness: 'CORPORATE ORDER',
      mLead: 'Lead time', mHours: 'hrs',
      mType: 'Type', mName: 'Name', mPhone: 'Phone', mAddress: 'Address',
      mTime: 'Preferred time', mNotes: 'Note', mCompany: 'Company',
      mPreorder: 'PRE-ORDER — placed outside opening hours',
      mCheckTime: 'Preferred time is outside opening hours — please check',
      mCheckLead: 'Less than {h} hrs lead time — please check',
      mSubtotal: 'Subtotal', mDiscount: 'Discount', mTotal: 'Total', mPaypal: 'PayPal',
      mOutsideArea: 'Postcode outside the delivery area — request to be checked',
      mUnderMin: 'Below the minimum order (€{min})',
      noWhatsapp: 'No WhatsApp on this device?',
      qrHint: 'Scan the code with your phone camera — WhatsApp opens on the phone with your order already written.',
      qrHintLong: 'Scan the code with your phone camera — the chat opens on your phone. Copy the order with the button below and paste it there.',
      qrAlt: 'QR code that opens WhatsApp with your order',
      copyOrder: 'Copy the order', copied: 'Copied ✓',
      callUs: 'Call us', smsUs: 'Send by SMS',
      openAgain: 'Open WhatsApp again',
      areaFeeLine: 'Delivery {fee}',
      areaFreeLine: 'Free delivery',
      areaMinOrder: 'Minimum order €{min}',
      faqHoursLead: 'Our current opening hours are: ',
      faqHoursTail: 'The live status at the top of the contact section always shows whether we are open right now. Orders placed outside these hours reach us as a pre-order for a time you choose.',
      waBusiness: 'Hello KAIRO 1980, I would like a quote for a corporate order.\n\n' +
        'Company: \nApprox. order value: \nDate & time it is needed: \n' +
        'Delivery or pickup: \nDelivery address: \nNotes (allergies, etc.): ',
      waSimple: 'Hello KAIRO 1980! I would like to place an order.'
    },
    ar: {
      days: { mon: 'الاثنين', tue: 'الثلاثاء', wed: 'الأربعاء', thu: 'الخميس', fri: 'الجمعة', sat: 'السبت', sun: 'الأحد' },
      closed: 'مغلق',
      openLater: 'النهارده فاتحين لوقت متأخر — الطلبات لحد الساعة {until}.',
      deliveryToday: 'النهارده بنوصّل من الساعة {from}.',
      deliveryTodayAll: 'النهارده بنوصّل طول مواعيد الفتح.',
      deliveryTodayNone: 'النهارده الاستلام من المطعم بس — مفيش سواق برّه.',
      cartPickupOnlyToday: 'النهارده الاستلام من المطعم بس. لو عايز توصيل، اختار يوم تاني من «الميعاد المطلوب».',
      soldOut: 'خلص',
      soldOutRemoved: '{dish} خلص النهارده للأسف واتشال من السلة.',
      offMenuRemoved: 'فيه طبق في سلتك مابقاش في المنيو واتشال.',
      chooserAdd: 'ضيف للسلة',
      chooserClose: 'اقفل',
      chooserPick: 'من فضلك اختار: {group}',
      chooserRequired: 'اختار واحد', chooserMandatory: 'إجباري', chooserOptional: 'اختياري',
      chooserIncluded: 'داخل في السعر',
      chooserUpTo: 'لحد {n}',
      inBasket: '{n} في السلة',
      waPickup: 'طلب استلام KAIRO 1980\nالأطباق والكميات: \nميعاد الاستلام: \nالاسم والتليفون: \nملاحظات: ',
      pickupLabel: 'الاستلام', deliveryLabel: 'التوصيل',
      deliveryNotice: 'الاستلام من المطعم طول مواعيد الفتح، والتوصيل من الساعة {from}.',
      deliveryClause: 'للعلم: التوصيل من الساعة {from}، وقبل كده الاستلام من المطعم بس.',
      hoursByArrangement: 'طلبات الشركات في مواعيد تانية بالاتفاق معانا.',
      businessByArrangement: 'مواعيد توصيل طلبات الشركات بالاتفاق — قول لنا بس محتاجها إمتى.',
      cartDeliveryLater: 'في الوقت ده عندنا استلام من المطعم بس. لو عايز توصيل، اختار تحت «الموعد المطلوب» وقت من الساعة {from}.',
      offNone: 'مش بنستقبل طلبات دلوقتي.',
      offDemand: 'عندنا طلبات كتير جداً دلوقتي، فمش بنستقبل طلبات جديدة مؤقتاً.',
      offEmergency: 'اضطرينا نوقف استقبال الطلبات فجأة.',
      offHoliday: 'إحنا في أجازة ومش بنستقبل طلبات دلوقتي.',
      offBackAt: 'هنرجع من الساعة {time}.',
      offBackOn: 'هنرجع من {date}.',
      offHolidayBackOn: 'وإن شاء الله راجعين نستقبلكم يوم {date}.',
      codeLabel: 'كود الخصم',
      codeOffer: 'لغاية {last} بس: بكود {code} تاخد خصم {percent} % بدل {normal} % لما تطلب دلوقتي لميعاد من {date}.',
      seasonCodeOffer: 'اكتب كود {code} وخد خصم {percent} % بدل {normal} %، لغاية {last} بس.',
      codeUnknown: 'الكود ده مش معروف عندنا.',
      codeNeedsTime: 'الكود مظبوط. اختار فوق ميعاد من {date} والخصم {percent} % يتحسب.',
      codeApplied: '✓ اتخصم {percent} % (بدل {normal} %).',
      codeOver: 'كود الخصم مابقاش ساري. طلبك ما اتبعتش. السلة بتاعتك لسه موجودة.',
      offBackSoon: 'تعالى بصّ تاني بعد شوية.',
      offOrderLater: 'بس تقدر تطلب من دلوقتي لوقت لاحق — اختار تحت «الموعد المطلوب» وقت من {resumes}.',
      offContact: 'لو عندك أي استفسار كلّمنا على {phone}.',
      ordersOffShort: 'الطلبات متوقفة',
      openNow: 'مفتوح دلوقتي', closedNow: 'مغلق دلوقتي',
      until: 'لحد', opensAgain: 'هنفتح تاني',
      today: 'النهارده',
      add: 'أضف', remove: 'شيل',
      cartOpen: 'افتح الطلب', itemsOne: 'طبق', itemsMany: 'أطباق',
      cart: 'طلبك', cartEmpty: 'السلة لسه فاضية.',
      cartEmptyHint: 'دوس على «+» جنب أي طبق في المنيو عشان تضيفه.',
      subtotal: 'الإجمالي المبدئي', discount: 'طلب مباشر', total: 'الإجمالي',
      type: 'توصيل ولا استلام', delivery: 'توصيل', pickup: 'استلام',
      name: 'الاسم', phone: 'التليفون', address: 'الشارع ورقم البيت',
      addressPh: 'مثال: Rostocker Straße 20a',
      postcode: 'الرمز البريدي', postcodePh: '68766',
      postcodeChoose: 'اختار من فضلك', postcodeOther: 'الرمز البريدي بتاعك مش موجود؟ ابعت استفسار',
      postcodeOtherLabel: 'الرمز البريدي بتاعك (5 أرقام)',
      postcodeEnquiry: 'الرمز البريدي بتاعك مش في اللستة. إنت بتبعتلنا استفسار توصيل من غير أي التزام — ده لسه مش طلب. هنتفق على رسوم التوصيل وإمكانية التوصيل في الشات.',
      deliveryFee: 'التوصيل',
      zoneOk: 'بنوصّل لـ {city}.',
      zoneFee: 'التوصيل لـ {city}: {fee}.',
      zoneToFree: 'فاضل {missing} والتوصيل يبقى مجاني.',
      zoneFreeReached: 'التوصيل لـ {city} — مجاني، ووفّرت {saved}.',
      zoneBelowMin: 'فاضل {missing} على الحد الأدنى للطلب في {city} ({min} €).',
      minimumClause: 'الحد الأدنى للطلب بينطبق على طلبات التوصيل للأفراد بس — مش بينطبق على الاستلام ولا على طلبات الشركات.',
      minimumClauseAll: 'الحد الأدنى للطلب بينطبق على كل طلب توصيل، فرد أو شركة — ومش بينطبق على الاستلام.',
      freeDeliveryAll: 'من {freeDeliveryFrom} € وفوق التوصيل مجاني — على أي طلب، فرد أو شركة.',
      zoneUnknown: 'الرمز البريدي ده برة منطقة التوصيل بتاعتنا. تقدر تبعتلنا استفسار من غير أي التزام — ده لسه مش طلب. هنشوف نقدر نوصّلك ولا لأ ونرد عليك في الشات.',
      when: 'الموعد المطلوب', asap: 'في أقرب وقت', scheduled: 'حدد موعد بعدين',
      dateLabel: 'التاريخ', timeLabel: 'الساعة',
      closedNote: 'إحنا مقفولين دلوقتي، بس تقدر تطلب مقدماً — اختار الموعد اللي يناسبك وهنأكده لك في الشات.',
      warnClosedAsap: 'إحنا مقفولين دلوقتي. من فضلك اختار ميعاد، مثلاً {next}.',
      coSending: 'بنبعت طلبك …',
      coClosedTitle: 'إحنا مقفولين دلوقتي',
      coClosedText: 'طلبك ما اتبعتش. السلة بتاعتك لسه موجودة.',
      coNextText: 'أقرب ميعاد ممكن: {next}.',
      coPickNext: 'اطلب لـ {next}',
      coNotPlacedTitle: 'الطلب ما اتبعتش',
      coNotPlacedText: 'طلبك ما اتبعتش. السلة بتاعتك لسه موجودة.',
      coUnknownTitle: 'لسه ما قدرناش نأكد طلبك',
      coUnknownText: 'من فضلك ما تطلبش تاني. بنشوف الطلب وصل ولا لأ.',
      coCallUs: 'لو فضل كده، كلمنا من فضلك:',
      coCheckAgain: 'اتأكد تاني',
      coBack: 'ارجع للسلة',
      coNoStorageText: 'المتصفح مش سايب الصفحة دي تحفظ حاجة دلوقتي، علشان كده ما بعتناش حاجة. جرّب تاني في نافذة عادية (مش خاصة) أو كلمنا:',
      coThrottledText: 'فيه طلبات كتير جاية من نفس الاتصال دلوقتي. كلمنا من فضلك:',
      warnOutsideHours: 'الموعد ده إحنا مقفولين فيه. من فضلك اختار وقت في مواعيد الشغل.',
      warnLeadTime: 'طلبات الشركات محتاجة {h} ساعات تحضير على الأقل. هنشوف الموعد ونأكده لك في الشات.',
      warnPastTime: 'الموعد ده عدّى خلاص.',
      notes: 'ملاحظات', notesPh: 'حساسية، الجرس، الدور …',
      company: 'الشركة / عنوان الفاتورة',
      isBusiness: 'طلب شركة',
      leadTime: 'الطلبات الكبيرة يا ريت قبلها بـ {h} ساعات على الأقل.',
      orderLiable: 'اطلب مع الالتزام بالدفع',
      send: 'ابعت على واتساب', sendRequest: 'ابعت استفسار من غير التزام',
      sending: 'بنفتح واتساب …',
      sentTitleRequest: 'الاستفسار جاهز',
      sentTextRequest: 'من فضلك ابعت الرسالة. ده استفسار مش طلب مؤكد — هنقولك في الشات نقدر نوصّلك ولا لأ.',
      msgTitleRequest: 'استفسار (مش طلب) من kairo1980.de',
      privacy: 'بياناتك بتتكتب في رسالة واتساب بس — إحنا مش بنحفظ أي حاجة على الموقع ده.',
      required: 'من فضلك املا الخانة دي.',
      sentTitle: 'واتساب اتفتح',
      sentText: 'من فضلك ابعت الرسالة الجاهزة — وهنأكد طلبك في الشات على طول.',
      payNow: 'ادفع دلوقتي', payHint: 'اختياري — تقدر تدفع عند الاستلام برضه.',
      or: 'أو',
      pay: { cash: 'كاش', giro: 'كارت EC/Giro', card: 'كارت ائتمان' },
      allergen: {
        gluten: 'قمح', rye: 'جاودار', barley: 'شعير', oats: 'شوفان', spelt: 'قمح سبيلت (حنطة)', khorasan: 'قمح خراسان',
        crustaceans: 'قشريات', eggs: 'بيض', fish: 'سمك', peanuts: 'فول سوداني', soy: 'صويا', milk: 'لبن',
        almonds: 'مكسرات قشرية (لوز)', hazelnuts: 'مكسرات قشرية (بندق)', walnuts: 'مكسرات قشرية (عين جمل)',
        cashews: 'مكسرات قشرية (كاجو)', pecans: 'مكسرات قشرية (بيكان)', brazil_nuts: 'مكسرات قشرية (جوز برازيلي)',
        pistachios: 'مكسرات قشرية (فستق)', macadamias: 'مكسرات قشرية (ماكاديميا)',
        celery: 'كرفس', mustard: 'مستردة', sesame: 'سمسم', sulphites: 'كبريتيت', lupin: 'ترمس', molluscs: 'رخويات',
        cereals: 'حبوب فيها جلوتين', nuts: 'مكسرات قشرية'
      },
      tracesByManufacturer: 'حسب الشركة المصنّعة ممكن يكون فيه آثار من:',
      allergenLabel: 'مسببات الحساسية',
      allergenNone: 'لا توجد مسببات حساسية واجبة الإعلان',
      allergenPending: 'برجاء السؤال عن مسببات الحساسية',
      allergenLegendTitle: 'بيان مسببات الحساسية',
      allergenLegendNote: 'الحروف اللي جنب اسم الطبق بتوضّح مسببات الحساسية الواجب الإعلان عنها حسب لائحة LMIV (EU) 1169/2011. والأطباق اللي من غير حروف ومن غير * مفيهاش مسببات واجبة الإعلان. والنجمة * معناها إن البيانات لسه مش عندنا — اسألنا قبل ما تطلب. وفي الأطباق اللي فيها اختيارات، الحروف اللي جنب الطبق بتجمع اختيارات القاعدة واللي فوقه. وكل اختيار وكل إضافة مكتوب جنبه مسببات الحساسية بتاعته؛ واللي بتختاره كله مع بعض هو اللي بيحدد طبقك. ولو عندك أي سؤال كلّمنا — كمان بخصوص الآثار البسيطة اللي مطبخ مفتوح عمره ما يقدر يمنعها تماماً.',
      additive: {
        colour: 'فيه مادة ملوّنة', preservative: 'فيه مادة حافظة', nitrite_salt: 'فيه ملح نيتريت', nitrate: 'فيه نترات',
        nitrite_salt_and_nitrate: 'فيه ملح نيتريت ونترات', antioxidant: 'فيه مضاد أكسدة',
        flavour_enhancer: 'فيه محسّن نكهة', blackened: 'مسوّد', waxed: 'مشمّع', phosphate: 'فيه فوسفات',
        sweeteners: 'فيه مُحلّيات', phenylalanine: 'فيه مصدر للفينيل ألانين',
        laxative: 'كترته ممكن تسبب إسهال', quinine: 'فيه كينين'
      },
      selectionContains: 'اختيارك فيه:', selectionUnknown: 'جزء من اختيارك لسه بياناته مش عندنا. من فضلك اسألنا قبل ما تطلب.',
      menuChanged: 'المنيو اتغيّر من ساعة ما فتحت الصفحة. مفيش طلب اتعمل ومفيش فلوس اتخصمت. من فضلك حمّل الصفحة من جديد واختار تاني.',
      basketOfOldMenu: 'المنيو اتغيّر. من فضلك اختار طلبك من جديد.',
      additivesNote: 'المواد المضافة: أي مادة مضافة واجبة الإعلان مكتوبة جنب الطبق أو المشروب نفسه، وباقي الأكل مفيهوش. المشروبات بتتقدّم في إزازتها الأصلية المقفولة، والمرجع هو الملصق اللي على الإزازة.',
      onlyWheatNote: 'والحبوب اللي فيها جلوتين عندنا هي القمح بس.',
      caffeineNotice: 'نسبة كافيين عالية. غير مناسب للأطفال ولا للحوامل أو المرضعات.',
      payOnSite: 'الدفع عند ال{type}: {methods}.',
      payOnline: 'أو ادفع أونلاين على طول — بـ Apple Pay أو Google Pay أو الكارت أو PayPal.',
      payInvoice: 'فاتورة (لعملاء الشركات)',
      atPickup: 'استلام', atDelivery: 'توصيل',
      payMethod: 'طريقة الدفع',
      payConfigLoading: 'بنراجع طرق الدفع أونلاين …',
      payConfigFailed: 'مقدرناش نحمّل طرق الدفع أونلاين.',
      payConfigRetry: 'جرّب تحميل طرق الدفع أونلاين تاني',
      payOptionOnline: 'ادفع أونلاين دلوقتي',
      payOptionOnSite: 'الدفع عند الاستلام',
      payOnlineHint: 'في الخطوة الجاية هتدفع {total} بـ Apple Pay أو Google Pay أو الكارت أو PayPal. وبعدين هيفتح واتساب بطلبك.',
      paySecure: 'الدفع مشفّر — بيانات الكارت عمرها ما بتوصل لـ kairo1980.de.',
      payTitle: 'الدفع', payAmountLabel: 'المطلوب دفعه', payRef: 'رقم الطلب',
      payPaidTitle: 'تم الدفع بنجاح',
      payPaidText: 'شكراً! الدفع وصل بنجاح.',
      mustSend: 'من فضلك ابعت طلبك دلوقتي — من غير كده الطلب مش هيوصل للمطبخ.',
      sendOrderNow: 'ابعت الطلب دلوقتي',
      popupBlocked: 'المتصفح منع نافذة واتساب. من فضلك دوس على الزرار.',
      payCancelTitle: 'تم إلغاء الدفع',
      payCancelText: 'مفيش أي مبلغ اتخصم. جرّب تاني أو ادفع عند الاستلام عادي.',
      payFailTitle: 'الدفع ما تمّش',
      payFailText: 'مفيش أي مبلغ اتخصم. جرّب طريقة دفع تانية — أو ادفع عند الاستلام.',
      payDeclined: 'البنك رفض العملية. مفيش أي مبلغ اتخصم.',
      sentPaymentUnsettled: 'الدفع بتاعك لسه ما اتأكدش. من فضلك ما تدفعش تاني: المطعم هيراجعه ويرد عليك في الشات.',
      sentNotConfirmed: 'الطلب لسه ما اتأكدش عندنا. من فضلك ابعت الرسالة: المطعم هيأكد طلبك في الشات.',
      totalFoodOnly: 'الأكل، من غير التوصيل',
      payReloadText: 'الصفحة دي مش محدّثة. مفيش أي مبلغ اتخصم. من فضلك حمّل الصفحة تاني وراجع طلبك.',
      payReload: 'حمّل الصفحة تاني',
      sentPaymentConflict: 'الطلب ده مش مطابق للدفع بتاعك. من فضلك ما تدفعش تاني: هنتفاهم معاك في الشات.',
      sentNotRecorded: 'طلبك ما اتحفظش. المطعم هيراجعه معاك في الشات.',
      payTotalChanged: 'المبلغ اتغير في الوقت ده. مفيش أي مبلغ اتخصم. من فضلك حمّل الصفحة تاني وراجع طلبك.',
      payPendingTitle: 'الدفع تحت المراجعة',
      payPendingText: 'الدفع لسه بيتأكد. ابعت طلبك دلوقتي — وهنرد عليك في الشات.',
      payUncertainTitle: 'الدفع لسه ما اتأكدش',
      payUncertainText: 'لسه مش عارفين الدفع بتاعك عدّى ولا لأ. من فضلك ما تدفعش تاني. اتأكد تاني كمان شوية، أو ابعتلنا رقم المرجع في الشات.',
      payCheckAgain: 'اتأكد تاني',
      payCancelThis: 'إلغي الدفع ده',
      payAskChat: 'اسأل في الشات',
      payKnownTitle: 'من فضلك ما تدفعش تاني',
      payKnownText: 'مش قادرين نعرض الطلب بتاع الدفع ده هنا. من فضلك ابعتلنا رقم المرجع في الشات قبل ما تدفع أو تطلب تاني، وهنتفاهم معاك.',
      payUnderstood: 'تمام',
      payDetailsTitle: 'الدفع وصل',
      payDetailsText: 'من فضلك اكتب تاني إزاي نوصلك. بعدها بس الطلب المدفوع يروح للمطبخ.',
      mPayAsk: 'أهلاً، دفعت أونلاين (المرجع {ref}، {amount}). من فضلك راجعوا طلبي.',
      payDetailsTitlePending: 'الدفع لسه بيتراجع',
      payDetailsTextPending: 'من فضلك اكتب تاني إزاي نوصلك. بعدها الطلب يروح للمطبخ، وهنقولك في الشات لو الدفع عدّى.',
      payManualText: 'الدفع ده لازم نراجعه بإيدينا. من فضلك ما تدفعش وما تطلبش تاني قبل ما تكلمنا: ابعتلنا رقم المرجع في الشات.',
      payRefundedText: 'الدفع ده اترجع كله أو جزء منه. من فضلك ابعتلنا رقم المرجع في الشات قبل ما تدفع أو تطلب تاني.',
      mPayAskOpen: 'أهلاً، بدأت دفع أونلاين (المرجع {ref}، {amount}) ومش عارف إذا كان عدّى. من فضلك اتأكدوا.',
      payUnavailable: 'الدفع أونلاين مش متاح دلوقتي. ابعت طلبك وادفع عند الاستلام.',
      payRetry: 'جرّب تاني',
      paySendAnyway: 'ابعت الطلب وادفع عند الاستلام',
      payWorking: 'لحظة واحدة …',
      mPayment: 'الدفع',
      mPayOnline: 'مدفوع أونلاين ✓ ({ref} · {amount})',
      mPayPending: 'دفع أونلاين تحت المراجعة ({ref}) — برجاء تأكيد الوصول',
      mPayOnSite: 'عند ال{type} ({methods})',
      mRef: 'رقم الطلب',
      mItemCount: '{n} صنف',
      mListFollows: 'القائمة الكاملة هتوصل حالاً في الشات',
      waShortened: 'طلبك كبير جداً. بعتنا لواتساب نسخة مختصرة — والقائمة الكاملة متسجّلة في الحافظة، من فضلك الصقها في الشات.',
      newOrder: 'طلب جديد', close: 'إغلاق',
      msgTitle: 'طلب جديد من kairo1980.de',
      msgBusiness: 'طلب شركة',
      mLead: 'وقت التحضير', mHours: 'ساعة',
      mType: 'النوع', mName: 'الاسم', mPhone: 'التليفون', mAddress: 'العنوان',
      mTime: 'الموعد المطلوب', mNotes: 'ملاحظات', mCompany: 'الشركة',
      mPreorder: 'طلب مسبق — اتبعت برة مواعيد العمل',
      mCheckTime: 'الموعد المطلوب برة مواعيد العمل — برجاء المراجعة',
      mCheckLead: 'أقل من {h} ساعات تحضير — برجاء المراجعة',
      mSubtotal: 'الإجمالي المبدئي', mDiscount: 'خصم', mTotal: 'الإجمالي', mPaypal: 'PayPal',
      mOutsideArea: 'الرمز البريدي برة منطقة التوصيل — استفسار للمراجعة',
      mUnderMin: 'أقل من الحد الأدنى للطلب ({min} €)',
      noWhatsapp: 'مفيش واتساب على الجهاز ده؟',
      qrHint: 'امسح الكود بكاميرا الموبايل — واتساب هيفتح على تليفونك والطلب مكتوب جاهز.',
      qrHintLong: 'امسح الكود بكاميرا الموبايل — الشات هيفتح على تليفونك. انسخ الطلب بالزرار اللي تحت والزقه هناك.',
      qrAlt: 'كود QR بيفتح واتساب وفيه طلبك',
      copyOrder: 'انسخ الطلب', copied: 'اتنسخ ✓',
      callUs: 'اتصل بينا', smsUs: 'ابعت SMS',
      openAgain: 'افتح واتساب تاني',
      areaFeeLine: 'التوصيل {fee}',
      areaFreeLine: 'التوصيل مجاني',
      areaMinOrder: 'الحد الأدنى للطلب {min} €',
      faqHoursLead: 'مواعيد العمل الحالية: ',
      faqHoursTail: 'حالة المطعم في قسم التواصل بتوضّح دايماً إحنا مفتوحين دلوقتي ولا لأ. والطلبات برة المواعيد دي بتوصلنا كطلب مسبق للموعد اللي اخترته.',
      waBusiness: 'أهلاً KAIRO 1980، عايز عرض سعر لطلب شركة.\n\n' +
        'الشركة: \nقيمة الطلب التقريبية: \nالتاريخ والساعة: \n' +
        'توصيل ولا استلام: \nعنوان التوصيل: \nملاحظات (حساسية وخلافه): ',
      waSimple: 'أهلاً KAIRO 1980! عايز أطلب من فضلك.'
    }
  };

  // Whatever lang.js put on <html>, as long as this file has that dictionary.
  function lang() {
    var tag = document.documentElement.lang;
    return Object.prototype.hasOwnProperty.call(T, tag) ? tag : 'de';
  }
  function t() {
    return T[lang()];
  }

  // Arabic uses Latin digits: the prices are German prices on a German
  // receipt, and Egypt reads them this way day to day anyway.
  var DATE_LOCALE = { de: 'de-DE', en: 'en-GB', ar: 'ar-EG-u-nu-latn' };

  var money = function (value) {
    return new Intl.NumberFormat(CFG.order.locale || 'de-DE', {
      minimumFractionDigits: 2, maximumFractionDigits: 2
    }).format(value) + ' ' + (CFG.order.currency || '€');
  };

  /* =========================================================================
     Opening hours
     ========================================================================= */

  function hhmm(value) {
    var bits = String(value).split(':');
    return (+bits[0]) * 60 + (+bits[1] || 0);
  }

  // The guest may sit in any timezone; the restaurant does not. Always judge
  // "open now" against Europe/Berlin.
  function berlinNow(at) {
    try {
      var parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Berlin', weekday: 'short',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
      }).formatToParts(at || new Date());
      var get = function (type) {
        var hit = parts.filter(function (p) { return p.type === type; })[0];
        return hit ? hit.value : '';
      };
      var map = { Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat', Sun: 'sun' };
      var day = map[get('weekday').slice(0, 3)];
      if (!day) return null;
      return {
        day: day,
        minutes: ((+get('hour')) % 24) * 60 + (+get('minute')),
        iso: get('year') + '-' + get('month') + '-' + get('day')
      };
    } catch (e) {
      return berlinFromUTC(new Date());
    }
  }

  /* Berlin without Intl.
     -----------------------------------------------------------------------
     If the timezone database is missing — an old engine, a stripped embedded
     browser, a locked-down kiosk — the previous fallback used the visitor's
     OWN clock. A guest in Cairo or New York would then be shown the wrong
     day's opening hours and could schedule an order for a date that is not
     the restaurant's today.

     The restaurant is in one place and that place has one rule: UTC+1, or
     UTC+2 from the last Sunday in March at 01:00 UTC until the last Sunday in
     October at 01:00 UTC. That rule is arithmetic, needs no data, and is the
     same one Intl would have applied.

     This is a fallback and stays one: whenever Intl works, Intl decides. */
  function lastSundayUTC(year, monthIndex) {
    // Day 0 of the next month is the last day of this one.
    var d = new Date(Date.UTC(year, monthIndex + 1, 0, 1, 0, 0));
    d.setUTCDate(d.getUTCDate() - d.getUTCDay());
    return d;
  }

  function berlinFromUTC(date) {
    var year = date.getUTCFullYear();
    var summer = date >= lastSundayUTC(year, 2) && date < lastSundayUTC(year, 9);
    var shifted = new Date(date.getTime() + (summer ? 120 : 60) * 60000);
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return {
      day: DAY_KEYS[(shifted.getUTCDay() + 6) % 7],   // DAY_KEYS starts Monday
      minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
      iso: shifted.getUTCFullYear() + '-' + pad(shifted.getUTCMonth() + 1) +
        '-' + pad(shifted.getUTCDate())
    };
  }

  /* --- opening, and the delivery shift ------------------------------------
     Two facts, and they are different shapes on purpose:

       the OPENING is a set of windows, per day — when the door is unlocked,
       and therefore when an order can be collected;
       the DELIVERY SHIFT is a single time — when a driver starts.

     Collection needs no window of its own: it runs for the whole opening, so
     giving it one would be a second copy of the same fact, free to drift.
     Delivery is the opening clipped at `deliveryFrom`, computed here and
     nowhere else, so the table, the badge, the basket and the WhatsApp message
     cannot each reach their own answer.
  ------------------------------------------------------------------------- */

  // The time a driver's shift starts. '' means a driver is out for the whole
  // opening, and every question below answers itself accordingly.
  function deliveryFrom() {
    var v = String((CFG.hours && CFG.hours.deliveryFrom) || '').trim();
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : '';
  }
  // Berlin's date, with the device's own as a fallback: a start date is only
  // ever compared against a calendar day, never against a clock time.
  // berlinNow() always answers now — with Intl where it works, by arithmetic
  // where it does not. There is deliberately no local-clock fallback here: the
  // restaurant's day is Berlin's day, wherever the guest happens to be reading.
  function todayISO() {
    return berlinNow().iso;
  }
  /* Every opening window of one day, with windows that TOUCH merged into one.
     11:00–18:00 followed by 18:00–23:00 is one opening typed into two boxes,
     and printing it as two closes the shop at 18:00 in the reader's head. */
  function slotsFor(dayKey) {
    var day = (CFG.hours.days || {})[dayKey];
    if (!day || day.closed) return [];
    var out = [];
    [day.lunch, day.evening].forEach(function (win) {
      if (!win) return;
      var last = out[out.length - 1];
      if (last && last.to === win[0]) last.to = win[1];
      else out.push({ from: win[0], to: win[1] });
    });
    return out;
  }

  /* The windows a driver goes out in: the opening, clipped to start no earlier
     than the delivery shift. A window ending before the shift starts drops out
     — that is the collection-only stretch of the day.

     `from` is the shift to clip against, and it is a parameter for one reason:
     the PUBLISHED table must be drawn from the standing time (this is what we
     do every week) while the basket asks about a particular moment, which may
     fall under a shift moved for today. Callers that draw the week pass
     nothing and get the standing answer; callers that ask "can we drive then"
     pass shiftFor(). */
  function deliverySlotsFor(dayKey, from) {
    if (from === undefined) from = deliveryFrom();
    var out = [];
    slotsFor(dayKey).forEach(function (s) {
      if (from && hhmm(from) >= hhmm(s.to)) return;
      out.push({ from: (from && hhmm(from) > hhmm(s.from)) ? from : s.from, to: s.to });
    });
    return out;
  }

  // Can we drive an order out at this exact moment? The question the basket
  // asks, and it is a comparison against a time — never against which named
  // window a moment happens to fall in.
  function deliversAt(iso, minutes) {
    var key = dayKeyFromISO(iso);
    if (!key) return false;
    // Today's driver if one was moved, the standing shift otherwise.
    var from = shiftFor(iso, minutes);
    // No driver at all today. Nothing else can make one appear — not an
    // extension, not an opening window — so this answers before either.
    if (from === null) return false;
    var hit = false;
    deliverySlotsFor(key, from).forEach(function (s) {
      if (minutes >= hhmm(s.from) && minutes < hhmm(s.to)) hit = true;
    });
    /* Somebody who stays late to keep serving is also there to drive. The
       shift's START still applies — an extension at the end of the evening is
       always past it — so this only ever adds time, never brings delivery
       forward into the collection-only part of the day. */
    if (!hit && withinExtension(iso, minutes)) {
      hit = !from || minutes >= hhmm(from) || minutes < 6 * 60;
    }
    return hit;
  }

  /* --- a driver out at a different time today ------------------------------
     `hours.deliveryFrom` is when a driver goes out every week. Some days that
     is not when one actually goes out — somebody is free to drive at two, or
     nobody is free until nine — and neither is a reason to edit the week. So
     /admin can move TODAY's shift in either direction, and this is the one
     place anything asks which shift applies to a given moment.

     It is deliberately not folded into deliveryFrom(): that function answers
     "what do we do every week", which is what the hours table, the structured
     data and every printed sentence state, and what must not change because
     one afternoon had a driver in it.

     `from` has THREE answers and two of them are falsy, which is why every
     caller below tests `=== null` by name and never truthiness:

       null    — no driver at all today. Collection only.
       ''      — a driver out for the whole opening.
       'HH:MM' — a driver from that time.

     The week has only the last two: "we do not deliver" is not a fact about
     a restaurant that delivers, it is a fact about the Tuesday its driver was
     ill. Reading null as '' would turn "no driver" into "a driver all day",
     which is the worst answer this can give — it promises a car that does not
     exist. */
  function deliveryShiftToday() {
    var raw = (LIVE && LIVE.deliveryShift) || null;
    if (!raw) return null;
    var until = Date.parse(raw.until || '');
    if (!isFinite(until) || until <= Date.now()) return null;

    var u = berlinNow(new Date(until));
    if (!u) return null;
    var from = raw.from === null ? null : String(raw.from == null ? '' : raw.from).trim();
    // A stored time that is not a time is ignored rather than read as "all
    // day": guessing here would put a driver on the road that does not exist.
    if (from && !/^([01]\d|2[0-3]):[0-5]\d$/.test(from)) return null;
    return { from: from, untilStamp: stamp(u.iso, u.minutes) };
  }

  // The delivery shift in force at one moment: today's if it has been moved
  // and the moment falls before the move lapses, the standing one otherwise.
  // A guest scheduling for tomorrow evening therefore meets the ordinary rule.
  // May be null — see deliveryShiftToday: that is "no driver", not "no rule".
  function shiftFor(iso, minutes) {
    if (pickupOnly()) return null;
    var today = deliveryShiftToday();
    if (today && stamp(iso, minutes) < today.untilStamp) return today.from;
    return deliveryFrom();
  }

  /* --- scheduling ---------------------------------------------------------
     The guest may order at 02:00 for tomorrow lunch. None of these checks
     block: they set expectations and flag the message, the same contract the
     postcode check uses.
  ------------------------------------------------------------------------- */

  // 'YYYY-MM-DD' -> config day key, without touching the local timezone.
  function dayKeyFromISO(iso) {
    var p = String(iso).split('-');
    if (p.length !== 3) return null;
    var date = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    if (isNaN(date.getTime())) return null;
    return DAY_KEYS[(date.getUTCDay() + 6) % 7];
  }

  // Comparable ordinal for a wall-clock moment; both sides are Berlin time.
  function stamp(iso, minutes) {
    var p = String(iso).split('-');
    return Date.UTC(+p[0], +p[1] - 1, +p[2]) / 60000 + minutes;
  }

  // The service window covering a moment, or null. Which window it is decides
  // more than "are we open": a lunch window may be collection only.
  function slotAt(iso, minutes) {
    var key = dayKeyFromISO(iso);
    if (!key) return null;
    var hit = null;
    slotsFor(key).forEach(function (s) {
      if (minutes >= hhmm(s.from) && minutes < hhmm(s.to)) hit = s;
    });
    /* An extended evening is a real window for everything that asks "can this
       be served" — the basket, the badge, the delivery check — and for nothing
       that asks "when are you open", which reads slotsFor() and never this. */
    if (!hit && withinExtension(iso, minutes)) {
      var ext = extensionWindow();
      hit = { from: '00:00', to: ext.untilLabel, extended: true };
    }
    return hit;
  }

  /* --- staying open later than the hours say ------------------------------
     The restaurant is still in the building. This makes "now" orderable past
     the fixed closing time WITHOUT touching the published hours: the table and
     the structured data state what happens every week, and a Saturday that ran
     late is not a new Saturday. It expires by being read against the clock.

     Compared in the same wall-clock space stamp() uses rather than against
     epoch milliseconds, because every other time on this page is a Berlin wall
     clock and mixing the two is how an hour goes missing twice a year. */
  function extensionWindow() {
    var raw = (LIVE && LIVE.extension) || null;
    if (!raw) return null;
    var until = Date.parse(raw.until || '');
    if (!isFinite(until) || until <= Date.now()) return null;

    var u = berlinNow(new Date(until));
    if (!u) return null;
    var fromAt = Date.parse(raw.from || '');
    var f = isFinite(fromAt) ? berlinNow(new Date(fromAt)) : null;
    return {
      fromStamp: f ? stamp(f.iso, f.minutes) : -Infinity,
      untilStamp: stamp(u.iso, u.minutes),
      untilLabel: pad2(Math.floor(u.minutes / 60)) + ':' + pad2(u.minutes % 60)
    };
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function withinExtension(iso, minutes) {
    var ext = extensionWindow();
    if (!ext) return false;
    var at = stamp(iso, minutes);
    return at >= ext.fromStamp && at < ext.untilStamp;
  }

  function openAt(iso, minutes) {
    return !!slotAt(iso, minutes) || withinExtension(iso, minutes);
  }

  function isOpenNow() {
    var now = berlinNow();
    return !!now && openAt(now.iso, now.minutes);
  }

  // First service window at or after "now", searched a week ahead.
  function nextOpening() {
    var now = berlinNow();
    if (!now) return null;
    var L = t();
    for (var i = 0; i < 8; i++) {
      var key = DAY_KEYS[(DAY_KEYS.indexOf(now.day) + i) % 7];
      var slots = slotsFor(key);
      for (var j = 0; j < slots.length; j++) {
        if (i > 0 || hhmm(slots[j].from) > now.minutes) {
          return { day: key, from: slots[j].from, sameDay: i === 0, slot: slots[j],
                   // The calendar date of that opening, so a caller can ask
                   // whether we deliver then — a weekday name cannot be
                   // compared against a delivery shift on its own.
                   iso: addDays(now.iso, i),
                   label: (i === 0 ? '' : L.days[key] + ' ') + slots[j].from };
        }
      }
    }
    return null;
  }

  // 'YYYY-MM-DD' + n days, in UTC so no local timezone can shift the date.
  function addDays(iso, n) {
    var p = String(iso).split('-');
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  // "11:00 – 23:00", or "11:00 – 14:30 & 18:00 – 23:00" across an afternoon
  // break. One function, so the pickup row and the delivery row are formatted
  // by the same rule and can be compared as strings to see if they differ.
  function spanOf(wins) {
    return wins.map(function (w) { return w.from + ' – ' + w.to; }).join(' & ');
  }

  function line(label, wins) {
    return '<span class="hslot">' +
      (label ? '<span class="hslot-label">' + label + '</span>' : '') +
      '<span class="hslot-time">' + spanOf(wins) + '</span></span>';
  }

  function renderHours() {
    var host = document.getElementById('hoursTable');
    if (!host) return;

    var L = t();
    var now = berlinNow();
    var html = '';

    DAY_KEYS.forEach(function (key) {
      var slots = slotsFor(key);
      var deliver = deliverySlotsFor(key);
      var isToday = now && now.day === key;
      var cells;

      if (!slots.length) {
        cells = '<span class="hclosed">' + L.closed + '</span>';
      } else {
        /* Labelled by SERVICE, and only when the two differ. A day whose driver
           is out for the whole opening has nothing to tell apart, so it gets
           one unlabelled range — a lone "Abholung" would raise the question of
           when delivery runs and then not answer it. */
        var split = spanOf(deliver) !== spanOf(slots);
        cells = '<span class="hslots">' + (split
          ? line(L.pickupLabel, slots) + (deliver.length ? line(L.deliveryLabel, deliver) : '')
          : line('', slots)) + '</span>';
      }

      html += '<div class="hrow' + (isToday ? ' today' : '') + '">' +
        '<span class="day">' + L.days[key] + (isToday ? ' <em>· ' + L.today + '</em>' : '') + '</span>' +
        cells + '</div>';
    });

    host.innerHTML = html;
    renderStatus(now);
    renderExtensionNote();
    updateSchemaHours();
  }

  /* Said beneath the hours, never inside them. The rows and the structured
     data state what happens every week; this states what is true tonight. */
  function renderExtensionNote() {
    var host = document.querySelector('.hours-extended');
    if (!host) return;
    var ext = extensionWindow();
    host.textContent = ext ? fill(t().openLater, { until: ext.untilLabel }) : '';
    host.hidden = !ext;

    renderDeliveryToday();
  }

  /* What is true today about the driver, printed with the OPEN/CLOSED badge
     rather than under the table. The badge cannot say this itself — a day
     nobody is driving is still a day we are open — and it is the line a guest
     reads before deciding to order, so a restriction that lives four lines
     below it is read after the delivery button has already been tapped.

     Silent when today's shift is the standing one: a note repeating the rule
     printed under the table reads as a contradiction the guest has to resolve.

     The restrictive case is marked so it can carry the weight of the badge
     beside it. The other two ADD a service and are said quietly; this one
     takes one away, and is the only line on the page that says so. */
  function renderDeliveryToday() {
    var host = document.querySelector('.hours-today');
    if (!host) return;
    var today = deliveryShiftToday();
    var L = t();
    var say = '';
    var limited = false;
    if (today && today.from !== deliveryFrom()) {
      // Three answers, three sentences. `null` first: it is the only one that
      // takes something away, and reading it as falsy would print "we deliver
      // all day" on the day there is nobody to drive.
      if (today.from === null) { say = L.deliveryTodayNone; limited = true; }
      else if (today.from) say = fill(L.deliveryToday, { from: today.from });
      else say = L.deliveryTodayAll;
    }
    host.className = 'hours-today' + (limited ? ' is-limited' : '');
    host.textContent = say;
    host.hidden = !say;
  }

  function renderStatus(now) {
    var host = document.getElementById('hoursStatus');
    if (!host) return;
    if (!now) { host.innerHTML = ''; return; }

    var L = t();
    /* Asked through slotAt so the badge agrees with the basket. Reading
       slotsFor() directly left the two able to disagree: on a night the
       restaurant had extended, the page said "closed" while the send button
       took the order. A badge that contradicts the button is worse than no
       badge — it is the one thing on the page a guest checks before ordering. */
    var open = slotAt(now.iso, now.minutes);
    if (open && now.minutes >= hhmm(open.to)) open = null;

    /* The till outranks the door, in both directions. A badge reading "open
       now" above a send button that refuses is the contradiction the comment
       above calls worse than no badge — and during a holiday the alternative
       branch is worse still, because "opens again Wednesday 11:00" names a day
       the restaurant is away. When ordering is off the badge says so and stops;
       when we are back is the next line down, in a whole sentence. */
    if (!orderingOpen()) {
      host.className = 'hours-status is-closed';
      host.innerHTML = '<span class="hours-dot"></span>' + L.ordersOffShort;
      return;
    }

    if (open) {
      host.className = 'hours-status is-open';
      host.innerHTML = '<span class="hours-dot"></span>' + L.openNow +
        ' <span class="hours-status-sub">· ' + L.until + ' ' + open.to + '</span>';
      return;
    }

    // Next window: the rest of today first, then the following days.
    var next = null;
    for (var i = 0; i < 8 && !next; i++) {
      var key = DAY_KEYS[(DAY_KEYS.indexOf(now.day) + i) % 7];
      var slots = slotsFor(key);
      for (var j = 0; j < slots.length; j++) {
        if (i > 0 || hhmm(slots[j].from) > now.minutes) {
          next = { day: key, slot: slots[j], sameDay: i === 0 };
          break;
        }
      }
    }

    host.className = 'hours-status is-closed';
    host.innerHTML = '<span class="hours-dot"></span>' + L.closedNow +
      (next ? ' <span class="hours-status-sub">· ' + L.opensAgain + ' ' +
        (next.sameDay ? '' : L.days[next.day] + ' ') + next.slot.from + '</span>' : '');
  }

  // Keep schema.org in step with the page. Google renders this page, so the
  // rewritten JSON-LD is what gets indexed; the static block in the HTML stays
  // as a valid fallback for crawlers that do not execute scripts.
  var schemaRating = null;

  function updateSchemaHours() {
    var node = document.getElementById('restaurantSchema');
    if (!node) return;
    try {
      var data = JSON.parse(node.textContent);

      var spec = [];
      DAY_KEYS.forEach(function (key) {
        slotsFor(key).forEach(function (s) {
          spec.push({
            '@type': 'OpeningHoursSpecification',
            dayOfWeek: SCHEMA_DAY[key],
            opens: s.from,
            closes: s.to
          });
        });
      });
      if (spec.length) data.openingHoursSpecification = spec;

      // Every town we deliver to, as a named place rather than a bare string.
      var cities = pickupOnly() ? ['Hockenheim'] : areaServedCities();
      if (cities.length) data.areaServed = cities;

      // The menu, read from the page so it cannot drift from what guests see.
      var menu = buildMenuSchema();
      if (menu) data.hasMenu = menu;

      // Payment methods from config rather than from this file's own literal:
      // PayPal must not appear here before it appears in the basket.
      var accepted = paymentAccepted();
      if (accepted) data.paymentAccepted = accepted;

      // Only ever the real Google figures, and only while they are on screen.
      if (schemaRating && schemaRating.count > 0) {
        data.aggregateRating = {
          '@type': 'AggregateRating',
          ratingValue: schemaRating.value,
          reviewCount: schemaRating.count,
          bestRating: 5,
          worstRating: 1
        };
      } else {
        delete data.aggregateRating;
      }

      node.textContent = JSON.stringify(data, null, 2);
    } catch (e) { /* malformed JSON-LD — leave the original untouched */ }
  }

  // How a delivery row is named in the public list. A postcode that is several
  // towns names all of them (68723 is Oftersheim, Plankstadt and Schwetzingen,
  // and the sheet's label names only two); a one-town postcode keeps its label,
  // which may carry the district ("Heidelberg (Altstadt)").
  function areaName(row) {
    var towns = row[5] || [];
    return towns.length > 1 ? towns.join(' / ') : String(row[1]);
  }

  // The delivery towns, derived once from the zone list and shared by both
  // structured-data blocks: the Restaurant on the ordering page and the
  // catering Service on /firmencatering. Two derivations would be two chances
  // for the site to name different towns in different places.
  // The towns are the directory's own (row[5], PO-15), so a postcode that is
  // three towns names all three and no district label ("Heidelberg (Altstadt)")
  // reaches schema.org, which wants the town, not our delivery bookkeeping.
  function areaServedCities() {
    var zones = (CFG.delivery && CFG.delivery.zones) || [];
    var seen = {};
    return zones.reduce(function (all, row) {
      return all.concat(row[5] || []);
    }, []).filter(function (city) {
      if (seen[city]) return false;
      seen[city] = true;
      return true;
    }).map(function (city) {
      return { '@type': 'City', name: city };
    });
  }

  /* What a dish really costs, for search engines: one price where there is one, and where the
     guest chooses, every make-up at exactly what it comes to, named as printed. Never a "from"
     figure for the dish as a whole, and never the base alone while something is added to it.
     More make-ups than anybody would read are not listed at all: nothing is better than a part,
     and working them out would hold up the page. */
  var MOST_OFFERS = 60;
  function offersOf(node, price) {
    var own = price ? Math.round(parseFloat(price) * 100) : 0;
    var groups = [].map.call(node.querySelectorAll('.mchoices[data-group]'), function (g) {
      return [].map.call(g.querySelectorAll('.mchoice[data-option]'), function (o) {
        var label = o.querySelector('.mchoice-name');
        var cents = Math.round(parseFloat(o.getAttribute('data-price')) * 100);
        return { name: label ? label.textContent.trim() : o.getAttribute('data-option'), cents: cents > 0 ? cents : 0 };
      });
    });
    var offer = function (cents, name) {
      var one = { '@type': 'Offer', price: (cents / 100).toFixed(2), priceCurrency: 'EUR' };
      if (name) one.name = name;
      return one;
    };
    var same = groups.every(function (g) { return g.every(function (o) { return !o.cents; }); });
    if (same) return own > 0 ? offer(own) : null;
    if (groups.reduce(function (n, g) { return n * g.length; }, 1) > MOST_OFFERS) return null;
    var combos = [{ names: [], cents: own }];
    groups.forEach(function (g) {
      combos = [].concat.apply([], g.map(function (o) {
        return combos.map(function (c) { return { names: c.names.concat(o.name), cents: c.cents + o.cents }; });
      }));
    });
    combos = combos.filter(function (c) { return c.cents > 0; });
    return combos.length ? combos.map(function (c) { return offer(c.cents, c.names.join(', ')); }) : null;
  }

  function buildMenuSchema() {
    var heads = document.querySelectorAll('.menu-section .cat-head');
    if (!heads.length) return null;

    var sections = [];
    [].forEach.call(heads, function (head) {
      var name = head.querySelector('.cat-name');
      var dishes = [];
      var node = head.nextElementSibling;
      while (node && !node.classList.contains('cat-head')) {
        if (node.classList.contains('mitem')) {
          var title = node.querySelector('.mname');
          var price = node.getAttribute('data-price');
          if (title) {
            var dish = { '@type': 'MenuItem', name: title.textContent.trim() };
            var desc = node.querySelector('.mdesc');
            if (desc) dish.description = desc.textContent.trim();
            var offers = offersOf(node, price);
            if (offers) dish.offers = offers;
            var tag = node.querySelector('.tag');
            if (tag) dish.suitableForDiet = /vegan/i.test(tag.textContent)
              ? 'https://schema.org/VeganDiet'
              : 'https://schema.org/VegetarianDiet';
            dishes.push(dish);
          }
        }
        node = node.nextElementSibling;
      }
      if (name && dishes.length) {
        sections.push({
          '@type': 'MenuSection',
          name: name.textContent.trim(),
          hasMenuItem: dishes
        });
      }
    });

    if (!sections.length) return null;
    return {
      '@type': 'Menu',
      name: { de: 'Speisekarte', en: 'Menu', ar: 'المنيو' }[lang()],
      url: 'https://kairo1980.de/#speisekarte',
      hasMenuSection: sections
    };
  }

  /* --- the corporate catering page ----------------------------------------
     /firmencatering is one business doing one named thing, so its Service node
     points at the Restaurant by @id instead of describing a second company at
     the same address — which is how a single restaurant ends up looking like
     two to a search engine.

     Everything the node says is read back off the page that carries it: the
     name and description from the heading and lead a visitor reads, the towns
     from the same zone list the basket prices with, the formats from the cards
     that describe them. Nothing is asserted that the page does not state — an
     offer invented in markup is the same violation as a rating nobody left.
  ------------------------------------------------------------------------- */
  function updateServiceSchema() {
    var node = document.getElementById('serviceSchema');
    if (!node) return;
    try {
      var data = JSON.parse(node.textContent);

      var name = document.getElementById('serviceName');
      var lead = document.getElementById('serviceDescription');
      if (name) data.name = flatten(name.textContent);
      if (lead) data.description = flatten(lead.textContent);
      data.inLanguage = lang();

      var cities = pickupOnly() ? ['Hockenheim'] : areaServedCities();
      if (cities.length) data.areaServed = cities;

      // Only the formats the page actually describes, in the words it uses.
      // Deliberately without prices: a corporate order is quoted per order, and
      // the page states no figure for one.
      var offers = [];
      [].forEach.call(document.querySelectorAll('.service-format'), function (el) {
        var title = el.querySelector('.service-format-name');
        if (!title) return;
        var offered = { '@type': 'Service', name: flatten(title.textContent) };
        var text = el.querySelector('.service-format-text');
        if (text) offered.description = flatten(text.textContent);
        offers.push({ '@type': 'Offer', itemOffered: offered });
      });
      if (offers.length) {
        data.hasOfferCatalog = {
          '@type': 'OfferCatalog', name: data.name, itemListElement: offers
        };
      } else {
        delete data.hasOfferCatalog;
      }

      node.textContent = JSON.stringify(data, null, 2);
    } catch (e) { /* malformed JSON-LD — leave the original untouched */ }
  }

  function flatten(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  /* =========================================================================
     Basket
     ========================================================================= */

  var items = {};   // id -> { el, price, node, groups, addons, includes, contains }
  var cart = {};    // line key -> qty (see lineOf)
  var addonGroups = {};   // id -> { id, el, max, refs }

  /* --- dishes with choices -------------------------------------------------
     A basket line is named by what is in it, never by what it costs:

       hawawshy
       kairo-bowl|basis=nudeln|topping=kebda|getraenk=fritz-kola-0-33-l

     A plain dish is its own id, exactly as before. worker/pricing.js reads
     the same key against the same markup and prices it itself; this side only
     draws what the guest is about to be charged. The names are read from the
     page in the language it is showing, so the guest's WhatsApp message is in
     the guest's language.
  ------------------------------------------------------------------------- */

  function hasChoices(id) {
    var item = items[id];
    return !!(item && (item.groups.length || item.addons.length || item.includes.length));
  }

  function optionOf(dishId, optionId) {
    var item = items[dishId];
    if (!item) return null;
    for (var g = 0; g < item.groups.length; g++) {
      for (var o = 0; o < item.groups[g].options.length; o++) {
        if (item.groups[g].options[o].id === optionId) return item.groups[g].options[o];
      }
    }
    return null;
  }

  function parseKey(key) {
    if (typeof key !== 'string' || !key || key.length > 400) return null;
    var parts = key.split('|');
    if (!/^[a-z0-9-]+$/.test(parts[0])) return null;
    var picks = {};
    for (var i = 1; i < parts.length; i++) {
      var m = parts[i].match(/^([a-z0-9-]+)=([a-z0-9-]+(?:,[a-z0-9-]+)*)$/);
      if (!m || picks[m[1]]) return null;
      picks[m[1]] = m[2].split(',');
    }
    return { dish: parts[0], picks: picks };
  }

  function textOf(node) {
    return node ? node.textContent.trim() : '';
  }

  /* What a key means today: its price, its name in the page's language, and
     every id whose running out takes it off the table. Null for a key that
     no longer describes anything on this menu — a dish taken off it, an
     option renamed — which the basket then drops rather than guesses at. */
  function lineOf(key) {
    var p = parseKey(key);
    var item = p && items[p.dish];
    if (!item) return null;
    var unit = item.price || 0;
    var own = [], extras = [], parts = withParts(p.dish);
    var used = {};
    var i, j, chosen;

    for (i = 0; i < item.groups.length; i++) {
      var group = item.groups[i];
      chosen = p.picks[group.id] || [];
      used[group.id] = true;
      if (chosen.length !== 1) return null;
      var opt = optionOf(p.dish, chosen[0]);
      if (!opt || group.options.indexOf(opt) < 0) return null;
      unit += opt.price;
      own.push(textOf(opt.node));
      parts.push(p.dish + ':' + opt.id);
    }

    var refs = function (ids, included) {
      for (i = 0; i < ids.length; i++) {
        var addon = addonGroups[ids[i]];
        chosen = p.picks[ids[i]] || [];
        used[ids[i]] = true;
        if (!addon) return false;
        if (included ? chosen.length !== 1 : chosen.length > addon.max) return false;
        for (j = 0; j < chosen.length; j++) {
          var ref = chosen[j];
          if (addon.refs.indexOf(ref) < 0 || !items[ref] || chosen.indexOf(ref) !== j || ref === p.dish) return false;
          if (!included) unit += items[ref].price;
          (included ? own : extras).push(itemName(ref));
          parts = parts.concat(withParts(ref));
        }
      }
      return true;
    };
    if (!refs(item.includes, true) || !refs(item.addons, false)) return null;
    for (var g in p.picks) if (!used[g]) return null;
    if (!(unit > 0)) return null;

    return {
      dish: p.dish,
      unit: unit,
      parts: parts,
      // For the basket, in pieces: the dish, what it was made with, and what
      // was added. Run together they wrapped a bowl over four lines beside
      // the stepper; `name` stays the one line the chat and the till read.
      title: itemName(p.dish),
      own: own,
      extras: extras,
      name: itemName(p.dish) +
        (own.length ? ' (' + own.join(', ') + ')' : '') +
        extras.map(function (n) { return ' + ' + n; }).join('')
    };
  }

  // A line is gone when anything in it is: the dish, a topping, a drink.
  function lineSoldOut(key) {
    var line = lineOf(key);
    return !!line && line.parts.some(soldOut);
  }

  /* Whether a dish can be ordered at all right now, in any form. A Menü goes
     with its sandwich or its fries; a bowl goes when every topping has; a
     dish whose included drink has nothing left to choose goes too. */
  function dishUnavailable(id) {
    var item = items[id];
    if (!item) return true;
    if (soldOut(id) || item.contains.some(soldOut)) return true;
    // A required choice with nothing left to choose — every option sold out,
    // or none written at all — leaves nothing that could be ordered.
    if (item.groups.some(function (g) {
      return !g.options.length ||
        g.options.every(function (o) { return soldOut(id + ':' + o.id); });
    })) return true;
    return item.includes.some(function (gid) {
      var addon = addonGroups[gid];
      return !addon || addon.refs.every(function (r) { return !items[r] || soldOut(r); });
    });
  }

  // How many of a dish are in the basket, however each one was made up.
  function countOf(id) {
    var n = 0;
    Object.keys(cart).forEach(function (key) {
      if (key === id || key.indexOf(id + '|') === 0) n += cart[key];
    });
    return n;
  }

  /* --- basket persistence -------------------------------------------------
     A basket is a short-lived intention, not a saved document. Remembering it
     forever is the behaviour a guest reads as a bug: they close the tab, come
     back next week and find an order they no longer want — priced at whatever
     the menu said back then. Remembering it for nothing is just as bad, since
     a reload, a phone call or a detour to the delivery-area list would empty
     it. So it is kept on a sliding window, set in config.js, and the clock
     restarts on every change.
  ------------------------------------------------------------------------- */

  function cartLifetimeMs() {
    var minutes = CFG.order.cartLifetimeMinutes;
    if (minutes === 0) return 0;                       // never remembered
    return (minutes > 0 ? minutes : 120) * 60000;      // unset -> 2 hours
  }

  function clearStoredCart() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) { /* private mode */ }
  }

  var offMenuDropped = false;
  var oldMenuDropped = false;

  function loadCart() {
    LEGACY_STORAGE_KEYS.forEach(function (key) {
      try { localStorage.removeItem(key); } catch (e) { /* private mode */ }
    });

    var lifetime = cartLifetimeMs();
    if (!lifetime) { clearStoredCart(); return; }

    try {
      var raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object' || !raw.items) { clearStoredCart(); return; }

      // A negative age means the device clock moved backwards; that basket is
      // no more trustworthy than an expired one.
      var age = Date.now() - raw.savedAt;
      if (!(raw.savedAt > 0) || age < 0 || age > lifetime) { clearStoredCart(); return; }

      /* Chosen from another menu: the prices may differ, and so may what is in a
         dish under the same name. It is chosen again, and the guest is told. A
         basket from before baskets named a menu is of the menu pages had then. */
      if (raw.menu ? raw.menu !== LIVE.menu : LIVE.menuSent) {
        oldMenuDropped = true;
        clearStoredCart();
        return;
      }

      Object.keys(raw.items).forEach(function (key) {
        var qty = parseInt(raw.items[key], 10);
        if (!(qty > 0)) return;
        /* A line that no longer describes anything on the menu — Kebda from
           the plate section that is gone, a Menü whose drink list changed —
           is dropped and the guest told so once, not carried to a checkout
           that would refuse the whole basket over it. */
        if (lineOf(key)) cart[key] = Math.min(qty, 99);
        else offMenuDropped = true;
      });
    } catch (e) { clearStoredCart(); }
  }

  function saveCart() {
    if (!cartLifetimeMs() || !count()) { clearStoredCart(); return; }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        savedAt: Date.now(), items: cart, menu: LIVE.menu
      }));
    } catch (e) { /* private mode */ }
  }

  /* The dish name, without the allergen letters.
     .mname carries a <sup> of allergen codes, so textContent alone yields
     "Baba Ghanougha,g,k" — which is what the kitchen would then read in the
     WhatsApp order and the guest would read in the basket. Only the text
     nodes belong to the name; the superscript is a footnote marker. */
  function itemName(id) {
    var node = items[id] && items[id].node;
    if (!node) return id;
    var name = '';
    [].forEach.call(node.childNodes, function (child) {
      if (child.nodeType === 3) name += child.nodeValue;
    });
    return (name || node.textContent).trim();
  }

  /* Where a delivery goes: chosen from the list, never typed (PO-15).
     -------------------------------------------------------------------------
     The postcode used to be free text, and the basket read "68799 Reilingen" as
     68799 while the server called it outside the area and charged no fee. Now the
     guest picks a postcode and a town from the list the fee is computed from
     (postcode.js), or says their postcode is not listed and sends an enquiry.

       pickup      -- no destination
       unselected  -- delivery, nothing chosen yet (the placeholder)
       listed      -- a postcode-and-town pair on the list: an order, priced
       enquiry     -- "not listed": a question with no agreed fee, never an order

     The select's value is the pair's id ("68723|Oftersheim"); a postcode alone
     would not do, since 68723 is three towns. */
  var PC = window.KAIRO_POSTCODE;
  var NOT_LISTED = 'not-listed';

  function destination() {
    if (form.type !== 'delivery') return { kind: 'pickup' };
    var chosen = draft.fPlz != null ? draft.fPlz : val('fPlz');
    if (chosen === NOT_LISTED) {
      var typed = String(draft.fPlzOther != null ? draft.fPlzOther : val('fPlzOther')).trim();
      return { kind: 'enquiry', postcode: /^[0-9]{5}$/.test(typed) ? typed : '' };
    }
    var id = PC.fromChoiceId(chosen);
    var pair = id && PC.pairFor(id.postcode, id.town);
    if (!pair) return { kind: 'unselected' };
    var row = pair.zone;
    return {
      kind: 'listed', postcode: pair.postcode, town: pair.town,
      zone: { plz: row[0], city: pair.town, km: row[2], minOrder: row[3], fee: row[4] }
    };
  }

  /* --- the two delivery rules ---------------------------------------------
     Both are stated once in config.js and asked here by name, so that no
     screen has to re-derive them from a threshold and a checkbox. The server
     asks the same two questions of the same config in worker/pricing.js —
     it cannot trust the browser's answer, but it must never give a different
     one.
  ------------------------------------------------------------------------- */

  // Free delivery: one threshold, every order, company or private.
  function freeDeliveryQualifies(subtotal) {
    var from = (CFG.business || {}).freeDeliveryFrom;
    return from != null && subtotal >= from;
  }

  // The minimum order value is asked of an order that has to be driven out. A
  // collected order is decided by the pickup rule alone, company or not: there
  // is no trip and no zone (23.10.2026, when company deliveries joined the rule).
  function minimumApplies(type, business) {
    var rule = (CFG.order && CFG.order.minimumOrder) || {};
    if (type !== 'delivery') return rule[type] === true;
    return business ? rule.business === true : rule.delivery === true;
  }

  /* The code for ordering during the holiday closure for after it, or null while
     there is none to give. The same rule as closureCodePercent() in
     worker/pricing.js, which has the last word. */
  function closureOffer(now) {
    var offer = CFG.order.closureCode;
    var h = CFG.holiday || {};
    var today = (now || berlinNow() || {}).iso;
    if (!offer || !today || today < offer.from || today >= offer.until) return null;
    return h.from && h.until && today >= h.from && today < h.until ? offer : null;
  }

  /* The time-limited offer while it runs, or null. The same rule as seasonPercent() in
     worker/pricing.js, which has the last word. */
  function seasonOffer(now) {
    var offer = CFG.order.seasonOffer;
    var today = (now || berlinNow() || {}).iso;
    return offer && today && today >= offer.from && today < offer.until ? offer : null;
  }

  // The code there is to give today: the closure's while it counts, else the time-limited one.
  function codeOffer() {
    return closureOffer() || seasonOffer();
  }

  // The last day the code can be used: its own last day or the closure's, whichever is first.
  function codeLastDay() {
    var ends = [(CFG.order.closureCode || {}).until, (CFG.holiday || {}).until].filter(Boolean).sort();
    return dayMonth(dayBefore(ends[0]));
  }

  // 'none' | 'unknown' | 'time' (right code, no time after the closure yet) | 'applied'
  function codeState() {
    var offer = codeOffer();
    var typed = String(draft.fCode || '').trim().toUpperCase();
    if (!offer || !typed) return 'none';
    if (typed !== offer.code) return 'unknown';
    if (offer !== closureOffer()) return 'applied';   // no time condition
    var when = requestedWhen();
    return when && when.date >= CFG.holiday.until ? 'applied' : 'time';
  }

  function totals() {
    var subtotal = 0;
    Object.keys(cart).forEach(function (key) {
      var line = lineOf(key);
      if (line) subtotal += line.unit * cart[key];
    });
    // Company + collected in person earns the better rate; everything else
    // gets the standard direct-order discount.
    // A code that counts replaces either of them.
    var code = codeState() === 'applied' ? codeOffer() : null;
    var pct = code ? code.percent : (form.business && form.type === 'pickup' &&
               CFG.order.businessPickupDiscountPercent != null)
      ? CFG.order.businessPickupDiscountPercent
      : (CFG.order.directDiscountPercent || 0);
    var discount = Math.round(subtotal * pct) / 100;

    // The delivery fee sits OUTSIDE the discount: the 10 % is a discount on
    // food, not on driving. It is waived once the food subtotal reaches the
    // threshold, for every order alike. An unknown zone charges nothing here;
    // that fee is agreed in the chat rather than guessed by the page.
    var zone = destination().zone || null;
    var qualifies = freeDeliveryQualifies(subtotal);
    var fee = (zone && !qualifies) ? zone.fee : 0;

    return {
      subtotal: subtotal,
      discount: discount,
      discountPercent: pct,
      code: code ? code.code : null,
      fee: fee,
      zone: zone,
      // Answered once, here, so the basket, the send button and the WhatsApp
      // message cannot each reach their own verdict about the same order.
      freeDelivery: qualifies,
      // The fee this postcode would have charged had the order not reached
      // the threshold — what "you have just saved" is measured against.
      feeWaived: (zone && qualifies) ? zone.fee : 0,
      minimumApplies: !!(zone && minimumApplies(form.type, form.business)),
      belowMinimum: !!(zone && minimumApplies(form.type, form.business) &&
                       subtotal < zone.minOrder),
      total: subtotal - discount + fee
    };
  }

  function count() {
    return Object.keys(cart).reduce(function (n, id) { return n + cart[id]; }, 0);
  }

  /* A basket lives for two hours and the kitchen can run out inside that. A
     guest who added Koshari before it went off must not carry it to a checkout
     that will refuse it — the server prices this order and would reject the
     whole basket, so the dish is dropped here and the guest is told which one
     and why. Silence would look like a bug in the total. */
  /* Said once, where the guest is already looking. Deliberately not an alert():
     a modal on load is the kind of thing people dismiss without reading, and
     this has to be read — the total changed. */
  function notifySoldOut(names) {
    var host = document.getElementById('cartSoldOutNote');
    if (!host) return;
    host.textContent = names
      .map(function (n) { return fill(t().soldOutRemoved, { dish: n }); })
      .concat(offMenuDropped ? [t().offMenuRemoved] : [])
      .join(' ');
    host.hidden = false;
  }

  /* A basket of another menu is gone, so there is no basket to say it in: it is
     said above the menu, where it has to be filled again. */
  function tellOldMenu() {
    if (!oldMenuDropped) return;
    var section = document.querySelector('#speisekarte .menu-section');
    if (!section) return;
    var note = document.getElementById('menuChangedNote');
    if (!note) {
      note = document.createElement('p');
      note.id = 'menuChangedNote';
      note.className = 'cart-soldout-note';
      note.setAttribute('role', 'status');
      section.insertBefore(note, section.firstChild);
    }
    note.textContent = t().basketOfOldMenu;
  }

  function dropSoldOut() {
    var dropped = [];
    Object.keys(cart).forEach(function (key) {
      if (lineSoldOut(key)) {
        dropped.push(lineOf(key).name);
        delete cart[key];
      }
    });
    if (dropped.length) saveCart();
    return dropped;
  }

  function setQty(id, qty) {
    /* The single gate. Every path that adds a dish comes through here — the
       menu "+", the basket "+", a restored basket — so a dish that has run out
       cannot be added by any of them, including a button left on screen from
       before the kitchen flipped it. */
    if (qty > 0 && (!lineOf(id) || lineSoldOut(id))) return;
    // A basket being placed is not changed until the server has answered.
    if (heldCheckout) { if (els.panel && els.panel.hidden) openPanel(); return; }
    if (qty <= 0) delete cart[id];
    else cart[id] = Math.min(qty, 99);
    saveCart();
    paint();
    bumpFab();
  }

  // The steam rises once whenever the basket changes: on a long menu the
  // button sits far from the dish that was just tapped, and a change with no
  // acknowledgement reads as a tap that did not register.
  var bumpTimer = null;
  function bumpFab() {
    if (!els.fab || els.fab.hidden) return;
    els.fab.classList.remove('is-bumped');
    void els.fab.offsetWidth;                 // restart the animation
    els.fab.classList.add('is-bumped');
    clearTimeout(bumpTimer);
    bumpTimer = setTimeout(function () {
      if (els.fab) els.fab.classList.remove('is-bumped');
    }, 1200);
  }

  /* --- menu wiring ------------------------------------------------------- */

  function words(el, attr) {
    return (el.getAttribute(attr) || '').split(/\s+/).filter(Boolean);
  }

  function collectItems() {
    [].forEach.call(document.querySelectorAll('[data-addon-group]'), function (el) {
      var refs = [].map.call(el.querySelectorAll('[data-ref]'), function (r) {
        return r.getAttribute('data-ref');
      });
      var max = parseInt(el.getAttribute('data-max'), 10);
      var id = el.getAttribute('data-addon-group');
      addonGroups[id] = { id: id, el: el, max: max > 0 ? max : refs.length, refs: refs };
    });

    [].forEach.call(document.querySelectorAll('.mitem[data-item]'), function (el) {
      var id = el.getAttribute('data-item');
      var price = parseFloat(el.getAttribute('data-price'));
      var name = el.querySelector('.mname');
      // The dish's own choices — the bowl's base and topping — written in its row.
      var groups = [].map.call(el.querySelectorAll('.mchoices[data-group]'), function (g) {
        return {
          id: g.getAttribute('data-group'),
          el: g,
          // Adds to the rest of the dish (the bowl's toppings, on its base).
          surcharge: g.hasAttribute('data-surcharge'),
          options: [].map.call(g.querySelectorAll('.mchoice[data-option]'), function (o) {
            var p = parseFloat(o.getAttribute('data-price'));
            return { id: o.getAttribute('data-option'), el: o, price: isNaN(p) ? 0 : p,
                     node: o.querySelector('.mchoice-name') };
          })
        };
      });
      var optionPriced = groups.some(function (g) {
        return g.options.some(function (o) { return o.price > 0; });
      });
      if (!id || !name || (isNaN(price) && !optionPriced)) return;
      items[id] = {
        el: el, price: isNaN(price) ? null : price, node: name, groups: groups,
        addons: words(el, 'data-addons'),
        includes: words(el, 'data-includes'),
        contains: words(el, 'data-contains')
      };

      // The buy control is injected rather than written into the markup, so a
      // new dish only needs its data attributes to become orderable.
      var priceEl = el.querySelector('.mprice');
      if (!priceEl) return;
      var buy = document.createElement('div');
      buy.className = 'mbuy';
      priceEl.parentNode.insertBefore(buy, priceEl);
      buy.appendChild(priceEl);

      var stepper = document.createElement('div');
      stepper.className = 'qty';
      stepper.setAttribute('data-for', id);
      buy.appendChild(stepper);
    });
  }

  function rowOf(id) {
    return document.querySelector('.mitem[data-item="' + id + '"]');
  }

  /* A dish and everything it is made of, all the way down: a plate made of a Menü made of a
     sandwich is also that sandwich. Read from the page, not from the basket's item list: the
     letters are drawn at boot before the basket is built, and on a page whose basket is
     switched off it is never built at all. A part that is not there stays in the list, so that
     whoever reads it finds out that something is not known. */
  function withParts(id) {
    var all = [id];
    for (var i = 0; i < all.length; i++) {
      var el = rowOf(all[i]);
      if (el) words(el, 'data-contains').forEach(function (part) { if (all.indexOf(part) < 0) all.push(part); });
    }
    return all;
  }

  /* A Menü declares no allergens of its own: it is its sandwich and its
     fries, and those rows already say what is in them. Retyping the list
     onto the Menü is how the two would one day disagree. A dish that names
     both is both. Anything still pending in a part leaves the whole pending,
     because a dish left without letters reads as "no declarable allergens" —
     the one wrong answer here.

     Worked out of what was served before anything is written, so no dish is
     told from another one's half-finished answer. */
  function composeAllergens() {
    var told = [].map.call(document.querySelectorAll('.mitem[data-contains]'), function (el) {
      var found = [];
      var pending = false;
      withParts(el.getAttribute('data-item')).forEach(function (part, i) {
        var row = rowOf(part);
        if (i === 0 && !row.hasAttribute('data-allergens')) return;   // it is its parts
        // A part that says nothing itself is its own parts, and those are in the list too.
        if (row && !row.hasAttribute('data-allergens') && words(row, 'data-contains').length) return;
        // Missing, or declaring nothing at all, is not known. Only an explicit empty one is none.
        var raw = row ? row.getAttribute('data-allergens') : null;
        if (raw == null || raw.trim() === 'pending') { pending = true; return; }
        words(row, 'data-allergens').forEach(function (a) { if (found.indexOf(a) < 0) found.push(a); });
      });
      return [el, pending ? 'pending' : found.join(' ')];
    });
    told.forEach(function (one) { one[0].setAttribute('data-allergens', one[1]); });
  }

  /* --- allergens ----------------------------------------------------------
     LMIV (EU) 1169/2011 requires the declarable allergens to be given for
     non-prepacked food, and for distance selling they must be available BEFORE
     the order is placed — not on request afterwards. So they are rendered onto
     the dish itself, where a guest reads the price.

     The declaration lives on the .mitem in index.html, exactly like the price
     and the diet tags: one place, edited by whoever edits the menu, nothing to
     keep in sync. Only the six that actually occur in these recipes have
     labels; a seventh is one word in three dictionaries.

     Where a manufacturer's declaration is not in hand the dish says so rather
     than guessing. An invented allergen line is worse than none — it is the
     one field on this site where being wrong can put somebody in hospital.
  ------------------------------------------------------------------------- */

  /* The letters are the German trade convention, and they are not arbitrary:
     a = Glutenhaltiges Getreide (bei uns: Weizen), g = Milch, h = Schalenfrüchte, k = Sesam,
     in the order LMIV Annex II lists them. Every printed menu in the country
     uses them, which is exactly why they work — a guest with an allergy knows
     to look for the legend without being told.

     Deliberately NOT behind a click. For distance selling the information has
     to be available BEFORE the order, and something a guest must first
     discover, then open, is an argument waiting to happen. Small type on the
     page satisfies the law; a popup invites a lawyer. */
  var ALLERGENS_OF = {
    a: ['gluten', 'rye', 'barley', 'oats', 'spelt', 'khorasan'],
    b: ['crustaceans'], c: ['eggs'], d: ['fish'], e: ['peanuts'], f: ['soy'], g: ['milk'],
    h: ['almonds', 'hazelnuts', 'walnuts', 'cashews', 'pecans', 'brazil_nuts', 'pistachios', 'macadamias', 'nuts'],
    i: ['celery'], j: ['mustard'], k: ['sesame'], l: ['sulphites'], m: ['lupin'], n: ['molluscs']
  };
  /* Two cereals or two nuts on one menu cannot share a letter: "h" with almonds
     and walnuts beside it in the legend says which nuts there are, not which of
     them is in this dish. So they are numbered, h1 and h2, and only then. */
  var ALLERGEN_CODE = {};
  function assignLetters() {
    var here = {};
    [].forEach.call(document.querySelectorAll('[data-allergens]'), function (el) {
      words(el, 'data-allergens').forEach(function (key) { here[key] = true; });
    });
    ALLERGEN_CODE = {};
    Object.keys(ALLERGENS_OF).forEach(function (letter) {
      var kinds = ALLERGENS_OF[letter].filter(function (key) { return here[key]; });
      kinds.forEach(function (key, i) { ALLERGEN_CODE[key] = letter + (kinds.length > 1 ? i + 1 : ''); });
    });
  }

  function renderAllergens() {
    var L = t();
    var used = {};
    var anyPending = false;
    var anyCaffeine = false;

    composeAllergens();
    assignLetters();

    function paint(mark, declared) {
      var info = allergenInfo(declared, L);
      if (info.text === '*') anyPending = true;
      info.keys.forEach(function (key) { used[key] = true; });
      mark.textContent = info.text;
      if (info.label) {
        mark.setAttribute('aria-label', info.label);
        mark.title = info.label;
      } else {
        mark.removeAttribute('aria-label');
        mark.removeAttribute('title');
      }
    }

    [].forEach.call(document.querySelectorAll('.mitem[data-item]'), function (el) {
      var name = el.querySelector('.mname');
      if (!name) return;

      var mark = name.querySelector('.mallergen-codes');
      if (!mark) {
        mark = document.createElement('sup');
        mark.className = 'mallergen-codes';
        // The letters may wrap under a long name on a narrow phone; the name
        // itself must not be split to make room for them.
        name.appendChild(document.createElement('wbr'));
        name.appendChild(mark);
      }
      paint(mark, el.getAttribute('data-allergens'));

      if (el.getAttribute('data-caffeine')) anyCaffeine = true;
      renderCaffeine(el, L);
      renderAdditives(el, L);
      renderPartNotices(el, L);
    });

    /* A dish with choices carries the letters of its base and topping
       alternatives together, which is not what the guest's own bowl contains,
       and optional extras add their own. Each option says its own, on
       the menu and in the chooser, so the guest reads what they picked before
       they order it. The mark sits beside the name, not inside it: the name is
       re-translated on a language switch, and it is what reaches the order. */
    [].forEach.call(document.querySelectorAll('.mchoice'), function (li) {
      var name = li.querySelector('.mchoice-name');
      if (!name) return;
      var mark = name.nextElementSibling;
      if (!mark || !mark.classList.contains('mallergen-codes')) {
        mark = document.createElement('sup');
        mark.className = 'mallergen-codes';
        name.parentNode.insertBefore(mark, name.nextSibling);
      }
      paint(mark, li.getAttribute('data-allergens'));
      if (li.getAttribute('data-caffeine')) anyCaffeine = true;
      noticeUnder(li, 'mchoice-notice', noticesOf(li, '', L));
    });

    renderLegend(L, used, anyPending, anyCaffeine);
  }

  /* What a declaration shows: the letters, and the words behind them for a
     screen reader or a hover. A declaration that is missing altogether is
     pending, never "none" — no letters has to be a statement, not an absence. */
  function allergenInfo(declared, L) {
    declared = declared == null ? 'pending' : String(declared).trim();
    if (declared === 'pending') return { text: '*', label: L.allergenPending, codes: [], keys: [] };
    if (!declared) return { text: '', label: '', codes: [], keys: [] };
    var keys = declared.split(/\s+/);
    var codes = keys.map(function (key) { return ALLERGEN_CODE[key]; }).filter(Boolean).sort();
    var words = keys.map(function (key) { return L.allergen[key] || key; }).join(', ');
    return { text: codes.join(','), label: L.allergenLabel + ': ' + words, codes: codes, keys: keys };
  }

  function allergenMarkHtml(declared) {
    var info = allergenInfo(declared, t());
    if (!info.text) return '';
    return ' <sup class="mallergen-codes" title="' + escapeHtml(info.label) + '" aria-label="' +
      escapeHtml(info.label) + '">' + escapeHtml(info.text) + '</sup>';
  }

  // The caffeine wording is prescribed by law and belongs on the drink itself,
  // not folded into a legend with everything else.
  function renderCaffeine(el, L) {
    if (!el.getAttribute('data-caffeine')) return;
    var host = el.querySelector('.mcaffeine');
    if (!host) {
      host = document.createElement('p');
      host.className = 'mcaffeine';
      var anchor = el.querySelector('.mtags') || el.querySelector('.mdesc') || el.querySelector('.mname');
      if (anchor && anchor.parentNode) anchor.parentNode.appendChild(host);
    }
    if (host) host.textContent = caffeineText(el, L);
  }
  // With the amount behind it in brackets, as the law has it, where it is known.
  function caffeineText(el, L) {
    var mg = el.getAttribute('data-caffeine-mg');
    return L.caffeineNotice + (mg ? ' (' + mg + ' mg/100 ml)' : '');
  }

  /* Additives are declared the same way and on the same page as the allergens
     (Merkblatt CVUA BW, Feb 2022): on the drink itself, in the prescribed words. */
  function renderAdditives(el, L) {
    var declared = (el.getAttribute('data-additives') || '').trim();
    if (!declared) return;
    var host = el.querySelector('.madditives');
    if (!host) {
      host = document.createElement('p');
      host.className = 'madditives';
      var anchor = el.querySelector('.mtags') || el.querySelector('.mdesc') || el.querySelector('.mname');
      if (anchor && anchor.parentNode) anchor.parentNode.appendChild(host);
    }
    host.textContent = additivesText(declared, L);
  }
  function additivesText(declared, L) {
    return declared.split(/\s+/).map(function (key) { return L.additive[key] || key; }).join(', ') + '.';
  }

  /* Everything that has to be said of one thing besides its allergens: its additives, its
     caffeine, what its maker warns of. `name` says what it is about, where that is not plain. */
  function noticesOf(el, name, L) {
    var out = [];
    var say = function (text) { out.push((name ? name + ': ' : '') + text); };
    if (words(el, 'data-additives').length) say(additivesText(el.getAttribute('data-additives').trim(), L));
    if (el.getAttribute('data-caffeine')) say(caffeineText(el, L));
    if (words(el, 'data-traces').length) say(tracesText(el, L));
    return out;
  }
  function tracesText(el, L) {
    return L.tracesByManufacturer + ' ' +
      words(el, 'data-traces').map(function (key) { return L.allergen[key] || key; }).join(', ') + '.';
  }
  function noticeUnder(host, cls, texts) {
    var p = host.querySelector('.' + cls);
    if (!p && !texts.length) return;
    if (!p) {
      p = document.createElement('p');
      p.className = cls;
      host.appendChild(p);
    }
    p.textContent = texts.join(' ');
  }
  // A dish made of others is told with their notices, each under the name of what it belongs to.
  function renderPartNotices(el, L) {
    var texts = [];
    withParts(el.getAttribute('data-item')).slice(1).forEach(function (part) {
      var row = rowOf(part);
      if (row) texts = texts.concat(noticesOf(row, rowName(row), L));
    });
    var name = el.querySelector('.mname');
    if (name) noticeUnder(name.parentNode, 'mparts-notice', texts);
  }
  // The name from the translation attributes: painted text carries the allergen letters by now.
  function rowName(el) {
    var name = el.querySelector('.mname') || el.querySelector('.mchoice-name');
    return name ? name.getAttribute('data-' + lang()) || name.getAttribute('data-de') || '' : '';
  }

  /* What is in THIS bowl, with this drink and these sides: the dish without its
     alternatives, then each thing that was picked. Told before it goes in the
     basket and again in it. `parts` are ids as lineOf() lists them. Where the
     dish itself says only what all its choices come to, that is what is told:
     more than there is, never less. What is known is told beside what is not. */
  function selectionHtml(parts) {
    var L = t();
    var found = {}, unknown = false, notices = [];
    var take = function (declared) {
      var info = allergenInfo(declared, L);
      if (info.text === '*') unknown = true;
      info.keys.forEach(function (key) { found[key] = true; });
    };
    parts.filter(function (ref, i) { return parts.indexOf(ref) === i; }).forEach(function (ref) {
      var colon = ref.indexOf(':');
      var el = colon > 0 ? (optionOf(ref.slice(0, colon), ref.slice(colon + 1)) || {}).el : items[ref] && items[ref].el;
      if (!el) { unknown = true; return; }
      take(el.hasAttribute('data-own-allergens') ? el.getAttribute('data-own-allergens') : el.getAttribute('data-allergens'));
      noticesOf(el, rowName(el), L).forEach(function (text) { if (notices.indexOf(text) < 0) notices.push(text); });
    });
    var names = Object.keys(ALLERGEN_CODE).filter(function (key) { return found[key]; })
      .map(function (key) { return L.allergen[key] || key; });
    return '<span class="selection-allergens">' + escapeHtml(
      (names.length ? L.selectionContains + ' ' + names.join(', ') + '.' : unknown ? '' : L.allergenNone + '.') +
      (unknown ? ' ' + L.selectionUnknown : '')).trim() + '</span>' +
      notices.map(function (text) { return '<span class="selection-notice">' + escapeHtml(text) + '</span>'; }).join('');
  }

  // Said only while it is so: no other cereal in any dish, and none a maker warns of.
  function onlyWheat() {
    return ![].some.call(document.querySelectorAll('[data-allergens], [data-traces]'), function (el) {
      return words(el, 'data-allergens').concat(words(el, 'data-traces')).some(function (key) {
        return key === 'cereals' || (key !== 'gluten' && ALLERGENS_OF.a.indexOf(key) >= 0);
      });
    });
  }

  function renderLegend(L, used, anyPending, anyCaffeine) {
    var section = document.querySelector('#speisekarte .menu-section');
    if (!section) return;
    var host = document.getElementById('allergenLegend');
    if (!host) {
      host = document.createElement('div');
      host.className = 'menu-allergen-legend';
      host.id = 'allergenLegend';
      section.appendChild(host);
    }

    /* Every letter that stands on this menu, with the one allergen it stands for. */
    var parts = Object.keys(ALLERGEN_CODE).filter(function (key) { return used[key]; }).map(function (key) {
      return '<span class="legend-item"><b>' + ALLERGEN_CODE[key] + '</b> ' +
        escapeHtml(L.allergen[key] || key) + '</span>';
    });
    if (anyPending) {
      parts.push('<span class="legend-item"><b>*</b> ' + escapeHtml(L.allergenPending) + '</span>');
    }

    host.innerHTML =
      '<h3 class="legend-title">' + escapeHtml(L.allergenLegendTitle) + '</h3>' +
      '<div class="legend-items">' + parts.join('') + '</div>' +
      tracesHtml(L) +
      '<p class="legend-note">' + escapeHtml(L.allergenLegendNote) + '</p>' +
      '<p class="legend-additives">' + escapeHtml(L.additivesNote + (onlyWheat() ? ' ' + L.onlyWheatNote : '')) + '</p>';
  }

  /* What a bought-in product's maker warns it may contain, on the product's
     own label. It is a different statement from the open-kitchen note below
     it, and a longer one, so it is said per dish, in the legend, not in the
     description. The name comes from the dish's translation attributes:
     its painted text carries the allergen letters by now. */
  function tracesHtml(L) {
    var line = function (title, el) {
      return '<p class="legend-traces">' + escapeHtml(title) + ' — ' + escapeHtml(tracesText(el, L)) + '</p>';
    };
    return [].map.call(document.querySelectorAll('.mitem[data-item]'), function (el) {
      var title = rowName(el);
      if (!title) return '';
      return withParts(el.getAttribute('data-item')).map(function (part, i) {
        var row = rowOf(part);
        if (!row || !words(row, 'data-traces').length) return '';
        return line(i ? title + ' (' + rowName(row) + ')' : title, row);
      }).concat([].map.call(el.querySelectorAll('.mchoice'), function (li) {
        return words(li, 'data-traces').length ? line(title + ' (' + rowName(li) + ')', li) : '';
      })).join('');
    }).join('');
  }

  function paintMenu() {
    var L = t();
    Object.keys(items).forEach(function (id) {
      var gone = dishUnavailable(id);
      items[id].el.classList.toggle('is-soldout', gone);
      // A topping the kitchen is out of says so on its own row, in words.
      items[id].groups.forEach(function (g) {
        g.options.forEach(function (o) {
          var off = soldOut(id + ':' + o.id);
          o.el.classList.toggle('is-soldout', off);
          var tag = o.el.querySelector('.soldout-tag');
          if (off && !tag) {
            tag = document.createElement('span');
            tag.className = 'soldout-tag';
            o.el.appendChild(tag);
          }
          if (tag) {
            tag.hidden = !off;
            tag.textContent = L.soldOut;
          }
        });
      });
      var box = items[id].el.querySelector('.qty[data-for="' + id + '"]');
      if (!box) return;

      /* A dish with choices has no "−" here: which of three differently made
         bowls would it take away? The count says how many are in, the basket
         is where one comes out, and "+" asks how the next one is wanted. */
      if (hasChoices(id)) {
        var n = countOf(id);
        if (gone && !n) {
          box.className = 'qty is-soldout';
          box.innerHTML = '<span class="soldout-tag">' + escapeHtml(L.soldOut) + '</span>';
          return;
        }
        box.className = 'qty has-choices';
        box.innerHTML =
          (n ? '<span class="qty-in">' + escapeHtml(fill(L.inBasket, { n: n })) + '</span>' : '') +
          (gone ? '' : '<button type="button" class="qty-add" data-act="choose" data-id="' + id + '" ' +
            'aria-haspopup="dialog" aria-label="' + escapeHtml(L.add + ': ' + itemName(id)) + '">+</button>');
        return;
      }

      var qty = cart[id] || 0;
      if (qty > 0) {
        box.className = 'qty has-qty';
        box.innerHTML =
          '<button type="button" class="qty-btn" data-act="dec" data-id="' + id + '" aria-label="−">−</button>' +
          '<span class="qty-num">' + qty + '</span>' +
          '<button type="button" class="qty-btn" data-act="inc" data-id="' + id + '" aria-label="+">+</button>';
      } else if (gone) {
        /* No disabled "+" here. A button that is present and refuses reads as a
           broken page; the words say what is true and there is nothing to
           press. This is the one place the site withholds an order outright —
           see the note in worker/admin/dishes.js. */
        box.className = 'qty is-soldout';
        box.innerHTML = '<span class="soldout-tag">' + escapeHtml(L.soldOut) + '</span>';
      } else {
        box.className = 'qty';
        box.innerHTML = '<button type="button" class="qty-add" data-act="inc" data-id="' + id + '" ' +
          'aria-label="' + L.add + ': ' + itemName(id) + '">+</button>';
      }
    });
  }

  /* --- the chooser -------------------------------------------------------
     How a dish with choices is put in the basket: base and topping, the drink
     a Menü includes, the extras that go with it. Built from the same markup
     the price is read from, so a topping added to the row appears here with
     no second list to edit. What is required is asked for by name when it is
     missing — the add button is never a control that silently refuses.
  ------------------------------------------------------------------------- */

  var chooser = { id: null, wrap: null, back: null, returnTo: null, qty: 1 };

  function labelOf(el) {
    return el.getAttribute('data-' + lang()) || el.getAttribute('data-de') || '';
  }

  // In the order the key is written: own choices, what is included, extras.
  function chooserSections(id) {
    var item = items[id];
    var out = item.groups.map(function (g) {
      return {
        id: g.id, kind: 'own', label: labelOf(g.el), max: 1, surcharge: g.surcharge,
        options: g.options.map(function (o) {
          return { id: o.id, name: textOf(o.node), price: o.price, off: soldOut(id + ':' + o.id),
                   allergens: o.el.getAttribute('data-allergens') };
        })
      };
    });
    function shared(gid, kind) {
      var addon = addonGroups[gid];
      if (!addon) return;
      out.push({
        id: gid, kind: kind, label: labelOf(addon.el), max: kind === 'included' ? 1 : addon.max,
        /* A sold-out drink or side is SHOWN, greyed and marked, and cannot be
           ticked — as on Lieferando: a guest looking for their Karkadeh should
           read that it is out, not wonder whether it was ever offered. Never
           the dish itself: a shared group may hold the dish it is offered on. */
        options: addon.refs.filter(function (r) { return items[r] && r !== id; }).map(function (r) {
          return { id: r, name: itemName(r), price: kind === 'included' ? 0 : items[r].price, off: soldOut(r),
                   allergens: items[r].el.getAttribute('data-allergens') };
        })
      });
    }
    item.includes.forEach(function (g) { shared(g, 'included'); });
    item.addons.forEach(function (g) { shared(g, 'extra'); });
    return out;
  }

  function chosenIn(sectionId) {
    return [].map.call(
      chooser.wrap.querySelectorAll('input[name="ch-' + sectionId + '"]:checked'),
      function (input) { return input.value; });
  }

  // One set of choices always makes one key, so a second identical bowl
  // becomes "2×" rather than a second line.
  function chooserKey() {
    var parts = [chooser.id];
    chooserSections(chooser.id).forEach(function (s) {
      var chosen = chosenIn(s.id);
      var ordered = s.options.map(function (o) { return o.id; })
        .filter(function (o) { return chosen.indexOf(o) >= 0; });
      if (ordered.length) parts.push(s.id + '=' + ordered.join(','));
    });
    return parts.join('|');
  }

  function missingChoice() {
    var sections = chooserSections(chooser.id);
    for (var i = 0; i < sections.length; i++) {
      if (sections[i].kind !== 'extra' && !chosenIn(sections[i].id).length) return sections[i];
    }
    return null;
  }

  function paintChooser() {
    if (!chooser.wrap || !chooser.id) return;
    var L = t();
    var keep = {};
    [].forEach.call(chooser.wrap.querySelectorAll('input:checked'), function (input) {
      keep[input.name + '=' + input.value] = true;
    });

    /* Laid out the way guests already know from Lieferando: the dish and its
       description on top; each group with its name, a "required" or
       "optional" badge and how many may be picked; one row per option with
       the name, the price and the control at the row's end; and at the foot
       how many, and the total for that many. */
    var desc = items[chooser.id].el.querySelector('.mdesc');
    var html =
      '<div class="chooser-head">' +
        '<div><h3 class="chooser-title" id="chooserTitle">' + escapeHtml(itemName(chooser.id)) + '</h3>' +
        (desc ? '<p class="chooser-desc">' + escapeHtml(desc.textContent.trim()) + '</p>' : '') + '</div>' +
        '<button type="button" class="cart-close" data-act="chooser-close" aria-label="' +
          escapeHtml(L.chooserClose) + '">×</button>' +
      '</div><div class="chooser-body">';

    chooserSections(chooser.id).forEach(function (s) {
      var required = s.kind !== 'extra';
      var rule = s.kind === 'extra' ? fill(L.chooserUpTo, { n: s.max })
        : s.kind === 'included' ? L.chooserRequired + ' · ' + L.chooserIncluded
        : L.chooserRequired;
      var name = 'ch-' + s.id;
      var type = required ? 'radio' : 'checkbox';
      html += '<fieldset class="chooser-group" data-section="' + escapeHtml(s.id) + '"><legend>' +
        '<span class="chooser-legend">' + escapeHtml(s.label) + '</span>' +
        '<span class="chooser-badge' + (required ? ' is-required' : '') + '">' +
          escapeHtml(required ? L.chooserMandatory : L.chooserOptional) + '</span>' +
        '<span class="chooser-rule">' + escapeHtml(rule) + '</span></legend>';
      s.options.forEach(function (o) {
        var price = !(o.price > 0) ? ''
          : (s.kind === 'extra' || s.surcharge) ? '+ ' + money(o.price)
          : money(o.price);
        if (o.off) {
          // Shown, greyed, marked — and nothing to tick. The words are the reason.
          // Same shape as its neighbours: name and price, then the words where
          // the box to tick would be — not a third line under the name.
          html += '<div class="chooser-opt is-soldout"><span class="chooser-text">' +
            '<span class="chooser-name">' + escapeHtml(o.name) + allergenMarkHtml(o.allergens) + '</span>' +
            (price ? '<span class="chooser-price">' + price + '</span>' : '') + '</span>' +
            '<span class="soldout-tag">' + escapeHtml(L.soldOut) + '</span></div>';
          return;
        }
        html += '<label class="chooser-opt"><span class="chooser-text">' +
          '<span class="chooser-name">' + escapeHtml(o.name) + allergenMarkHtml(o.allergens) + '</span>' +
          (price ? '<span class="chooser-price">' + price + '</span>' : '') + '</span>' +
          '<input type="' + type + '" name="' + escapeHtml(name) + '" value="' + escapeHtml(o.id) + '"' +
          (keep[name + '=' + o.id] ? ' checked' : '') + '></label>';
      });
      html += '</fieldset>';
    });

    html += '</div><div class="chooser-foot">' +
      '<p class="chooser-contains" id="chooserContains" aria-live="polite"></p>' +
      '<p class="chooser-hint" id="chooserHint" role="alert" hidden></p>' +
      '<div class="chooser-actions">' +
        '<span class="qty has-qty chooser-qty">' +
          '<button type="button" class="qty-btn" data-act="chooser-dec" aria-label="−">−</button>' +
          '<span class="qty-num" id="chooserQty">' + chooser.qty + '</span>' +
          '<button type="button" class="qty-btn" data-act="chooser-inc" aria-label="+">+</button>' +
        '</span>' +
        '<button type="button" class="cart-send chooser-add" data-act="chooser-add"></button>' +
      '</div></div>';
    chooser.wrap.innerHTML = html;
    updateChooser();
  }

  function updateChooser() {
    if (!chooser.id) return;
    var item = items[chooser.id];
    var total = item.price || 0;
    var parts = withParts(chooser.id);
    chooserSections(chooser.id).forEach(function (s) {
      var chosen = chosenIn(s.id);
      chosen.forEach(function (o) { parts = parts.concat(s.kind === 'own' ? [chooser.id + ':' + o] : withParts(o)); });
      s.options.forEach(function (o) { if (chosen.indexOf(o.id) >= 0) total += o.price; });
      if (s.kind !== 'extra') return;
      // "bis zu 3" is printed on the group, so the fourth box is visibly why.
      [].forEach.call(chooser.wrap.querySelectorAll('input[name="ch-' + s.id + '"]'), function (input) {
        input.disabled = !input.checked && chosen.length >= s.max;
      });
    });
    var contains = chooser.wrap.querySelector('#chooserContains');
    if (contains) contains.innerHTML = selectionHtml(parts);
    var hint = chooser.wrap.querySelector('#chooserHint');
    if (hint) hint.hidden = true;
    var count = chooser.wrap.querySelector('#chooserQty');
    if (count) count.textContent = chooser.qty;
    var add = chooser.wrap.querySelector('.chooser-add');
    if (add) add.textContent = t().chooserAdd + ' · ' + money(total * chooser.qty);
  }

  function chooserStep(delta) {
    chooser.qty = Math.min(99, Math.max(1, chooser.qty + delta));
    updateChooser();
  }

  function openChooser(id) {
    if (!items[id] || dishUnavailable(id)) return;
    if (!chooser.wrap) {
      chooser.back = document.createElement('div');
      chooser.back.className = 'chooser-backdrop';
      chooser.back.setAttribute('data-act', 'chooser-close');
      chooser.wrap = document.createElement('div');
      chooser.wrap.className = 'chooser';
      chooser.wrap.setAttribute('role', 'dialog');
      chooser.wrap.setAttribute('aria-modal', 'true');
      chooser.wrap.setAttribute('aria-labelledby', 'chooserTitle');
      chooser.wrap.hidden = chooser.back.hidden = true;
      document.body.appendChild(chooser.back);
      document.body.appendChild(chooser.wrap);
      chooser.wrap.addEventListener('change', updateChooser);
      document.addEventListener('keydown', function (e) {
        if (!chooser.id) return;
        if (e.key === 'Escape') { closeChooser(); return; }
        if (e.key !== 'Tab') return;
        var stops = chooser.wrap.querySelectorAll('button, input:not([disabled])');
        if (!stops.length) return;
        var first = stops[0], last = stops[stops.length - 1];
        if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
        else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
      });
    }
    chooser.id = id;
    chooser.returnTo = document.activeElement;
    chooser.wrap.innerHTML = '';          // a new dish starts with nothing chosen
    chooser.qty = 1;
    paintChooser();
    chooser.wrap.hidden = chooser.back.hidden = false;
    document.body.classList.add('chooser-open');
    var first = chooser.wrap.querySelector('input');
    (first || chooser.wrap.querySelector('button')).focus();
  }

  function closeChooser() {
    if (!chooser.id) return;
    chooser.id = null;
    chooser.wrap.hidden = chooser.back.hidden = true;
    document.body.classList.remove('chooser-open');
    if (chooser.returnTo && chooser.returnTo.focus) chooser.returnTo.focus();
  }

  function addFromChooser() {
    var missing = missingChoice();
    if (missing) {
      var hint = chooser.wrap.querySelector('#chooserHint');
      hint.textContent = fill(t().chooserPick, { group: missing.label });
      hint.hidden = false;
      var input = chooser.wrap.querySelector('input[name="ch-' + missing.id + '"]');
      if (input) input.focus();
      return;
    }
    var key = chooserKey();
    if (!lineOf(key)) return;
    var qty = chooser.qty;
    closeChooser();
    setQty(key, (cart[key] || 0) + qty);
  }

  /* --- panel ------------------------------------------------------------- */

  // A supermarket trolley is the wrong metaphor for a restaurant: nobody
  // wheels a trolley through a kitchen. This is a cloche — the domed cover a
  // plate travels under — drawn in the same hairline weight as the rest of the
  // page, with three wisps of steam that rise every time the basket changes.
  //
  // The dome alone read as a notification bell, which is the shape it shares.
  // What separates them is the plate: the platter runs WIDER than the dome on
  // both sides and closes underneath with a shallow curve, so the silhouette
  // is a covered dish seen from the side. A bell has neither the overhang nor
  // the base — it flares open at the bottom. The knob sits directly on the
  // dome rather than on a stem, which is the other half of the difference: a
  // bell hangs from a loop above it.
  var CART_ICON =
    '<svg class="cart-icon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">' +
      '<g fill="none" stroke="currentColor" stroke-width="1.4" ' +
         'stroke-linecap="round" stroke-linejoin="round">' +
        '<g class="cart-icon-steam">' +
          '<path d="M8.7 7.4c1-.9.3-2.1 0-2.8"/>' +
          '<path d="M12 6.6c1-.9.3-2.1 0-2.8"/>' +
          '<path d="M15.3 7.4c1-.9.3-2.1 0-2.8"/>' +
        '</g>' +
        // The lid is its own group so it can lift off the plate when a dish is
        // added. The plate below stays put, which is what makes the movement
        // read as a lid rather than as the whole icon jiggling.
        '<g class="cart-icon-lid">' +
          '<circle cx="12" cy="10.55" r="0.85"/>' +
          '<path d="M5 18.4a7 7 0 0 1 14 0"/>' +
        '</g>' +
        '<path d="M2.4 18.4h19.2"/>' +
        '<path d="M4.6 18.4c.5 1.8 3.4 2.9 7.4 2.9s6.9-1.1 7.4-2.9"/>' +
      '</g>' +
    '</svg>';

  var els = {};

  function buildPanel() {
    var wrap = document.createElement('div');
    wrap.innerHTML =
      '<button type="button" class="cart-fab" id="cartFab" hidden>' +
        '<span class="cart-fab-icon">' + CART_ICON + '</span>' +
        '<span class="cart-fab-count" id="cartFabCount">0</span>' +
        '<span class="cart-fab-total" id="cartFabTotal"></span>' +
      '</button>' +
      '<div class="cart-backdrop" id="cartBackdrop" hidden></div>' +
      '<aside class="cart-panel" id="cartPanel" role="dialog" aria-modal="true" aria-labelledby="cartHeading" hidden>' +
        '<header class="cart-head">' +
          '<h2 class="cart-heading" id="cartHeading"></h2>' +
          '<button type="button" class="cart-close" id="cartClose" aria-label="×">×</button>' +
        '</header>' +
        // Sits above the basket contents because it explains why they changed.
        '<p class="cart-soldout-note" id="cartSoldOutNote" hidden></p>' +
        '<div class="cart-body" id="cartBody"></div>' +
      '</aside>';
    while (wrap.firstChild) document.body.appendChild(wrap.firstChild);

    els.fab = document.getElementById('cartFab');
    els.fabCount = document.getElementById('cartFabCount');
    els.fabTotal = document.getElementById('cartFabTotal');
    els.backdrop = document.getElementById('cartBackdrop');
    els.panel = document.getElementById('cartPanel');
    els.heading = document.getElementById('cartHeading');
    els.body = document.getElementById('cartBody');

    // Populated up front: an empty heading would otherwise sit in the
    // document outline that crawlers and screen readers walk.
    els.heading.textContent = t().cart;

    els.fab.addEventListener('click', function () { openPanel(); });
    els.backdrop.addEventListener('click', closePanel);
    document.getElementById('cartClose').addEventListener('click', closePanel);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !els.panel.hidden) closePanel();
      trapFocus(e);
    });
  }

  var lastFocused = null;

  function openPanel() {
    // Outside opening hours "as soon as possible" is meaningless, so the panel
    // opens on the scheduling tab. Only ever pre-selected, never forced.
    if (!isOpenNow() && !draft.fDate && form.when === 'asap') form.when = 'scheduled';
    // First time the basket is opened is the right moment to find out what
    // can be paid: early enough to draw the choice, late enough that a visitor
    // who never orders never pays for the request.
    ensurePayConfig();
    lastFocused = document.activeElement;
    els.panel.hidden = false;
    els.backdrop.hidden = false;
    document.body.classList.add('cart-open');
    paintPanel();
    var first = els.panel.querySelector('input, button');
    if (first) first.focus({ preventScroll: true });
  }

  function closePanel() {
    els.panel.hidden = true;
    els.backdrop.hidden = true;
    document.body.classList.remove('cart-open');
    // Send focus back where it came from, so a keyboard user is not dropped
    // at the top of the document after closing the drawer.
    if (lastFocused && document.contains(lastFocused)) {
      lastFocused.focus({ preventScroll: true });
    }
    lastFocused = null;
  }

  // The panel is aria-modal, so focus must not escape it while it is open.
  function trapFocus(e) {
    if (e.key !== 'Tab' || els.panel.hidden) return;
    var focusable = els.panel.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled])');
    var open = [].filter.call(focusable, function (el) {
      return el.offsetParent !== null || el === document.activeElement;
    });
    if (!open.length) return;
    var first = open[0], last = open[open.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  /* The delivery postcode: one option per town of every served postcode, grouped
     by town (KBOSS DELIVERY_PRICING round 21, G-Q1), the postcode visible in every
     option, and a last choice for a postcode that is not listed (G-Q2). */
  function postcodeField(L) {
    var groups = PC.choices();
    var options = '<option value="">' + escapeHtml(L.postcodeChoose) + '</option>' +
      groups.map(function (g) {
        return '<optgroup label="' + escapeHtml(g.town) + '">' +
          g.options.map(function (o) {
            // The left-to-right mark keeps a German address in its own order on
            // the Arabic page: without it "68723 Oftersheim" reads
            // "Oftersheim 68723", the digits pushed behind the town.
            return '<option value="' + escapeHtml(o.id) + '">' +
              '\u200E' + escapeHtml(o.postcode + ' ' + o.town) + '</option>';
          }).join('') + '</optgroup>';
      }).join('') +
      '<option value="' + NOT_LISTED + '">' + escapeHtml(L.postcodeOther) + '</option>';
    return '<label class="cart-field">' +
        '<span class="cart-label">' + L.postcode + ' *</span>' +
        '<select id="fPlz" required>' + options + '</select>' +
      '</label>' +
      '<div id="fPlzOtherWrap" hidden>' +
        '<label class="cart-field">' +
          '<span class="cart-label">' + L.postcodeOtherLabel + '</span>' +
          '<input id="fPlzOther" type="text" inputmode="numeric" maxlength="5" ' +
            'autocomplete="postal-code" pattern="[0-9]{5}" placeholder="' + L.postcodePh + '">' +
        '</label>' +
      '</div>';
  }

  function field(id, label, type, placeholder, required) {
    return '<label class="cart-field">' +
      '<span class="cart-label">' + label + (required ? ' *' : '') + '</span>' +
      (type === 'textarea'
        ? '<textarea id="' + id + '" rows="2" placeholder="' + placeholder + '"></textarea>'
        : '<input id="' + id + '" type="' + type + '" placeholder="' + placeholder + '"' +
          (required ? ' required' : '') + '>') +
      '</label>';
  }

  // `when` starts as 'asap', but the panel switches it to 'scheduled' the
  // first time it opens while the kitchen is closed — a 2 a.m. "as soon as
  // possible" is never what the guest means.
  // `pay` starts at 'onsite': cash is the one method that is always possible,
  // so a guest who ignores the choice cannot end up with an order that expects
  // a payment they never made.
  var form = { type: pickupOnly() ? 'pickup' : 'delivery', business: false, when: 'asap', pay: 'onsite' };

  /* --- delivery or pickup -------------------------------------------------
     The MOMENT an order will actually be served at decides whether delivery is
     on offer, and it is compared against the delivery shift
     (config.js -> hours.deliveryFrom). Not against which window it falls in:
     an opening that runs straight through has one window covering both a time
     we can drive out at and a time we cannot.
  ----------------------------------------------------------------------- */

  // The moment this order lands at, or null when it cannot be known — a time
  // outside every window is settled in the chat, and nothing is assumed here.
  function targetMoment() {
    if (form.when === 'scheduled') {
      if (!draft.fDate || !draft.fTime) return null;
      return { iso: draft.fDate, minutes: hhmm(draft.fTime) };
    }
    // "As soon as possible" means now if we are open, and the next opening if
    // we are not — the same promise warnClosedAsap makes to the guest.
    var now = berlinNow();
    if (!now) return null;
    if (slotAt(now.iso, now.minutes)) return { iso: now.iso, minutes: now.minutes };
    var next = nextOpening();
    return next ? { iso: next.iso, minutes: hhmm(next.from) } : null;
  }

  // The single exception to "validation never blocks": it withholds an OPTION,
  // never the order. Pickup at midday and delivery in the evening are both one
  // tap away, and the note under the buttons says which — nobody is left
  // guessing why the button is dim, and nobody can order a driver we cannot
  // send. Promising a lunchtime delivery we then have to cancel by phone costs
  // far more than a clearly labelled disabled button.
  function deliveryBlocked() {
    if (pickupOnly()) return true;
    var at = targetMoment();
    // A moment we cannot place is never blocked: an unknown time is settled in
    // the chat, and withholding the button on a guess is the one thing this
    // check must not do.
    if (!at) return false;
    /* Asked of the shift in force AT THAT MOMENT, not of the standing one: a
       day whose driver is out from opening has nothing to withhold, and a day
       whose driver starts late withholds it even when the week says otherwise.
       Tested by name, because null and '' are both falsy and mean opposites. */
    var from = shiftFor(at.iso, at.minutes);
    if (from === null) return true;    // no driver today — collection only
    if (!from) return false;           // a driver out for the whole opening
    return !deliversAt(at.iso, at.minutes);
  }

  function fill(template, values) {
    return String(template).replace(/\{(\w+)\}/g, function (whole, key) {
      return values[key] !== undefined ? values[key] : whole;
    });
  }

  // Structured pick-a-time control. Native date/time inputs give every phone
  // its own familiar picker for free — no library, and no free-text "asap-ish"
  // strings that have to be deciphered in the chat.
  function whenHtml() {
    var L = t();
    var now = berlinNow();
    var scheduled = form.when === 'scheduled';
    return '<fieldset class="cart-when">' +
      '<legend class="cart-label">' + L.when + '</legend>' +
      '<div class="cart-types">' +
        '<button type="button" class="cart-type' + (scheduled ? '' : ' active') +
          '" data-when="asap">' + L.asap + '</button>' +
        '<button type="button" class="cart-type' + (scheduled ? ' active' : '') +
          '" data-when="scheduled">' + L.scheduled + '</button>' +
      '</div>' +
      '<div class="cart-when-fields" id="fWhenFields"' + (scheduled ? '' : ' hidden') + '>' +
        '<label class="cart-field"><span class="cart-label">' + L.dateLabel + '</span>' +
          '<input id="fDate" type="date"' + (now ? ' min="' + now.iso + '"' : '') + '></label>' +
        '<label class="cart-field"><span class="cart-label">' + L.timeLabel + '</span>' +
          '<input id="fTime" type="time" step="300"></label>' +
      '</div>' +
      '<div class="cart-warn" id="cartWhenHint"></div>' +
      '</fieldset>';
  }

  // Everything wrong with the chosen moment, in the guest's language. Advisory.
  function whenWarnings() {
    var L = t();
    var out = [];
    var now = berlinNow();
    if (!now) return out;

    if (form.when !== 'scheduled') {
      if (!isOpenNow()) {
        var next = nextOpening();
        out.push({ kind: 'closed', text: fill(L.warnClosedAsap, { next: next ? next.label : '—' }) });
      }
      return out;
    }

    var iso = draft.fDate, time = draft.fTime;
    if (!iso || !time) return out;

    var minutes = hhmm(time);
    var target = stamp(iso, minutes);
    var current = stamp(now.iso, now.minutes);

    if (target < current) {
      out.push({ kind: 'past', text: L.warnPastTime });
      return out;
    }
    if (!openAt(iso, minutes)) {
      out.push({ kind: 'hours', text: L.warnOutsideHours });
    } else if (form.type === 'delivery' && !deliversAt(iso, minutes)) {
      // Open, but before a driver goes out. Not "we are closed" — the guest has
      // picked a time we can serve, just not in the way they asked for — so the
      // note names the alternative rather than the refusal.
      // The time named is the one that would actually work for the day the
      // guest picked — today's moved shift, or the standing one. When there is
      // no driver at all, no time works and the note says so instead of
      // sending the guest to hunt for one.
      var when = shiftFor(iso, minutes);
      out.push({ kind: 'hours', text: when === null
        ? L.cartPickupOnlyToday
        : fill(L.cartDeliveryLater, { from: when }) });
    }
    var lead = pickupOnly() ? 0 : ((CFG.business && CFG.business.leadTimeHours) || 0);
    if (form.business && lead && target - current < lead * 60) {
      out.push({ kind: 'lead', text: fill(L.warnLeadTime, { h: lead }) });
    }
    return out;
  }

  function paintWhen() {
    var host = document.getElementById('cartWhenHint');
    if (!host) return;
    var warnings = whenWarnings();
    // Its own class: this warns about the time, not about the delivery zone,
    // and reusing 'is-below-min' for "outside opening hours" made both harder
    // to read and impossible to target on their own.
    host.className = 'cart-warn' + (warnings.length ? ' is-active' : '');
    host.textContent = warnings.map(function (w) { return w.text; }).join(' ');
  }

  /* The chosen moment as the server reads it: {date, time} for a scheduled
     order, null for "as soon as possible". Never a price — only a wish. The
     payment path and the pay-on-arrival announce send exactly this, so the
     Worker applies one closure rule to both. Loop WEBSITE_ORDERING, W01-02:
     the announce used to send only the display text, so an order placed during
     a closure for after reopening reached WhatsApp but was refused for the books. */
  function requestedWhen() {
    return form.when === 'scheduled' && draft.fDate && draft.fTime
      ? { date: String(draft.fDate), time: String(draft.fTime) }
      : null;
  }

  // Human-readable version of the chosen moment, for the WhatsApp message.
  function whenText() {
    var L = t();
    if (form.when !== 'scheduled' || !draft.fDate || !draft.fTime) return L.asap;
    var p = String(draft.fDate).split('-');
    return p[2] + '.' + p[1] + '.' + p[0] + ', ' + draft.fTime;
  }

  function sumsHtml(sums) {
    var L = t();
    return '<div class="cart-sum"><span>' + L.subtotal + '</span><span>' + money(sums.subtotal) + '</span></div>' +
      (sums.discount > 0
        ? '<div class="cart-sum is-discount"><span>' + (sums.code ? L.codeLabel + ' ' + sums.code : L.discount) + ' −' + sums.discountPercent +
          ' %</span><span>−' + money(sums.discount) + '</span></div>'
        : '') +
      (form.type === 'delivery' && sums.zone
        ? '<div class="cart-sum"><span>' + L.deliveryFee + '</span><span>' + money(sums.fee) + '</span></div>'
        : '') +
      '<div class="cart-sum is-total"><span>' + (isOutsideArea() ? L.totalFoodOnly : L.total) +
        '</span><span>' + money(sums.total) + '</span></div>';
  }

  // Live feedback while the postcode is typed. Never disables the send button:
  // the guest is informed, the restaurant decides.
  // True once a full postcode has been typed that we do not deliver to. The
  // whole flow then relabels itself as an enquiry, so nobody can believe they
  // placed an order we never agreed to.
  function isOutsideArea() {
    return destination().kind === 'enquiry';
  }

  function paintSendButton() {
    var btn = document.getElementById('cartSend');
    if (!btn) return;
    var L = t();
    var outside = isOutsideArea();

    /* § 312j Abs. 3 BGB: where an electronically concluded consumer contract
       obliges payment, the button must say so unambiguously — the wording the
       statute names is "zahlungspflichtig bestellen".

       It applies to one of the two routes out of this form. Paying on arrival
       prepares a WhatsApp message and nothing more; the contract forms when we
       answer in the chat, and the button says what it does. Paying online
       moves money on this page, before anyone has confirmed anything — so
       there the obligation is entered here, and the button has to say that.

       An out-of-area enquiry has no agreed price and obliges nobody, so it
       keeps its own wording whatever was chosen. */
    var obliges = !outside && form.pay === 'online' && onlinePayEnabled();

    btn.textContent = outside ? L.sendRequest : (obliges ? L.orderLiable : L.send);
    btn.classList.toggle('is-request', outside);

    /* The button's state belongs to the one function that owns the button.
       renderOrdering() sets this too, but the panel is rebuilt on every
       repaint and on every open — and a button rebuilt after that call came
       back enabled with the notice above it still saying we are closed. One
       owner, applied wherever the button is drawn. */
    var blocked = orderingBlocksChoice();
    btn.disabled = blocked;
    var note = document.getElementById('cartOrderOff');
    if (note) {
      note.textContent = blocked ? orderingNotice() : '';
      note.hidden = !blocked;
    }
  }

  function paintZone() {
    var host = document.getElementById('cartZoneHint');
    paintSendButton();
    if (!host) return;
    var L = t();
    var sums = totals();
    var zone = sums.zone;
    var where = destination();
    var other = document.getElementById('fPlzOtherWrap');
    if (other) other.hidden = where.kind !== 'enquiry';

    if (where.kind === 'enquiry') {
      host.className = 'cart-zone is-unknown';
      host.textContent = L.postcodeEnquiry;
      return;
    }
    if (!zone) { host.className = 'cart-zone'; host.textContent = ''; return; }

    /* Free delivery is now every guest's, so this is where they find out.
       Three different things can be true and they must not be confused:
         - this postcode is free anyway (Hockenheim and its neighbours),
         - the fee has been waived because the order reached the threshold,
         - a fee applies, and it is worth saying how much is missing.
       Saying "free delivery" for the first case would promise a discount the
       guest never earned; saying nothing for the second hides one they did. */
    var from = (CFG.business || {}).freeDeliveryFrom;
    var parts = [];

    if (sums.fee > 0) {
      parts.push(fill(L.zoneFee, { city: zone.city, fee: money(sums.fee) }));
      if (from != null) {
        parts.push(fill(L.zoneToFree, { missing: money(from - sums.subtotal) }));
      }
    } else if (sums.feeWaived > 0) {
      parts.push(fill(L.zoneFreeReached, { city: zone.city, saved: money(sums.feeWaived) }));
    } else {
      parts.push(fill(L.zoneOk, { city: zone.city }));
    }

    if (sums.belowMinimum) {
      parts.push(fill(L.zoneBelowMin, {
        missing: money(zone.minOrder - sums.subtotal), city: zone.city, min: zone.minOrder
      }));
      host.className = 'cart-zone is-below-min';
    } else {
      host.className = 'cart-zone is-ok';
    }
    host.textContent = parts.join(' ');
  }

  // The code field, only while there is a code to give.
  function codeHtml() {
    return codeOffer()
      ? field('fCode', t().codeLabel, 'text', '', false) +
        '<p class="cart-code-hint" id="cartCodeHint" role="status"></p>'
      : '';
  }

  function paintCode() {
    var host = document.getElementById('cartCodeHint');
    var offer = codeOffer();
    if (!host) return;
    var L = t();
    var state = codeState();
    host.className = 'cart-code-hint is-' + state;
    var closure = closureOffer();
    host.textContent = !offer ? '' : fill(
      { none: closure ? L.codeOffer : L.seasonCodeOffer, unknown: L.codeUnknown,
        time: L.codeNeedsTime, applied: L.codeApplied }[state],
      { code: offer.code, percent: offer.percent, normal: CFG.order.directDiscountPercent,
        date: closure ? dayMonth(CFG.holiday.until) : '',
        last: closure ? codeLastDay() : dayMonth(dayBefore(offer.until)) });
  }

  function paintSums() {
    var box = document.getElementById('cartSums');
    if (box) box.innerHTML = sumsHtml(totals());
    paintCode();
    paintZone();
  }

  // A form still saying "delivery" while delivery is impossible would put the
  // wrong word in the WhatsApp message and a delivery fee in the total, so the
  // choice is corrected in one place, before anything is calculated from it.
  function syncType() {
    if (form.type === 'delivery' && deliveryBlocked()) form.type = 'pickup';
  }

  function typesHtml() {
    if (pickupOnly()) {
      form.type = "pickup";
      /* The payment choice belongs to the order, not to the delivery switch.
         This branch used to return the pickup line alone, so from the moment
         /admin set pickup-only the basket offered no way to pay online at all —
         the last online payment was 25.10.2026. Loop WEBSITE_ORDERING, D. */
      return '<p class="cart-note">' + escapeHtml(t().pickupLabel) + ' · Rostocker Straße 20a, Hockenheim</p>' +
        paymentChoiceHtml();
    }
    var L = t();
    syncType();
    var blocked = deliveryBlocked();
    // Named from the moment the order would land at, so the note tells the
    // guest the time that would actually get them a driver — or says there is
    // no time at all today, which naming one would be a lie about.
    var at = blocked ? targetMoment() : null;
    var deliversFrom = at ? shiftFor(at.iso, at.minutes) : deliveryFrom();
    var noteText = deliversFrom === null
      ? L.cartPickupOnlyToday
      : fill(L.cartDeliveryLater, { from: deliversFrom });

    return '<div class="cart-types" role="group" aria-label="' + L.type + '">' +
      '<button type="button" class="cart-type' +
        (form.type === 'delivery' ? ' active' : '') + (blocked ? ' is-off' : '') + '"' +
        (blocked ? ' disabled aria-describedby="cartTypeNote"' : '') +
        ' data-type="delivery">' + L.delivery + '</button>' +
      '<button type="button" class="cart-type' + (form.type === 'pickup' ? ' active' : '') +
        '" data-type="pickup">' + L.pickup + '</button>' +
      '</div>' +
      '<p class="cart-note is-pickup-only" id="cartTypeNote"' + (blocked ? '' : ' hidden') + '>' +
        (blocked ? escapeHtml(noteText) : '') +
      '</p>' +
      paymentChoiceHtml();
  }

  /* --- paying -------------------------------------------------------------
     The choice is made in the basket, not after it: "can I pay by card?"
     decides whether a guest orders at all, and the answer has to travel with
     the order so the kitchen knows whether to expect a PayPal payment, get the
     terminal ready, or send the driver out for cash.

     PayPal is a link to paypal.com carrying the exact amount — no card data,
     no third-party script and no cookie ever touches this site, which is what
     keeps the strict CSP and the consent-free privacy policy intact. What it
     cannot do is tell the page whether the money arrived: the amount in a
     PayPal.Me link is editable by the payer, so the total received must be
     checked in the PayPal app against the WhatsApp order before the food goes
     out. That check is the reason the confirmation screen calls the payment
     optional rather than final.
  ------------------------------------------------------------------------- */

  // There are exactly two decisions a guest can make on this website: pay now,
  // online, or pay when they get the food. Card and girocard are NOT on this
  // list — they are what the terminal in the shop accepts, not something this
  // page can offer, so they are stated as information under the buttons. A
  // button for a method the website cannot process would be a promise made by
  // the wrong party.
  function payChoosable() {
    return onlinePayEnabled();
  }

  // Only 'online' is ever stored; anything else means "in person".
  function syncPay() {
    if (form.pay === 'online' && !onlinePayEnabled()) form.pay = 'onsite';
  }

  function payChosenText() {
    var L = t();
    if (form.pay === 'online') {
      return fill(L.payOnlineHint, { total: money(totals().total) });
    }
    return payOnSiteText(form.type);
  }

  function payHtml() {
    var L = t();
    syncPay();

    // A slow or failed check is not the same as a confirmed cash-only checkout.
    if (!payChoosable()) {
      var checking = '';
      if (CFG.payment && CFG.payment.prepayOnline && !payCfg) {
        checking = '<p class="cart-note" role="status">' +
          escapeHtml(payCfgPending ? L.payConfigLoading : L.payConfigFailed) + '</p>' +
          (payCfgPending ? '' : '<button type="button" class="cart-alt" data-pay-config-retry>' +
            escapeHtml(L.payConfigRetry) + '</button>');
      }
      return '<p class="cart-pay">' + escapeHtml(payOnSiteText(form.type)) + '</p>' + checking;
    }

    var online = form.pay === 'online';
    return '<fieldset class="cart-pay-pick">' +
      '<legend class="cart-label">' + L.payMethod + '</legend>' +
      '<div class="cart-types" role="group" aria-label="' + L.payMethod + '">' +
        '<button type="button" class="cart-type' + (online ? ' active' : '') +
          '" data-pay="online">' + L.payOptionOnline + '</button>' +
        '<button type="button" class="cart-type' + (online ? '' : ' active') +
          '" data-pay="onsite">' + L.payOptionOnSite + '</button>' +
      '</div>' +
      '<p class="cart-pay">' + escapeHtml(payChosenText()) + '</p>' +
      // The one sentence a first-time guest wants before typing a card number.
      // Only shown where it is relevant, so it reads as a fact and not a slogan.
      (online ? '<p class="cart-pay-trust">' + escapeHtml(L.paySecure) + '</p>' : '') +
      '</fieldset>';
  }

  function paymentChoiceHtml() {
    return '<div id="cartPaymentChoice">' + payHtml() + '</div>';
  }

  // Repaints only the delivery/pickup control. The chosen time turns delivery
  // on and off, and a full repaint while the guest is inside the time picker
  // would take the focus with it.
  function paintTypes() {
    var box = document.getElementById('cartTypeBox');
    if (!box) return;
    box.innerHTML = typesHtml();
    var addr = document.getElementById('fAddressWrap');
    if (addr) addr.hidden = form.type !== 'delivery';
    paintSums();
  }

  /* A handover screen or a pay step is on screen: background repaints leave it. */
  function showingOutcome() {
    return !!(els.body && els.body.querySelector('.cart-sent, .cart-pay-step'));
  }

  function paintPanel() {
    if (!els.body || els.panel.hidden) return;
    if (heldCheckout) { drawHeld(); return; }
    var L = t();
    els.heading.textContent = L.cart;

    var ids = Object.keys(cart);
    if (!ids.length) {
      els.body.innerHTML = '<div class="cart-empty"><span class="cart-empty-icon">' +
        CART_ICON + '</span><p>' + L.cartEmpty + '</p><p class="cart-empty-hint">' +
        L.cartEmptyHint + '</p></div>';
      return;
    }

    syncType();
    var sums = totals();
    var lines = ids.map(function (key) {
      var line = lineOf(key);
      if (!line) return '';
      var id = escapeHtml(key);
      var detailed = line.own.length || line.extras.length;
      return '<li class="cart-line' + (detailed ? ' has-opts' : '') + '">' +
        '<span class="cart-line-name">' + escapeHtml(line.title) +
          (line.own.length ? '<span class="cart-line-opts">' + escapeHtml(line.own.join(' · ')) + '</span>' : '') +
          (line.extras.length ? '<span class="cart-line-opts">+ ' + escapeHtml(line.extras.join(' · ')) + '</span>' : '') +
          selectionHtml(line.parts) +
        '</span>' +
        '<span class="qty has-qty cart-line-qty">' +
          '<button type="button" class="qty-btn" data-act="dec" data-id="' + id + '" aria-label="−">−</button>' +
          '<span class="qty-num">' + cart[key] + '</span>' +
          '<button type="button" class="qty-btn" data-act="inc" data-id="' + id + '" aria-label="+">+</button>' +
        '</span>' +
        '<span class="cart-line-price">' + money(line.unit * cart[key]) + '</span>' +
        '</li>';
    }).join('');

    // No sentence about notice when there is none to ask for (owner, 23.10.2026).
    var leadNote = (!pickupOnly() && CFG.business && CFG.business.enabled && CFG.business.leadTimeHours > 0)
      ? '<p class="cart-note" id="cartLeadNote"' + (form.business ? '' : ' hidden') + '>' +
        L.leadTime.replace('{h}', CFG.business.leadTimeHours) + '</p>'
      : '';

    els.body.innerHTML =
      (isOpenNow() ? '' : '<p class="cart-note is-closed">' + L.closedNote + '</p>') +
      '<ul class="cart-lines">' + lines + '</ul>' +
      '<div class="cart-sums" id="cartSums">' + sumsHtml(sums) + '</div>' +
      '<div id="cartTypeBox">' + typesHtml() + '</div>' +
      '<form class="cart-form" id="cartForm" novalidate>' +
        field('fName', L.name, 'text', '', true) +
        field('fPhone', L.phone, 'tel', '', true) +
        '<div id="fAddressWrap"' + (form.type === 'delivery' ? '' : ' hidden') + '>' +
          field('fAddress', L.address, 'text', L.addressPh, true) +
          postcodeField(L) +
          '<div class="cart-zone" id="cartZoneHint"></div>' +
        '</div>' +
        whenHtml() +
        codeHtml() +
        (CFG.business && CFG.business.enabled
          ? '<label class="cart-check"><input type="checkbox" id="fBusiness"' +
            (form.business ? ' checked' : '') + '><span>' + L.isBusiness + '</span></label>' +
            '<div id="fCompanyWrap"' + (form.business ? '' : ' hidden') + '>' +
              field('fCompany', L.company, 'text', '', false) + '</div>'
          : '') +
        field('fNotes', L.notes, 'textarea', L.notesPh, false) +
        leadNote +
        // Label left empty on purpose: paintSendButton() below is the single
        // place that decides the wording, because the wording is a legal
        // statement about what pressing it does. Two places would drift.
        '<p class="order-off" id="cartOrderOff" hidden></p>' +
        '<button type="submit" class="cart-send" id="cartSend"></button>' +
        '<p class="cart-privacy">' + L.privacy + '</p>' +
      '</form>';

    restoreForm();
    paintCode();
    paintZone();
  }

  // Repainting the panel (language switch, quantity change) rebuilds its DOM,
  // so anything the guest already typed has to be carried across.
  var draft = {};
  var DRAFT_FIELDS = ['fName', 'fPhone', 'fAddress', 'fPlz', 'fPlzOther', 'fDate', 'fTime', 'fCompany', 'fNotes', 'fCode'];
  function rememberForm() {
    DRAFT_FIELDS.forEach(function (id) {
      var el = document.getElementById(id);
      if (el) draft[id] = el.value;
    });
  }
  function restoreForm() {
    if (draft.fPlz && draft.fPlz !== NOT_LISTED) {
      var id = PC.fromChoiceId(draft.fPlz);
      if (!id || !PC.pairFor(id.postcode, id.town)) draft.fPlz = '';
    }
    Object.keys(draft).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.value = draft[id];
    });
    var other = document.getElementById('fPlzOtherWrap');
    if (other) other.hidden = draft.fPlz !== NOT_LISTED;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  // The count and the total are the only text in the button, and neither says
  // what pressing it does — so the accessible name has to.
  function paint() {
    paintMenu();
    var n = count();
    if (els.fab) {
      var L = t();
      els.fab.hidden = n === 0;
      els.fabCount.textContent = n;
      els.fabTotal.textContent = money(totals().total);
      els.fab.setAttribute('aria-label', L.cartOpen + ' — ' + n + ' ' +
        (n === 1 ? L.itemsOne : L.itemsMany) + ', ' + money(totals().total));
    }
    // The panel stays open when the last line is removed — it shows the empty
    // state, which is clearer than the drawer vanishing under the guest.
    if (els.panel && !els.panel.hidden && !showingOutcome()) { rememberForm(); paintPanel(); }

    /* Last, and not only at boot. The basket's copy of the notice and the send
       button both live inside a panel that does not exist until buildPanel()
       has run and is rewritten every time the basket is repainted — so a
       renderOrdering() called once at startup dressed a page that had no
       basket in it yet, and the send button came back enabled on the next
       repaint. Found by tests/e2e/ordering-switch.spec.js, which pressed it. */
    renderOrdering();
  }

  /* --- how the guest pays -------------------------------------------------
     Two ways, and the site says both in every place it says either: online
     with PayPal while ordering, or in person on collection or delivery. Which
     methods exist in person comes from config.payment.onSite, so the FAQ, the
     basket, the confirmation screen and the methods Google indexes cannot
     drift apart — and cannot outlive a card terminal.
  ------------------------------------------------------------------------- */

  /* Online payment needs the switch in config.js AND a payment account the
     server can actually use. The second half is not knowable in the browser,
     so the server is asked when the basket is first opened. A failed request
     is not an authoritative answer: retry once, then allow another check.

     Not on page load: a visitor who reads the menu and leaves should cost one
     request for the menu and nothing else. And not the payment SDK either —
     that is fetched by pay.js only once a guest chooses to pay online, which
     is what keeps "no third-party requests on load" true. */
  var payCfg = null;
  var payCfgPending = false;

  function onlinePayEnabled() {
    return !!(payCfg && payCfg.online === true && payCfg.methods.length &&
      CFG.payment && CFG.payment.prepayOnline);
  }

  function refreshPaymentChoice() {
    // Update only the payment choice: a slow mobile connection must not
    // rebuild the form or steal the caret from a guest typing their details.
    var choice = document.getElementById('cartPaymentChoice');
    if (!choice || !els.panel || els.panel.hidden || showingOutcome()) return;
    choice.innerHTML = payHtml();
    paintSendButton();
  }

  function fetchPayConfig() {
    var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, 6000);
    return fetch('/api/payments/config', { credentials: 'same-origin', signal: controller.signal })
      .then(function (res) {
        if (!res.ok) throw new Error('payment config unavailable');
        return res.json();
      })
      .then(function (data) {
        if (!data || typeof data.online !== 'boolean' || !Array.isArray(data.methods) ||
            (data.online && !data.methods.length)) throw new Error('invalid payment config');
        return data;
      })
      .finally(function () { clearTimeout(timeout); });
  }

  function ensurePayConfig() {
    if (payCfg || payCfgPending || !(CFG.payment && CFG.payment.prepayOnline)) return;
    payCfgPending = true;
    refreshPaymentChoice();
    return fetchPayConfig()
      .catch(function () {
        return new Promise(function (resolve) { setTimeout(resolve, 750); }).then(fetchPayConfig);
      })
      .then(function (data) { payCfg = data; }, function () { /* retry remains available */ })
      .then(function () {
        payCfgPending = false;
        refreshPaymentChoice();
        if (payCfg) applyConfig();
      });
  }

  function joinList(parts) {
    if (parts.length < 2) return parts.join('');
    return parts.slice(0, -1).join(', ') + ' ' + t().or + ' ' + parts[parts.length - 1];
  }

  function onSiteMethods(type) {
    var L = t();
    var keys = ((CFG.payment && CFG.payment.onSite) || {})[type] || [];
    return keys.map(function (key) { return L.pay[key]; }).filter(Boolean);
  }

  function payOnSiteText(type) {
    var L = t();
    var list = onSiteMethods(type);
    if (!list.length) return '';
    return fill(L.payOnSite, {
      type: type === 'pickup' ? L.atPickup : L.atDelivery,
      methods: joinList(list)
    });
  }

  // Both order types plus PayPal and the invoice, for schema.org. Only ever
  // what is actually on offer: a payment method Google shows and the shop does
  // not take is a wasted trip for the guest.
  // Provider ids -> the words Google and the guest read. Apple Pay, Google Pay
  // and PayPal are brands and are the same string in all three languages; a
  // card is not a brand, so it comes from the dictionary like everything else.
  function onlineMethodLabels() {
    var L = t();
    return [
      ['applepay', 'Apple Pay'],
      ['googlepay', 'Google Pay'],
      ['card', L.pay.card],
      ['paypal', 'PayPal']
    ];
  }

  function paymentAccepted() {
    var L = t();
    var seen = {};
    var out = [];
    (pickupOnly() ? ['pickup'] : ['pickup', 'delivery']).forEach(function (type) {
      onSiteMethods(type).forEach(function (label) {
        if (!seen[label]) { seen[label] = true; out.push(label); }
      });
    });
    // Only ever what is really on offer. The online methods come from the
    // server, so a method PayPal has not enabled for this account is never
    // advertised to Google or to a guest.
    if (onlinePayEnabled()) onlineMethodLabels().forEach(function (pair) {
      if (payCfg.methods.indexOf(pair[0]) !== -1 && !seen[pair[1]]) {
        seen[pair[1]] = true;
        out.push(pair[1]);
      }
    });
    if (CFG.payment && CFG.payment.invoiceForBusiness) out.push(L.payInvoice);
    return out.join(', ');
  }

  function renderPaymentNote() {
    var text = pickupOnly() ? [payOnSiteText('pickup')] : [payOnSiteText('pickup'), payOnSiteText('delivery')];
    if (onlinePayEnabled()) text.push(t().payOnline);
    [].forEach.call(document.querySelectorAll('.payment-note'), function (el) {
      el.textContent = text.filter(Boolean).join(' ');
    });
  }

  /* --- WhatsApp handover -------------------------------------------------- */

  // What the chat is told about payment. A captured payment says so in as
  // many words, with the reference and the amount actually taken — the two
  // facts that make checking anything by hand unnecessary.
  function paymentLine(data, payment) {
    var L = t();
    if (payment && payment.status === 'captured') {
      return fill(L.mPayOnline, {
        ref: payment.reference,
        amount: money(payment.amount / 100)
      });
    }
    if (payment && payment.status === 'pending') {
      return fill(L.mPayPending, { ref: payment.reference });
    }
    return fill(L.mPayOnSite, {
      methods: joinList(onSiteMethods(data.type)),
      type: data.type === 'pickup' ? L.atPickup : L.atDelivery
    });
  }

  /* A flag the restaurant must not miss, written so nothing downstream can
     eat it. The warning sign U+26A0 was the obvious choice and the wrong one:
     wa.me redirects through api.whatsapp.com, and that redirect replaces it
     with U+FFFD — so the kitchen read "� PRE-ORDER". A check mark and an
     em dash survive the same trip; this one does not. Plain ASCII, bolded by
     WhatsApp's own asterisks, is louder anyway. */
  function warn(text) {
    return '*! ' + text + '*';
  }

  /* How much of the order goes into the message.
       'full'     every line with its price — what a normal order sends
       'compact'  every line, prices dropped; the totals still state them
       'summary'  no lines, a count instead

     Never a truncation: each is a complete, readable order. The full text
     reaches the clipboard regardless, so nothing is lost — only moved out of
     the URL and into the paste. */
  /* The order a payment was made for, from the server's own record of it, in
     the euros the page shows. Null when there is no payment or the record does
     not carry one (DP-23-02). */
  /* The payment, with the order it was made for attached, when that order's
     total is exactly the payment's own amount. Anything else is not attached:
     that payment is told by its reference and amount alone. */
  function withOrder(payment, order) {
    if (!payment || !wholeOrder(order, payment.amount)) return payment;
    return Object.assign({}, payment, { order: order });
  }

  /* pay.js's one test of a whole order (DP-24-02): sound lines, figures that add
     up to the payment's amount, and exactly the basket. Without it, nothing is
     an order the page may tell. */
  function wholeOrder(order, amount) {
    return !!(order && window.KairoPay && window.KairoPay.wholeOrder &&
              window.KairoPay.wholeOrder(order, amount));
  }

  function paidSnapshot(payment) {
    var o = payment && payment.order;
    if (!o || !wholeOrder(o, payment.amount)) return null;
    var subtotal = o.subtotal / 100;
    var discount = o.discount / 100;
    return {
      lines: o.lines,
      type: o.type,
      business: !!o.business,
      postcode: o.postcode || '',
      town: o.town || null,
      sums: {
        subtotal: subtotal,
        discount: discount,
        code: o.code || null,
        discountPercent: subtotal > 0 ? Math.round(discount * 100 / subtotal) : 0,
        fee: o.fee / 100,
        total: o.total / 100,
        zone: null,
        belowMinimum: false
      },
      count: o.lines.reduce(function (n, l) { return n + Number(l.qty || 0); }, 0)
    };
  }

  function buildMessage(data, payment, density) {
    var L = t();
    var mode = density || 'full';
    /* A paid order is told as it was paid for: its dishes, its figures, its type
       and its destination, whatever the menu, the basket, the list or the
       service mode say now. Only who and when come from the form. */
    var paid = paidSnapshot(payment);
    if (paid) {
      data = Object.assign({}, data, { type: paid.type, business: paid.business,
                                        plz: paid.postcode, town: paid.town });
    }
    var sums = paid ? paid.sums : totals();
    var outside = paid ? false : isOutsideArea();
    var out = ['*' + (outside ? L.msgTitleRequest : L.msgTitle) + '*'];

    if (data.business) out.push('*' + L.msgBusiness + '*');
    out.push('');

    if (mode === 'summary') {
      out.push(fill(L.mItemCount, { n: paid ? paid.count : count() }));
      out.push(L.mListFollows);
    } else if (paid) {
      paid.lines.forEach(function (line) {
        out.push(line.qty + '× ' + line.name +
          (mode === 'compact' ? '' : ' — ' + money(line.amount / 100)));
      });
    } else {
      Object.keys(cart).forEach(function (key) {
        var line = lineOf(key);
        if (!line) return;
        out.push(cart[key] + '× ' + line.name +
          (mode === 'compact' ? '' : ' — ' + money(line.unit * cart[key])));
      });
    }

    out.push('');
    out.push(L.mSubtotal + ': ' + money(sums.subtotal));
    if (sums.discount > 0) {
      out.push(L.mDiscount + (sums.code ? ' (' + sums.code + ')' : '') + ' ' + sums.discountPercent + ' %: −' + money(sums.discount));
    }
    if (data.type === 'delivery' && (paid || sums.zone)) {
      out.push(L.deliveryFee + ': ' + (sums.fee > 0 ? money(sums.fee) : money(0)));
    }
    // An enquiry has no agreed delivery price: its sum is the food alone.
    out.push('*' + (outside ? L.totalFoodOnly : L.mTotal) + ': ' + money(sums.total) + '*');
    out.push('');
    out.push(L.mType + ': ' + (data.type === 'delivery' ? L.delivery : L.pickup));
    // Whoever answers the chat has to know whether the money is already in —
    // and if so, under which reference — or whether to take the terminal to
    // the counter or send the driver out for cash.
    // An enquiry is not an order: nothing is to be paid, so no way to pay is named.
    if (!outside) out.push(L.mPayment + ': ' + paymentLine(data, payment));
    out.push(L.mName + ': ' + data.name);
    out.push(L.mPhone + ': ' + data.phone);
    if (data.type === 'delivery') {
      out.push(L.mAddress + ': ' + data.address + ', ' + data.plz +
        (data.town ? ' ' + data.town : ''));

      // Flags the restaurant acts on. Neither one blocked the guest, and the
      // minimum is only ever raised with someone it is actually asked of —
      // a company order or a collected one must not arrive flagged for it.
      if (!paid && !sums.zone) out.push(warn(L.mOutsideArea));
      else if (!paid && sums.belowMinimum) {
        out.push(warn(fill(L.mUnderMin, { min: sums.zone.minOrder })));
      }
    }
    out.push(L.mTime + ': ' + data.time);
    if (data.company) out.push(L.mCompany + ': ' + data.company);
    if (data.notes) out.push(L.mNotes + ': ' + data.notes);
    if (!pickupOnly() && data.business && CFG.business && CFG.business.leadTimeHours > 0) {
      out.push(L.mLead + ': ≥ ' + CFG.business.leadTimeHours + ' ' + L.mHours);
    }

    // Anything the guest was warned about is repeated here, so the same facts
    // reach whoever answers the chat.
    whenWarnings().forEach(function (warning) {
      if (warning.kind === 'hours' || warning.kind === 'past') out.push(warn(L.mCheckTime));
      if (warning.kind === 'lead') {
        out.push(warn(fill(L.mCheckLead, { h: CFG.business.leadTimeHours })));
      }
    });
    if (!isOpenNow()) out.push(warn(L.mPreorder));

    return out.join('\n');
  }

  /* --- when WhatsApp is not on this device ---------------------------------
     On a phone the handover is one tap. On a desktop it opens WhatsApp Web,
     and a guest whose phone is not linked to that browser meets a login screen
     with their order nowhere in sight — a basket built and then a dead end.

     So the confirmation screen carries a way out, collapsed until it is
     needed: a QR code that opens the same prepared message on the phone, the
     order text on the clipboard, a phone number, and SMS. Deliberately NOT
     e-mail: an order is only ordered once it has been read, and this
     restaurant answers its phone, not its inbox.

     The QR is generated on the spot, and qr.js is fetched only when somebody
     actually opens the panel — nobody pays for it on the way in.
  ------------------------------------------------------------------------- */

  var lastOrder = null;      // { url, text } of the message just handed over

  function loadQr(done) {
    if (window.KairoQR) { done(true); return; }
    var script = document.createElement('script');
    script.src = 'qr.js';
    script.onload = function () { done(!!window.KairoQR); };
    script.onerror = function () { done(false); };
    document.head.appendChild(script);
  }

  function fallbackHtml() {
    var L = t();
    if (!lastOrder) return '';
    var sms = 'sms:' + CFG.whatsapp.number.replace(/^/, '+') +
      '?body=' + encodeURIComponent(lastOrder.text);
    return '<details class="cart-fallback" id="cartFallback"' +
      (lastOrder.shortened ? ' open' : '') + '>' +
      '<summary>' + escapeHtml(L.noWhatsapp) + '</summary>' +
      '<div class="cart-fallback-body">' +
        '<div class="cart-qr" id="cartQr"></div>' +
        '<p class="cart-qr-hint" id="cartQrHint"></p>' +
        '<div class="cart-fallback-actions">' +
          '<button type="button" class="cart-alt" id="cartCopy">' + escapeHtml(L.copyOrder) + '</button>' +
          '<a class="cart-alt" href="tel:+' + escapeHtml(CFG.whatsapp.number) + '">' + escapeHtml(L.callUs) + '</a>' +
          '<a class="cart-alt" href="' + escapeHtml(sms) + '">' + escapeHtml(L.smsUs) + '</a>' +
          '<a class="cart-alt" href="' + escapeHtml(lastOrder.url) + '" target="_blank" rel="noopener">' +
            escapeHtml(L.openAgain) + '</a>' +
        '</div>' +
      '</div>' +
      '</details>';
  }

  // A QR carrying a whole order can run to a thousand bytes; past a point the
  // modules get too fine to scan off a screen. So the code carries the full
  // message while it comfortably fits, and falls back to the bare chat link —
  // with the copy button doing the rest — when it does not.
  var QR_TEXT_LIMIT = 900;

  function paintQr() {
    var host = document.getElementById('cartQr');
    var hint = document.getElementById('cartQrHint');
    if (!host || !lastOrder || host.getAttribute('data-done')) return;
    host.setAttribute('data-done', '1');
    var L = t();
    var full = lastOrder.url.length <= QR_TEXT_LIMIT;
    var payload = full ? lastOrder.url : 'https://wa.me/' + CFG.whatsapp.number;
    loadQr(function (ready) {
      if (!ready) { host.remove(); return; }
      var svg = window.KairoQR.svg(payload, { width: 232 });
      if (!svg) { host.remove(); return; }
      host.innerHTML = svg;
      var node = host.querySelector('svg');
      if (node) node.setAttribute('aria-label', L.qrAlt);
      if (hint) hint.textContent = full ? L.qrHint : L.qrHintLong;
    });
  }

  function copyOrder(btn) {
    if (!lastOrder) return;
    var L = t();
    var done = function () {
      btn.textContent = L.copied;
      btn.classList.add('is-done');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(lastOrder.text).then(done, function () { legacyCopy(done); });
    } else {
      legacyCopy(done);
    }
  }

  // execCommand is deprecated but still the only path on an insecure origin or
  // an older iOS Safari, and a copy button that silently does nothing is worse.
  function legacyCopy(done) {
    var area = document.createElement('textarea');
    area.value = lastOrder.text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); done(); } catch (e) { /* nothing to do */ }
    document.body.removeChild(area);
  }

  /* --- placing the order --------------------------------------------------
     Two routes out of the form, and which one is taken decides what the
     restaurant reads in the chat.

     Paying in person is unchanged: hand the message to WhatsApp and be done.

     Paying online takes payment FIRST and hands over afterwards, so the order
     arrives already marked paid, with its reference — nobody has to check an
     app against a chat, which is the manual reconciliation this exists to
     remove. It is also the better order on a phone: sending the message first
     switches apps and leaves the payment behind in a tab the guest may never
     come back to.

     What it must never do is lose an order. Every failure path below ends with
     the same escape — send the order anyway and pay on arrival — because a
     guest whose card was declined still wants dinner.
  ------------------------------------------------------------------------- */

  /* The checkout on screen: { data, outside, token, order?, paymentId? }. The
     guest's details belong to THIS checkout, and to the payment started from
     it (paymentId, set the moment the server creates it); they are never lent
     to any other payment (DP-25-02). */
  var pending = null;
  var checkouts = 0;

  function submitOrder(e) {
    e.preventDefault();

    /* An order whose outcome is not known yet holds every send: it is asked
       again, never sent a second time beside itself (Agreed 6). */
    var held = readCheckout();
    if (held) { sendCheckout(held, null); return; }

    /* Refused only for a moment we have already said we cannot cook in. A
       time chosen after we reopen is an ordinary order and goes through. */
    if (orderingBlocksChoice()) { renderOrdering(); paintWhen(); return; }

    syncType();
    syncPay();

    var data = {
      type: form.type,
      pay: form.pay,
      business: !!document.getElementById('fBusiness') && document.getElementById('fBusiness').checked,
      name: val('fName'), phone: val('fPhone'), address: val('fAddress'),
      plz: '', town: null, time: whenText(), when: requestedWhen(),
      code: totals().code,
      company: val('fCompany'), notes: val('fNotes')
    };
    var where = destination();
    if (where.kind === 'listed' || where.kind === 'enquiry') {
      data.plz = where.postcode;
      data.town = where.town || null;
    }

    var required = ['fName', 'fPhone'];
    if (data.type === 'delivery') {
      required.push('fAddress', 'fPlz');
      if (where.kind === 'enquiry') required.push('fPlzOther');
    }
    var bad = null;
    required.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      var empty = !el.value.trim() ||
        (id === 'fPlzOther' && !/^[0-9]{5}$/.test(el.value.trim()));
      el.classList.toggle('is-invalid', empty);
      if (empty && !bad) bad = el;
    });
    if (bad) { bad.focus(); return; }

    var outside = isOutsideArea();

    /* Nothing leaves while this device holds a payment nobody has settled, by
       either road: paying online again, or sending the same dinner to be paid
       on arrival (DP-25-02). The checkout is made only once that is clear. */
    beforeNewOrder(function () {
      pending = { data: data, outside: outside, token: ++checkouts };
      // An out-of-area enquiry has no agreed price yet, so there is nothing to
      // pay for and the payment step is skipped entirely.
      if (data.pay === 'online' && !outside && onlinePayEnabled()) {
        showPaymentStep();
        return;
      }
      handOver(null);
    });
  }

  /* --- the payment step ---------------------------------------------------- */

  function payScreen(body) {
    els.body.innerHTML = '<div class="cart-pay-step">' + body + '</div>';
  }

  function loadPay(done) {
    if (window.KairoPay) { done(true); return; }
    var script = document.createElement('script');
    script.src = 'pay.js?v=menu-1';
    script.onload = function () { done(!!window.KairoPay); };
    script.onerror = function () { done(false); };
    document.head.appendChild(script);
  }

  function showPaymentStep() {
    var L = t();
    var total = totals().total;
    /* What the guest is about to pay for, frozen as it is shown: the basket, the
       type, the company flag, the destination and the total. The payment is
       created for exactly this, and the handover after it names exactly this,
       never the live basket (DP-22-03). */
    pending.order = {
      items: cloneCart(),
      type: pending.data.type,
      business: !!pending.data.business,
      postcode: pending.data.plz,
      town: pending.data.town || null,
      time: pending.data.time,
      when: pending.data.when || null,
      // The menu it was chosen from (worker/pricing.js refuses any other).
      menu: LIVE.menu,
      code: pending.data.code || undefined
    };
    /* And what it costs, line by line, in cents, exactly as shown. The server
       starts the payment only for this total (G5), so these figures ARE what is
       paid: the message after paying, and after a reload, is told from them and
       never from the menu or the basket as they are by then (DP-23-02). The
       server's payment status deliberately discloses no basket. */
    var shown = totals();
    pending.order.lines = Object.keys(pending.order.items).map(function (key) {
      var line = lineOf(key);
      var qty = pending.order.items[key];
      return { id: key, name: line ? line.name : key, qty: qty,
               amount: line ? Math.round(line.unit * qty * 100) : 0 };
    });
    pending.order.subtotal = Math.round(shown.subtotal * 100);
    pending.order.discount = Math.round(shown.discount * 100);
    pending.order.fee = Math.round(shown.fee * 100);
    pending.order.total = Math.round(total * 100);
    pending.expectedTotal = pending.order.total;

    payScreen(
      '<h3>' + escapeHtml(L.payTitle) + '</h3>' +
      '<p class="cart-pay-amount"><span>' + escapeHtml(L.payAmountLabel) + '</span>' +
        '<strong>' + escapeHtml(money(total)) + '</strong></p>' +
      '<div class="cart-pay-methods" id="cartPayMethods">' +
        '<p class="cart-empty-hint">' + escapeHtml(L.payWorking) + '</p>' +
      '</div>' +
      '<p class="cart-pay-trust">' + escapeHtml(L.paySecure) + '</p>' +
      // The way out, present from the first frame. A guest who changes their
      // mind at the payment step must never have to go back and start again.
      '<button type="button" class="cart-alt" data-payact="onsite">' +
        escapeHtml(L.paySendAnyway) + '</button>'
    );

    var token = pending.token;
    loadPay(function (ready) {
      var host = document.getElementById('cartPayMethods');
      if (!ready || !host) { paymentUnavailable(); return; }

      host.innerHTML = '';
      window.KairoPay.mount({
        host: host,
        // What is wanted, never what it costs — the server prices it.
        order: {
          items: pending.order.items,
          type: pending.order.type,
          business: pending.order.business,
          postcode: pending.order.postcode,
          town: pending.order.town,
          // Which moment this order is for, so the server can apply the same
          // closure rule the basket did. Never a price — only a wish. Frozen with
          // the rest at the pay step, and remembered with the payment.
          when: pending.order.when,
          time: pending.order.time,
          menu: pending.order.menu,
          code: pending.order.code,
          lang: lang(),
          // The total the guest was just shown, in cents. Not a price: the server
          // prices the order itself and refuses to start a payment for any other
          // amount, so nobody is asked to pay a figure they were not shown
          // (DELIVERY_PRICING round 21, G5).
          expectedTotal: pending.expectedTotal
        },
        // The frozen order with its figures, kept on this device with the payment.
        snapshot: pending.order,
        // In cents, and only so the wallet sheet can show the guest the same
        // figure the panel does. The charge is still the server's number.
        amount: Math.round(total * 100),
        labels: { payNow: L.payNow, amount: money(total) },
        /* Only the checkout that mounted these buttons hears from them. An answer
           arriving after the guest has moved on to another checkout changes no
           screen and lends nobody's details: the payment stays remembered and is
           settled on its own when the guest next sends anything. */
        onState: function (state, detail) {
          if (!pending || pending.token !== token) return;
          onPaymentState(state, detail);
        }
      });
    });
  }

  function cloneCart() {
    var out = {};
    Object.keys(cart).forEach(function (id) { out[id] = cart[id]; });
    return out;
  }

  function onPaymentState(state, detail) {
    var L = t();
    var info = detail || {};

    if (state === 'ready' || state === 'paying') return;
    // The payment this checkout started: its details are its own from now on.
    if (state === 'created') { if (pending && info.payment) pending.paymentId = info.payment.id; return; }
    // A payment is already held here: it is shown instead of a second one.
    if (state === 'unsettled') { beforeNewOrder(null); return; }
    if (state === 'manual') { paymentKnown(info.payment, 'manual'); return; }
    if (state === 'paid' || state === 'pending') { paidNow(info.payment); return; }
    /* Nobody has said yet what became of the money: never "nothing was
       charged", never a way to pay again or on site (DP-24-01). */
    if (state === 'uncertain') { paymentUncertain(info.payment); return; }
    if (state === 'cancelled') { paymentStopped(L.payCancelTitle, L.payCancelText); return; }
    if (state === 'unavailable') { paymentUnavailable(); return; }

    /* The server priced another total, or this page is too old to say which one
       it showed. Nothing was charged, and the old figure is not offered again,
       neither online nor to pay on arrival: the page is reloaded (DP-22-03). */
    /* The restaurant is not open to this order (WEBSITE_AFTER_HOURS). Nothing
       was charged, and "send it and pay on arrival" is not offered: it would
       be the same refused order by another road. */
    if (info.code === 'ordering_closed_now' || info.code === 'outside_hours' ||
        info.code === 'ordering_unavailable' || info.code === 'invalid_when' ||
        info.code === 'code_invalid') {
      pending = null;
      checkoutRefused(info.code, null);
      return;
    }
    if (info.code === 'menu_changed') { paymentReload(L.menuChanged); return; }
    if (info.code === 'total_changed' || info.code === 'reload_required' ||
        info.code === 'postcode_not_listed') {
      paymentReload(info.code === 'total_changed' ? L.payTotalChanged : L.payReloadText);
      return;
    }
    paymentStopped(L.payFailTitle, info.code === 'declined' ? L.payDeclined : L.payFailText);
  }

  // Nothing was charged. Both ways forward are offered: try again, or send the
  // order and pay on arrival.
  function paymentStopped(title, text) {
    var L = t();
    payScreen(
      '<div class="cart-sent is-request">' +
        '<div class="cart-sent-mark" aria-hidden="true">!</div>' +
        '<h3>' + escapeHtml(title) + '</h3>' +
        '<p>' + escapeHtml(text) + '</p>' +
        '<button type="button" class="cart-send" data-payact="retry">' +
          escapeHtml(L.payRetry) + '</button>' +
        '<button type="button" class="cart-alt" data-payact="onsite">' +
          escapeHtml(L.paySendAnyway) + '</button>' +
      '</div>'
    );
  }

  /* Money is in. It is told as the server priced it, from the record this
     device kept at the pay step, and only if that record is a whole order for
     this very payment; otherwise by its reference alone, never from the basket
     or the menu as they are now (DP-24-02). The guest who is still on this
     checkout has just typed their details; one coming back to it is asked for
     them again. */
  function paidNow(payment) {
    if (!payment) return;
    var record = window.KairoPay && window.KairoPay.remembered();
    var told = withOrder(payment, record && record.id === payment.id && !record.expired ? record.order : null);
    if (!told.order) { paymentKnown(payment); return; }
    if (pending && pending.data && pending.order && pending.paymentId === payment.id) {
      pending.order = told.order;
      handOver(told);
      return;
    }
    confirmDetails(told);
  }

  function refLine(payment) {
    var L = t();
    return '<p class="cart-pay-ref">' + escapeHtml(L.payRef) + ': <strong>' +
      escapeHtml(payment.reference || '') + '</strong>' +
      (payment.amount ? ' · ' + escapeHtml(money(payment.amount / 100)) : '') + '</p>';
  }

  // A chat about this payment, by its reference: the manual way out. A payment
  // whose outcome is not known is never called paid in the guest's name.
  function askInChat(payment, open) {
    var L = t();
    var text = fill(open ? L.mPayAskOpen : L.mPayAsk,
                    { ref: payment.reference || '', amount: payment.amount ? money(payment.amount / 100) : '' });
    return '<a class="cart-alt cart-send-wa" href="' + escapeHtml(waUrl(text)) + '" target="_blank" rel="noopener">' +
      escapeHtml(L.payAskChat) + '</a>';
  }

  /* The payment exists and its outcome is not known: a capture whose answer
     was lost, a sheet that reported an error, a payment still waiting at the
     provider. Its reference, the plain instruction not to pay again, a way to
     ask the server once more, and the chat. A payment the guest never approved
     can be cancelled from here, and only the server's answer to that decides. */
  function paymentUncertain(payment) {
    var L = t();
    if (!payment) return;
    var pid = escapeHtml(payment.id);
    payScreen(
      '<div class="cart-sent is-request" data-payment="' + pid + '">' +
        '<div class="cart-sent-mark" aria-hidden="true">!</div>' +
        '<h3>' + escapeHtml(L.payUncertainTitle) + '</h3>' +
        '<p>' + escapeHtml(L.payUncertainText) + '</p>' +
        refLine(payment) +
        '<button type="button" class="cart-send" data-payact="recheck" data-pid="' + pid + '">' +
          escapeHtml(L.payCheckAgain) + '</button>' +
        (payment.status === 'created'
          ? '<button type="button" class="cart-alt" data-payact="cancelpay" data-pid="' + pid + '">' +
            escapeHtml(L.payCancelThis) + '</button>'
          : '') +
        askInChat(payment, true) +
      '</div>'
    );
  }

  /* Money that this page can no longer tell an order for: a record from an
     older page, one past its hour, one whose figures do not hold, or an order
     the server found did not match. Told by reference, with the chat, and kept
     until the guest says they have read it. */
  function paymentKnown(payment, kind) {
    var L = t();
    if (!payment) return;
    var pid = escapeHtml(payment.id);
    var manual = kind === 'manual';
    var text = manual
      ? (/refunded/.test(payment.status || '') ? L.payRefundedText : L.payManualText)
      : (kind ? L.sentPaymentConflict : L.payKnownText);
    payScreen(
      '<div class="cart-sent is-request" data-payment="' + pid + '">' +
        '<div class="cart-sent-mark" aria-hidden="true">!</div>' +
        '<h3>' + escapeHtml(L.payKnownTitle) + '</h3>' +
        '<p>' + escapeHtml(text) + '</p>' +
        refLine(payment) +
        askInChat(payment, manual) +
        '<button type="button" class="cart-reset" data-payact="ack" data-pid="' + pid + '">' +
          escapeHtml(L.payUnderstood) + '</button>' +
      '</div>'
    );
  }

  /* Paid, and the order never reached the server. The device keeps no name,
     phone or address, so they are asked for again, here, and nothing is sent
     until the guest has given them (DP-24-02). */
  var recovering = null;
  function confirmDetails(payment) {
    var L = t();
    var o = payment.order;
    recovering = payment;
    var where = o.type === 'delivery'
      ? '<p class="cart-note">' + escapeHtml([o.postcode, o.town].filter(Boolean).join(' ')) + '</p>' : '';
    payScreen(
      '<div class="cart-recover" data-payment="' + escapeHtml(payment.id) + '">' +
        '<h3>' + escapeHtml(payment.status === 'pending' ? L.payDetailsTitlePending : L.payDetailsTitle) + '</h3>' +
        '<p>' + escapeHtml(payment.status === 'pending' ? L.payDetailsTextPending : L.payDetailsText) + '</p>' +
        refLine(payment) +
        '<form class="cart-form" id="cartRecoverForm" novalidate>' +
          field('rName', L.name, 'text', '', true) +
          field('rPhone', L.phone, 'tel', '', true) +
          (o.type === 'delivery' ? field('rAddress', L.address, 'text', L.addressPh, true) + where : '') +
          (o.business ? field('rCompany', L.company, 'text', '', false) : '') +
          field('rNotes', L.notes, 'textarea', L.notesPh, false) +
          '<button type="submit" class="cart-send" id="cartRecoverSend">' + escapeHtml(L.sendOrderNow) + '</button>' +
        '</form>' +
        askInChat(payment) +
      '</div>'
    );
  }

  function submitRecovery() {
    var payment = recovering;
    if (!payment || !payment.order) return;
    var o = payment.order;
    var required = ['rName', 'rPhone'].concat(o.type === 'delivery' ? ['rAddress'] : []);
    var bad = null;
    required.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      var empty = !el.value.trim();
      el.classList.toggle('is-invalid', empty);
      if (empty && !bad) bad = el;
    });
    if (bad) { bad.focus(); return; }
    var data = restoreOrderData(o, window.KairoPay.remembered());
    data.name = val('rName');
    data.phone = val('rPhone');
    data.address = o.type === 'delivery' ? val('rAddress') : '';
    data.company = val('rCompany');
    data.notes = val('rNotes');
    // The details just typed are for this payment, and only for it.
    pending = { data: data, outside: false, order: o, paymentId: payment.id, token: ++checkouts };
    recovering = null;
    handOver(payment, true);
  }

  /* The server's word on a payment the page was unsure of, asked about from
     its own screen (`pid`). If the guest has left that screen by the time the
     answer comes, it changes nothing on screen: "no money" lets the record go,
     anything else stays remembered for the next send (DP-25-02). */
  function resolved(payment, pid) {
    var L = t();
    var money = window.KairoPay.moneyOf(payment);
    if (money === 'unknown' || payment.id !== pid) return;
    var here = els.body.querySelector('[data-payment]');
    // On screen means the panel is open on THIS payment: a closed panel keeps
    // its last screen in the page, and that is not the guest looking at it.
    var onScreen = !!here && here.getAttribute('data-payment') === pid && !!els.panel && !els.panel.hidden;
    if (money === 'none') {
      window.KairoPay.forget(pid);
      if (!onScreen) return;
      // Confirmed by the provider: nothing taken. The checkout it belonged to
      // may go on, by the old ways forward.
      if (pending && pending.data && pending.paymentId === pid) {
        paymentStopped(payment.status === 'cancelled' ? L.payCancelTitle : L.payFailTitle,
                       payment.status === 'cancelled' ? L.payCancelText : L.payFailText);
      } else closePanel();
      return;
    }
    if (!onScreen) return;
    if (money === 'money') { paidNow(payment); return; }
    if (money === 'manual') { paymentKnown(payment, 'manual'); return; }
    paymentUncertain(payment);
  }

  function paymentReload(text) {
    var L = t();
    payScreen(
      '<div class="cart-sent is-request">' +
        '<div class="cart-sent-mark" aria-hidden="true">!</div>' +
        '<h3>' + escapeHtml(L.payFailTitle) + '</h3>' +
        '<p>' + escapeHtml(text) + '</p>' +
        '<button type="button" class="cart-send" data-payact="reload">' +
          escapeHtml(L.payReload) + '</button>' +
      '</div>'
    );
  }

  function paymentUnavailable() {
    var L = t();
    payScreen(
      '<div class="cart-sent is-request">' +
        '<div class="cart-sent-mark" aria-hidden="true">!</div>' +
        '<h3>' + escapeHtml(L.payFailTitle) + '</h3>' +
        '<p>' + escapeHtml(L.payUnavailable) + '</p>' +
        '<button type="button" class="cart-send" data-payact="onsite">' +
          escapeHtml(L.paySendAnyway) + '</button>' +
      '</div>'
    );
  }

  /* --- handing the order to WhatsApp --------------------------------------
     The single exit. Whether payment happened, is still being checked or was
     never attempted, the order leaves by exactly this route — so the message,
     the confirmation screen and the emptying of the basket cannot disagree
     about what just happened. */

  /* Tell our own server the order exists.
     -----------------------------------------------------------------------
     Deliberately NOT awaited, and that is the whole design of this call. The
     handover opens WhatsApp with window.open, which browsers allow only while
     the click that caused it is still being handled. Awaiting a fetch first
     spends that gesture and the popup is blocked — which already happened in
     production once, on the online-payment path, and cost an order.

     So this is fired and forgotten. If it lands, the restaurant learns of the
     order whether or not the guest ever presses send in WhatsApp. If it does
     not, nothing is worse than it was: the chat is still the route, exactly as
     before. An order must never be lost to our own bookkeeping. */
  function announceOrder(data, payment, quiet) {
    // A paid order is handed over as it was paid for: the server's record of the
    // payment, or what was frozen at the pay step; anything else is the basket.
    var paidFor = (payment && payment.order && payment.order.items) ? payment.order
      : (payment && pending && pending.order);
    /* A quiet retry after a reload asks only whether the order is in. It sends
       the payment and what it bought, never a name, phone, address or note:
       the page has none of the guest's, and whatever its form holds now may
       belong to another basket. The server corrects nothing from it and makes
       no order from it (DP-24-02). */
    if (quiet && paidFor && payment && payment.id) {
      try {
        return fetch('/api/orders/announce', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          keepalive: true,
          body: JSON.stringify({
            recovery: true,
            items: paidFor.items, type: paidFor.type, business: !!paidFor.business,
            postcode: paidFor.postcode, town: paidFor.town || null,
            when: data.when || null, paymentId: payment.id
          })
        }).catch(function () { return null; });
      } catch (e) { return null; }
    }
    try {
      return fetch('/api/orders/announce', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,   // survives the tab going to WhatsApp
        body: JSON.stringify(announceBody(data, payment))
      }).catch(function () { return null; /* the chat is still the route */ });
    } catch (e) { return null; /* never let this reach the guest */ }
  }

  /* The order as the server is told it. A paid order is handed over as it was
     paid for; anything else is the basket as it is now, copied, so a checkout
     frozen from it does not move when the basket does. */
  function announceBody(data, payment) {
    var paidFor = (payment && payment.order && payment.order.items) ? payment.order
      : (payment && pending && pending.order);
    return {
      items: paidFor ? paidFor.items : cloneCart(),
      menu: paidFor ? paidFor.menu || null : LIVE.menu,
      type: paidFor ? paidFor.type : data.type,
      business: paidFor ? !!paidFor.business : !!data.business,
      postcode: paidFor ? paidFor.postcode : data.plz,
      town: paidFor ? paidFor.town : (data.town || null),
      time: data.time,
      when: data.when || null,
      // Only a code that counts is ever sent; without one the order says nothing.
      code: (paidFor ? paidFor.code : data.code) || undefined,
      name: data.name,
      phone: data.phone,
      address: data.address,
      company: data.company,
      notes: data.notes,
      paymentId: payment && payment.id ? payment.id : null
    };
  }

  /* What the server said about the order, said to the guest. The chat has
     already opened, so nothing here stops it; it stops the screen from calling
     an order kept that the server did not keep. A failure to reach the server
     says nothing: the chat is the route, as it always was (DP-22-01). */
  /* The record of a payment is let go only when the server says it holds the
     order under that very reference: recorded, not merely answered. A 2xx that
     does not say so, a 409, or nothing at all keeps it, and a later visit asks
     again. A quiet retry that meets a conflict, or finds no order at all, is
     put on the screen: the guest must see it, not a fresh basket (DP-24-02).
     `after` is what the page was about to do, run once nothing is outstanding. */
  function noteAnnounceAnswer(answer, box, payment, quiet, after) {
    var read = answer && answer.json ? answer.json().catch(function () { return null; }) : Promise.resolve(null);
    read.then(function (body) { tellAnswer(answer, body, box, payment, quiet, after); });
  }

  function tellAnswer(answer, body, box, payment, quiet, after) {
    var L = t();
    var reason = body && body.reason;
    var recorded = !!(answer && answer.ok && answer.status !== 202 && body && body.recorded === true);
    if (payment && payment.id) {
      if (recorded && body.reference === payment.reference) {
        window.KairoPay.forget(payment.id);
        if (after) after();
        return;
      }
      if (quiet && (reason === 'payment_conflict' || reason === 'conflict')) {
        showRecovery(function () { paymentKnown(payment, true); });
        return;
      }
      if (quiet && reason === 'details_needed' && payment.order) {
        showRecovery(function () { confirmDetails(payment); });
        return;
      }
      if (quiet) {
        // Unanswered: asked again on the next visit. Starting another payment
        // meanwhile is not offered.
        if (after) showRecovery(function () { paymentKnown(payment); });
        return;
      }
    } else if (recorded) {
      return;
    }
    /* The screen this answer belongs to: for a payment, the one that carries its
       id (the panel may have been drawn again since); otherwise the one it was
       given, if it is still on the page. Never whichever screen is current. */
    if (payment && payment.id) {
      var link = els.body.querySelector('[data-handover="' + String(payment.id).replace(/"/g, '') + '"]');
      box = link ? link.closest('.cart-sent') : null;
    }
    if (!box || !box.isConnected || box.querySelector('.cart-sent-check')) box = null;
    var say = function (text) { if (box && text) addNote(box, text); };
    // Unreachable, throttled, closed or failed: the chat carries the order, and
    // the screen does not claim the system has it. The payment stays for a retry.
    if (!answer || answer.status === 202 || answer.status >= 500) { say(L.sentNotConfirmed); return; }
    if (answer.status === 400) { say(L.sentNotRecorded); return; }
    if (reason === 'payment_conflict') { say(L.sentPaymentConflict); return; }
    if (reason === 'payment_unsettled') { say(L.sentPaymentUnsettled); return; }
    if (answer.ok && !payment) return;
    say(L.sentNotConfirmed);
  }

  function showRecovery(draw) {
    if (els.panel && els.panel.hidden) openPanel();
    draw();
  }

  function addNote(box, text) {
    var note = document.createElement('p');
    note.className = 'cart-sent-check';
    note.textContent = text;
    box.insertBefore(note, box.children[2] || null);
  }

  /* --- placing an unpaid order: the server first (PO-21) --------------------
     KBOSS loop WEBSITE_AFTER_HOURS, Agreed 3 and 6. On 03.12.2026 a tab opened
     before closing sent an "as soon as possible" order at 21:01, and WhatsApp
     opened before the server could say no. Now a new unpaid order reaches the
     restaurant's WhatsApp ONLY after the server has accepted it:

       1. the hours are asked again at the moment of sending, not when the
          panel was drawn;
       2. a blank tab is opened inside the click (the popup rule), the order is
          sent once with its checkout id, and the tab is pointed at WhatsApp
          only on `recorded: true`. Without a tab, the WhatsApp button is drawn
          only after acceptance;
       3. three outcomes, never more: ACCEPTED -> WhatsApp; a DEFINITIVE
          refusal (only the codes below, with `definitive: true`) -> "not
          placed", the basket kept; anything else -> UNKNOWN: the order is
          frozen, the same id and payload are asked again, and nothing new can
          be sent until it is resolved. "Not placed" is never said about an
          order that may exist.

     The list is the server's DEFINITIVE_REFUSALS (worker/index.js); a test
     holds the two equal. */
  var DEFINITIVE_REFUSALS = [
    'ordering_closed_now', 'outside_hours', 'ordering_unavailable', 'invalid_when',
    'invalid_checkout', 'throttled', 'menu_changed',
    'bad_request', 'code_invalid', 'empty_cart', 'invalid_choice', 'invalid_request', 'invalid_type',
    'pickup_only', 'postcode_not_listed', 'prices_unavailable', 'sold_out', 'too_large', 'too_many_items',
    'unknown_item', 'zero_total'
  ];
  var CHECKOUT_KEY = 'kairo.checkout.v1';
  var CHECKOUT_POLL_MS = 5000;
  var CHECKOUT_POLL_FOR_MS = 90000;
  var CHECKOUT_TIMEOUT_MS = 8000;
  var checkoutBusy = false;
  /* The checkout in flight, held in memory as well as in sessionStorage: the
     lock and the polling must not depend on storage working (WA11-01). */
  var heldCheckout = null;
  var heldState = null;          // 'sending' | 'unknown'

  function newCheckoutId() {
    try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) { /* older browser */ }
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  // Kept for this tab only, and across a reload of it: an unknown outcome is
  // resumed, never forgotten into a second order.
  function readCheckout() {
    if (heldCheckout) return heldCheckout;
    try {
      var c = JSON.parse(sessionStorage.getItem(CHECKOUT_KEY) || 'null');
      return c && c.id && c.body && c.data && c.message ? c : null;
    } catch (e) { return null; }
  }
  /* True only when the checkout survives a reload. A checkout that cannot be
     kept is never sent: after a lost answer and a reload, its id would be gone
     and the same basket could go again under a new one (WA13-01). */
  function saveCheckout(c) {
    try {
      sessionStorage.setItem(CHECKOUT_KEY, JSON.stringify(c));
      return JSON.parse(sessionStorage.getItem(CHECKOUT_KEY) || 'null').id === c.id;
    } catch (e) { return false; }
  }
  function clearCheckout() {
    heldCheckout = null;
    heldState = null;
    try { sessionStorage.removeItem(CHECKOUT_KEY); } catch (e) { /* private mode */ }
  }

  // Can this order type be served at this very moment? Same end-exclusive
  // windows the server reads (worker/admission.js).
  function servableNow(type) {
    var now = berlinNow();
    if (!now) return true;
    return type === 'delivery' ? deliversAt(now.iso, now.minutes) : openAt(now.iso, now.minutes);
  }

  function nextLabel(next) {
    if (!next || !next.date || !next.time) return '';
    var p = String(next.date).split('-');
    return (next.date === todayISO() ? '' : p[2] + '.' + p[1] + '. ') + next.time;
  }

  function placeUnpaid() {
    var data = pending.data;
    // (1) The hours as they are NOW. A panel drawn at 20:50 is not asked.
    if (!data.when && !servableNow(data.type)) {
      var n = nextOpening();
      pending = null;
      checkoutRefused('ordering_closed_now', n ? { date: n.iso, time: n.from } : null);
      return;
    }
    /* (2) The checkout, written down before anything leaves this page. The
       message is written NOW, from the basket being sent, and kept with the
       checkout: what WhatsApp carries after acceptance is exactly what the
       server accepted (WA11-01). If this tab cannot keep it, nothing is sent
       (WA13-01): the basket stays, and the guest is told to call or try again. */
    var body = announceBody(data, null);
    var message = buildMessage(data, null);
    var fitted = fitForWhatsApp(data, null, message);
    var checkout = { id: newCheckoutId(), data: data, firstAt: Date.now(),
                     message: message, url: fitted.url, shortened: fitted.shortened };
    body.checkoutId = checkout.id;
    checkout.body = body;
    if (!saveCheckout(checkout)) {
      pending = null;
      checkoutRefused('storage_unavailable', null);
      return;
    }
    heldCheckout = checkout;
    // (3) The tab, while the click still counts. Blank until accepted.
    var tab = null;
    try { tab = window.open('', '_blank'); } catch (e) { tab = null; }
    if (tab) {
      try { tab.opener = null; } catch (e) { /* cross-origin */ }
      try { tab.document.title = 'KAIRO 1980'; tab.document.body.textContent = t().coSending; } catch (e) { /* ignore */ }
    }
    sendCheckout(checkout, tab);
  }

  function sendCheckout(checkout, tab) {
    if (checkoutBusy) return;
    checkoutBusy = true;
    heldCheckout = checkout;
    checkoutScreen('sending');
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, CHECKOUT_TIMEOUT_MS);
    var done = function (answer) {
      clearTimeout(timer);
      checkoutBusy = false;
      checkoutOutcome(checkout, tab, answer);
    };
    try {
      fetch('/api/orders/announce', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(checkout.body),
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (res) {
        return res.json().catch(function () { return null; })
          .then(function (b) { return { status: res.status, ok: res.ok, body: b }; });
      }).then(done, function () { done(null); });
    } catch (e) { done(null); }
  }

  /* Exported for the tests through the page: the one classification. */
  function classifyAnswer(answer) {
    var b = answer && answer.body;
    if (answer && answer.status === 200 && b && b.recorded === true && b.reference) return 'accepted';
    if (answer && b && b.definitive === true && b.recorded === false && b.error &&
        DEFINITIVE_REFUSALS.indexOf(b.error.code) >= 0 &&
        [400, 409, 429, 503].indexOf(answer.status) >= 0) return 'refused';
    return 'unknown';
  }

  function checkoutOutcome(checkout, tab, answer) {
    var kind = classifyAnswer(answer);
    if (kind === 'accepted') {
      clearCheckout();
      pending = { data: checkout.data, outside: false, token: ++checkouts };
      handOver(null, false, { reference: answer.body.reference, tab: tab,
                              message: checkout.message, url: checkout.url, shortened: checkout.shortened });
      return;
    }
    if (tab) { try { tab.close(); } catch (e) { /* already gone */ } }
    if (kind === 'refused') {
      clearCheckout();
      pending = null;
      checkoutRefused(answer.body.error.code, answer.body.next || null);
      return;
    }
    // Unknown: frozen, asked again with the same id and payload.
    checkoutScreen('unknown');
    if (Date.now() - checkout.firstAt < CHECKOUT_POLL_FOR_MS) {
      setTimeout(function () {
        var still = readCheckout();
        if (still && still.id === checkout.id) sendCheckout(still, null);
      }, CHECKOUT_POLL_MS);
    }
  }

  function checkoutScreen(kind) {
    heldState = kind;
    if (els.panel && els.panel.hidden) { openPanel(); return; }   // openPanel draws it
    drawHeld();
  }

  /* While a checkout is held the drawer shows only its state: no basket, no
     form, nothing to edit or send. Every repaint (reopening the drawer, a
     language switch, a settings refresh) comes back here (WA11-01). */
  function drawHeld() {
    var L = t();
    var kind = heldState || 'sending';
    var phone = '+' + CFG.whatsapp.number;
    els.heading.textContent = L.cart;
    els.body.innerHTML = kind === 'sending'
      ? '<div class="cart-sent is-request" data-checkout-state="sending">' +
          '<p class="cart-empty-hint">' + escapeHtml(L.coSending) + '</p></div>'
      : '<div class="cart-sent is-request" data-checkout-state="unknown">' +
          '<div class="cart-sent-mark" aria-hidden="true">!</div>' +
          '<h3>' + escapeHtml(L.coUnknownTitle) + '</h3>' +
          '<p>' + escapeHtml(L.coUnknownText) + '</p>' +
          '<button type="button" class="cart-send" data-checkout="again">' + escapeHtml(L.coCheckAgain) + '</button>' +
          '<p class="cart-empty-hint">' + escapeHtml(L.coCallUs) +
            ' <a href="tel:' + escapeHtml(phone) + '">' + escapeHtml(phone) + '</a></p>' +
        '</div>';
  }

  function checkoutRefused(code, next) {
    var L = t();
    var closed = code === 'ordering_closed_now' || code === 'outside_hours';
    var label = nextLabel(next);
    if (els.panel && els.panel.hidden) openPanel();
    els.body.innerHTML =
      '<div class="cart-sent is-request" data-checkout-state="refused" data-code="' + escapeHtml(code) + '">' +
        '<div class="cart-sent-mark" aria-hidden="true">!</div>' +
        '<h3>' + escapeHtml(closed ? L.coClosedTitle : L.coNotPlacedTitle) + '</h3>' +
        '<p>' + escapeHtml(closed ? L.coClosedText : code === 'menu_changed' ? L.menuChanged :
          code === 'code_invalid' ? L.codeOver : L.coNotPlacedText) + '</p>' +
        (code === 'menu_changed' ? '<button type="button" class="cart-send" data-payact="reload">' +
          escapeHtml(L.payReload) + '</button>' : '') +
        (code === 'throttled' || code === 'storage_unavailable' ? '<p data-checkout-call>' +
          escapeHtml(code === 'throttled' ? L.coThrottledText : L.coNoStorageText) +
          ' <a href="tel:+' + escapeHtml(CFG.whatsapp.number) + '">+' + escapeHtml(CFG.whatsapp.number) + '</a></p>' : '') +
        (closed && label ? '<p>' + escapeHtml(fill(L.coNextText, { next: label })) + '</p>' +
          '<button type="button" class="cart-send" data-checkout="pick" data-date="' + escapeHtml(next.date) +
            '" data-time="' + escapeHtml(next.time) + '">' + escapeHtml(fill(L.coPickNext, { next: label })) + '</button>'
          : '') +
        '<button type="button" class="cart-reset" data-checkout="back">' + escapeHtml(L.coBack) + '</button>' +
      '</div>';
  }

  // A checkout left unresolved by a reload is resumed, never dropped.
  function resumeCheckout() {
    var held = readCheckout();
    if (held) { heldCheckout = held; sendCheckout(held, null); }
  }

  function handOver(payment, recovered, accepted) {
    if (!pending) return;
    var L = t();
    var data = pending.data;
    var outside = pending.outside;
    var paid = !!(payment && payment.status === 'captured');

    /* A new unpaid order goes to the server FIRST, and comes back here only
       once accepted (PO-21). A paid order keeps its own road: the money is
       taken and must never be held up. */
    if (!payment && !outside && !accepted) { placeUnpaid(); return; }

    /* An out-of-area enquiry is a question, not an order: there is no agreed
       price and nothing to cook, so it is not recorded as one. An accepted
       order is recorded already. */
    var announced = outside || accepted ? null : announceOrder(data, payment);

    /* A wa.me link carries the whole order in its query string, and a very
       large order can outgrow what a browser or a mobile OS will follow —
       silently, by refusing to open at all. So the URL gets the densest
       version that fits, and the clipboard always gets the whole thing.

       Three complete orders, never a cut-off one. Whichever is used, the full
       text is what copyOrder() puts on the clipboard and what the QR encodes. */
    var message = accepted ? accepted.message : buildMessage(data, payment);
    var fitted = accepted ? { url: accepted.url, shortened: accepted.shortened }
      : fitForWhatsApp(data, payment, message);
    var url = fitted.url;
    lastOrder = { url: url, text: message, shortened: fitted.shortened };

    /* Opening WhatsApp is a convenience, never the mechanism.

       After an online payment this runs from a promise, long after the click
       that started it, so the browser has no user gesture to attribute the
       popup to and blocks it. That happened in production: money taken, and
       the order never reached the kitchen, while the screen cheerfully said
       WhatsApp had opened.

       So the link below is always drawn, as a link. A tap on it IS a gesture
       and cannot be blocked. The automatic open is attempted anyway, and if it
       fails the guest is told plainly rather than reassured.

       The feature string used to say 'noopener', and that quietly broke the
       detection: window.open returns null WHENEVER noopener is set — that is
       the specified behaviour, not a blocked popup — so `blocked` was true on
       every single order and every guest was told their browser had stopped
       WhatsApp while WhatsApp was opening in front of them. A warning that is
       always shown is a warning nobody reads on the day it is true.

       So the opener is severed on the handle instead. Same protection against
       the opened tab navigating this one, and a null return now means what it
       says. Setting it can throw once the tab is cross-origin, which costs
       nothing here: the target is wa.me, and the guest is one tap from a link
       carrying rel="noopener" anyway. */
    var opened = null;
    if (accepted) {
      // The tab opened in the click, blank until the server said yes.
      if (accepted.tab) { try { accepted.tab.location.href = url; opened = accepted.tab; } catch (e) { opened = null; } }
    } else {
      try { opened = window.open(url, '_blank'); } catch (e) { opened = null; }
      if (opened) { try { opened.opener = null; } catch (e) { /* cross-origin */ } }
    }
    var blocked = !opened;

    var title = outside ? L.sentTitleRequest : (paid ? L.payPaidTitle : L.sentTitle);
    var text = outside ? L.sentTextRequest : (paid ? L.payPaidText : L.sentText);
    var note = '';
    if (payment && payment.status === 'pending') note = L.payPendingText;
    else if (!outside && !paid) note = payChosenText();

    els.body.innerHTML =
      '<div class="cart-sent' + (outside ? ' is-request' : '') + (paid ? ' is-paid' : '') + '">' +
        '<div class="cart-sent-mark" aria-hidden="true">' + (outside ? '!' : '✓') + '</div>' +
        '<h3>' + escapeHtml(title) + '</h3>' +
        '<p>' + escapeHtml(text) + '</p>' +
        // The reference is what ties this order to its payment in the books,
        // so the guest gets it too: it is the number to quote on the phone.
        (payment
          ? '<p class="cart-pay-ref">' + escapeHtml(L.payRef) + ': <strong>' +
            escapeHtml(payment.reference) + '</strong></p>'
          : '') +
        // The order has not been placed until this is tapped. It is the
        // loudest thing on the screen, and it is here whether the popup was
        // blocked or not — a guest who dismissed the new tab needs it too.
        '<p class="cart-must-send">' + escapeHtml(L.mustSend) + '</p>' +
        (blocked ? '<p class="cart-blocked">' + escapeHtml(L.popupBlocked) + '</p>' : '') +
        // A short version went to WhatsApp; the full one is on the clipboard.
        (fitted.shortened ? '<p class="cart-blocked">' + escapeHtml(L.waShortened) + '</p>' : '') +
        '<a class="cart-send cart-send-wa" href="' + escapeHtml(url) + '" target="_blank" rel="noopener"' +
          (payment ? ' data-handover="' + escapeHtml(payment.id) + '"' : '') + '>' +
          escapeHtml(L.sendOrderNow) + '</a>' +
        (note ? '<p class="cart-empty-hint">' + escapeHtml(note) + '</p>' : '') +
        '<button type="button" class="cart-reset" id="cartReset">' + L.newOrder + '</button>' +
        fallbackHtml() +
      '</div>';

    pending = null;
    /* A recovered payment is its own order: a basket the guest has started since
       is theirs and stays (DP-23-02). */
    if (!recovered) {
      cart = {};
      draft = {};
      saveCart();
      paintMenu();
      if (els.fab) els.fab.hidden = true;
    }
    /* The payment stays remembered on this device until the server has the order
       or has flagged it for a person; until then a reload hands it over again,
       quietly. */
    if (payment && window.KairoPay) {
      if (window.KairoPay.markHandedOver) window.KairoPay.markHandedOver(payment.id);
      else window.KairoPay.forget(payment.id);
    }

    var reset = document.getElementById('cartReset');
    if (reset) reset.addEventListener('click', closePanel);
    var screen = els.body.querySelector('.cart-sent');
    if (announced && announced.then) {
      announced.then(function (answer) { noteAnnounceAnswer(answer, screen, payment); });
    }
  }

  /* Practical ceiling for a URL a browser or mobile OS will actually follow.
     Desktop Chrome and Safari go far higher; Android intent handling and some
     in-app browsers do not. Comfortably below the lowest of them. */
  var WA_URL_LIMIT = 3500;

  function waUrl(text) {
    return 'https://wa.me/' + CFG.whatsapp.number + '?text=' + encodeURIComponent(text);
  }

  function fitForWhatsApp(data, payment, full) {
    var url = waUrl(full);
    if (url.length <= WA_URL_LIMIT) return { url: url, shortened: false };

    // The same order with prices dropped from the lines. The totals below
    // still state them, so nothing a kitchen needs has gone.
    url = waUrl(buildMessage(data, payment, 'compact'));
    if (url.length <= WA_URL_LIMIT) return { url: url, shortened: false };

    // Hundreds of lines. A count travels; the guest pastes the rest.
    return { url: waUrl(buildMessage(data, payment, 'summary')), shortened: true };
  }

  /* --- coming back to a payment -------------------------------------------
     A refresh, a back button, a tab the browser restored. The id is in
     localStorage, but what HAPPENED is only ever read from the server, which
     re-checks with the provider when it is unsure. A guest is never told an
     order failed when the money was taken, and never asked to pay twice.
  ------------------------------------------------------------------------- */

  function recoverPayment() {
    if (!CFG.payment || !CFG.payment.prepayOnline) return;
    var record = null;
    try {
      var raw = localStorage.getItem('kairo.payment.v1');
      record = raw ? JSON.parse(raw) : null;
    } catch (e) { return; }
    // Nothing to recover: do not fetch pay.js, and do not touch PayPal.
    if (!record || !record.id) return;

    loadPay(function (ready) {
      if (!ready) return;
      if (!window.KairoPay.remembered()) return;

      var stored = window.KairoPay.remembered();
      if (!stored) return;
      window.KairoPay.statusOf(stored.id).then(function (payment) {
        settleRecord(stored, payment, null);
      }).catch(function () {
        /* Unanswered. A payment never handed over is shown by its reference,
           "not yet confirmed, do not pay again"; one already in the chat is
           asked about again later, quietly. Either way it is kept. */
        if (!stored.handedOver) showRecovery(function () { paymentUncertain(asPayment(stored)); });
      });
    });
  }

  /* What a remembered payment needs from the page, by what the server says it
     is now (DP-24-01, DP-24-02):
     - no money (failed, cancelled, refunded): forgotten, and `next` goes on;
     - created, approved, anything unknown: "not yet confirmed, do not pay
       again", on screen;
     - money, with no whole order on this device (an older page, past its hour,
       figures that do not hold): its reference, "do not pay again", the chat;
     - money, never handed over: the guest is asked for their details;
     - money, handed over but unanswered: asked quietly whether the order is
       in; forgotten only on the server's own "recorded" for that reference.
     `next` is null at page load, or the new payment the guest was about to
     start: it waits until nothing is outstanding. */
  function settleRecord(record, payment, next, guarded) {
    var money = window.KairoPay.moneyOf(payment);
    /* No answer, an empty one, or one about another payment: not known, so
       nothing is let go and nothing is offered instead (DP-25-02). */
    if (money === 'unknown' || payment.id !== record.id) {
      showRecovery(function () { paymentUncertain(asPayment(record)); });
      return;
    }
    if (money === 'none') {
      window.KairoPay.forget(record.id);
      if (next) next();
      return;
    }
    if (money === 'manual') { showRecovery(function () { paymentKnown(payment, 'manual'); }); return; }
    if (money === 'open') {
      showRecovery(function () { paymentUncertain(payment); });
      return;
    }
    var told = record.expired ? payment : withOrder(payment, record.order);
    if (!told.order) { showRecovery(function () { paymentKnown(payment); }); return; }
    // Never handed over: the checkout that started it hands it over with the
    // details it holds for this very payment; any other asks for them again.
    if (!record.handedOver) { showRecovery(function () { paidNow(payment); }); return; }
    /* Asked quietly whether the order is in. When a send is waiting on this
       (`guarded`), the guard is held until the answer has been read, and the
       send goes on only if, by then, this device holds no other payment and no
       other checkout has been started (DP-26-02). */
    var generation = checkouts;
    var then = next && function () {
      if (checkouts !== generation) return;
      if (readRecord()) { beforeNewOrder(next); return; }
      next();
    };
    var retry = announceOrder(restoreOrderData(told.order, record), told, true);
    if (!retry || !retry.then) return;
    if (guarded) guarding = true;
    retry.then(function (answer) {
      var read = answer && answer.json ? answer.json().catch(function () { return null; }) : Promise.resolve(null);
      read.then(function (body) {
        // Read: released whatever it said; only a recorded answer runs `then`.
        if (guarded) guarding = false;
        tellAnswer(answer, body, null, told, true, then);
      });
    });
  }

  /* Nothing new leaves this device over a payment it has not settled: not a
     second payment, and not the same dinner sent to be paid on arrival. The
     guest would be paying twice for what may be one dinner (DP-24-02,
     DP-25-02). Fails closed: a payment script that does not load, a status
     nobody answers, or an answer that does not name the payment shows its
     reference, "not yet confirmed, do not pay again", and the chat. `next`
     runs only once the server has said this payment holds no money (or has
     settled what it held); with null, the held payment is only shown. Asked
     once at a time, and the record is read again after every wait, so a
     double tap or a late answer cannot act on a record that has changed. */
  var guarding = false;
  function readRecord() {
    try {
      var raw = JSON.parse(localStorage.getItem('kairo.payment.v1') || 'null');
      return raw && raw.id ? raw : null;
    } catch (e) { return null; }
  }
  function asPayment(record) {
    return { id: record.id, reference: record.reference, amount: record.amount, status: null };
  }
  function beforeNewOrder(next) {
    if (guarding) return;
    /* A payment still being created on this page holds every send until its
       answer is in (DP-26-02); then the question is asked again, of whatever
       record that left. */
    var wait = window.KairoPay && window.KairoPay.holdNew ? window.KairoPay.holdNew() : null;
    if (wait) {
      guarding = true;
      wait.then(function () { guarding = false; beforeNewOrder(next); });
      return;
    }
    var raw = readRecord();
    if (!raw) { if (next) next(); return; }
    guarding = true;
    loadPay(function (ready) {
      if (!ready) { guarding = false; showRecovery(function () { paymentUncertain(asPayment(raw)); }); return; }
      var record = window.KairoPay.remembered();
      if (!record) { guarding = false; if (next) next(); return; }
      window.KairoPay.statusOf(record.id).then(function (payment) {
        guarding = false;
        var still = window.KairoPay.remembered();
        if (!still || still.id !== record.id) { beforeNewOrder(next); return; }
        settleRecord(still, payment, next, true);
      }, function () {
        guarding = false;
        showRecovery(function () { paymentUncertain(asPayment(record)); });
      });
    });
  }

  /* The order a payment was made for, in the shape buildMessage expects. Only
     from what was kept with the payment: never the form or the draft on the
     page now, which may belong to another basket (DP-24-02). Who the guest is
     is filled in by the guest, on the details screen. */
  function restoreOrderData(paidFor, record) {
    var asked = record && record.order ? record.order : paidFor;
    return {
      type: paidFor.type,
      pay: 'online',
      business: !!paidFor.business,
      name: '', phone: '', address: '',
      plz: paidFor.postcode || '', town: paidFor.town || null,
      // The time the guest asked for, as it was asked at the pay step.
      time: asked.time || '', when: asked.when !== undefined ? asked.when : null,
      company: '', notes: ''
    };
  }

  function val(id) {
    var el = document.getElementById(id);
    return el ? el.value.trim() : '';
  }

  /* --- events ------------------------------------------------------------- */

  function wireEvents() {
    document.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (btn) {
        var id = btn.getAttribute('data-id');
        var act = btn.getAttribute('data-act');
        if (act === 'choose') { openChooser(id); return; }
        if (act === 'chooser-close') { closeChooser(); return; }
        if (act === 'chooser-add') { addFromChooser(); return; }
        if (act === 'chooser-inc' || act === 'chooser-dec') { chooserStep(act === 'chooser-inc' ? 1 : -1); return; }
        if (!lineOf(id)) return;
        var adding = act === 'inc';
        /* Building a basket is never withheld, even while the till is closed.
           The guest may be putting together an order for tomorrow, and the
           basket is where they find out that they can. */
        setQty(id, (cart[id] || 0) + (adding ? 1 : -1));
        return;
      }
      var type = e.target.closest('[data-type]');
      if (type) {
        form.type = type.getAttribute('data-type');
        rememberForm();
        paintPanel();
        return;
      }

      if (e.target.closest('[data-pay-config-retry]')) {
        ensurePayConfig();
        return;
      }

      var pay = e.target.closest('[data-pay]');
      if (pay) {
        form.pay = pay.getAttribute('data-pay');
        rememberForm();
        paintPanel();
        return;
      }

      // Buttons on the payment step: try the payment again, or give up on
      // paying now and send the order to be paid on arrival.
      // The guest is handing the order over. Tell the server, so a paid order
      // that never arrives can be found later. sendBeacon because the tab is
      // about to lose focus to WhatsApp and a fetch would be cancelled.
      var handover = e.target.closest('[data-handover]');
      if (handover) {
        var payId = handover.getAttribute('data-handover');
        var to = '/api/payments/' + encodeURIComponent(payId) + '/handover';
        try {
          if (navigator.sendBeacon) navigator.sendBeacon(to);
          else fetch(to, { method: 'POST', keepalive: true, credentials: 'same-origin' });
        } catch (err) { /* the link must open regardless */ }
        // Deliberately no return: the link still navigates.
      }

      var co = e.target.closest('[data-checkout]');
      if (co) {
        var act = co.getAttribute('data-checkout');
        if (act === 'again') { var held = readCheckout(); if (held) sendCheckout(held, null); else paintPanel(); return; }
        if (act === 'pick') {
          // The guest chose the time offered; nothing is chosen for them.
          form.when = 'scheduled';
          draft.fDate = co.getAttribute('data-date');
          draft.fTime = co.getAttribute('data-time');
          rememberForm();
          paintPanel();
          return;
        }
        if (act === 'back') { paintPanel(); return; }
      }

      var payact = e.target.closest('[data-payact]');
      var pact = payact && payact.getAttribute('data-payact');
      var pid = payact && payact.getAttribute('data-pid');
      if (pid && (pact === 'recheck' || pact === 'cancelpay' || pact === 'ack')) {
        if (!window.KairoPay) return;
        if (pact === 'ack') { window.KairoPay.forget(pid); closePanel(); return; }
        payact.disabled = true;
        var asking = pact === 'recheck' ? window.KairoPay.statusOf(pid) : window.KairoPay.cancel(pid);
        asking.then(function (payment) {
          payact.disabled = false;
          resolved(payment, pid);
        }, function () { payact.disabled = false; });
        return;
      }
      // Also where nothing was to be paid online: the menu moved under an order on arrival.
      if (pact === 'reload') { window.location.reload(); return; }
      if (payact) {
        if (!pending) return;
        if (payact.getAttribute('data-payact') === 'retry') {
          beforeNewOrder(function () { if (pending) showPaymentStep(); });
        } else {
          /* Paying on arrival is the same dinner by another road: never while a
             payment for it may still be taken (DP-25-02). The message must say
             what will actually happen, so the choice is corrected before the
             order is written. */
          var same = pending;
          beforeNewOrder(function () {
            if (!pending || pending !== same) return;
            pending.data.pay = 'onsite';
            form.pay = 'onsite';
            pending.paymentId = null;
            handOver(null);
          });
        }
        return;
      }

      var when = e.target.closest('[data-when]');
      if (when) {
        form.when = when.getAttribute('data-when');
        rememberForm();
        paintPanel();
      }
    });

    document.addEventListener('change', function (e) {
      if (e.target.id === 'fBusiness') {
        form.business = e.target.checked;
        var wrap = document.getElementById('fCompanyWrap');
        var note = document.getElementById('cartLeadNote');
        if (wrap) wrap.hidden = !form.business;
        if (note) note.hidden = !form.business;
        // Ticking the box can waive the delivery fee, so the total moves.
        paintSums();
      }
    });

    document.addEventListener('submit', function (e) {
      if (e.target.id === 'cartForm') submitOrder(e);
      if (e.target.id === 'cartRecoverForm') { e.preventDefault(); submitRecovery(); }
    });

    document.addEventListener('click', function (e) {
      if (e.target.id === 'cartCopy') copyOrder(e.target);
    });

    // <details> fires toggle, not click, and only then is the QR worth drawing.
    document.addEventListener('toggle', function (e) {
      if (e.target.id === 'cartFallback' && e.target.open) paintQr();
    }, true);

    document.addEventListener('input', function (e) {
      if (!e.target.id || DRAFT_FIELDS.indexOf(e.target.id) === -1) return;
      draft[e.target.id] = e.target.value;
      if (e.target.classList.contains('is-invalid') && e.target.value.trim()) {
        e.target.classList.remove('is-invalid');
      }
      // The postcode changes the fee and therefore the total, so the summary
      // is repainted in place — a full repaint would steal the caret.
      if (e.target.id === 'fPlz' || e.target.id === 'fPlzOther') paintSums();
      // A new time can move the order into or out of the collection-only lunch
      // window, so the delivery/pickup control is repainted with the hint.
      if (e.target.id === 'fCode') paintTypes();
      if (e.target.id === 'fDate' || e.target.id === 'fTime') { paintWhen(); paintTypes(); }
    });

    // Deep link used by the business section and the "order now" buttons.
    document.addEventListener('click', function (e) {
      var open = e.target.closest('[data-open-cart]');
      if (open) { e.preventDefault(); openPanel(); }
    });
  }

  /* =========================================================================
     Config-driven page content
     ========================================================================= */

  function applyConfig() {
    document.body.classList.toggle("pickup-only", pickupOnly());
    var guide = document.querySelector('.pickup-guide');
    if (guide) guide.hidden = !pickupOnly();
    var b = CFG.business || {};
    var minRule = (CFG.order && CFG.order.minimumOrder) || {};

    // Sections that config can switch off entirely.
    if (!b.enabled) {
      [].forEach.call(document.querySelectorAll('[data-requires="business"]'), function (el) {
        el.hidden = true;
      });
    }

    // Numbers written once in config, shown in many places.
    var values = {
      freeDeliveryFrom: b.freeDeliveryFrom,
      leadTimeHours: b.leadTimeHours,
      discount: CFG.order.directDiscountPercent,
      businessPickupDiscount: CFG.order.businessPickupDiscountPercent,
      /* Empty when a driver is out for the whole opening, so copy that promises
         delivery carries the restriction only while there is one to carry, and
         falls silent by itself the day a midday driver exists. Filled here
         rather than left to the pass below: a value substituted into copy is
         not rescanned for placeholders of its own.

         The caveat has to appear wherever delivery is promised, not only in the
         hours block. A guest reading "free delivery from 100 €" has no way to
         know that nothing is delivered before 18:00 unless the sentence that
         promises it says so. */
      deliveryClause: deliveryFrom()
        ? fill(t().deliveryClause, { from: deliveryFrom() })
        : '',
      // How far we deliver, counted from the zone list rather than written
      // into the copy as "over 30" and left to rot when a postcode is added.
      deliveryPostcodes: ((CFG.delivery && CFG.delivery.zones) || []).length,
      // Printed by the festival band. A bound, not a measurement — see the
      // note in config.js — and written once there so all three languages
      // change together.
      ringDistanceKm: (CFG.event || {}).ringDistanceKm,
      /* The holiday band's three dates, written from the two the restaurant
         saved at /admin and in the reader's own language. The last day closed is DERIVED from the
         day we are back rather than stored beside it: two dates that have to
         stay one apart are one date, and the one nobody would notice going
         wrong is the one in the middle. */
      holidayFrom: dayMonth((CFG.holiday || {}).from),
      holidayTo: dayMonth(dayBefore((CFG.holiday || {}).until)),
      holidayBack: dayMonth((CFG.holiday || {}).until),
      closureCode: (CFG.order.closureCode || {}).code,
      closureCodeTo: codeLastDay(),
      closurePercent: (CFG.order.closureCode || {}).percent,
      seasonPercent: (CFG.order.seasonOffer || {}).percent,
      seasonCode: (CFG.order.seasonOffer || {}).code,
      // The two delivery rules as sentences, written from the same config the
      // basket applies. Wherever a page shows a minimum or a threshold it can
      // print the rule with it, and neither can be edited into disagreeing
      // with what the basket actually charges. Both fall silent by themselves:
      // a minimum asked of everyone, or no threshold at all, needs no caveat.
      // Printed only while it is exactly true: a minimum asked of deliveries
      // and never of a pickup — of private deliveries only (minimumClause) or,
      // since 23.10.2026, of every delivery, private or company
      // (minimumClauseAll). Change the rule in config and the sentence follows,
      // or stops being written, rather than becoming a small lie.
      minimumClause: (minRule.delivery === true && minRule.pickup !== true)
        ? (minRule.business === true ? t().minimumClauseAll : t().minimumClause) : '',
      freeDeliveryAll: b.freeDeliveryFrom != null
        ? fill(t().freeDeliveryAll, { freeDeliveryFrom: b.freeDeliveryFrom })
        : ''
    };

    bandValues = values;

    [].forEach.call(document.querySelectorAll('[data-cfg]'), function (el) {
      var value = values[el.getAttribute('data-cfg')];
      if (value !== undefined && value !== null) el.textContent = value;
    });

    // Translated copy carries {placeholders} instead of literal numbers, so a
    // changed threshold updates the German and the English wording at once.
    // The markup keeps the current numbers as its no-JavaScript fallback.
    [].forEach.call(document.querySelectorAll('.t[data-de]'), function (el) {
      var tpl = pickupOnly() ? el.getAttribute('data-pickup-' + lang()) : null;
      if (tpl === null) tpl = el.getAttribute('data-' + lang());
      if (!tpl || tpl.indexOf('{') === -1) return;
      el.textContent = fillFrom(tpl, values);
    });

    renderDeliveryNotice();
    renderAllergens();
    renderPaymentNote();
    renderBusinessHours();
    renderAreas();
    renderFaqHours();
    updateFaqSchema();
    updateServiceSchema();

    // Corporate enquiry links carry a prefilled, structured template.
    [].forEach.call(document.querySelectorAll('[data-wa-template]'), function (el) {
      el.setAttribute('href', 'https://wa.me/' + CFG.whatsapp.number + '?text=' +
        encodeURIComponent(businessTemplate(el.getAttribute('data-wa-template'))));
    });

    // Online payment is only advertised once the server confirms it works.
    var canPayOnline = onlinePayEnabled();
    [].forEach.call(document.querySelectorAll('[data-requires="paypal"]'), function (el) {
      el.hidden = !canPayOnline;
    });

    renderBands();

    if (!CFG.order.cartEnabled) {
      document.body.classList.add('no-cart');
    }
  }

  /* --- the dated bands: a holiday, and an event next door -------------------
     Two announcements with two different authors. The festival next door is
     set by a developer in config.js, because that is where a date somebody
     else publishes belongs; the holiday is set by the restaurant at /admin and
     arrives in the live island, because a fortnight away is the restaurant's
     own calendar and waiting for a deploy is how a site announces a holiday
     that ended last week.

     Both are read against the clock, on every tick, exactly as the closure and
     the extension are. Berlin calendar dates all the way down: `berlinNow().iso`
     is 'YYYY-MM-DD' and so are the bounds, so this is a string comparison — no
     Date parsing, no timezone of its own, and no way for a band to be a day out
     for a reader in Cairo. Nothing has to run for either to lapse, and nobody
     has to remember to take one down.

     They differ in when they GO UP, and deliberately. The festival band is up
     for the days of the festival: it advertises something happening, and
     before it starts there is nothing to say. The holiday band is up from the
     moment it is saved until the day we are back: it warns of an absence, and
     a warning that arrives on the first morning of the absence has missed
     everyone who was going to order this week. So the restaurant announces it
     by saving it, and the copy reads the same either side of the first day —
     "closed from the 9th to the 18th, back on the 19th" is as true in August
     as it is on the 12th.

     `until` is EXCLUSIVE in both: for the festival it is the morning after, for
     the holiday it is the day we are back. That is what lets the last day be
     derived rather than stored, and two dates that must stay one apart cannot
     drift when only one of them is written down.

     Only one bar is ever up. Two announcement bars stacked read as one bar
     with a fold in it, so they are ranked by what they cost to get wrong: a
     holiday says we are shut and outranks both, a festival next door outranks
     the standing office-lunch offer, and the offer is still in the nav and
     still has its own page either way.
  ------------------------------------------------------------------------- */
  function bandRunning(block, now) {
    var b = block || {};
    if (!b.enabled || !b.from || !b.until) return false;
    var today = (now || berlinNow() || {}).iso;
    return !!today && today >= b.from && today < b.until;
  }

  /* The server already refuses to serve a holiday whose last day has passed;
     this asks again because a page does not reload at midnight. A tab open on
     the morning we reopen has an island saying we are away, and that is the
     one morning the band costs a day of orders. */
  function holidayRunning(now) {
    var h = CFG.holiday;
    if (!h || !h.from || !h.until) return false;
    var today = (now || berlinNow() || {}).iso;
    return !!today && today < h.until;
  }

  function fillFrom(tpl, values) {
    return tpl.replace(/\{(\w+)\}/g, function (whole, key) {
      return values[key] !== undefined && values[key] !== null ? values[key] : whole;
    });
  }

  /* A band that is not up says nothing, and is not merely out of sight: an
     offer that has ended, left in the page under `hidden`, is still there for
     everything that reads the page instead of looking at it. The words live in
     the data-* attributes and are written the minute the band goes up.
     worker/bands.js does the same before the page is sent. */
  var bandValues = {};
  function setBand(name, on) {
    [].forEach.call(document.querySelectorAll('[data-requires="' + name + '"]'), function (el) {
      el.hidden = !on;
      var texts = el.classList.contains('t') ? [el] : [].slice.call(el.querySelectorAll('.t'));
      texts.forEach(function (node) {
        var text = on ? fillFrom(node.getAttribute('data-' + lang()) || '', bandValues) : '';
        if (node.textContent !== text) node.textContent = text;
      });
    });
  }

  /* One band at a time, and which one is not a preference. A holiday says the
     kitchen is shut; the other two invite an order — so while it runs it is
     the only thing the bar can honestly say, and both of the others stand
     down. Every condition is recomputed here rather than latched, so the
     festival band and the corporate bar come back on the tick after the
     holiday ends, without a reload. */
  function renderBands(now) {
    var holiday = holidayRunning(now);
    var season = !holiday && !festivePreview() && seasonOffer(now);
    var greeting = !holiday && !season && (!!festivePreview() || greetingRunning(now));
    var event = !holiday && !season && !greeting && bandRunning(CFG.event, now);
    var businessOn = !!(CFG.business || {}).enabled && !holiday && !season && !greeting && !event;

    setBand('holiday', holiday);
    // Inside the holiday band, so it is asked after it and has the last word on itself.
    setBand('closure-code', holiday && !!closureOffer(now));
    setBand('celebration', greeting);
    setBand('season-offer', season);
    setBand('event', event);
    [].forEach.call(document.querySelectorAll('.announce[data-requires="business"]'), function (el) {
      el.hidden = !businessOn;
    });
    dressBand(holiday ? CFG.holiday : season || (greeting ? (CFG.celebration || {}) : null), holiday, now);
  }

  /* A greeting for days the kitchen is open. Shown on its own days only, like the festival: it
     celebrates something that is happening, it does not warn of anything. */
  function greetingRunning(now) {
    var c = CFG.celebration;
    var today = (now || berlinNow() || {}).iso;
    return !!(c && c.from && c.until && today && today >= c.from && today < c.until);
  }

  /* `/?feier=ramadan` shows how an occasion looks, to whoever opens that address and to nobody
     else. It changes the pictures and never whether we are open. */
  function festivePreview() {
    var hit = /[?&]feier=([a-z]+)/.exec(location.search);
    return hit ? hit[1] : '';
  }

  /* When the door opens again after the holiday: the first opening on or after the day we are
     back, as an instant. NaN where the week has none, and then nothing is counted down. */
  function reopensAt(iso) {
    for (var i = 0, ms = Date.parse(iso + 'T12:00:00Z'); i < 14; i++, ms += 86400000) {
      var day = new Date(ms).toISOString().slice(0, 10);
      var slot = slotsFor(dayKeyFromISO(day))[0];
      if (!slot) continue;
      var guess = Date.parse(day + 'T' + slot.from + ':00Z');
      var ahead = (berlinNow(new Date(guess)).minutes - hhmm(slot.from) + 1440) % 1440;
      return guess - ahead * 60000;
    }
    return NaN;
  }

  /* The pictures, the lights and the opening scene are festive.js, fetched only while there is
     something to celebrate: the rest of the year nobody pays for them. If it never arrives, the
     band above still says everything there is to know. */
  var festiveAsked = false;
  function dressBand(block, closed, now) {
    var theme = block && (festivePreview() || block.theme);
    if (!theme || theme === 'simple') {
      if (window.KairoFestive) window.KairoFestive.undress();
      return;
    }
    if (!window.KairoFestive) {
      if (festiveAsked) return;
      festiveAsked = true;
      var script = document.createElement('script');
      script.src = '/festive.js?v=newyear-1';
      script.onload = function () { renderBands(); };
      document.head.appendChild(script);
      return;
    }
    var away = closed && (now || berlinNow()).iso >= block.from;
    window.KairoFestive.dress(
      document.querySelector(closed ? '.announce-holiday' : '.announce-greeting:not([hidden])'), {
        theme: theme,
        from: block.from || todayISO(),
        until: block.until || todayISO(),
        reopensAt: away ? reopensAt(block.until) : NaN,
        preview: !!festivePreview()
      });
  }

  /* --- what the page says about delivery times ----------------------------
     One sentence, built from config, printed everywhere the delivery shift is
     mentioned: the corporate section, under the opening hours, in the delivery
     area and in the FAQ. Three places that each described it in their own words
     is how a site ends up promising delivery in one paragraph and refusing it
     in the next.
  ------------------------------------------------------------------------- */

  /* Silent by itself when a driver is out for the whole opening. That is the
     point: the day a midday driver is hired, `deliveryFrom` is emptied at
     /admin and every sentence describing the restriction disappears from the
     site at once, rather than being hunted down in four files. */
  function deliveryNotice() {
    var from = deliveryFrom();
    if (!from) return '';
    return fill(t().deliveryNotice, { from: from });
  }

  // `.delivery-note` carries the sentence; `[data-requires="delivery"]` is the
  // container that disappears entirely when there is nothing to say — an FAQ
  // entry with an empty answer would otherwise sit there looking broken, and
  // would be picked up by the FAQ structured data.
  function renderDeliveryNotice() {
    var text = deliveryNotice();
    [].forEach.call(document.querySelectorAll('.delivery-note'), function (el) {
      el.textContent = text;
    });
    [].forEach.call(document.querySelectorAll('[data-requires="delivery"]'), function (el) {
      el.hidden = !text;
    });
  }

  /* --- the ordering switch -------------------------------------------------
     One sentence, in the guest's own language, wherever an order would have
     started. It says three things and no more: that we are not taking orders,
     when we will be, and how to reach a person now. Why the kitchen stopped is
     nobody's business but ours.
  ------------------------------------------------------------------------- */

  // '4917679906621' -> '+49 176 79906621'. Built from the one number in
  // config.js rather than typed again: a number written twice is a number that
  // will be right in one of the two places.
  function phoneDisplay() {
    var n = String((CFG.whatsapp && CFG.whatsapp.number) || '').replace(/\D/g, '');
    return n.length > 5 ? '+' + n.slice(0, 2) + ' ' + n.slice(2, 5) + ' ' + n.slice(5) : n;
  }

  function berlinClock(ms) {
    try {
      return new Intl.DateTimeFormat('de-DE', {
        timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hour12: false
      }).format(new Date(ms));
    } catch (e) { return ''; }
  }

  function berlinDayOf(ms) {
    try {
      return new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    } catch (e) { return ''; }
  }

  // "Montag, 17. August" / "Monday, 17 August" / Arabic — in the reader's own
  // language, which a bare date string could never be.
  function berlinDate(ms) {
    try {
      return new Intl.DateTimeFormat(DATE_LOCALE[lang()], {
        timeZone: 'Europe/Berlin', weekday: 'long', day: 'numeric', month: 'long'
      }).format(new Date(ms));
    } catch (e) { return berlinDayOf(ms); }
  }

  /* A calendar date in the reader's own language and without a weekday: a band
     names days, not appointments, and "Mittwoch, 9. September" in a sentence
     that already carries two more dates reads as a timetable. Parsed at midday
     UTC and formatted in UTC so that no timezone can shift it onto the day
     before — the value is a calendar date, not a moment. */
  function dayMonth(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return '';
    try {
      return new Intl.DateTimeFormat(DATE_LOCALE[lang()], {
        timeZone: 'UTC', day: 'numeric', month: 'long'
      }).format(new Date(iso + 'T12:00:00Z'));
    } catch (e) { return iso; }
  }

  /* The day before an exclusive end date. Midday UTC again, so a month or a
     year boundary is arithmetic and not a special case. */
  function dayBefore(iso) {
    var ms = Date.parse(String(iso || '') + 'T12:00:00Z');
    return isNaN(ms) ? '' : new Date(ms - 86400000).toISOString().slice(0, 10);
  }

  var OFF_REASON = {
    demand: 'offDemand', emergency: 'offEmergency', holiday: 'offHoliday'
  };

  /* Three sentences, each able to fall silent: why, when we are back, and how
     to reach a person. Assembled rather than written out in every combination,
     so a new reason is one string in three dictionaries and nothing else. */
  function orderingNotice() {
    if (orderingOpen()) return '';
    var L = t();
    /* Closed with no end anybody can read is not a shape the server produces —
       normaliseOrdering() turns it back into "open" — but the notice is the
       one thing that must still say something if it ever arrives. */
    var off = closureEnds() || { reason: LIVE.ordering.reason, namedEnd: false, at: NaN };
    var at = off.at;

    var why = L[OFF_REASON[off.reason]] || L.offNone;

    var when = L.offBackSoon;
    if (off.namedEnd && isFinite(at)) {
      /* Today gets a clock, another day gets a date. Naming a weekday for
         something six hours away reads as evasive; naming a time for something
         eleven days away reads as nonsense. */
      when = berlinDayOf(at) === berlinNow().iso
        ? fill(L.offBackAt, { time: berlinClock(at) })
        : fill(off.reason === 'holiday' ? L.offHolidayBackOn : L.offBackOn, { date: berlinDate(at) });
    }

    /* The way out, named. Without this the notice is a closed door; with it,
       it is a closed door and a bell — and the basket the guest already filled
       is still worth something. */
    var later = '';
    if (isFinite(at)) {
      later = ' ' + fill(L.offOrderLater, {
        resumes: berlinDayOf(at) === berlinNow().iso
          ? berlinClock(at) + (lang() === 'de' ? ' Uhr' : '')
          : berlinDate(at)
      });
    }

    return why + ' ' + when + later + ' ' + fill(L.offContact, { phone: phoneDisplay() });
  }

  /* `.order-off` carries the sentence; the attribute on <html> is what dims
     the buttons. The Worker sets that attribute too, before the page is sent,
     so the buttons are never live for the moment it takes this to run. */
  function renderOrdering() {
    var off = !orderingOpen();
    var text = orderingNotice();

    document.documentElement.setAttribute('data-ordering', off ? 'off' : 'on');
    [].forEach.call(document.querySelectorAll('.order-off'), function (el) {
      el.textContent = text;
      el.hidden = !off;
    });

    var send = document.getElementById('cartSend');
    if (send) {
      var blocked = orderingBlocksChoice();
      send.disabled = blocked;
      if (blocked) send.setAttribute('aria-describedby', 'cartOrderOff');
      else send.removeAttribute('aria-describedby');
    }
  }

  // Visible delivery-area list. Same data as the basket, so a price change in
  // the spreadsheet updates the marketing copy and the checkout together.
  //
  // Stepped by price: one step per pair of minimum order and delivery fee,
  // cheapest first — by minimum, then by fee inside the same minimum (owner,
  // 26.11.2026). A guest reads down a staircase that only ever climbs, finds
  // their town, and has both figures in the heading above it instead of
  // decoding a fee on every row. Inside a step the towns stay alphabetical,
  // because a guest looks for their town by name.
  //
  // Both figures come from the same spreadsheet row the basket charges, so the
  // page cannot promise one price and invoice another.
  function areaSteps(rows) {
    var steps = [];
    var byKey = {};
    rows.forEach(function (row) {
      var min = Number(row[3]) || 0;
      var fee = Number(row[4]) || 0;
      var key = min + '|' + fee;
      if (!byKey[key]) { byKey[key] = { min: min, fee: fee, towns: [] }; steps.push(byKey[key]); }
      byKey[key].towns.push(row);
    });
    steps.sort(function (a, b) { return a.min - b.min || a.fee - b.fee; });
    steps.forEach(function (step) {
      step.towns.sort(function (a, b) {
        return String(a[1]).localeCompare(String(b[1]), 'de') ||
               String(a[0]).localeCompare(String(b[0]));
      });
    });
    return steps;
  }

  function renderAreas() {
    if (pickupOnly()) {
      var saved = document.getElementById("areasList");
      if (saved) saved.innerHTML = "";
      return;
    }
    var host = document.getElementById('areasList');
    if (!host) return;
    var rows = (CFG.delivery && CFG.delivery.zones) || [];
    if (!rows.length) { host.innerHTML = ''; return; }

    var L = t();
    host.innerHTML = areaSteps(rows).map(function (step) {
      var towns = step.towns.map(function (row) {
        return '<li class="area">' +
          '<span class="area-city">' + escapeHtml(areaName(row)) + '</span>' +
          '<span class="area-plz">' + escapeHtml(row[0]) + '</span>' +
          '</li>';
      }).join('');

      return '<div class="area-tier" data-min="' + step.min + '" data-fee="' + step.fee + '">' +
        '<h3 class="area-tier-title">' +
          '<span class="area-tier-min">' + fill(L.areaMinOrder, { min: step.min }) + '</span>' +
          '<span class="area-tier-fee' + (step.fee > 0 ? '' : ' is-free') + '">' +
            (step.fee > 0 ? fill(L.areaFeeLine, { fee: '<bdi>' + money(step.fee) + '</bdi>' }) : L.areaFreeLine) +
          '</span>' +
        '</h3>' +
        '<ul class="area-towns">' + towns + '</ul>' +
        '</div>';
    }).join('');
  }

  // The opening-hours answer is written from config, never typed by hand, so
  // it can never contradict the table above it.
  function renderFaqHours() {
    var host = document.querySelector('.faq-hours');
    if (!host) return;
    var L = t();

    var lines = DAY_KEYS.map(function (key) {
      var slots = slotsFor(key);
      return L.days[key] + ': ' + (slots.length
        ? slots.map(function (s) { return s.from + '–' + s.to; }).join(', ')
        : L.closed);
    });

    host.textContent = L.faqHoursLead + lines.join(' · ') + '. ' +
      (deliveryNotice() ? deliveryNotice() + ' ' : '') + L.faqHoursTail;
  }

  // FAQPage built from the rendered <details>, so an edited answer updates the
  // structured data automatically and the two can never disagree.
  function buildFaqSchema() {
    var items = document.querySelectorAll('#faq .faq-item');
    if (!items.length) return null;
    var entities = [];
    [].forEach.call(items, function (item) {
      if (item.hidden) return;
      var q = item.querySelector('summary');
      var a = item.querySelector('.faq-answer');
      if (!q || !a) return;
      var answer = a.textContent.replace(/\s+/g, ' ').trim();
      if (!answer) return;
      entities.push({
        '@type': 'Question',
        name: q.textContent.replace(/\s+/g, ' ').trim(),
        acceptedAnswer: { '@type': 'Answer', text: answer }
      });
    });
    if (!entities.length) return null;
    return { '@context': 'https://schema.org', '@type': 'FAQPage',
             inLanguage: lang(), mainEntity: entities };
  }

  function updateFaqSchema() {
    var node = document.getElementById('faqSchema');
    if (!node) return;
    var data = buildFaqSchema();
    node.textContent = data ? JSON.stringify(data, null, 2) : '';
  }

  // The delivery shift itself is stated by the notice at the top of the
  // section, so this line only adds what the notice does not: that anything
  // outside those hours is still possible, by arrangement.
  function renderBusinessHours() {
    if (pickupOnly()) {
      // The Worker publishes the complete saved week in translated attributes.
      // Leave it intact rather than treating Tuesday as every day's schedule.
      var h = document.getElementById("businessHours");
      if (h && !h.getAttribute('data-de')) h.textContent = t().pickupLabel;
      return;
    }
    var host = document.getElementById('businessHours');
    if (!host) return;
    var L = t();
    host.textContent = deliveryNotice() ? L.hoursByArrangement : L.businessByArrangement;
  }

  // The template asks for what actually decides the order — budget and time —
  // and no longer for a head count, which told us nothing we could cook from.
  function businessTemplate(kind) {
    if (pickupOnly()) return t().waPickup;
    var L = t();
    return kind === 'business' ? L.waBusiness : L.waSimple;
  }

  /* =========================================================================
     Boot
     ========================================================================= */

  function init() {
    applyConfig();
    renderHours();
    renderOrdering();

    // The basket has no menu of its own — it reads the dishes out of the page.
    // A page that carries no menu (the corporate catering page) still wants
    // the hours, the config-driven copy and the structured data, but must not
    // grow a floating basket button for a menu that is not there, and must
    // never reach for the checkout: it is not the page the relaxed CSP names.
    var hasMenu = !!document.querySelector('.mitem[data-item]');

    /* The page guests order from, even while its menu cannot be told: money already taken and an
       order already sent are asked about all the same. There is nothing to put in a basket then,
       and the basket from before stays stored, unread, until there is a menu again. */
    var orderingPage = hasMenu || !!document.querySelector('#speisekarte .menu-section');
    if (CFG.order.cartEnabled && orderingPage && !hasMenu) {
      buildPanel();
      wireEvents();
      renderOrdering();
      recoverPayment();
      resumeCheckout();
    }

    if (CFG.order.cartEnabled && hasMenu) {
      collectItems();
      loadCart();
      /* A basket outlives a service. Anything the kitchen has run out of since
         it was filled goes now, before a total is drawn from it — otherwise
         the guest reads a figure the server will refuse to charge. */
      var gone = dropSoldOut();
      buildPanel();
      wireEvents();
      paint();
      if (gone.length || offMenuDropped) {
        if (offMenuDropped) saveCart();
        notifySoldOut(gone);
      }
      tellOldMenu();
      // A payment that was taken but never handed over must not be lost
      // because the guest refreshed at the wrong moment.
      recoverPayment();
      resumeCheckout();
    }

    // Language switch repaints everything that carries generated text.
    document.addEventListener('kairo:lang', function () {
      renderHours();
      renderOrdering();
      applyConfig();
      if (CFG.order.cartEnabled && hasMenu) {
        paint();
        paintChooser();
        tellOldMenu();
      } else if (CFG.order.cartEnabled && orderingPage) paint();
    });

    // Keep "open now" honest on a tab left open across closing time — and the
    // ordering switch too, which ends by the clock rather than by anybody
    // coming back to release it.
    setInterval(function () {
      renderStatus(berlinNow());
      renderOrdering();
      /* Tonight's two notes end by the clock as well, and a tab left open past
         midnight would otherwise keep saying "today we deliver from 15:00"
         while the basket had already gone back to the standing shift — a note
         contradicting the button, which is the one thing it must not do. */
      renderExtensionNote();
      renderBands();
    }, 60000);
  }

  // Registered at module level, not inside init(): app.js fetches reviews.json
  // and a cached response could resolve before DOMContentLoaded, which would
  // lose the rating. aggregateRating is only ever emitted for figures actually
  // rendered on the page — inventing them is a structured-data violation.
  document.addEventListener('kairo:reviews', function (e) {
    var detail = e.detail || {};
    schemaRating = detail.rating && detail.total ? { value: detail.rating, count: detail.total } : null;
    updateSchemaHours();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
