// Kettle web app (served at /go/app.js). Plain browser JS, no build step.
// Rules: the token lives only in localStorage and is sent only as an Authorization header;
// all text from the server is inserted as text nodes, never parsed as HTML.
(function () {
  "use strict";

  var LS = {
    me: "kettle.me",
    token: "kettle.token",
    from: "kettle.fromCrs",
    phone: "kettle.otherPhone",
    message: "kettle.lastMessage",
  };
  /** Travellers from /go/config.json: [{ id, name }]. */
  var PEOPLE = [];
  var MODES = [
    { id: "drive", label: "Drive", emoji: "🚗" },
    { id: "walk", label: "Walk", emoji: "🚶" },
    { id: "transit", label: "Tube / bus", emoji: "🚇" },
    { id: "train", label: "Train", emoji: "🚆" },
  ];
  var ACTIVE = { enRoute: true, late: true, cancelled: true };
  var app = document.getElementById("app");
  var pollTimer = null;

  // ---------- helpers ----------

  function cap(s) {
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  }

  function modeInfo(id) {
    for (var i = 0; i < MODES.length; i++) if (MODES[i].id === id) return MODES[i];
    return MODES[0];
  }

  /** h("button", { class: "big", onclick: fn }, "text", childNode) */
  function h(tag, props) {
    var el = document.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v == null || v === false) return;
      if (k.slice(0, 2) === "on") el[k] = v;
      else if (k === "class") el.className = v;
      else if (k === "value") el.value = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    });
    for (var i = 2; i < arguments.length; i++) {
      var kids = [].concat(arguments[i]);
      for (var j = 0; j < kids.length; j++) {
        var c = kids[j];
        if (c == null || c === false) continue;
        el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
      }
    }
    return el;
  }

  function show() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    var nodes = Array.prototype.slice.call(arguments);
    while (app.firstChild) app.removeChild(app.firstChild);
    nodes.forEach(function (n) {
      if (n) app.appendChild(n);
    });
    window.scrollTo(0, 0);
  }

  function me() {
    return localStorage.getItem(LS.me);
  }

  function nameOf(id) {
    for (var i = 0; i < PEOPLE.length; i++) if (PEOPLE[i].id === id) return PEOPLE[i].name;
    return cap(id);
  }

  /** The other person's name if there's exactly one, else null. */
  function otherName() {
    var others = PEOPLE.filter(function (p) {
      return p.id !== me();
    });
    return others.length === 1 ? others[0].name : null;
  }

  function ApiError(message, status) {
    this.message = message;
    this.status = status;
  }

  /** Same-origin JSON call. The token goes only in the Authorization header. */
  function api(method, path, body) {
    var headers = { authorization: "Bearer " + (localStorage.getItem(LS.token) || "") };
    if (body) headers["content-type"] = "application/json";
    return fetch(path, {
      method: method,
      headers: headers,
      cache: "no-store",
      body: body ? JSON.stringify(body) : undefined,
    }).then(
      function (res) {
        return res
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            if (res.status === 401) throw new ApiError("The household token was refused. Check it in Settings.", 401);
            if (!res.ok) throw new ApiError((data && data.error) || "Something went wrong (" + res.status + ")", res.status);
            return data;
          });
      },
      function () {
        throw new ApiError("No connection. Check your signal and try again.", 0);
      }
    );
  }

  function errorText(e) {
    return e && e.message ? e.message : "Something went wrong";
  }

  function header(title, back) {
    return h(
      "div",
      { class: "top" },
      h("h1", null, title),
      back ? h("button", { class: "quiet", onclick: back }, "Back") : null
    );
  }

  /** iOS Messages link with the text filled in. */
  function smsHref(phone, message) {
    return "sms:" + (phone || "").replace(/[^0-9+]/g, "") + "&body=" + encodeURIComponent(message);
  }

  function position() {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) return reject(new Error("This browser can't share your location."));
      navigator.geolocation.getCurrentPosition(
        function (p) {
          resolve({ lat: p.coords.latitude, lon: p.coords.longitude });
        },
        function (err) {
          reject(
            new Error(
              err && err.code === 1
                ? "Location is off for Kettle. Allow it in Settings → Privacy & Security → Location Services → Safari Websites."
                : "Couldn't get your location. Try again."
            )
          );
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
      );
    });
  }

  // ---------- screens ----------

  function setupScreen(errorMessage) {
    var chosen = me();
    var buttons = {};
    var token = h("input", {
      type: "password",
      autocomplete: "current-password",
      placeholder: "Paste the household token",
      value: localStorage.getItem(LS.token) || "",
    });
    var msg = h("p", { class: "error" }, errorMessage || "");
    function pick(id) {
      chosen = id;
      Object.keys(buttons).forEach(function (k) {
        buttons[k].className = "big" + (k === id ? " chosen" : "");
      });
    }
    PEOPLE.forEach(function (p) {
      buttons[p.id] = h("button", { class: "big", onclick: function () { pick(p.id); } }, p.name);
    });
    if (chosen && buttons[chosen]) pick(chosen);
    else chosen = null;

    var save = h("button", {
      class: "primary big",
      onclick: function () {
        var t = token.value.trim();
        if (!chosen) return (msg.textContent = "Choose who you are.");
        if (!t) return (msg.textContent = "Paste the household token.");
        save.disabled = true;
        msg.textContent = "";
        localStorage.setItem(LS.me, chosen);
        localStorage.setItem(LS.token, t);
        api("GET", "/places").then(
          function () {
            homeScreen();
          },
          function (e) {
            save.disabled = false;
            if (e.status === 401) localStorage.removeItem(LS.token);
            msg.textContent = errorText(e);
          }
        );
      },
    }, "Save");

    show(
      h("h1", null, "Kettle"),
      h("p", { class: "muted" }, "Set up this phone once. Both are kept only on this phone."),
      h("h2", null, "Who are you?"),
      h("div", { class: "row" }, PEOPLE.map(function (p) { return buttons[p.id]; })),
      h("h2", null, "Household token"),
      token,
      msg,
      save
    );
  }

  function homeScreen() {
    show(h("p", { class: "muted" }, "Loading…"));
    Promise.all([api("GET", "/status"), api("GET", "/places")]).then(
      function (r) {
        var mine = (r[0].trips || []).filter(function (t) {
          return t.traveller.toLowerCase() === me();
        })[0];
        if (mine && ACTIVE[mine.status]) return tripScreen(mine);
        placesScreen(r[1].places || [], mine);
      },
      function (e) {
        if (e.status === 401) return setupScreen(errorText(e));
        show(
          header("Kettle"),
          h("p", { class: "error" }, errorText(e)),
          h("button", { class: "primary", onclick: homeScreen }, "Try again")
        );
      }
    );
  }

  function placesScreen(places, recent) {
    var list = places.map(function (p) {
      var m = modeInfo(p.mode);
      return h(
        "button",
        { class: "big", onclick: function () { modeScreen(p); } },
        p.name,
        h("span", { class: "sub" }, m.emoji + " usually " + m.label.toLowerCase())
      );
    });
    show(
      h(
        "div",
        { class: "top" },
        h("h1", null, "Where to?"),
        h("button", { class: "quiet", onclick: settingsScreen }, "Settings")
      ),
      recent && recent.status === "arrived"
        ? h("p", null, h("span", { class: "badge" }, recent.statusText + " · " + recent.destinationName))
        : null,
      list.length
        ? h("div", { class: "stack" }, list)
        : h(
            "div",
            { class: "stack" },
            h("p", { class: "muted" }, "No places yet. Add home, work and anywhere else you go."),
            h("button", { class: "primary", onclick: function () { placeForm(null); } }, "Add a place")
          )
    );
  }

  function modeScreen(place) {
    var ordered = [modeInfo(place.mode)].concat(
      MODES.filter(function (m) {
        return m.id !== place.mode;
      })
    );
    show(
      header(place.name, homeScreen),
      h("p", { class: "muted" }, "How are you going?"),
      h(
        "div",
        { class: "stack" },
        ordered.map(function (m, i) {
          return h(
            "button",
            {
              class: "big" + (i === 0 ? " primary" : ""),
              onclick: function () {
                if (m.id === "train") trainScreen(place);
                else startTrip(place, m.id, null);
              },
            },
            m.emoji + " " + m.label,
            i === 0 ? h("span", { class: "sub" }, "usual") : null
          );
        })
      )
    );
  }

  function trainScreen(place) {
    if (!place.station) {
      return show(
        header("Train", function () { modeScreen(place); }),
        h("p", null, "Add the station nearest " + place.name + " in Settings first."),
        h("button", { class: "primary", onclick: function () { placeForm(place); } }, "Edit " + place.name)
      );
    }
    var from = h("input", {
      value: localStorage.getItem(LS.from) || "",
      placeholder: "e.g. PAD",
      maxlength: "3",
      autocapitalize: "characters",
      autocomplete: "off",
    });
    var out = h("div", { class: "stack" });

    function load() {
      var crs = from.value.trim().toUpperCase();
      while (out.firstChild) out.removeChild(out.firstChild);
      if (!/^[A-Z]{3}$/.test(crs)) return out.appendChild(h("p", { class: "error" }, "Enter a 3-letter station code."));
      localStorage.setItem(LS.from, crs);
      out.appendChild(h("p", { class: "muted" }, "Looking up trains…"));
      api("GET", "/trains?from=" + encodeURIComponent(crs) + "&to=" + encodeURIComponent(place.station)).then(
        function (trains) {
          while (out.firstChild) out.removeChild(out.firstChild);
          if (!trains.length) {
            out.appendChild(h("p", null, "No direct trains in the next hour. Try another mode."));
            return;
          }
          trains.forEach(function (t) {
            out.appendChild(
              h("button", { class: "big", onclick: function () { startTrip(place, "train", t); } }, t.label)
            );
          });
        },
        function (e) {
          while (out.firstChild) out.removeChild(out.firstChild);
          out.appendChild(h("p", { class: "error" }, errorText(e)));
        }
      );
    }

    show(
      header("Train to " + place.station, function () { modeScreen(place); }),
      h("label", null, "From station (3-letter code)", from),
      h("button", { class: "primary", onclick: load }, "Show trains"),
      h("h2", null, "Departures"),
      out
    );
    if (from.value) load();
  }

  function startTrip(place, mode, train) {
    show(header(place.name), h("p", { class: "muted" }, "Getting your location…"));
    var body = { traveller: me(), placeId: place.id, mode: mode };
    if (train) body.train = { serviceId: train.serviceId, runDate: train.runDate, fromCrs: train.fromCrs, toCrs: train.toCrs };

    position()
      .then(
        function (origin) {
          body.origin = origin;
        },
        function (e) {
          // Trains can start from live train data alone; everything else needs a starting point.
          if (mode !== "train") throw e;
        }
      )
      .then(function () {
        show(header(place.name), h("p", { class: "muted" }, "Working out your arrival time…"));
        return api("POST", "/trip", body);
      })
      .then(
        function (res) {
          localStorage.setItem(LS.message, res.message);
          tripScreen(res.trip, true);
        },
        function (e) {
          show(
            header(place.name, homeScreen),
            h("p", { class: "error" }, errorText(e)),
            h("button", { class: "primary big", onclick: function () { startTrip(place, mode, train); } }, "Try again")
          );
        }
      );
  }

  function tripScreen(trip, justStarted) {
    var message = localStorage.getItem(LS.message) || "";
    var other = otherName();
    var windowEl = h("div", { class: "window" });
    var statusEl = h("p", null);
    var metaEl = h("p", { class: "muted" });
    var errEl = h("p", { class: "error" });

    function render(t) {
      windowEl.textContent = t.window || (t.status === "cancelled" ? "Train cancelled" : "—");
      statusEl.textContent = t.statusText;
      metaEl.textContent = modeInfo(t.mode).emoji + " " + t.destinationName + " · " + t.leftText;
    }
    render(trip);

    var tell = h(
      "a",
      { class: "button primary big", href: smsHref(localStorage.getItem(LS.phone), message) },
      other ? "Tell " + other : "Send a message"
    );
    var cancel = h(
      "button",
      {
        class: "danger",
        onclick: function () {
          if (!confirm("Cancel this trip?")) return;
          cancel.disabled = true;
          api("POST", "/trip/cancel", { traveller: me() }).then(
            function () {
              localStorage.removeItem(LS.message);
              homeScreen();
            },
            function (e) {
              cancel.disabled = false;
              errEl.textContent = errorText(e);
            }
          );
        },
      },
      "Cancel trip"
    );

    show(
      h("div", { class: "top" }, h("h1", null, justStarted ? "You're off" : "On your way"),
        h("button", { class: "quiet", onclick: homeScreen }, "Refresh")),
      h("div", { class: "card" }, h("p", { class: "muted" }, "Arriving"), windowEl, statusEl, metaEl),
      h("p", null, ""),
      h("div", { class: "stack" },
        message ? tell : null,
        message ? h("p", { class: "muted" }, "Opens Messages with: “" + message + "”") : null,
        cancel,
        errEl)
    );

    // Keep the window fresh while the page is open.
    pollTimer = setInterval(function () {
      api("GET", "/status").then(function (s) {
        var t = (s.trips || []).filter(function (x) {
          return x.traveller.toLowerCase() === me();
        })[0];
        if (!t) return homeScreen();
        render(t);
        if (!ACTIVE[t.status]) {
          clearInterval(pollTimer);
          pollTimer = null;
          cancel.disabled = true;
        }
      }, function () {});
    }, 30000);
  }

  function settingsScreen() {
    show(header("Settings", homeScreen), h("p", { class: "muted" }, "Loading…"));
    api("GET", "/places").then(
      function (r) {
        var places = r.places || [];
        var phone = h("input", {
          type: "tel",
          autocomplete: "tel",
          placeholder: "e.g. 07700 900123",
          value: localStorage.getItem(LS.phone) || "",
        });
        var saved = h("span", { class: "muted" });
        phone.oninput = function () {
          localStorage.setItem(LS.phone, phone.value.trim());
          saved.textContent = "Saved";
        };
        show(
          header("Settings", homeScreen),
          h("h2", null, "Places"),
          h(
            "div",
            { class: "stack" },
            places.map(function (p) {
              return h(
                "button",
                { onclick: function () { placeForm(p); } },
                p.name,
                h("span", { class: "sub" }, p.address)
              );
            }),
            h("button", { class: "primary", onclick: function () { placeForm(null); } }, "Add a place")
          ),
          h("h2", null, otherName() ? otherName() + "'s mobile (for “Tell " + otherName() + "”)" : "Mobile number for messages"),
          phone,
          saved,
          h("h2", null, "This phone"),
          h("p", null, "You are " + nameOf(me()) + "."),
          h(
            "button",
            {
              class: "danger",
              onclick: function () {
                if (!confirm("Forget who you are and the token on this phone?")) return;
                localStorage.removeItem(LS.token);
                localStorage.removeItem(LS.me);
                setupScreen();
              },
            },
            "Sign out of this phone"
          )
        );
      },
      function (e) {
        if (e.status === 401) return setupScreen(errorText(e));
        show(header("Settings", homeScreen), h("p", { class: "error" }, errorText(e)));
      }
    );
  }

  function placeForm(place) {
    var p = place || { name: "", address: "", mode: "drive", station: "", lastLeg: "walk" };
    var name = h("input", { value: p.name, maxlength: "30", placeholder: "e.g. Home" });
    var address = h("input", { value: p.address, maxlength: "200", placeholder: "Street and postcode", autocomplete: "street-address" });
    var mode = h(
      "select",
      null,
      MODES.map(function (m) {
        return h("option", { value: m.id, selected: m.id === p.mode }, m.emoji + " " + m.label);
      })
    );
    var station = h("input", {
      value: p.station || "",
      maxlength: "3",
      placeholder: "e.g. RDG (optional)",
      autocapitalize: "characters",
      autocomplete: "off",
    });
    var lastLeg = h(
      "select",
      null,
      h("option", { value: "walk", selected: p.lastLeg !== "drive" }, "🚶 Walk"),
      h("option", { value: "drive", selected: p.lastLeg === "drive" }, "🚗 Drive")
    );
    var msg = h("p", { class: "error" });
    var save = h(
      "button",
      {
        class: "primary big",
        onclick: function () {
          save.disabled = true;
          msg.textContent = "";
          var body = {
            name: name.value,
            address: address.value,
            mode: mode.value,
            station: station.value.trim().toUpperCase(),
            lastLeg: lastLeg.value,
          };
          if (place) body.id = place.id;
          api("POST", "/places", body).then(settingsScreen, function (e) {
            save.disabled = false;
            msg.textContent = errorText(e);
          });
        },
      },
      "Save"
    );
    var remove = place
      ? h(
          "button",
          {
            class: "danger",
            onclick: function () {
              if (!confirm("Delete " + place.name + "?")) return;
              api("POST", "/places/delete", { id: place.id }).then(settingsScreen, function (e) {
                msg.textContent = errorText(e);
              });
            },
          },
          "Delete " + place.name
        )
      : null;

    show(
      header(place ? "Edit place" : "Add a place", settingsScreen),
      h(
        "div",
        { class: "stack" },
        h("label", null, "Name", name),
        h("label", null, "Address", address),
        h("label", null, "Usual way", mode),
        h("h2", null, "For trains (optional)"),
        h("label", null, "Nearest station code", station),
        h("label", null, "From the station", lastLeg),
        msg,
        save,
        remove
      )
    );
  }

  // ---------- start ----------

  fetch("/go/config.json", { cache: "no-store" })
    .then(function (res) {
      if (!res.ok) throw new Error();
      return res.json();
    })
    .then(
      function (cfg) {
        PEOPLE = cfg.travellers || [];
        if (!me() || !localStorage.getItem(LS.token) || !PEOPLE.some(function (p) { return p.id === me(); })) setupScreen();
        else homeScreen();
      },
      function () {
        show(h("h1", null, "Kettle"), h("p", { class: "error" }, "Couldn't load Kettle's settings. Check your connection and reopen the app."));
      }
    );
})();
