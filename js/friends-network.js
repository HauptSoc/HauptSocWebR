// "Friends along the way" network map (friends.qmd).
//
// Data: friends.yml (people, locations, extra relations) and publications.yml
// (co-authorships, read automatically). Flat map that opens on a detailed view
// of Germany. Zooming out collapses a country (COLLAPSE_MIN or more people) into
// one node once it gets small on screen; zooming in opens it again. Checkboxes
// show or hide groups (defined in friends.yml); the slider zooms.
//
// Requires d3 v7, topojson-client and js-yaml (loaded in friends.qmd).

(async function () {
  const root = document.getElementById("friends-network");
  if (!root) return;

  const R = 420;                        // radius of the social-distance rings
  const PX_PER_RAD = 3000;              // map scale: Germany fills ~half the viewBox
  const SOFT = 0.15;                    // soft radial limit (rad): Germany stays nearly
                                        // linear, far-away places are pulled to the rim
  const CENTER = [10.4, 51.1];          // map centre: Germany
  const COLLAPSE_MIN = 3;               // countries with this many people or more collapse
  const EXPAND_PX = 260;                // a country opens once its spread on screen is this wide
  const EXPAND_ZOOM = 3;                // ... or once zoomed this far in (tightly bunched countries)
  const VIEW = 480;                     // half size of the visible area in viewBox units
  const RING = { 1: 0.12, 2: 0.30, 3: 0.52, 4: 0.78 };
  const RING_LABEL = {
    1: "KIT · Karlsruhe",
    2: "Germany",
    3: "Europe & neighbours",
    4: "Overseas",
  };
  const EUROPE = new Set([
    "austria", "österreich", "switzerland", "schweiz", "netherlands", "niederlande",
    "belgium", "belgien", "luxembourg", "luxemburg", "france", "frankreich",
    "italy", "italien", "spain", "spanien", "portugal", "united kingdom", "uk",
    "england", "scotland", "ireland", "irland", "denmark", "dänemark", "norway",
    "norwegen", "sweden", "schweden", "finland", "finnland", "iceland", "island",
    "poland", "polen", "czechia", "czech republic", "tschechien", "slovakia",
    "slowakei", "hungary", "ungarn", "slovenia", "slowenien", "croatia",
    "kroatien", "greece", "griechenland", "estonia", "estland", "latvia",
    "lettland", "lithuania", "litauen", "romania", "rumänien", "bulgaria",
    "bulgarien", "serbia", "serbien", "cyprus", "zypern", "malta", "israel",
    "turkey", "türkei",
  ]);

  // ---------------------------------------------------------------- loading
  let cfg, pubs, iconTxt, world;
  try {
    [cfg, pubs, iconTxt, world] = await Promise.all([
      fetch("friends.yml").then((r) => r.text()).then(jsyaml.load),
      fetch("publications.yml").then((r) => r.text()).then(jsyaml.load),
      fetch("images/friends/person-symbol.svg").then((r) => r.text()),
      fetch("https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json")
        .then((r) => r.json())
        .catch(() => null),
    ]);
  } catch (err) {
    root.innerHTML = "<p>The network could not be loaded.</p>";
    console.error(err);
    return;
  }

  // ------------------------------------------------------------ data model
  const nameKey = (s) => {
    const t = String(s)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[.,]/g, " ")
      .trim()
      .split(/\s+/);
    return t[0] + " " + t[t.length - 1];
  };

  const me = { ...cfg.me, isMe: true };
  const people = [me, ...(cfg.people || [])];
  const byId = new Map();
  const byName = new Map();
  people.forEach((p) => {
    p.pubs = [];
    p.relations = [];
    p.groups = (p.groups || []).map(Number);
    byId.set(p.id, p);
    [p.name, ...(p.aliases || [])].forEach((n) => byName.set(nameKey(n), p));
  });

  const edges = new Map();
  const edgeFor = (a, b) => {
    const k = [a.id, b.id].sort().join("|");
    if (!edges.has(k)) edges.set(k, { source: a, target: b, pubs: [], labels: [] });
    return edges.get(k);
  };

  const unknown = new Set();
  (pubs || []).forEach((pub) => {
    const authors = String(pub.authors || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((n) => byName.get(nameKey(n)) || (unknown.add(n), null))
      .filter(Boolean);
    const uniq = [...new Set(authors)];
    uniq.forEach((p) => p.pubs.push(pub));
    for (let i = 0; i < uniq.length; i++)
      for (let j = i + 1; j < uniq.length; j++) edgeFor(uniq[i], uniq[j]).pubs.push(pub);
  });
  if (unknown.size)
    console.warn("friends.yml: no entry for these co-authors:", [...unknown]);

  (cfg.relations || []).forEach((r) => {
    const a = byId.get(r.from), b = byId.get(r.to);
    if (!a || !b) return console.warn("friends.yml: unknown id in relation", r);
    const e = edgeFor(a, b);
    if (r.label) {
      e.labels.push(r.label);
      a.relations.push(`${r.label} (with ${b.name})`);
      b.relations.push(`${r.label} (with ${a.name})`);
    }
  });

  // Only show people who are connected to someone.
  const linked = new Set([me]);
  edges.forEach((e) => { linked.add(e.source); linked.add(e.target); });
  const nodes = people.filter((p) => linked.has(p) && isFinite(p.lat) && isFinite(p.lon));
  const edgeList = [...edges.values()].filter(
    (e) => nodes.includes(e.source) && nodes.includes(e.target)
  );

  // Groups are not mutually exclusive. A person is shown if one of their group
  // codes is active; people without any code are always shown.
  const activeGroups = new Set((cfg.groups || []).map((g) => +g.code));
  const shown = (p) =>
    p.isMe || !p.groups.length || p.groups.some((c) => activeGroups.has(c));

  const defaultDistance = (p) => {
    const c = String(p.country || "").toLowerCase();
    if (/karlsruhe/i.test(p.city || "")) return 1;
    if (c === "germany" || c === "deutschland") return 2;
    if (EUROPE.has(c)) return 3;
    return 4;
  };

  // ------------------------------------------------------------- geometry
  // Flat plate-carrée map centred on Germany, distances not to scale. The
  // soft radial limit keeps directions (roughly) intact while pulling
  // far-away places towards the rim of the canvas.
  const softRaw = (lambda, phi) => {
    const [x, y] = d3.geoEquirectangularRaw(lambda, phi);
    const r = Math.hypot(x, y);
    if (r < 1e-9) return [0, 0];
    const k = (SOFT * Math.tanh(r / SOFT)) / r;
    return [x * k, y * k];
  };
  const projection = d3
    .geoProjection(softRaw)
    .rotate([-CENTER[0], -CENTER[1]])
    .scale(PX_PER_RAD)
    .translate([0, 0])
    .clipAngle(170)
    .precision(0.3);
  const path = d3.geoPath(projection);

  nodes.forEach((p) => {
    p.key = p.id;
    p.ck = String(p.country || "").trim().toLowerCase();
    p.distance = p.isMe ? 0 : +p.distance || defaultDistance(p);
    p.size = p.isMe ? 30 : 11 + 4 * Math.sqrt(Math.max(p.pubs.length, 1));
    p.geo = projection([p.lon, p.lat]);
  });

  // Social rings are centred on Karlsruhe. People who work there (same spot)
  // get evenly spread angles so they do not stack on one point.
  const ka = me.geo;
  const near = nodes.filter(
    (p) => !p.isMe && Math.hypot(p.geo[0] - ka[0], p.geo[1] - ka[1]) < 0.004 * PX_PER_RAD
  );
  near.forEach((p, i) => (p.angle = -Math.PI / 2 + ((i + 0.5) * 2 * Math.PI) / near.length));
  nodes.forEach((p) => {
    if (!p.isMe && !near.includes(p))
      p.angle = Math.atan2(p.geo[1] - ka[1], p.geo[0] - ka[0]);
  });

  // ---------------------------------------------------------- country groups
  const groups = new Map();
  d3.group(nodes.filter((p) => !p.isMe), (p) => p.ck).forEach((members, ck) => {
    if (members.length < COLLAPSE_MIN) return;
    const xs = members.map((m) => m.geo[0]), ys = members.map((m) => m.geo[1]);
    groups.set(ck, {
      key: "group:" + ck,
      isGroup: true,
      ck,
      name: members[0].country,
      members,
      size: 14 + 3 * Math.sqrt(members.length),
      distance: Math.min(...members.map((m) => m.distance)),
      extent: Math.hypot(d3.max(xs) - d3.min(xs), d3.max(ys) - d3.min(ys)),
    });
  });

  const setTargets = (t) => {
    nodes.forEach((p) => {
      if (p.isMe) { p.tx = ka[0]; p.ty = ka[1]; return; }
      const rr = RING[p.distance] * R;
      const sx = ka[0] + rr * Math.cos(p.angle);
      const sy = ka[1] + rr * Math.sin(p.angle);
      p.tx = (1 - t) * p.geo[0] + t * sx;
      p.ty = (1 - t) * p.geo[1] + t * sy;
    });
    groups.forEach((g) => {
      g.tx = d3.mean(g.members, (p) => p.tx);
      g.ty = d3.mean(g.members, (p) => p.ty);
    });
  };
  setTargets(0);
  nodes.forEach((p) => { p.x = p.tx; p.y = p.ty; });
  groups.forEach((g) => { g.x = g.tx; g.y = g.ty; });

  // ------------------------------------------------------------------- DOM
  root.innerHTML = "";
  const controls = d3.select(root).append("div").attr("class", "friends-controls");
  const K_MIN = 0.08, K_MAX = 8;
  const sliderToK = (v) => K_MIN * Math.pow(K_MAX / K_MIN, v / 100);
  const kToSlider = (k) => (100 * Math.log(k / K_MIN)) / Math.log(K_MAX / K_MIN);
  controls.append("span").text("Zoom");
  const slider = controls
    .append("input")
    .attr("type", "range")
    .attr("min", 0)
    .attr("max", 100)
    .attr("value", Math.round(kToSlider(1)))
    .attr("aria-label", "Zoom");

  const filters = d3.select(root).append("div").attr("class", "friends-filters");
  (cfg.groups || []).forEach((g) => {
    const label = filters.append("label").attr("class", "friends-filter");
    label
      .append("input")
      .attr("type", "checkbox")
      .attr("checked", true)
      .on("change", function () {
        if (this.checked) activeGroups.add(+g.code);
        else activeGroups.delete(+g.code);
        applyFilter();
      });
    label.append("span").text(g.label);
  });

  const svg = d3
    .select(root)
    .append("svg")
    .attr("class", "friends-svg")
    .attr("viewBox", [-500, -500, 1000, 1000])
    .attr("role", "img")
    .attr("aria-label", "Network of co-authors on a map centred on Germany");

  const defs = svg.append("defs");
  const iconDoc = new DOMParser().parseFromString(iconTxt, "image/svg+xml");
  const iconSvg = iconDoc.querySelector("svg");
  const symbol = defs
    .append("symbol")
    .attr("id", "person-icon")
    .attr("viewBox", iconSvg.getAttribute("viewBox") || "0 0 512 512");
  iconSvg.querySelectorAll("path, circle, ellipse, polygon, rect").forEach((el) => {
    el.removeAttribute("class");
    el.removeAttribute("fill");
    el.removeAttribute("style");
    symbol.node().appendChild(document.importNode(el, true));
  });
  defs.append("clipPath").attr("id", "me-clip").append("circle").attr("r", me.size - 3);

  const zoomLayer = svg.append("g");
  const mapLayer = zoomLayer.append("g").attr("class", "map-layer");
  mapLayer.append("path").datum({ type: "Sphere" }).attr("class", "sphere").attr("d", path);
  mapLayer.append("path").datum(d3.geoGraticule10()).attr("class", "graticule").attr("d", path);
  if (world) {
    mapLayer
      .append("path")
      .datum(topojson.feature(world, world.objects.countries))
      .attr("class", "land")
      .attr("d", path);
  }

  const ringLayer = zoomLayer.append("g").attr("class", "ring-layer");
  Object.entries(RING).forEach(([d, f]) => {
    ringLayer
      .append("circle")
      .attr("class", `ring d${d}`)
      .attr("cx", ka[0]).attr("cy", ka[1]).attr("r", f * R);
    ringLayer
      .append("text")
      .attr("class", "ring-label")
      .attr("x", ka[0]).attr("y", ka[1] - f * R - 6)
      .text(RING_LABEL[d]);
  });

  const linkLayer = zoomLayer.append("g").attr("class", "links");
  const nodeLayer = zoomLayer.append("g").attr("class", "nodes");

  // ------------------------------------------------------------ tooltip
  const tip = d3.select(root).append("div").attr("class", "friends-tip").attr("hidden", true);
  let pinned = null;

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  const tipHtml = (p) => {
    if (p.isGroup) {
      const list = p.members
        .map((m) => `<li>${m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.name)}</a>` : esc(m.name)} <span class="yr">${esc(m.city)}</span></li>`)
        .join("");
      return `
        <div class="tip-body">
          <strong>${esc(p.name)}</strong>
          <div class="sub">${p.members.length} people</div>
          <ul>${list}</ul>
          <div class="note">Zoom into the country to see everyone on the map.</div>
        </div>`;
    }
    const shared = p.isMe ? [] : p.pubs.filter((x) => me.pubs.includes(x));
    const pubList = shared
      .slice(0, 4)
      .map((x) => `<li>${esc(x.title)} <span class="yr">(${esc(x.year)})</span></li>`)
      .join("");
    const more = shared.length > 4 ? `<li>… and ${shared.length - 4} more</li>` : "";
    return `
      <img src="${esc(p.photo || "images/friends/person-symbol.svg")}" alt=""
           class="${p.photo ? "photo" : "photo placeholder"}">
      <div class="tip-body">
        <strong>${esc(p.name)}</strong>
        ${p.unit ? `<div class="sub">${esc(p.unit)}</div>` : ""}
        <div class="sub">${esc(p.institution)}</div>
        <div class="place">${esc(p.city)}, ${esc(p.country)}</div>
        ${shared.length ? `<div class="pubs-head">${shared.length} joint publication${shared.length > 1 ? "s" : ""}</div><ul>${pubList}${more}</ul>` : ""}
        ${p.relations.length ? `<div class="rels">${p.relations.map(esc).join("<br>")}</div>` : ""}
        ${p.note ? `<div class="note">${esc(p.note)}</div>` : ""}
        ${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">Profile ↗</a>` : ""}
      </div>`;
  };

  const placeTip = (event) => {
    const box = root.getBoundingClientRect();
    const tw = tip.node().offsetWidth, th = tip.node().offsetHeight;
    let x = event.clientX - box.left + 16, y = event.clientY - box.top + 16;
    if (x + tw > box.width) x = Math.max(0, x - tw - 32);
    if (y + th > box.height) y = Math.max(0, y - th - 32);
    tip.style("left", `${x}px`).style("top", `${y}px`);
  };

  // ------------------------------------------------- zoom and collapse state
  let view = d3.zoomIdentity;
  let expanded = new Set();
  let unitKey = "";
  let links = [];

  const inView = (x, y, r = 0) => {
    const sx = view.k * x + view.x, sy = view.k * y + view.y;
    const m = VIEW + view.k * r;
    return Math.abs(sx) <= m && Math.abs(sy) <= m;
  };

  // A country opens when it is wide enough on screen (or zoomed in far enough)
  // and at least part of it is in view; otherwise it collapses into one node.
  const computeExpanded = () => {
    const s = new Set();
    groups.forEach((g, ck) => {
      const wide = g.extent * view.k >= EXPAND_PX || view.k >= EXPAND_ZOOM;
      if (wide && inView(g.tx, g.ty, g.extent / 2)) s.add(ck);
    });
    return s;
  };

  const unitOf = (p) => {
    if (p.isMe) return me;
    if (groups.has(p.ck) && !expanded.has(p.ck)) return groups.get(p.ck);
    return p;
  };

  const currentUnits = () => {
    const units = [me];
    nodes.forEach((p) => {
      if (p.isMe || !shown(p)) return;
      if (!groups.has(p.ck) || expanded.has(p.ck)) units.push(p);
    });
    groups.forEach((g, ck) => {
      if (!expanded.has(ck) && g.members.some(shown)) units.push(g);
    });
    return units;
  };

  const currentLinks = () => {
    const agg = new Map();
    edgeList.forEach((e) => {
      if (!shown(e.source) || !shown(e.target)) return;
      const a = unitOf(e.source), b = unitOf(e.target);
      if (a === b) return;
      const k = [a.key, b.key].sort().join("|");
      if (!agg.has(k))
        agg.set(k, { key: k, source: a, target: b, pubs: new Set(), labels: [], manual: true, toMe: a.isMe || b.isMe });
      const l = agg.get(k);
      e.pubs.forEach((x) => l.pubs.add(x));
      if (e.pubs.length) l.manual = false;
      l.labels.push(...e.labels);
    });
    return [...agg.values()];
  };

  // ------------------------------------------------------------ simulation
  const sim = d3
    .forceSimulation([])
    .force("x", d3.forceX((u) => u.tx).strength(0.35))
    .force("y", d3.forceY((u) => u.ty).strength(0.35))
    .force("collide", d3.forceCollide((u) => u.size + 14).strength(1))
    .alphaDecay(0.04)
    .on("tick", () => {
      nodeLayer.selectAll("g.node").attr("transform", (u) => `translate(${u.x},${u.y})`);
      linkLayer.selectAll("line")
        .attr("x1", (l) => l.source.x).attr("y1", (l) => l.source.y)
        .attr("x2", (l) => l.target.x).attr("y2", (l) => l.target.y);
    });

  // ------------------------------------------------------------- highlight
  const highlight = (u) => {
    const nb = new Set([u]);
    links.forEach((l) => {
      if (l.source === u) nb.add(l.target);
      if (l.target === u) nb.add(l.source);
    });
    nodeLayer.selectAll("g.node").classed("faded", (n) => u && !nb.has(n));
    linkLayer.selectAll("line")
      .classed("faded", (l) => u && l.source !== u && l.target !== u)
      .classed("active", (l) => u && (l.source === u || l.target === u));
  };
  const clearHighlight = () => {
    nodeLayer.selectAll("g.node").classed("faded", false);
    linkLayer.selectAll("line").classed("faded", false).classed("active", false);
  };

  const show = (event, u) => {
    tip.html(tipHtml(u)).attr("hidden", null);
    placeTip(event);
    highlight(u);
  };

  const zoomToGroup = (g) => {
    const k = Math.min(8, Math.max(1, (1.4 * EXPAND_PX) / Math.max(g.extent, 1)));
    svg.transition().duration(700).call(
      zoom.transform,
      d3.zoomIdentity.translate(-k * g.x, -k * g.y).scale(k)
    );
  };

  const bindHandlers = () => {
    const sel = nodeLayer.selectAll("g.node");
    sel
      .on("mouseenter", (event, u) => { if (!pinned) show(event, u); })
      .on("mousemove", (event) => { if (!pinned) placeTip(event); })
      .on("mouseleave", () => {
        if (!pinned) { tip.attr("hidden", true); clearHighlight(); }
      })
      .on("click", (event, u) => {
        event.stopPropagation();
        if (u.isGroup) { zoomToGroup(u); return; }
        pinned = pinned === u ? null : u;
        tip.classed("pinned", !!pinned);
        if (pinned) show(event, u); else { tip.attr("hidden", true); clearHighlight(); }
      })
      .on("keydown", (event, u) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (u.isGroup) { zoomToGroup(u); return; }
        const b = event.currentTarget.getBoundingClientRect();
        pinned = u;
        tip.classed("pinned", true);
        show({ clientX: b.right, clientY: b.bottom }, u);
      });
  };

  // ----------------------------------------------------------------- render
  // Rebuilds the drawn units and links only when the set of visible units
  // changes (country opens or closes); otherwise the layout just moves.
  const render = () => {
    expanded = computeExpanded();
    const units = currentUnits();
    const key = units.map((u) => u.key).sort().join("|");
    if (key === unitKey) return;
    unitKey = key;

    const visible = new Set(units.map((u) => u.key));
    groups.forEach((g, ck) => {
      if (expanded.has(ck)) return;
      g.x = d3.mean(g.members, (p) => p.x ?? p.tx);
      g.y = d3.mean(g.members, (p) => p.y ?? p.ty);
    });
    nodes.forEach((p) => {
      if (p.isMe) return;
      const now = visible.has(p.key);
      if (now && !p.wasVisible && groups.has(p.ck)) {
        const g = groups.get(p.ck);
        p.x = g.x; p.y = g.y;
      }
      p.wasVisible = now;
    });

    links = currentLinks();

    const nodeSel = nodeLayer
      .selectAll("g.node")
      .data(units, (d) => d.key)
      .join((enter) => {
        const g = enter.append("g").attr("class", "node").attr("tabindex", 0).attr("role", "button");
        g.append("circle").attr("class", "node-bg");
        g.append("use").attr("href", "#person-icon");
        g.append("image").attr("class", "me-photo").attr("preserveAspectRatio", "xMidYMid slice").attr("clip-path", "url(#me-clip)");
        g.append("text").attr("class", "node-count");
        g.append("text").attr("class", "node-label");
        return g;
      });

    nodeSel
      .attr("class", (u) => ["node", `d${u.distance}`, u.isMe ? "me" : "", u.isGroup ? "group" : ""].join(" "))
      .attr("aria-label", (u) => (u.isGroup ? `${u.name}, ${u.members.length} people` : u.isMe ? "Andreas Haupt" : `${u.name}, ${u.city}`));
    nodeSel.select("circle").attr("r", (u) => u.size);
    nodeSel.select("use")
      .attr("display", (u) => (u.isGroup || (u.isMe && u.photo) ? "none" : null))
      .attr("x", (u) => -u.size * 0.62).attr("y", (u) => -u.size * 0.62)
      .attr("width", (u) => u.size * 1.24).attr("height", (u) => u.size * 1.24);
    nodeSel.select("image")
      .attr("display", (u) => (u.isMe && u.photo ? null : "none"))
      .attr("href", (u) => u.photo || null)
      .attr("x", (u) => -u.size).attr("y", (u) => -u.size)
      .attr("width", (u) => 2 * u.size).attr("height", (u) => 2 * u.size);
    nodeSel.select(".node-count")
      .attr("display", (u) => (u.isGroup ? null : "none"))
      .attr("dy", "0.35em")
      .text((u) => (u.isGroup ? u.members.filter(shown).length : ""));
    nodeSel.select(".node-label")
      .attr("y", (u) => u.size + 13)
      .attr("display", (u) => (u.isMe ? "none" : null))
      .text((u) => u.name);

    linkLayer
      .selectAll("line")
      .data(links, (l) => l.key)
      .join("line")
      .attr("class", (l) => ["link", l.toMe ? "to-me" : "between", l.manual ? "manual" : ""].join(" "))
      .attr("stroke-width", (l) => 1 + 0.9 * Math.max(l.pubs.size, 1));

    bindHandlers();
    sim.nodes(units).alpha(0.5).restart();
  };

  // --------------------------------------------------------------- zoom
  const zoom = d3.zoom()
    .scaleExtent([0.08, 8])
    .filter((event) => event.type !== "wheel" || event.ctrlKey || event.metaKey)
    .on("zoom", (event) => {
      view = event.transform;
      zoomLayer.attr("transform", view);
      slider.property("value", kToSlider(view.k));
      zoomLayer.style("--k", view.k);
      render();
    });
  svg.call(zoom);

  svg.on("click", () => {
    pinned = null;
    tip.classed("pinned", false).attr("hidden", true);
    clearHighlight();
  });

  // ------------------------------------------------------------- blend
  const applyBlend = (t) => {
    setTargets(t);
    mapLayer.style("opacity", 1 - 0.75 * t);
    ringLayer.style("opacity", 0.15 + 0.85 * t);
    unitKey = "";
    render();
    sim.alpha(0.6).restart();
  };
  const applyFilter = () => {
    unitKey = "";
    render();
    sim.alpha(0.6).restart();
  };
  slider.on("input", function () { svg.call(zoom.scaleTo, sliderToK(+this.value)); });

  applyBlend(0);

  // ------------------------------------------------- accessible name list
  const list = document.getElementById("friends-list");
  if (list) {
    const lastName = (p) => p.name.split(/\s+/).pop();
    const byDist = d3.groups(
      nodes.filter((p) => !p.isMe).sort((a, b) => lastName(a).localeCompare(lastName(b))),
      (p) => p.distance
    ).sort((a, b) => a[0] - b[0]);
    list.innerHTML = byDist
      .map(([d, ps]) => `
        <div class="friends-group">
          <h3>${esc(RING_LABEL[d])}</h3>
          <ul>${ps.map((p) => `<li>${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.name)}</a>` : esc(p.name)}
            <span class="inst">${esc(p.institution)}, ${esc(p.city)}</span></li>`).join("")}</ul>
        </div>`)
      .join("");
  }
})();
